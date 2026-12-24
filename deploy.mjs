// Deploy ONLY the separate WebXR test Worker. Never point this at bpw-prod.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

export const WORKER = 'webxr-room-3c87fdb2';
const here = dirname(fileURLToPath(import.meta.url));
const types = {
  '/': 'text/html; charset=utf-8',
  '/index.html': 'text/html; charset=utf-8',
  '/app.js': 'text/javascript; charset=utf-8',
  '/manifest.webmanifest': 'application/manifest+json; charset=utf-8',
  '/icon.svg': 'image/svg+xml'
};
const read = n => readFileSync(join(here, 'public', n), 'utf8');
const files = {
  '/': read('index.html'),
  '/app.js': read('app.js'), '/manifest.webmanifest': read('manifest.webmanifest'),
  '/icon.svg': read('icon.svg')
};
// Comic Shelf VR prototype lives at /comic-shelf/ on this same obscured
// Worker; the test room at / is untouched. Cover thumbnails are binary.
files['/comic-shelf/']=read('comic-shelf/index.html');
files['/comic-shelf/app.js']=read('comic-shelf/app.js');
try{ files['/comic-shelf/issues.js']=read('comic-shelf/issues.js'); }catch(e){}
types['/comic-shelf/']=types['/comic-shelf']=types['/comic-shelf/index.html']='text/html; charset=utf-8';
types['/comic-shelf/app.js']='text/javascript; charset=utf-8';
types['/comic-shelf/issues.js']='text/javascript; charset=utf-8';
files['/comic-shelf/drive.js']=read('comic-shelf/drive.js');
types['/comic-shelf/drive.js']='text/javascript; charset=utf-8';
// iPad Comic Shelf app icon (SVG only — the deploy map is UTF-8 text, so the
// PNG icon set stays local-only) + this app's own manifest.
files['/comic-shelf/icon.svg']=read('comic-shelf/icon.svg');
types['/comic-shelf/icon.svg']='image/svg+xml';
files['/comic-shelf/manifest.webmanifest']=read('comic-shelf/manifest.webmanifest');
types['/comic-shelf/manifest.webmanifest']='application/manifest+json; charset=utf-8';
// Covers/pages live in the separate R2 bucket comic-shelf-vr (KV hit limits at 151 issues).
const CODE_HASH='8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92'; // SHA-256 of David's reading code; code itself is never in source/client
const UPLOAD_HASH=process.env.SHELF_UPLOAD_HASH||''; // temporary bulk-upload gate, empty in normal deploys
const COVERS_KV='008b9f2fd53343b3881fde92570eb44b';
// Aliases share one copy, and the file map ships gzipped+base64: the plain
// JSON outgrew the OS command-line limit for the Cloudflare connector
// (E2BIG, Dec 12). The Worker inflates once per isolate.
const ALIASES={'/index.html':'/','/comic-shelf':'/comic-shelf/','/comic-shelf/index.html':'/comic-shelf/'};
const FILES_GZ=gzipSync(JSON.stringify(files),{level:9}).toString('base64');
const worker = `
const FILES_GZ=${JSON.stringify(FILES_GZ)};
const ALIASES=${JSON.stringify(ALIASES)};
let FILES=null;
async function loadFiles(){ if(FILES) return FILES;
  const bin=Uint8Array.from(atob(FILES_GZ),c=>c.charCodeAt(0));
  const txt=await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  FILES=JSON.parse(txt); return FILES; }
const TYPES=${JSON.stringify(types)};
const CODE_HASH=${JSON.stringify(CODE_HASH)};
const UPLOAD_HASH=${JSON.stringify(UPLOAD_HASH)};
async function sha(v){ const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v||''));
  return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join(''); }
export default { async fetch(request, env){
  const url=new URL(request.url);
  const headers={'cache-control':'no-store, max-age=0','x-content-type-options':'nosniff','referrer-policy':'no-referrer'};
  if(UPLOAD_HASH && url.pathname==='/__shelf-upload' && request.method==='PUT'){
    if(await sha(request.headers.get('x-upload-token'))!==UPLOAD_HASH) return new Response('No',{status:403});
    const key=url.searchParams.get('key')||'';
    if(!/^(pages\\/(1[7-9][0-9]|2[0-9][0-9]|3[0-2][0-9])-[0-9]{3}\\.jpg|xmen-(1[7-9][0-9]|2[0-9][0-9]|3[0-2][0-9])(-back)?\\.jpg)$/.test(key)) return new Response('Bad key',{status:400});
    await env.SHELF.put(key,await request.arrayBuffer(),{httpMetadata:{contentType:'image/jpeg'}});
    return new Response('ok');
  }
  if(url.pathname==='/comic-shelf/api/check'){
    return await sha(request.headers.get('x-shelf-code'))===CODE_HASH
      ? new Response('ok',{headers}) : new Response('No',{status:401,headers});
  }
  const pm=url.pathname.match(/^\\/comic-shelf\\/pages\\/(1[7-9][0-9]|2[0-9][0-9]|3[0-2][0-9])\\/([0-9]{1,3})\\.jpg$/);
  if(pm){
    if(await sha(request.headers.get('x-shelf-code'))!==CODE_HASH) return new Response('Reading code required',{status:401,headers});
    const n=+pm[1], page=+pm[2];
    if(n<177||n>327||page<1||page>200) return new Response('Not found',{status:404,headers});
    const obj=await env.SHELF.get('pages/'+n+'-'+String(page).padStart(3,'0')+'.jpg');
    if(!obj) return new Response('Not found',{status:404,headers});
    return new Response(obj.body,{headers:{...headers,'content-type':'image/jpeg','cache-control':'private, max-age=3600'}});
  }
  if(url.pathname.startsWith('/comic-shelf/covers/')){
    const name=url.pathname.slice('/comic-shelf/covers/'.length);
    if(!/^[a-z0-9-]+\\.jpg$/.test(name)) return new Response('Not found',{status:404});
    const obj=await env.SHELF.get(name);
    if(!obj) return new Response('Not found',{status:404,headers:{'cache-control':'no-store'}});
    return new Response(obj.body,{headers:{...headers,'content-type':'image/jpeg','cache-control':'public, max-age=86400'}});
  }
  const files=await loadFiles();
  const path=ALIASES[url.pathname]||url.pathname;
  if(!(path in files)) return new Response('Not found',{status:404,headers:{'cache-control':'no-store'}});
  return new Response(files[path],{headers:{...headers,'content-type':TYPES[url.pathname]||TYPES[path]}});
}};`;
const code = `async () => {
  const metadata={main_module:"worker.js",compatibility_date:"2026-12-10",bindings:[{type:"r2_bucket",name:"SHELF",bucket_name:"comic-shelf-vr"}]};
  const form=new FormData();
  form.append("metadata",new Blob([JSON.stringify(metadata)],{type:"application/json"}));
  form.append("worker.js",new Blob([${JSON.stringify(worker)}],{type:"application/javascript+module"}),"worker.js");
  const put=await cloudflare.request({method:"PUT",path:\`/accounts/\${accountId}/workers/scripts/${WORKER}\`,body:form});
  const sub=await cloudflare.request({method:"POST",path:\`/accounts/\${accountId}/workers/scripts/${WORKER}/subdomain\`,body:{enabled:true,previews_enabled:false}});
  return {worker:${JSON.stringify(WORKER)},put_success:put.success,put_id:put.result?.id,modified_on:put.result?.modified_on,subdomain:sub.result};
}`;
writeFileSync('/tmp/webxr-cloudflare-args.json', JSON.stringify({ code }));
const out = execFileSync('/opt/hatch/bin/cloudflare',
  ['execute','--arguments-json', JSON.stringify({ code })], { encoding:'utf8', maxBuffer:10*1024*1024 });
console.log(out);
