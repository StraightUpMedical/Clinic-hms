const fs=require("fs"),path=require("path");
const dir=path.join(__dirname,"../cloudflare/clinic-school-sync/isolation");
const read=name=>fs.readFileSync(path.join(dir,name),"utf8");
function replaceOnce(source,needle,replacement,name){
 const first=source.indexOf(needle);
 if(first<0||source.indexOf(needle,first+needle.length)>=0)throw Error("Unexpected module structure: "+name);
 return source.slice(0,first)+replacement+source.slice(first+needle.length);
}
let routing=read("school-routing.js").replace(/^export /gm,"");
let legacy=replaceOnce(read("legacy-mchs.js"),"export default {","return {","legacy default");
let mca=replaceOnce(read("mca-worker.js"),'import { createRouting } from "./school-routing.js";',"","MCA import");
mca=replaceOnce(mca,"export default {","return {","MCA default");
let entry=replaceOnce(read("worker.js"),'import legacy from "./legacy-mchs.js";',"","legacy import");
entry=replaceOnce(entry,'import mca from "./mca-worker.js";',"","MCA import");
const output="const routingModule = (() => {\n"+routing+"\nreturn {createRouting};\n})();\n"+
 "const legacy = (() => {\n"+legacy+"\n})();\n"+
 "const mca = (() => {\nconst {createRouting} = routingModule;\n"+mca+"\n})();\n"+entry;
fs.writeFileSync(path.join(dir,"worker.bundle.js"),output);
console.log("Built isolated MCA Worker bundle.");
