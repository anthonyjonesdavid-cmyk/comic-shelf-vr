// Short typeable redirect to Comic Shelf VR. Separate Worker only.
import { execFileSync } from 'node:child_process';
const WORKER='shelf';
const worker=`export default { fetch(){ return Response.redirect('https://webxr-room-3c87fdb2.djapps.workers.dev/comic-shelf/',302); }};`;
const code=`async () => {
  const metadata={main_module:"worker.js",compatibility_date:"2026-12-10"};
  const form=new FormData();
  form.append("metadata",new Blob([JSON.stringify(metadata)],{type:"application/json"}));
  form.append("worker.js",new Blob([${JSON.stringify(worker)}],{type:"application/javascript+module"}),"worker.js");
  const put=await cloudflare.request({method:"PUT",path:\`/accounts/\${accountId}/workers/scripts/${WORKER}\`,body:form});
  const sub=await cloudflare.request({method:"POST",path:\`/accounts/\${accountId}/workers/scripts/${WORKER}/subdomain\`,body:{enabled:true,previews_enabled:false}});
  return {worker:${JSON.stringify(WORKER)},put_success:put.success,subdomain:sub.result};
}`;
console.log(execFileSync('/opt/hatch/bin/cloudflare',['execute','--arguments-json',JSON.stringify({code})],{encoding:'utf8'}));
