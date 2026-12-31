import legacy from "./legacy-mchs.js";
import mca from "./mca-worker.js";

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
