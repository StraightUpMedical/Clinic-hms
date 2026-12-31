export const SCHOOLS = Object.freeze({
  mchs:Object.freeze({id:"mchs",projectId:"mara-christian-school",directory:"students",secret:"SCHOOL_FIREBASE_SERVICE_ACCOUNT"}),
  mca:Object.freeze({id:"mca",projectId:"mara-christian-academy",directory:"clinicStudents",secret:"MCA_FIREBASE_SERVICE_ACCOUNT"})
});
export function normalizeAdmission(value) {
  return typeof value==="string" && value.length<=100 ? value.normalize("NFKC").trim().toUpperCase().replace(/\s+/g,"") : "";
}
export function fail(status,message) { const e=new Error(message);e.status=status;throw e; }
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
export function createRouting(api) {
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
