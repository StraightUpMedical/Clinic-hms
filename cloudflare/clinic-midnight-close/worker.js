// Nairobi midnight financial close. Deploy with the cron in wrangler.toml.
const PROJECT = 'clinic-hms-5f0fc';
const ROOT = 'projects/' + PROJECT + '/databases/(default)/documents';
const BASE = 'https://firestore.googleapis.com/v1/' + ROOT;
const enc = new TextEncoder();
function b64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
}
async function accessToken(env) {
  const sa = JSON.parse(env.CLINIC_FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id !== PROJECT || !sa.client_email || !sa.private_key) throw Error('Clinic service account is not configured');
  const pem = sa.private_key.replace(/-----[^-]+-----|\s/g,'');
  const key = await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const now = Math.floor(Date.now()/1000);
  const header = b64(enc.encode(JSON.stringify({alg:'RS256',typ:'JWT'})));
  const payload = b64(enc.encode(JSON.stringify({iss:sa.client_email,scope:'https://www.googleapis.com/auth/datastore',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600})));
  const msg = header+'.'+payload;
  const jwt = msg+'.'+b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,enc.encode(msg)));
  const res = await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:jwt})});
  if (!res.ok) throw Error('Token request failed: '+res.status);
  return (await res.json()).access_token;
}
function value(v) {
  if (v === null || v === undefined) return {nullValue:null};
  if (typeof v === 'string') return {stringValue:v};
  if (typeof v === 'boolean') return {booleanValue:v};
  if (typeof v === 'number') return Number.isInteger(v) ? {integerValue:String(v)} : {doubleValue:v};
  if (Array.isArray(v)) return {arrayValue:{values:v.map(value)}};
  return {mapValue:{fields:fields(v)}};
}
function fields(obj) { return Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,value(v)])); }
function unpack(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('arrayValue' in v) return (v.arrayValue.values||[]).map(unpack);
  if ('mapValue' in v) return unpackFields(v.mapValue.fields||{});
  return null;
}
function unpackFields(f) { return Object.fromEntries(Object.entries(f).map(([k,v])=>[k,unpack(v)])); }
async function closeDay(env, scheduledTime) {
  const end = new Date(Math.floor((scheduledTime+3*3600000)/86400000)*86400000-3*3600000);
  const start = new Date(end.getTime()-86400000);
  const day = new Date(start.getTime()+3*3600000).toISOString().slice(0,10);
  const token = await accessToken(env);
  async function call(url, options={}) {
    const res = await fetch(url,{...options,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...(options.headers||{})}});
    if (res.status === 404 && options.allowMissing) return null;
    if (!res.ok) throw Error('Firestore request failed: '+res.status);
    return res.json();
  }
  const reportPath = 'dailyFinancialReports/'+day+'-midnight';
  if (await call(BASE+'/'+reportPath,{allowMissing:true})) return;
  async function query(collection, filters=[]) {
    const q = {from:[{collectionId:collection}]};
    if (filters.length) {
      const fs = filters.map(([op,t])=>({fieldFilter:{field:{fieldPath:'createdAt'},op,value:{timestampValue:t}}}));
      q.where = {compositeFilter:{op:'AND',filters:fs}};
    }
    const rows = await call(BASE+':runQuery',{method:'POST',body:JSON.stringify({structuredQuery:q})});
    return rows.filter(r=>r.document).map(r=>({id:r.document.name.split('/').pop(),...unpackFields(r.document.fields||{})}));
  }
  const range = [['GREATER_THAN_OR_EQUAL',start.toISOString()],['LESS_THAN',end.toISOString()]];
  const [pays, invs, allInvoices] = await Promise.all([query('payments',range),query('invoices',range),query('invoices')]);
  const payments = pays.map(p=>({patientName:p.patientName||p.patientId||'',receipt:p.receipt||'',mpesaCode:p.mpesaCode||'',shaRef:p.shaRef||'',mode:p.mode||'',amount:Number(p.amount)||0,receivedByName:p.receivedByName||'',createdAt:p.createdAt||''}));
  const invoices = invs.filter(i=>['issued','partial','paid','overdue'].includes(i.status)).map(i=>({number:i.number||'',patientName:i.patientName||'',status:i.status,total:Number(i.total)||0,paid:Number(i.paid)||0}));
  const byMode = {};
  payments.forEach(p=>{const k=p.mode||'Other'; byMode[k]=(byMode[k]||0)+p.amount;});
  const outstandingBalance = allInvoices.filter(i=>['issued','partial','overdue'].includes(i.status)).reduce((n,i)=>n+Math.max(0,(Number(i.total)||0)-(Number(i.paid)||0)),0);
  const report = {date:day,windowStart:start.toISOString(),windowEnd:end.toISOString(),generatedAt:new Date().toISOString(),createdBy:'system:midnight',paymentCount:payments.length,invoiceCount:invoices.length,totalReceived:payments.reduce((n,p)=>n+p.amount,0),totalInvoiced:invoices.reduce((n,i)=>n+i.total,0),outstandingBalance,byMode,payments,invoices,windowType:'midnight'};
  // Firestore documents have a 1 MiB limit. Store large detail lists in subcollections.
  const name = path=>ROOT+'/'+path;
  const write = (path,obj,precondition)=>({update:{name:name(path),fields:fields(obj)},...(precondition?{currentDocument:precondition}:{})});
  const commit = writes=>call(BASE+':commit',{method:'POST',body:JSON.stringify({writes})});
  if (enc.encode(JSON.stringify(report)).length > 700000) {
    const details = [...payments.map((p,i)=>write(reportPath+'/payments/'+String(i).padStart(8,'0'),p)),...invoices.map((p,i)=>write(reportPath+'/invoices/'+String(i).padStart(8,'0'),p))];
    for (let i=0;i<details.length;i+=200) await commit(details.slice(i,i+200));
    report.payments = []; report.invoices = []; report.detailStorage = 'subcollections';
  }
  const lockPath = 'dayLocks/'+day;
  const lock = await call(BASE+'/'+lockPath,{allowMissing:true});
  const writes = [write(reportPath,report,{exists:false})];
  if (!lock || unpackFields(lock.fields||{}).locked !== true) {
    writes.push(write(lockPath,{locked:true,lockedAt:new Date().toISOString(),lockedBy:'system:midnight',lockedByName:'Automatic midnight close'},lock?{updateTime:lock.updateTime}:{exists:false}));
  }
  try { await commit(writes); } catch (error) {
    if (await call(BASE+'/'+reportPath,{allowMissing:true})) return;
    throw error;
  }
}
export default {
  async scheduled(event,env,ctx) {
    ctx.waitUntil(closeDay(env,event.scheduledTime).catch(error=>{console.error('Midnight close failed:',error.message); throw error;}));
  },
  async fetch(request,env) {
    return new Response(env.CLINIC_FIREBASE_SERVICE_ACCOUNT?'Midnight close configured':'Midnight close needs configuration',{status:env.CLINIC_FIREBASE_SERVICE_ACCOUNT?200:503});
  }
};
