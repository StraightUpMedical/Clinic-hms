import test from "node:test";
import assert from "node:assert/strict";
import sourceWorker from "../cloudflare/clinic-school-sync/isolation/worker.js";
import bundledWorker from "../cloudflare/clinic-school-sync/isolation/worker.bundle.js";
const worker=process.env.TEST_BUNDLE==="1"?bundledWorker:sourceWorker;
import {normalizeAdmission} from "../cloudflare/clinic-school-sync/isolation/school-routing.js";
const project="clinic-hms-5f0fc",origin="https://straightupmedical.github.io",schoolIds={mchs:"mara-christian-school",mca:"mara-christian-academy"};
const key=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]);
const pub=await crypto.subtle.exportKey("jwk",key.publicKey);pub.kid="synthetic-key";
const pem="-----BEGIN PRIVATE KEY-----\n"+Buffer.from(await crypto.subtle.exportKey("pkcs8",key.privateKey)).toString("base64")+"\n-----END PRIVATE KEY-----";
const env={MCA_DIRECTORY_ENABLED:"true",MCA_SYNC_ENABLED:"true"};
for(const [school,p] of Object.entries(schoolIds))env[school==="mchs"?"SCHOOL_FIREBASE_SERVICE_ACCOUNT":"MCA_FIREBASE_SERVICE_ACCOUNT"]=JSON.stringify({project_id:p,client_email:"synthetic@"+p+".iam.gserviceaccount.com",private_key_id:school,private_key:pem});
const part=x=>Buffer.from(JSON.stringify(x)).toString("base64url");
async function jwt(overrides={}) {
 const now=Math.floor(Date.now()/1000),input=part({alg:"RS256",kid:pub.kid})+"."+part({aud:project,iss:"https://securetoken.google.com/"+project,sub:"synthetic",iat:now,exp:now+3600,...overrides});
 return input+"."+Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key.privateKey,new TextEncoder().encode(input))).toString("base64url");
}
const field=v=>typeof v==="boolean"?{booleanValue:v}:{stringValue:String(v)};
const doc=(data,name)=>({name,fields:Object.fromEntries(Object.entries(data).map(([k,v])=>[k,k==="createdAt"||k==="confirmedAt"?{timestampValue:v}:field(v)]))});
const unfield=f=>f.stringValue ?? f.timestampValue ?? f.booleanValue;
let clinic,schools,visits,calls,conflict;
function reset() {
 clinic=new Map([["users/synthetic",doc({role:"doctor",name:"Synthetic Staff"})]]);
 schools=new Map();visits=new Map();calls=[];conflict=false;
 for(const [school,p] of Object.entries(schoolIds))schools.set(p,[doc({admNo:"A 001",firstName:"Synthetic",lastName:"Student",dob:"2012-01-01",class:school==="mca"?"Grade 5":"Form 1",active:true},"projects/"+p+"/databases/(default)/documents/"+(school==="mca"?"clinicStudents":"students")+"/"+school+"-student")]);
 schools.get(schoolIds.mca).push(doc({admNo:"B002",firstName:"Avery",lastName:"Pupil",dob:"2014-02-02",class:"Grade 6",active:true},"projects/"+schoolIds.mca+"/databases/(default)/documents/clinicStudents/mca-second"));
}
function person(school="mchs",extra={}) {
 clinic.set((school==="mca"?"mcaMissionPatients":"missionPatients")+"/person",doc({personType:"student",missionRef:"a001",firstName:"Synthetic",lastName:"Student",dob:"2012-01-01",...(school?{schoolId:school,schoolStudentId:school+"-student"}:{}),...extra}));
}
function note(section="consultations",id="note",extra={}) {clinic.set(((extra.schoolId==="mca")?"mcaMissionPatients":"missionPatients")+"/person/"+section+"/"+id,doc({note:"Synthetic clinical note",createdBy:"synthetic",createdAt:"2026-12-30T10:00:00Z",schoolId:"mchs",...extra}));}
const json=(data,status=200)=>new Response(JSON.stringify(data),{status});
globalThis.fetch=async(url,init={})=>{
 const u=new URL(url);calls.push({url:u.href,method:init.method||"GET"});
 if(u.hostname==="www.googleapis.com")return json({keys:[pub]});
 if(u.hostname==="oauth2.googleapis.com") {const j=JSON.parse(Buffer.from(new URLSearchParams(init.body).get("assertion").split(".")[1],"base64url"));return json({access_token:j.iss.split("@")[1].replace(".iam.gserviceaccount.com",""),expires_in:3600});}
 if(u.hostname!=="firestore.googleapis.com")throw Error("Outside test boundary");
 if(u.pathname==="/v1/projects/mara-christian-academy/databases/(default)")return json({name:"synthetic-database"});
 const p=u.pathname.split("/projects/")[1].split("/")[0],path=u.pathname.split("/documents")[1],body=init.body?JSON.parse(init.body):{};
 if(p===project) {
  if(path===":commit") {
   const w=body.writes[0],key=w.update.name.split("/documents/")[1];
   if(clinic.has(key))return json({},409);
   w.update.fields.confirmedAt={timestampValue:"2026-12-30T09:00:00Z"};clinic.set(key,{...w.update});return json({});
  }
  return clinic.has(path.slice(1))?json(clinic.get(path.slice(1))):json({},404);
 }
 assert.equal(init.headers.Authorization,"Bearer "+p,"credential must be bound to destination project");
 if(path==="/students" || path==="/clinicStudents") return json({documents:schools.get(p),nextPageToken:""});
 if(path===":runQuery") {
  const q=body.structuredQuery;
  if(q.select) assert(q.select.fields.every(f=>!["health","parent","parentPhone","parentEmail"].includes(f.fieldPath)));
  assert.equal(q.from[0].collectionId,p===schoolIds.mca?"clinicStudents":"students");
  let docs=schools.get(p);
  if(q.where?.fieldFilter) docs=docs.filter(d=>d.fields.admNo.stringValue===q.where.fieldFilter.value.stringValue);
  if(q.where?.compositeFilter) {
   const filters=q.where.compositeFilter.filters;
   docs=docs.filter(d=>filters.every(f=>{
    const value=d.fields[f.fieldFilter.field.fieldPath]?.stringValue;
    return value!==undefined && (f.fieldFilter.op==="GREATER_THAN_OR_EQUAL" ? value>=f.fieldFilter.value.stringValue : value<f.fieldFilter.value.stringValue);
   }));
  }
  return json(docs.slice(0,q.limit||10001).map(document=>({document})));
 }
 if(path===":beginTransaction")return json({transaction:"synthetic-tx"});
 if(path===":rollback")return json({});
 if(path===":commit") {
  if(conflict){conflict=false;return json({},409)}
  const w=body.writes[0];visits.set(w.update.name,{name:w.update.name,fields:{...(visits.get(w.update.name)?.fields||{}),...w.update.fields}});return json({});
 }
 const name="projects/"+p+"/databases/(default)/documents"+path;
 return visits.has(name)?json(visits.get(name)):json({},404);
};
async function request(path="/sync",body={},options={}) {
 const token=options.token===undefined?await jwt():options.token;
 const res=await worker.fetch(new Request("https://synthetic.test"+path,{method:"POST",headers:{Origin:options.origin||origin,Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body)}),options.env||env);
 return {status:res.status,body:await res.json()};
}
const payload=(school="mchs",more={})=>({missionPatientId:"person",missionRef:" A001 ",sourceRecordId:"note",section:"consultations",schoolId:school,...more});
test("separate MCA route preserves MCHS and verifies source",{timeout:20000},async t=>{
 await t.test("MCA lookup and note only reach MCA for shared numbers",async()=>{
  reset();person("mca");note("consultations","note",{schoolId:"mca"});
  const found=await request("/mca-student-match",{schoolId:"mca",missionRef:"a001"});assert.equal(found.status,200);assert.equal(found.body.student.studentId,"mca-student");
  const sent=await request("/mca-sync",payload("mca"));assert.equal(sent.status,200);assert.equal(visits.size,1);assert([...visits.keys()][0].includes("/mara-christian-academy/"));
  assert(!calls.some(c=>c.url.includes("/projects/mara-christian-school/")));
  assert.equal((await request("/mca-sync",payload("mca"))).body.duplicate,true);
 });
 await t.test("wrong or missing school is rejected",async()=>{
  reset();person("mca");note("consultations","note",{schoolId:"mca"});
  assert.equal((await request("/mca-sync",payload("mchs"))).status,422);
  const missing=payload("mca");delete missing.schoolId;assert.equal((await request("/mca-sync",missing)).status,422);
  assert.equal(visits.size,0);
 });
 await t.test("MCA cannot use old clinic records and fails closed when disabled",async()=>{
  reset();person("mchs");note();assert.equal((await request("/mca-sync",payload("mca"))).status,422);
  reset();person("mca");note("consultations","note",{schoolId:"mca"});
  assert.equal((await request("/mca-sync",payload("mca"),{env:{...env,MCA_SYNC_ENABLED:"false"}})).status,503);assert.equal(visits.size,0);
 });
 await t.test("identity, duplicate number and role restrictions",async()=>{
  reset();person("mca",{lastName:"Mismatch"});note("consultations","note",{schoolId:"mca"});assert.equal((await request("/mca-sync",payload("mca"))).status,422);
  reset();person("mca");note("consultations","note",{schoolId:"mca"});clinic.get("users/synthetic").fields.role=field("reception");assert.equal((await request("/mca-sync",payload("mca"))).status,403);
  reset();person("mca");note("consultations","note",{schoolId:"mca"});schools.get(schoolIds.mca).push(doc({admNo:"A001",firstName:"Other",lastName:"Synthetic"},"projects/"+schoolIds.mca+"/databases/(default)/documents/clinicStudents/other"));assert.equal((await request("/mca-sync",payload("mca"))).status,422);
 });
 await t.test("existing MCHS route remains functional",async()=>{
  reset();person("mchs",{missionRef:"A 001"});note("consultations","note",{schoolId:""});
  const old={missionPatientId:"person",missionRef:"A 001",sourceRecordId:"note",section:"consultations"};
  const sent=await request("/sync",old);assert.equal(sent.status,200);assert.equal(visits.size,1);assert([...visits.keys()][0].includes("/mara-christian-school/"));
 });
 await t.test("MCA role and note restrictions are enforced",async()=>{
  const allowed={consultations:["doctor"],triage:["doctor","nurse"],laboratory:["doctor","lab"],imaging:["doctor","radiology"],prescriptions:["doctor","pharmacy"]};
  for(const section of Object.keys(allowed))for(const role of ["doctor","nurse","lab","radiology","pharmacy","reception"]){
   reset();person("mca");note(section,"note",{schoolId:"mca"});clinic.get("users/synthetic").fields.role=field(role);
   assert.equal((await request("/mca-sync",payload("mca",{section}))).status,allowed[section].includes(role)?200:403,section+"/"+role);
  }
  for(const section of ["billing","appointments","__proto__"]){reset();person("mca");note("consultations","note",{schoolId:"mca"});assert.equal((await request("/mca-sync",payload("mca",{section}))).status,400);}
  reset();person("mca");note("consultations","note",{schoolId:"mca",createdBy:"other"});assert.equal((await request("/mca-sync",payload("mca"))).status,422);
  reset();person("mca");note("consultations","note",{schoolId:"mca"});clinic.get("users/synthetic").fields.disabled=field(true);assert.equal((await request("/mca-sync",payload("mca"))).status,403);
 });
 await t.test("MCA uses its own credential and retries safely",async()=>{
  reset();person("mca");note("consultations","note",{schoolId:"mca"});
  assert.equal((await request("/mca-sync",payload("mca"),{env:{...env,MCA_FIREBASE_SERVICE_ACCOUNT:env.SCHOOL_FIREBASE_SERVICE_ACCOUNT}})).status,503);
  reset();person("mca");note("consultations","note",{schoolId:"mca"});conflict=true;
  assert.equal((await request("/mca-sync",payload("mca"))).status,503);assert.equal(visits.size,0);
  assert.equal((await request("/mca-sync",payload("mca"))).status,200);assert.equal((await request("/mca-sync",payload("mca"))).body.duplicate,true);
 });
 await t.test("MCHS rejects forged school and mismatched new identities",async()=>{
  reset();person("mchs",{missionRef:"A 001"});note("consultations","note",{schoolId:""});
  const old={missionPatientId:"person",missionRef:"A 001",sourceRecordId:"note",section:"consultations"};
  assert.equal((await request("/sync",{...old,schoolId:"mca"})).status,422);
  clinic.get("missionPatients/person").fields.schoolId=field("mca");assert.equal((await request("/sync",old)).status,422);
  clinic.get("missionPatients/person").fields.schoolId=field("mchs");clinic.get("missionPatients/person").fields.lastName=field("Different");
  assert.equal((await request("/sync",old)).status,422);assert.equal(visits.size,0);
 });
 await t.test("MCHS rejects disabled staff and unsupported sections",async()=>{
  reset();person("mchs",{missionRef:"A 001"});note("consultations","note",{schoolId:""});
  const old={missionPatientId:"person",missionRef:"A 001",sourceRecordId:"note",section:"consultations"};
  clinic.get("users/synthetic").fields.disabled=field(true);
  assert.equal((await request("/sync",old)).status,403);assert.equal((await request("/students",{})).status,403);
  clinic.get("users/synthetic").fields.disabled=field(false);
  assert.equal((await request("/sync",{...old,section:"__proto__"})).status,400);
 });
 await t.test("administrator credential check does not read student records",async()=>{
  reset();assert.equal((await request("/mca-status",{schoolId:"mca"})).status,403);
  clinic.get("users/synthetic").fields.role=field("admin");
  assert.equal((await request("/mca-status",{schoolId:"mca"})).status,200);
  assert(calls.some(c=>c.url.endsWith("/projects/mara-christian-academy/databases/(default)")));
  assert(!calls.some(c=>c.url.includes("/projects/mara-christian-academy/databases/(default)/documents")));
  assert.equal(visits.size,0);
  reset();clinic.get("users/synthetic").fields.role=field("admin");
  assert.equal((await request("/mca-status",{schoolId:"mca"},{env:{...env,MCA_FIREBASE_SERVICE_ACCOUNT:env.SCHOOL_FIREBASE_SERVICE_ACCOUNT}})).status,503);
 });
});

test("bounded search keeps Grade 5 and schools separate",async()=>{
 reset();
 const byName=await request("/school-student-search",{query:"Synt"});
 assert.equal(byName.status,200);
 assert.deepEqual(byName.body.students.map(s=>s.schoolId).sort(),["mca","mchs"]);
 assert(byName.body.students.some(s=>s.schoolId==="mca" && s.departmentOrClass==="Grade 5"));
 assert(byName.body.students.some(s=>s.schoolId==="mchs" && s.departmentOrClass==="Form 1"));
 assert(calls.filter(c=>c.url.endsWith(":runQuery")).length<=32);
 assert(!JSON.stringify(byName.body).includes("dob"));
 const byAdmission=await request("/school-student-search",{query:"A 001"});
 assert.equal(byAdmission.status,200);
 assert.deepEqual(byAdmission.body.students.map(s=>s.schoolId).sort(),["mca","mchs"]);
 const otherGrade=await request("/school-student-search",{query:"Avery"});
 assert.equal(otherGrade.body.students.length,1);
 assert.equal(otherGrade.body.students[0].departmentOrClass,"Grade 6");
 for(let n=0;n<10;n++)schools.get(schoolIds.mca).push(doc({admNo:"X"+n,firstName:"John",lastName:"Other"+n,class:"Grade 5",active:true},
  "projects/"+schoolIds.mca+"/databases/(default)/documents/clinicStudents/john-"+n));
 schools.get(schoolIds.mca).push(doc({admNo:"K500",firstName:"John",lastName:"Kamau",class:"Grade 5",active:true},
  "projects/"+schoolIds.mca+"/databases/(default)/documents/clinicStudents/john-kamau"));
 const fullName=await request("/school-student-search",{query:"John Kamau"});
 assert.equal(fullName.status,200);
 assert.equal(fullName.body.students.length,1);
 assert.equal(fullName.body.students[0].studentId,"john-kamau");
 const verified=await request("/school-student-match",{schoolId:"mchs",missionRef:"A001"});
 assert.equal(verified.status,200);
 assert.equal(verified.body.student.schoolId,"mchs");
 assert.equal((await request("/school-student-match",{schoolId:"other",missionRef:"A001"})).status,422);
 assert.equal(visits.size,0);
});

test("search rejects unauthorized staff and reports unavailable schools",async()=>{
 reset();
 assert.equal((await request("/school-student-search",{query:"Synt"},{token:""})).status,401);
 assert.equal((await request("/school-student-search",{query:"Synt"})).status,200);
 clinic.get("users/synthetic").fields.role=field("nurse");
 assert.equal((await request("/school-student-search",{query:"Synt"})).status,403);
 clinic.get("users/synthetic").fields.role=field("doctor");
 assert.equal((await request("/school-student-search",{query:"S"})).status,400);
 const partial=await request("/school-student-search",{query:"Synt"},{env:{...env,MCA_DIRECTORY_ENABLED:"false"}});
 assert.equal(partial.status,200);
 assert.deepEqual(partial.body.unavailableSchools,["mca"]);
 assert(partial.body.students.every(s=>s.schoolId==="mchs"));
});
