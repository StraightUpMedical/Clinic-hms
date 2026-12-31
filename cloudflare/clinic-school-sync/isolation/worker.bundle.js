const routingModule = (() => {
const SCHOOLS = Object.freeze({
  mchs:Object.freeze({id:"mchs",projectId:"mara-christian-school",directory:"students",secret:"SCHOOL_FIREBASE_SERVICE_ACCOUNT"}),
  mca:Object.freeze({id:"mca",projectId:"mara-christian-academy",directory:"clinicStudents",secret:"MCA_FIREBASE_SERVICE_ACCOUNT"})
});
function normalizeAdmission(value) {
  return typeof value==="string" && value.length<=100 ? value.normalize("NFKC").trim().toUpperCase().replace(/\s+/g,"") : "";
}
function fail(status,message) { const e=new Error(message);e.status=status;throw e; }
function field(d,key) {
  const f=d?.fields?.[key];
  return f?.stringValue ?? f?.timestampValue ?? f?.booleanValue;
}
const str=(d,key)=>typeof field(d,key)==="string" ? field(d,key).trim() : "";
const id=d=>String(d?.name || "").split("/").pop();
const fv=value=>({stringValue:String(value)});
function identity(a,b) {
  const key=v=>v.normalize("NFKC").trim().toUpperCase().replace(/\s+/g," ");
  return !!str(a,"firstName") && !!str(a,"lastName") &&
    key(str(a,"firstName"))===key(str(b,"firstName")) && key(str(a,"lastName"))===key(str(b,"lastName")) &&
    (!str(a,"dob") || !str(b,"dob") || str(a,"dob")===str(b,"dob"));
}
function schoolFor(value,env,operation) {
  if (!Object.hasOwn(SCHOOLS,value)) fail(422,"Choose MCHS or MCA explicitly.");
  if (value==="mca" && (env.MCA_DIRECTORY_ENABLED!=="true" || (operation==="sync" && env.MCA_SYNC_ENABLED!=="true")))
    fail(503,"MCA connection is awaiting activation.");
  return SCHOOLS[value];
}
function createRouting(api) {
  async function searchStudents(request,env,origin) {
    const token=(request.headers.get("Authorization") || "").replace(/^Bearer /,"");
    if (!token) fail(401,"Please sign in again.");
    let claims;
    try { claims=await api.verifyClinicIdToken(token); } catch { fail(401,"Clinic staff sign-in could not be verified."); }
    const profile=await api.clinicDocument(token,"users/"+claims.sub),role=str(profile,"role");
    if (field(profile,"disabled")===true || field(profile,"active")===false || !["admin","reception","doctor"].includes(role))
      fail(403,"This staff role cannot search school registrations.");
    let body;
    try { body=await request.json(); } catch { fail(400,"Invalid student search."); }
    const query=typeof body?.query==="string" ? body.query.normalize("NFKC").trim().replace(/\s+/g," ") : "";
    if (query.length<2 || query.length>50 || /[\u0000-\u001f\u007f]/.test(query)) fail(400,"Enter at least two name or admission characters.");
    const words=query.split(" "),firstWord=words[0],lastWord=words[words.length-1];
    const searches=/\d/.test(query) ? [{fieldPath:"admNo",word:firstWord}] :
      [...new Set([firstWord,lastWord])].flatMap(word=>["firstName","lastName"].map(fieldPath=>({fieldPath,word})))
        .concat([{fieldPath:"admNo",word:firstWord}]);
    const results=[],unavailableSchools=[];
    for (const schoolId of ["mchs","mca"]) {
      try {
        const school=schoolFor(schoolId,env,"directory"),schoolToken=await api.schoolAccessToken(env,school);
        const found=new Map();
        for (const {fieldPath,word} of searches) {
          const lower=word.toLowerCase();
          const variants=[...new Set([word,lower,lower.charAt(0).toUpperCase()+lower.slice(1),word.toUpperCase()])];
          for (const prefix of variants) {
          const rows=await api.schoolRequest(schoolToken,school,":runQuery",{method:"POST",body:JSON.stringify({
            structuredQuery:{from:[{collectionId:school.directory}],
              select:{fields:["admNo","firstName","lastName","fullName","class","active","status"].map(fieldPath=>({fieldPath}))},
              where:{compositeFilter:{op:"AND",filters:[
                {fieldFilter:{field:{fieldPath},op:"GREATER_THAN_OR_EQUAL",value:{stringValue:prefix}}},
                {fieldFilter:{field:{fieldPath},op:"LESS_THAN",value:{stringValue:prefix+"\uf8ff"}}}
              ]}},limit:8}
          })});
          if (!Array.isArray(rows)) fail(503,"School search is unavailable.");
          for (const row of rows) {
            const student=row.document,studentId=id(student);
            if (!student || !/^[A-Za-z0-9_-]{1,150}$/.test(studentId) || found.has(studentId) ||
                !student.name?.startsWith("projects/"+school.projectId+"/databases/(default)/documents/"+school.directory+"/") ||
                !str(student,"admNo") || !str(student,"firstName") || !str(student,"lastName") ||
                field(student,"active")===false || /^(inactive|left|transferred|graduated)$/i.test(str(student,"status"))) continue;
            const names=(str(student,"firstName")+" "+str(student,"lastName")+" "+str(student,"fullName")).toLowerCase();
            if (!(normalizeAdmission(str(student,"admNo")).startsWith(normalizeAdmission(query)) ||
                query.toLowerCase().split(" ").every(part=>names.split(/\s+/).some(word=>word.startsWith(part))))) continue;
            found.set(studentId,{schoolId,studentId,missionRef:str(student,"admNo"),firstName:str(student,"firstName"),
              lastName:str(student,"lastName"),departmentOrClass:str(student,"class")});
          }
          }
        }
        results.push(...[...found.values()].sort((a,b)=>a.lastName.localeCompare(b.lastName)||a.firstName.localeCompare(b.firstName)).slice(0,12));
      } catch { unavailableSchools.push(schoolId); }
    }
    if (unavailableSchools.length===2) fail(503,"School student search is unavailable.");
    return new Response(JSON.stringify({ok:true,students:results,unavailableSchools}),{status:200,headers:{
      "Content-Type":"application/json","Cache-Control":"no-store","Access-Control-Allow-Origin":origin,"Vary":"Origin"}});
  }
  async function match(env,school,admission) {
    const key=normalizeAdmission(admission);
    if (!key) fail(400,"Enter a valid admission number.");
    const token=await api.schoolAccessToken(env,school);
    const rows=await api.schoolRequest(token,school,":runQuery",{method:"POST",body:JSON.stringify({
      structuredQuery:{from:[{collectionId:school.directory}],
        select:{fields:["admNo","firstName","lastName","class","dob","active","status"].map(fieldPath=>({fieldPath}))},limit:10001}
    })});
    if (!Array.isArray(rows)) fail(503,"The school directory could not be read.");
    const docs=rows.filter(r=>r.document).map(r=>r.document);
    if (docs.length>10000) fail(503,"The school directory needs an indexed lookup before activation.");
    const matches=docs.filter(d=>normalizeAdmission(str(d,"admNo"))===key);
    if (matches.length!==1) fail(422,matches.length ? "Admission number is ambiguous within this school. Ask school administration to review it." : "No student matches this school and admission number.");
    const student=matches[0];
    if (field(student,"active")===false || /^(inactive|left|transferred|graduated)$/i.test(str(student,"status"))) fail(422,"The school student is not active.");
    if (!str(student,"firstName") || !str(student,"lastName") || str(student,"firstName").length>100 || str(student,"lastName").length>100 || str(student,"dob").length>10 || str(student,"class").length>120) fail(422,"The school directory identity is incomplete.");
    const prefix="projects/"+school.projectId+"/databases/(default)/documents/"+school.directory+"/";
    if (!student.name?.startsWith(prefix) || !/^[A-Za-z0-9_-]{1,150}$/.test(id(student))) fail(422,"Invalid school student identity.");
    return {student,token};
  }
  async function resolveSync(body,person,note,clinicToken,env) {
    const link=null; // MCA affiliations are intrinsic to the isolated source collection.
    const storedSchool=str(person,"schoolId"), linkedSchool=str(link,"schoolId");
    if (storedSchool && linkedSchool && storedSchool!==linkedSchool) fail(409,"Conflicting school associations require administrator review.");
    const schoolId=storedSchool || linkedSchool;
    if (!schoolId) fail(409,"This legacy student needs administrator confirmation of their school before sending notes.");
    if ((body.schoolId && body.schoolId!==schoolId) || (!body.schoolId && schoolId!=="mchs")) fail(422,"Requested school does not match the saved clinic affiliation.");
    const school=schoolFor(schoolId,env,"sync");
    const storedId=str(person,"schoolStudentId"), linkedId=str(link,"schoolStudentId"), expectedId=storedId || linkedId;
    if (storedId && linkedId && storedId!==linkedId) fail(409,"Conflicting student identities require administrator review.");
    if (!expectedId) fail(409,"The school student identity needs administrator confirmation.");
    if (link && (normalizeAdmission(str(link,"missionRef"))!==normalizeAdmission(body.missionRef) || !identity(person,link)))
      fail(422,"The confirmed clinic identity has changed.");
    if (str(note,"schoolId") && str(note,"schoolId")!==schoolId) fail(422,"The saved note belongs to a different school.");
    const found=await match(env,school,body.missionRef);
    if (id(found.student)!==expectedId || !identity(person,found.student)) fail(422,"The clinic and school student identities do not match.");
    return {school,link,...found};
  }
  async function directoryOrConfirmation(request,env,origin,confirm) {
    const token=(request.headers.get("Authorization") || "").replace(/^Bearer /,"");
    if (!token) fail(401,"Please sign in again.");
    let claims;
    try { claims=await api.verifyClinicIdToken(token); } catch { fail(401,"Clinic staff sign-in could not be verified."); }
    const profile=await api.clinicDocument(token,"users/"+claims.sub),role=str(profile,"role");
    if (field(profile,"disabled")===true || field(profile,"active")===false) fail(403,"Staff access is disabled.");
    if (!(confirm ? ["admin"] : ["admin","reception","doctor"]).includes(role)) fail(403,"This staff role cannot match school registrations.");
    let body;
    try { body=await request.json(); } catch { fail(400,"Invalid school matching request."); }
    if (!body || typeof body!=="object") fail(400,"Invalid school matching request.");
    const school=schoolFor(body.schoolId,env,"directory"),{student}=await match(env,school,body.missionRef);
    const result={schoolId:school.id,studentId:id(student),missionRef:str(student,"admNo"),firstName:str(student,"firstName"),
      lastName:str(student,"lastName"),dob:str(student,"dob"),departmentOrClass:str(student,"class")};
    if (confirm) {
      if (!/^[A-Za-z0-9_-]{1,150}$/.test(body.missionPatientId || "") || body.confirmIdentity!==true || body.legacyReview!==true)
        fail(400,"An administrator must confirm the school and identity after reviewing existing MCHS associations.");
      const person=await api.clinicDocument(token,"missionPatients/"+body.missionPatientId);
      if (str(person,"personType")!=="student" || normalizeAdmission(str(person,"missionRef"))!==normalizeAdmission(body.missionRef) || !identity(person,student))
        fail(422,"The clinic and school student identities do not match.");
      if ((str(person,"schoolId") && str(person,"schoolId")!==school.id) || (str(person,"schoolStudentId") && str(person,"schoolStudentId")!==result.studentId))
        fail(409,"An existing school association cannot be reassigned.");
      const path="missionSchoolLinks/"+body.missionPatientId,prior=await api.clinicDocument(token,path);
      if (prior) {
        if (str(prior,"schoolId")!==school.id || str(prior,"schoolStudentId")!==result.studentId) fail(409,"An existing school association cannot be reassigned.");
      } else {
        const fields={schoolId:fv(school.id),schoolStudentId:fv(result.studentId),missionRef:fv(str(person,"missionRef")),
          firstName:fv(str(person,"firstName")),lastName:fv(str(person,"lastName")),dob:fv(str(person,"dob")),confirmedBy:fv(claims.sub)};
        const response=await fetch("https://firestore.googleapis.com/v1/projects/clinic-hms-5f0fc/databases/(default)/documents:commit",{
          method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},
          body:JSON.stringify({writes:[{update:{name:"projects/clinic-hms-5f0fc/databases/(default)/documents/"+path,fields},
            currentDocument:{exists:false},updateTransforms:[{fieldPath:"confirmedAt",setToServerValue:"REQUEST_TIME"}]}]})});
        if (!response.ok) fail(response.status===409 ? 409 : 503,"School confirmation was not saved. Reopen the student and check before retrying.");
      }
    }
    return new Response(JSON.stringify({ok:true,student:result}),{status:200,headers:{"Content-Type":"application/json","Cache-Control":"no-store","Access-Control-Allow-Origin":origin,"Vary":"Origin"}});
  }
  return {normalizeAdmission,fail,schoolFor,resolveSync,directoryOrConfirmation,searchStudents};
}

return {createRouting};
})();
const legacy = (() => {
const CLINIC_PROJECT_ID = "clinic-hms-5f0fc";
const SCHOOL_PROJECT_ID = "mara-christian-school";
const ALLOWED_ORIGIN = "https://straightupmedical.github.io";
const SCHOOL_COLLECTION = "clinic";
const WRITABLE_SECTIONS = {
  consultations: ["doctor"],
  triage: ["doctor", "nurse"],
  laboratory: ["doctor", "lab"],
  imaging: ["doctor", "radiology"],
  prescriptions: ["doctor", "pharmacy"]
};
const SECTION_LABELS = {
  consultations: "Consultation",
  triage: "Triage and vitals",
  laboratory: "Laboratory",
  imaging: "Imaging",
  prescriptions: "Prescription"
};
let cachedSchoolToken = null;

function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": origin || ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Vary": "Origin"
    }
  });
}
function decodeBase64Url(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}
function encodeBase64Url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function decodeJwtPart(part) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(part)));
}
function getField(document, key) {
  const field = document?.fields?.[key];
  if (!field) return undefined;
  if ("stringValue" in field) return field.stringValue;
  if ("booleanValue" in field) return field.booleanValue;
  if ("timestampValue" in field) return field.timestampValue;
  return undefined;
}
function pemBytes(pem) {
  const base64 = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  return decodeBase64Url(base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""));
}
async function verifyClinicIdToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Sign in again and retry.");
  const header = decodeJwtPart(parts[0]);
  const claims = decodeJwtPart(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("Invalid sign-in token.");
  if (claims.aud !== CLINIC_PROJECT_ID || claims.iss !== `https://securetoken.google.com/${CLINIC_PROJECT_ID}`) {
    throw new Error("This staff account is not from Clinic HMS.");
  }
  if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128 ||
      !Number.isFinite(claims.exp) || claims.exp <= now ||
      !Number.isFinite(claims.iat) || claims.iat > now + 60) {
    throw new Error("Sign in again and retry.");
  }
  const response = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com", {
    cf: { cacheTtl: 300 }
  });
  if (!response.ok) throw new Error("Staff sign-in could not be verified.");
  const keySet = await response.json();
  const jwk = keySet.keys?.find(key => key.kid === header.kid);
  if (!jwk) throw new Error("Staff sign-in could not be verified.");
  const key = await crypto.subtle.importKey("jwk", jwk, {
    name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"
  }, false, ["verify"]);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", key, decodeBase64Url(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
  if (!valid) throw new Error("Staff sign-in could not be verified.");
  return claims;
}
async function clinicDocument(token, path) {
  const url = `https://firestore.googleapis.com/v1/projects/${CLINIC_PROJECT_ID}/databases/(default)/documents/${path}`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Clinic record could not be verified.");
  return response.json();
}
function base64UrlString(value) {
  return encodeBase64Url(value);
}
function base64UrlBytes(bytes) {
  return encodeBase64Url(bytes);
}
async function signServiceJwt(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlString(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlString(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  }));
  const signingInput = `${header}.${claims}`;
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(serviceAccount.private_key), {
    name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"
  }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64UrlBytes(signature)}`;
}
async function schoolAccessToken(env) {
  if (cachedSchoolToken && cachedSchoolToken.expiresAt > Date.now() + 60000) return cachedSchoolToken.value;
  const serviceAccount = JSON.parse(env.SCHOOL_FIREBASE_SERVICE_ACCOUNT || "{}");
  if (serviceAccount.project_id !== SCHOOL_PROJECT_ID || !serviceAccount.client_email || !serviceAccount.private_key) {
    throw new Error("School sync is not configured.");
  }
  const assertion = await signServiceJwt(serviceAccount);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  if (!response.ok) throw new Error("School sync is not configured.");
  const token = await response.json();
  if (!token.access_token) throw new Error("School sync is not configured.");
  cachedSchoolToken = { value: token.access_token, expiresAt: Date.now() + (token.expires_in || 3600) * 1000 };
  return token.access_token;
}
async function schoolRequest(token, path, init = {}) {
  const endpoint = path.startsWith(":")
    ? `https://firestore.googleapis.com/v1/projects/${SCHOOL_PROJECT_ID}/databases/(default)/documents${path}`
    : `https://firestore.googleapis.com/v1/projects/${SCHOOL_PROJECT_ID}/databases/(default)/documents/${path}`;
  const response = await fetch(endpoint, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers || {}) }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(response.status === 403 ? "School Firestore access is not configured." : "School visit could not be saved.");
    throw error;
  }
  return body;
}
function stringValue(value) { return { stringValue: String(value ?? "") }; }
function timestampValue(value) { return { timestampValue: value }; }
function fieldString(document, key) { return typeof getField(document, key) === "string" ? getField(document, key).trim() : ""; }
function stringArrayValue(values) { return { arrayValue: { values: values.map(value => ({ stringValue: value })) } }; }
function stringArrayField(document, key) {
  return (document?.fields?.[key]?.arrayValue?.values || [])
    .map(value => value.stringValue)
    .filter(value => typeof value === "string" && value);
}
function mergeLabels(current, next) {
  return [...new Set([...(current || "").split(";").map(value => value.trim()).filter(Boolean), next])]
    .join("; ");
}
function nairobiDate(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
async function schoolDocument(token, path, transaction) {
  const url = `https://firestore.googleapis.com/v1/projects/${SCHOOL_PROJECT_ID}/databases/(default)/documents/${path}?transaction=${encodeURIComponent(transaction)}`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 404) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("School visit could not be read.");
  return body;
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
async function syncVisit(request, env, origin) {
  const authHeader = request.headers.get("Authorization") || "";
  const clinicToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!clinicToken) return json({ error: "Please sign in again." }, 401, origin);
  let claims;
  try { claims = await verifyClinicIdToken(clinicToken); }
  catch { return json({ error: "Clinic staff sign-in could not be verified." }, 401, origin); }

  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Invalid sync request." }, 400, origin); }
  const patientId = typeof body.missionPatientId === "string" ? body.missionPatientId : "";
  const sourceRecordId = typeof body.sourceRecordId === "string" ? body.sourceRecordId : "";
  const section = typeof body.section === "string" ? body.section : "";
  const missionRef = typeof body.missionRef === "string" ? body.missionRef.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(patientId) ||
      !/^[A-Za-z0-9_-]{1,150}$/.test(sourceRecordId) ||
      !Object.hasOwn(WRITABLE_SECTIONS,section) || !missionRef || missionRef.length > 100) {
    return json({ error: "A school admission number and a supported clinical note are required." }, 400, origin);
  }

  const profile = await clinicDocument(clinicToken, `users/${claims.sub}`);
  const role = fieldString(profile, "role");
  if (getField(profile,"disabled")===true || getField(profile,"active")===false || !WRITABLE_SECTIONS[section].includes(role)) return json({ error: "This staff role cannot send this clinical note." }, 403, origin);
  const person = await clinicDocument(clinicToken, `missionPatients/${patientId}`);
  if (fieldString(person, "personType") !== "student" || fieldString(person, "missionRef") !== missionRef) {
    return json({ error: "The mission student record or admission number could not be verified." }, 422, origin);
  }
  const noteDocument = await clinicDocument(clinicToken, `missionPatients/${patientId}/${section}/${sourceRecordId}`);
  const note = fieldString(noteDocument, "note");
  if (!note || note.length > 5000 || fieldString(noteDocument, "createdBy") !== claims.sub) {
    return json({ error: "The saved clinic note could not be verified." }, 422, origin);
  }

  const schoolToken = await schoolAccessToken(env);
  const query = await schoolRequest(schoolToken, ":runQuery", {
    method: "POST",
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "students" }],
        where: {
          fieldFilter: {
            field: { fieldPath: "admNo" },
            op: "EQUAL",
            value: { stringValue: missionRef }
          }
        },
        limit: 2
      }
    })
  });
  const matches = (Array.isArray(query) ? query : []).filter(row => row.document);
  if (matches.length !== 1) {
    return json({ error: matches.length ? "More than one school student uses this admission number." : "No school student matches this admission number." }, 422, origin);
  }
  const schoolStudent = matches[0].document;
  const savedSchool = fieldString(person, "schoolId");
  if (savedSchool && savedSchool !== "mchs") return json({ error: "The saved school does not match the MCHS route." }, 422, origin);
  // Newly school-labelled records must also match the MCHS directory identity.
  // Pre-existing unlabelled MCHS records retain their established behavior.
  if (savedSchool === "mchs") {
    const identity = value => String(value || "").normalize("NFKC").trim().toUpperCase().replace(/\s+/g, " ");
    const first = fieldString(person,"firstName"), last = fieldString(person,"lastName"), dob = fieldString(person,"dob");
    const schoolFirst = fieldString(schoolStudent,"firstName"), schoolLast = fieldString(schoolStudent,"lastName"), schoolDob = fieldString(schoolStudent,"dob");
    if (!first || !last || identity(first)!==identity(schoolFirst) || identity(last)!==identity(schoolLast) || (dob && schoolDob && dob!==schoolDob))
      return json({error:"Clinic and MCHS student identities do not match."},422,origin);
  }
  const studentId = schoolStudent.name.split("/").pop();
  const createdAt = getField(noteDocument, "createdAt");
  const createdDate = createdAt ? new Date(createdAt) : new Date();
  if (!Number.isFinite(createdDate.getTime())) createdDate.setTime(Date.now());
  const date = nairobiDate(createdDate);
  const staffName = fieldString(profile, "name") || fieldString(profile, "fullName") || "Clinic HMS staff";
  const sectionLabel = SECTION_LABELS[section];
  const schoolRecordId = `hms_${await sha256Hex(`${studentId}/${date}`)}`;
  const schoolDocName = `projects/${SCHOOL_PROJECT_ID}/databases/(default)/documents/${SCHOOL_COLLECTION}/${schoolRecordId}`;
  const transactionResult = await schoolRequest(schoolToken, ":beginTransaction", {
    method: "POST",
    body: JSON.stringify({ options: { readWrite: {} } })
  });
  const transaction = transactionResult.transaction;
  if (!transaction) throw new Error("School visit transaction could not be started.");
  try {
    const existing = await schoolDocument(schoolToken, `${SCHOOL_COLLECTION}/${schoolRecordId}`, transaction);
    const priorSourceIds = stringArrayField(existing, "sourceRecordIds");
    const legacySourceId = fieldString(existing, "sourceRecordId");
    if (priorSourceIds.includes(sourceRecordId) || legacySourceId === sourceRecordId) {
      await schoolRequest(schoolToken, ":rollback", {
        method: "POST", body: JSON.stringify({ transaction })
      }).catch(() => {});
      return json({ ok: true, schoolRecordId, studentId, duplicate: true }, 200, origin);
    }
    const sourceRecordIds = [...new Set([...priorSourceIds, legacySourceId, sourceRecordId].filter(Boolean))];
    const previousComplaint = fieldString(existing, "complaint");
    const complaintBlock = `${sectionLabel}: ${note}`;
    const fields = existing ? {
      doctor: stringValue(mergeLabels(fieldString(existing, "doctor"), staffName)),
      condition: stringValue(mergeLabels(fieldString(existing, "condition"), sectionLabel)),
      complaint: stringValue(previousComplaint ? `${previousComplaint}\n\n${complaintBlock}` : complaintBlock),
      sourceRecordId: stringValue(sourceRecordId),
      sourceRecordIds: stringArrayValue(sourceRecordIds)
    } : {
      studentId: stringValue(studentId),
      date: stringValue(date),
      doctor: stringValue(staffName),
      condition: stringValue(sectionLabel),
      complaint: stringValue(complaintBlock),
      diagnosis: stringValue(""),
      medication: stringValue(""),
      followUp: stringValue("No"),
      followUpDate: stringValue(""),
      referredTo: stringValue("None"),
      timeBack: stringValue(""),
      parentContacted: { booleanValue: false },
      recordedBy: stringValue("Clinic HMS"),
      source: stringValue("Clinic HMS Mission"),
      sourceRecordId: stringValue(sourceRecordId),
      sourceRecordIds: stringArrayValue(sourceRecordIds),
      createdAt: timestampValue(new Date().toISOString())
    };
    await schoolRequest(schoolToken, ":commit", {
      method: "POST",
      body: JSON.stringify({
        transaction,
        writes: [{
          update: { name: schoolDocName, fields },
          updateMask: { fieldPaths: Object.keys(fields) }
        }]
      })
    });
    return json({ ok: true, schoolRecordId, studentId }, 200, origin);
  } catch (error) {
    await schoolRequest(schoolToken, ":rollback", {
      method: "POST", body: JSON.stringify({ transaction })
    }).catch(() => {});
    throw error;
  }
}
async function schoolStudents(request, env, origin) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  let claims;
  try { claims = await verifyClinicIdToken(token); }
  catch { return json({ error: "Please sign in again." }, 401, origin); }
  const profile = await clinicDocument(token, "users/" + claims.sub);
  const role = fieldString(profile, "role");
  if (getField(profile,"disabled")===true || getField(profile,"active")===false || !["admin", "doctor", "nurse", "lab", "radiology", "pharmacy"].includes(role)) {
    return json({ error: "This role cannot access the school student directory." }, 403, origin);
  }
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid request." }, 400, origin); }
  const pageToken = typeof body.pageToken === "string" ? body.pageToken : "";
  if (pageToken.length > 4096) return json({ error: "Invalid page." }, 400, origin);
  const params = new URLSearchParams({ pageSize: "200" });
  for (const field of ["firstName", "lastName", "middleName", "fullName", "admNo", "class"]) params.append("mask.fieldPaths", field);
  if (pageToken) params.set("pageToken", pageToken);
  const schoolToken = await schoolAccessToken(env);
  const page = await schoolRequest(schoolToken, "students?" + params.toString());
  const students = (page.documents || []).map(doc => ({
    firstName: fieldString(doc, "firstName"), lastName: fieldString(doc, "lastName"),
    middleName: fieldString(doc, "middleName"), fullName: fieldString(doc, "fullName"),
    admNo: fieldString(doc, "admNo"), class: fieldString(doc, "class")
  })).filter(student => student.admNo && (student.firstName || student.lastName || student.fullName));
  return json({ ok: true, students, nextPageToken: page.nextPageToken || "" }, 200, origin);
}

return {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (origin !== ALLOWED_ORIGIN) return new Response("Forbidden", { status: 403 });
    if (request.method === "OPTIONS") return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "600",
        "Vary": "Origin"
      }
    });
    if (request.method === "POST" && new URL(request.url).pathname === "/students") {
      try { return await schoolStudents(request, env, origin); }
      catch { return json({ error: "School directory is temporarily unavailable." }, 503, origin); }
    }
    if (request.method !== "POST" || new URL(request.url).pathname !== "/sync") {
      return json({ error: "Not found." }, 404, origin);
    }
    try {
      return await syncVisit(request, env, origin);
    } catch {
      return json({ error: "School visit sync is temporarily unavailable." }, 503, origin);
    }
  }
};
})();
const mca = (() => {
const {createRouting} = routingModule;

const CLINIC_PROJECT_ID = "clinic-hms-5f0fc";
const routing = createRouting({clinicDocument,verifyClinicIdToken,schoolAccessToken,schoolRequest});
const ALLOWED_ORIGIN = "https://straightupmedical.github.io";
const SCHOOL_COLLECTION = "clinic";
const WRITABLE_SECTIONS = {
  consultations: ["doctor"],
  triage: ["doctor", "nurse"],
  laboratory: ["doctor", "lab"],
  imaging: ["doctor", "radiology"],
  prescriptions: ["doctor", "pharmacy"]
};
const SECTION_LABELS = {
  consultations: "Consultation",
  triage: "Triage and vitals",
  laboratory: "Laboratory",
  imaging: "Imaging",
  prescriptions: "Prescription"
};
const cachedSchoolTokens = new Map();

function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": origin || ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Vary": "Origin"
    }
  });
}
function decodeBase64Url(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}
function encodeBase64Url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function decodeJwtPart(part) {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(part)));
}
function getField(document, key) {
  const field = document?.fields?.[key];
  if (!field) return undefined;
  if ("stringValue" in field) return field.stringValue;
  if ("booleanValue" in field) return field.booleanValue;
  if ("timestampValue" in field) return field.timestampValue;
  return undefined;
}
function pemBytes(pem) {
  const base64 = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  return decodeBase64Url(base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""));
}
async function verifyClinicIdToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Sign in again and retry.");
  const header = decodeJwtPart(parts[0]);
  const claims = decodeJwtPart(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("Invalid sign-in token.");
  if (claims.aud !== CLINIC_PROJECT_ID || claims.iss !== `https://securetoken.google.com/${CLINIC_PROJECT_ID}`) {
    throw new Error("This staff account is not from Clinic HMS.");
  }
  if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128 ||
      !Number.isFinite(claims.exp) || claims.exp <= now ||
      !Number.isFinite(claims.iat) || claims.iat > now + 60) {
    throw new Error("Sign in again and retry.");
  }
  const response = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com", {
    cf: { cacheTtl: 300 }
  });
  if (!response.ok) throw new Error("Staff sign-in could not be verified.");
  const keySet = await response.json();
  const jwk = keySet.keys?.find(key => key.kid === header.kid);
  if (!jwk) throw new Error("Staff sign-in could not be verified.");
  const key = await crypto.subtle.importKey("jwk", jwk, {
    name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"
  }, false, ["verify"]);
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", key, decodeBase64Url(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
  if (!valid) throw new Error("Staff sign-in could not be verified.");
  return claims;
}
async function clinicDocument(token, path) {
  const url = `https://firestore.googleapis.com/v1/projects/${CLINIC_PROJECT_ID}/databases/(default)/documents/${path}`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Clinic record could not be verified.");
  return response.json();
}
function base64UrlString(value) {
  return encodeBase64Url(value);
}
function base64UrlBytes(bytes) {
  return encodeBase64Url(bytes);
}
async function signServiceJwt(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlString(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlString(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  }));
  const signingInput = `${header}.${claims}`;
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(serviceAccount.private_key), {
    name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"
  }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64UrlBytes(signature)}`;
}
async function schoolAccessToken(env, school) {
  const serviceAccount = JSON.parse(env[school.secret] || "{}");
  if (serviceAccount.project_id !== school.projectId || !String(serviceAccount.client_email || "").endsWith("@"+school.projectId+".iam.gserviceaccount.com") || !serviceAccount.private_key) {
    throw new Error("School sync is not configured.");
  }
  const cacheKey = school.id+"/"+serviceAccount.client_email+"/"+(serviceAccount.private_key_id || "");
  const cached = cachedSchoolTokens.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()+60000) return cached.value;
  const assertion = await signServiceJwt(serviceAccount);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  if (!response.ok) throw new Error("School sync is not configured.");
  const token = await response.json();
  if (!token.access_token) throw new Error("School sync is not configured.");
  cachedSchoolTokens.set(cacheKey,{value:token.access_token,expiresAt:Date.now()+Math.min(Number(token.expires_in)||3600,3600)*1000});
  return token.access_token;
}
async function schoolRequest(token, school, path, init = {}) {
  const endpoint = path.startsWith(":")
    ? `https://firestore.googleapis.com/v1/projects/${school.projectId}/databases/(default)/documents${path}`
    : `https://firestore.googleapis.com/v1/projects/${school.projectId}/databases/(default)/documents/${path}`;
  const response = await fetch(endpoint, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers || {}) }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(response.status === 403 ? "School Firestore access is not configured." : "School visit could not be saved.");
    throw error;
  }
  return body;
}
function stringValue(value) { return { stringValue: String(value ?? "") }; }
function timestampValue(value) { return { timestampValue: value }; }
function fieldString(document, key) { return typeof getField(document, key) === "string" ? getField(document, key).trim() : ""; }
function stringArrayValue(values) { return { arrayValue: { values: values.map(value => ({ stringValue: value })) } }; }
function stringArrayField(document, key) {
  return (document?.fields?.[key]?.arrayValue?.values || [])
    .map(value => value.stringValue)
    .filter(value => typeof value === "string" && value);
}
function mergeLabels(current, next) {
  return [...new Set([...(current || "").split(";").map(value => value.trim()).filter(Boolean), next])]
    .join("; ");
}
function nairobiDate(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
async function schoolDocument(token, school, path, transaction) {
  const url = `https://firestore.googleapis.com/v1/projects/${school.projectId}/databases/(default)/documents/${path}?transaction=${encodeURIComponent(transaction)}`;
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 404) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("School visit could not be read.");
  return body;
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
async function syncVisit(request, env, origin) {
  const authHeader = request.headers.get("Authorization") || "";
  const clinicToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!clinicToken) return json({ error: "Please sign in again." }, 401, origin);
  let claims;
  try { claims = await verifyClinicIdToken(clinicToken); }
  catch { return json({ error: "Clinic staff sign-in could not be verified." }, 401, origin); }

  let body;
  try { body = await request.json(); }
  catch { return json({ error: "Invalid sync request." }, 400, origin); }
  const patientId = typeof body.missionPatientId === "string" ? body.missionPatientId : "";
  const sourceRecordId = typeof body.sourceRecordId === "string" ? body.sourceRecordId : "";
  const section = typeof body.section === "string" ? body.section : "";
  const missionRef = typeof body.missionRef === "string" ? body.missionRef.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(patientId) ||
      !/^[A-Za-z0-9_-]{1,150}$/.test(sourceRecordId) ||
      !Object.hasOwn(WRITABLE_SECTIONS,section) || !missionRef || missionRef.length > 100) {
    return json({ error: "A school admission number and a supported clinical note are required." }, 400, origin);
  }

  const profile = await clinicDocument(clinicToken, `users/${claims.sub}`);
  const role = fieldString(profile, "role");
  if (getField(profile,"disabled")===true || getField(profile,"active")===false || !WRITABLE_SECTIONS[section].includes(role)) return json({ error: "This staff role cannot send this clinical note." }, 403, origin);
  const person = await clinicDocument(clinicToken, `mcaMissionPatients/${patientId}`);
  if (fieldString(person, "personType") !== "student" || routing.normalizeAdmission(fieldString(person, "missionRef")) !== routing.normalizeAdmission(missionRef)) {
    return json({ error: "The mission student record or admission number could not be verified." }, 422, origin);
  }
  const noteDocument = await clinicDocument(clinicToken, `mcaMissionPatients/${patientId}/${section}/${sourceRecordId}`);
  const note = fieldString(noteDocument, "note");
  if (!note || note.length > 5000 || fieldString(noteDocument, "createdBy") !== claims.sub) {
    return json({ error: "The saved clinic note could not be verified." }, 422, origin);
  }

  const {school,student:schoolStudent,token:schoolToken,link} = await routing.resolveSync(body,person,noteDocument,clinicToken,env);
  const studentId = schoolStudent.name.split("/").pop();
  const createdAt = getField(noteDocument, "createdAt");
  const createdDate = new Date(createdAt || "invalid");
  if (!Number.isFinite(createdDate.getTime())) routing.fail(422,"The saved note date could not be verified.");
  const date = nairobiDate(createdDate);
  const staffName = fieldString(profile, "name") || fieldString(profile, "fullName") || "Clinic HMS staff";
  const sectionLabel = SECTION_LABELS[section];
  const schoolRecordId = `hms_${await sha256Hex(`${studentId}/${date}`)}`;
  const schoolDocName = `projects/${school.projectId}/databases/(default)/documents/${SCHOOL_COLLECTION}/${schoolRecordId}`;
  const transactionResult = await schoolRequest(schoolToken, school, ":beginTransaction", {
    method: "POST",
    body: JSON.stringify({ options: { readWrite: {} } })
  });
  const transaction = transactionResult.transaction;
  if (!transaction) throw new Error("School visit transaction could not be started.");
  try {
    const existing = await schoolDocument(schoolToken, school, `${SCHOOL_COLLECTION}/${schoolRecordId}`, transaction);
    if (existing && (fieldString(existing,"studentId")!==studentId || fieldString(existing,"date")!==date || (fieldString(existing,"schoolId") && fieldString(existing,"schoolId")!==school.id))) routing.fail(409,"The existing school visit identity does not match.");
    const priorSourceIds = stringArrayField(existing, "sourceRecordIds");
    const legacySourceId = fieldString(existing, "sourceRecordId");
    const sourceKey = school.id+"/"+patientId+"/"+section+"/"+sourceRecordId;
    const priorSourceKeys = stringArrayField(existing,"sourceKeys");
    const legacySourceIds = existing?.fields?.sourceKeys ? stringArrayField(existing,"legacySourceRecordIds") : [...new Set([...priorSourceIds,legacySourceId].filter(Boolean))];
    if (priorSourceKeys.includes(sourceKey) || legacySourceIds.includes(sourceRecordId)) {
      await schoolRequest(schoolToken, school, ":rollback", {
        method: "POST", body: JSON.stringify({ transaction })
      }).catch(() => {});
      return json({ ok: true, schoolRecordId, studentId, duplicate: true }, 200, origin);
    }
    const confirmedAt = getField(link,"confirmedAt");
    if (!fieldString(noteDocument,"schoolId") && (!confirmedAt || !Number.isFinite(new Date(confirmedAt).getTime()) || createdDate.getTime()<new Date(confirmedAt).getTime())) routing.fail(409,"Historical notes need a separate review. No automatic backfill is allowed.");
    const sourceRecordIds = [...new Set([...priorSourceIds, legacySourceId, sourceRecordId].filter(Boolean))];
    const previousComplaint = fieldString(existing, "complaint");
    const complaintBlock = `${sectionLabel}: ${note}`;
    const fields = existing ? {
      doctor: stringValue(mergeLabels(fieldString(existing, "doctor"), staffName)),
      condition: stringValue(mergeLabels(fieldString(existing, "condition"), sectionLabel)),
      complaint: stringValue(previousComplaint ? `${previousComplaint}\n\n${complaintBlock}` : complaintBlock),
      sourceRecordId: stringValue(sourceRecordId),
      sourceRecordIds: stringArrayValue(sourceRecordIds),
      sourceKeys: stringArrayValue([...new Set([...priorSourceKeys,sourceKey])]),
      legacySourceRecordIds: stringArrayValue(legacySourceIds),
      schoolId: stringValue(school.id)
    } : {
      studentId: stringValue(studentId),
      date: stringValue(date),
      doctor: stringValue(staffName),
      condition: stringValue(sectionLabel),
      complaint: stringValue(complaintBlock),
      diagnosis: stringValue(""),
      medication: stringValue(""),
      followUp: stringValue("No"),
      followUpDate: stringValue(""),
      referredTo: stringValue("None"),
      timeBack: stringValue(""),
      parentContacted: { booleanValue: false },
      recordedBy: stringValue("Clinic HMS"),
      source: stringValue("Clinic HMS Mission"),
      sourceRecordId: stringValue(sourceRecordId),
      sourceRecordIds: stringArrayValue(sourceRecordIds),
      sourceKeys: stringArrayValue([...new Set([...priorSourceKeys,sourceKey])]),
      legacySourceRecordIds: stringArrayValue(legacySourceIds),
      schoolId: stringValue(school.id),
      createdAt: timestampValue(new Date().toISOString())
    };
    await schoolRequest(schoolToken, school, ":commit", {
      method: "POST",
      body: JSON.stringify({
        transaction,
        writes: [{
          update: { name: schoolDocName, fields },
          updateMask: { fieldPaths: Object.keys(fields) }
        }]
      })
    });
    return json({ ok: true, schoolRecordId, studentId }, 200, origin);
  } catch (error) {
    await schoolRequest(schoolToken, school, ":rollback", {
      method: "POST", body: JSON.stringify({ transaction })
    }).catch(() => {});
    throw error;
  }
}
async function schoolStudents(request, env, origin) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  let claims;
  try { claims = await verifyClinicIdToken(token); }
  catch { return json({ error: "Please sign in again." }, 401, origin); }
  const profile = await clinicDocument(token, "users/" + claims.sub);
  const role = fieldString(profile, "role");
  if (getField(profile,"disabled")===true || getField(profile,"active")===false || !["admin", "doctor", "nurse", "lab", "radiology", "pharmacy"].includes(role)) {
    return json({ error: "This role cannot access the school student directory." }, 403, origin);
  }
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid request." }, 400, origin); }
  const pageToken = typeof body.pageToken === "string" ? body.pageToken : "";
  if (pageToken.length > 4096) return json({ error: "Invalid page." }, 400, origin);
  const params = new URLSearchParams({ pageSize: "200" });
  for (const field of ["firstName", "lastName", "middleName", "fullName", "admNo", "class"]) params.append("mask.fieldPaths", field);
  if (pageToken) params.set("pageToken", pageToken);
  const school = routing.schoolFor(body.schoolId || "mchs",env,"directory");
  const schoolToken = await schoolAccessToken(env,school);
  const page = await schoolRequest(schoolToken, school, school.directory+"?" + params.toString());
  const students = (page.documents || []).map(doc => ({
    firstName: fieldString(doc, "firstName"), lastName: fieldString(doc, "lastName"),
    middleName: fieldString(doc, "middleName"), fullName: fieldString(doc, "fullName"),
    admNo: fieldString(doc, "admNo"), class: fieldString(doc, "class")
  })).filter(student => student.admNo && (student.firstName || student.lastName || student.fullName));
  return json({ ok: true, schoolId:school.id, students, nextPageToken: page.nextPageToken || "" }, 200, origin);
}

async function mcaCredentialCheck(request, env, origin) {
  const header=request.headers.get("Authorization")||"";
  const token=header.startsWith("Bearer ")?header.slice(7):"";
  let claims;
  try {claims=await verifyClinicIdToken(token);} catch {return json({error:"Please sign in again."},401,origin);}
  const profile=await clinicDocument(token,"users/"+claims.sub);
  if (getField(profile,"disabled")===true || getField(profile,"active")===false || fieldString(profile,"role")!=="admin")
    return json({error:"Administrator access is required."},403,origin);
  const fail=(stage,status=0)=>json({error:"MCA diagnostic: "+stage+" ("+status+")",stage,upstreamStatus:status},503,origin);
  let account;
  try {account=JSON.parse(env.MCA_FIREBASE_SERVICE_ACCOUNT || "{}");} catch {return fail("credential_format");}
  if (account.project_id!=="mara-christian-academy" || !String(account.client_email||"").endsWith("@mara-christian-academy.iam.gserviceaccount.com") || !account.private_key) return fail("credential_identity");
  let assertion;
  try {assertion=await signServiceJwt(account);} catch {return fail("credential_signing");}
  let authResponse;
  try {authResponse=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion})});} catch {return fail("token_network");}
  if(!authResponse.ok) return fail("token_response",authResponse.status);
  let authBody;
  try {authBody=await authResponse.json();} catch {return fail("token_format");}
  if(!authBody.access_token) return fail("token_format");
  let response;
  try {response=await fetch("https://firestore.googleapis.com/v1/projects/mara-christian-academy/databases/(default)",{headers:{Authorization:"Bearer "+authBody.access_token}});} catch {return fail("database_network");}
  if(!response.ok) return fail("database_response",response.status);
  return json({ok:true},200,origin);
}
return {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (origin !== ALLOWED_ORIGIN) return new Response("Forbidden", { status: 403 });
    if (request.method === "OPTIONS") return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "600",
        "Vary": "Origin"
      }
    });
    const path = new URL(request.url).pathname;
    if (request.method !== "POST" || !["/sync","/students","/student-match","/student-search","/confirm-school","/credential-check"].includes(path)) {
      return json({ error: "Not found." }, 404, origin);
    }
    try {
      if (path==="/credential-check") return await mcaCredentialCheck(request,env,origin);
      if (path==="/student-search") return await routing.searchStudents(request,env,origin);
      if (path==="/students") return await schoolStudents(request,env,origin);
      if (path!=="/sync") return await routing.directoryOrConfirmation(request,env,origin,path==="/confirm-school");
      return await syncVisit(request, env, origin);
    } catch (error) {
      return json({error:error.status ? error.message : "School visit sync is temporarily unavailable."},error.status || 503,origin);
    }
  }
};

})();



// Existing MCHS endpoints are untouched. New MCA endpoints are bound to a
// different clinic collection and reject a missing or conflicting school ID.
export default {
  async fetch(request, env) {
    const path=new URL(request.url).pathname;
    if(path==="/sync" && request.method==="POST") {
      let body;
      try {body=await request.clone().json();} catch {return legacy.fetch(request,env);}
      if(body && body.schoolId && body.schoolId!=="mchs") {
        const origin=request.headers.get("Origin")||"";
        return new Response(JSON.stringify({error:"Requested school does not match the MCHS route."}),{status:422,headers:{"Content-Type":"application/json","Access-Control-Allow-Origin":origin==="https://straightupmedical.github.io"?origin:"null"}});
      }
    }
    if(path!=="/mca-sync" && path!=="/mca-student-match" && path!=="/mca-status" &&
       path!=="/school-student-search" && path!=="/school-student-match") return legacy.fetch(request,env);
    const origin=request.headers.get("Origin")||"";
    if(origin!=="https://straightupmedical.github.io") return new Response("Forbidden",{status:403});
    if(request.method==="OPTIONS") return legacy.fetch(request,env);
    if(request.method!=="POST") return new Response("Not found",{status:404});
    let body;
    try {body=await request.json();} catch {return new Response(JSON.stringify({error:"Invalid request."}),{status:400,headers:{"Content-Type":"application/json","Access-Control-Allow-Origin":origin}});}
    if(!body || (path!=="/school-student-search" && path!=="/school-student-match" && body.schoolId!=="mca"))
      return new Response(JSON.stringify({error:"Choose MCA explicitly."}),{status:422,headers:{"Content-Type":"application/json","Access-Control-Allow-Origin":origin}});
    const url=new URL(request.url);
    url.pathname=path==="/mca-sync"?"/sync":path==="/mca-status"?"/credential-check":
      path==="/school-student-search"?"/student-search":"/student-match";
    return mca.fetch(new Request(url.toString(),{method:"POST",headers:request.headers,body:JSON.stringify(body)}),env);
  }
};
