// Comic Shelf VR — direct Google Drive (v0.8).
// David signs in himself in Quest Browser. PDFs go Google -> his headset
// only, are rendered as-is with pdf.js (composite page, watermark and all),
// and are cached only in this device's IndexedDB. Nothing is uploaded,
// extracted to a server, or altered. No API key, no client secret, no
// refresh token, no Picker: GIS token client + Drive REST with a bearer.
//
// Persistence tradeoff, deliberately chosen: the short-lived access token
// (~1 hour, drive.readonly) is kept in localStorage with its expiry so
// closing and reopening within the hour does not ask again. Anyone with
// the unlocked headset/browser profile in that hour could read it; it
// cannot be refreshed and is useless after expiry. The library list,
// covers and downloaded PDFs live in IndexedDB, so the shelf opens
// instantly on return and cached issues read with no sign-in at all;
// only new downloads / a list refresh need re-auth.
// v0.9.5 (Dec 12, 2026): David's own "Comic Shelf VR" Google Cloud project
// (comic-shelf-vr, number 219596003610, personal account, consent External/
// Testing with David as sole test user, drive.readonly only). The Web client
// authorizes exactly this Worker's origin and the /comic-shelf/ redirect
// below; shelf.djapps.workers.dev 302-redirects here, so the page origin
// David lands on is the authorized one. No client secret exists in the app.
const CLIENT_ID='219596003610-gfmloag1b0o5b3s32je8pr5c8ibhranc.apps.googleusercontent.com'; // public OAuth client id
const DEFAULT_FOLDER={id:'0ByhXYqPJBamsS2h2X01uS29uaU0',resourceKey:'0-jrOuagpWxzlX6dXlyqbz5Q',name:'Comics'};
const SCOPE='https://www.googleapis.com/auth/drive.readonly';
const FOLDER='application/vnd.google-apps.folder';
// Exact redirect URI for the same-window fallback (must be registered):
// https://webxr-room-3c87fdb2.djapps.workers.dev/comic-shelf/
const REDIRECT=location.origin+'/comic-shelf/';
const PDFJS='https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/build/pdf.min.mjs';
const PDFJS_WORKER='https://cdn.jsdelivr.net/npm/pdfjs-dist@4.2.67/build/pdf.worker.min.mjs';

/* ---------- IndexedDB: kv (library list) / covers / pdfs, this device only ---------- */
let dbp=null;
function db(){ if(dbp) return dbp;
  dbp=new Promise((res,rej)=>{ const r=indexedDB.open('comic-shelf-vr-drive',1);
    r.onupgradeneeded=()=>{ const d=r.result;
      for(const s of ['kv','covers','pdfs']) if(!d.objectStoreNames.contains(s)) d.createObjectStore(s); };
    r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); });
  return dbp; }
const req2p=r=>new Promise((res,rej)=>{ r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); });
async function idbGet(store,key){ try{ const d=await db(); return await req2p(d.transaction(store).objectStore(store).get(key)); }catch(e){ return undefined; } }
async function idbKeys(store){ try{ const d=await db();
  return await req2p(d.transaction(store).objectStore(store).getAllKeys()); }catch(e){ return []; } }
async function idbPut(store,key,val){ try{ const d=await db();
  await new Promise((res,rej)=>{ const t=d.transaction(store,'readwrite'); t.objectStore(store).put(val,key);
    t.oncomplete=res; t.onerror=()=>rej(t.error); }); }catch(e){} }

/* ---------- token ---------- */
let tok=null;
// A token is only honoured if this client issued it, so nothing left over
// from the old iPad client can skip the first real sign-in.
try{ const v=JSON.parse(localStorage.getItem('shelfDriveToken')); if(v&&v.t&&v.c===CLIENT_ID&&v.exp>Date.now()) tok=v; }catch(e){}
async function idbDelete(store,key){ try{ const d=await db();
  await new Promise(res=>{ const t=d.transaction(store,'readwrite'); t.objectStore(store).delete(key);
    t.oncomplete=res; t.onerror=res; }); }catch(e){} }
function setToken(t,expiresIn){ tok={t,c:CLIENT_ID,exp:Date.now()+(+expiresIn||3600)*1000};
  try{ localStorage.setItem('shelfDriveToken',JSON.stringify(tok)); }catch(e){} }
function clearToken(){ tok=null; try{ localStorage.removeItem('shelfDriveToken'); }catch(e){} }
export const driveTokenOK=()=>!!(tok&&tok.exp>Date.now()+60000);

// Same-window redirect return: pick the token out of the hash, check state, strip it.
export let driveJustRedirected=false;
(()=>{ const h=location.hash; if(!/[#&](access_token|error)=/.test(h)) return;
  const p=new URLSearchParams(h.slice(1)); let want=null;
  try{ want=sessionStorage.getItem('shelf.oauthState'); sessionStorage.removeItem('shelf.oauthState'); }catch(e){}
  try{ history.replaceState(null,'',location.pathname+location.search); }catch(e){}
  if(p.get('access_token')&&want&&p.get('state')===want){ setToken(p.get('access_token'),p.get('expires_in')); driveJustRedirected=true; }
})();

export function driveRedirectSignIn(){
  const state=(crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random());
  try{ sessionStorage.setItem('shelf.oauthState',state); }catch(e){}
  const q=new URLSearchParams({client_id:CLIENT_ID,redirect_uri:REDIRECT,response_type:'token',
    scope:SCOPE,state,include_granted_scopes:'true',prompt:'select_account'});
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?'+q);
}

let tokenClient=null, gisP=null;
function loadGIS(){ if(!gisP) gisP=new Promise((res,rej)=>{
    const s=document.createElement('script'); s.src='https://accounts.google.com/gsi/client'; s.async=true;
    s.onload=()=>{ try{ tokenClient=google.accounts.oauth2.initTokenClient(
      {client_id:CLIENT_ID,scope:SCOPE,callback:()=>{},error_callback:()=>{}}); res(); }catch(e){ rej(e); } };
    s.onerror=()=>rej(new Error('Could not load Google sign-in')); document.head.appendChild(s);
  }).catch(e=>{ gisP=null; throw e; });
  return gisP; }
// Resolves when a valid token is in hand. prompt:'' — if Quest Browser still
// has David's Google cookie and prior consent this is usually one tap, no password.
export const drivePreload=()=>{ loadGIS().catch(()=>{}); };
export async function driveSignIn(){
  if(driveTokenOK()) return;
  await loadGIS();
  await new Promise((res,rej)=>{
    tokenClient.callback=r=>{ if(r.error){ rej(new Error(r.error_description||r.error)); return; }
      setToken(r.access_token,r.expires_in); res(); };
    tokenClient.error_callback=e=>rej(new Error((e&&e.type)||'sign-in window failed'));
    try{ tokenClient.requestAccessToken({prompt:''}); }catch(e){ rej(e); }
  });
}

/* ---------- listing (iPad listFolder, comic-shelf-fix src/drive.js) ---------- */
function isRangeName(n){ const s=String(n||'').trim().replace(/[’‘]/g,"'");
  return /^(?:(?:issues?|nos?\.?|#)\s*)?#?\d{1,4}\s*(?:-|–|—|to|thru|through)\s*#?\d{1,4}$/i.test(s) || /^\d{1,4}\s*'?\s*s$/i.test(s) || /^#?\d{1,4}\s*\+?$/.test(s); }
const rkHeader=keys=>{ const v=[...new Set((keys||[]).filter(Boolean))].join(',');
  return v?{'X-Goog-Drive-Resource-Keys':v}:{}; };
const folderKey=()=>DEFAULT_FOLDER.resourceKey?`${DEFAULT_FOLDER.id}/${DEFAULT_FOLDER.resourceKey}`:'';
async function listFolder(fid,depth,series,keys,name){ keys=keys||[folderKey()]; let out=[], page='';
  do{ const q=new URLSearchParams({q:`'${fid}' in parents and trashed=false and (mimeType='application/pdf' or mimeType='${FOLDER}')`,
      fields:'nextPageToken,files(id,name,size,mimeType,resourceKey,thumbnailLink)',pageSize:'1000',
      orderBy:'folder,name_natural',supportsAllDrives:'true',includeItemsFromAllDrives:'true'});
    if(page) q.set('pageToken',page);
    const r=await fetch('https://www.googleapis.com/drive/v3/files?'+q,
      {headers:{Authorization:'Bearer '+tok.t,...rkHeader(keys)}});
    if(r.status===401){ clearToken(); throw new Error('Google session expired. Tap Connect again.'); }
    if(!r.ok) throw new Error(r.status===404?'Folder not found or no access (HTTP 404)':'HTTP '+r.status);
    const j=await r.json();
    for(const f of j.files||[]){ const k=f.resourceKey?`${f.id}/${f.resourceKey}`:'';
      if(f.mimeType===FOLDER){ if(depth<4) out=out.concat(await listFolder(f.id,depth+1,
          isRangeName(f.name)?(series||name||''):f.name,k?keys.concat(k):keys,f.name)); }
      else out.push({id:f.id,name:f.name,size:+f.size||0,resourceKey:f.resourceKey||'',
          thumbnailLink:f.thumbnailLink||'',series:series||'',keys:k?keys.concat(k):keys}); }
    page=j.nextPageToken||''; }while(page);
  return out; }

// The 151 Uncanny X-Men #177-327 already live on the R2 shelf, so exact
// duplicates are kept out of the Drive list: a bare X-MEN###.pdf in range
// anywhere, or any in-range X-MEN### under an Uncanny series. Other items
// under the Uncanny root (crossovers etc.) stay, as "Uncanny X-Men (other)"
// so they don't masquerade as the main run.
function isR2Duplicate(it){
  const m=String(it.name).match(/X[-\s]?MEN\s*0*(\d{3})(?!\d)/i); if(!m) return false;
  const n=+m[1]; if(n<177||n>327) return false;
  return /^X-MEN\d{3}\.pdf$/i.test(String(it.name).trim()) || /uncanny/i.test(it.series||'');
}
export function groupSeries(items){
  const map=new Map();
  for(const it of items){ if(isR2Duplicate(it)) continue;
    let name=(it.series||'Comics').trim()||'Comics';
    if(/uncanny/i.test(name)) name='Uncanny X-Men (other)';
    if(!map.has(name)) map.set(name,[]);
    map.get(name).push(it); }
  const nat=(a,b)=>String(a).localeCompare(String(b),undefined,{numeric:true,sensitivity:'base'});
  return [...map.entries()].sort((a,b)=>nat(a[0],b[0]))
    .map(([name,list])=>({key:'drive:'+name,name,items:list.sort((a,b)=>nat(a.name,b.name))}));
}
export async function driveRefreshLibrary(){
  const items=await listFolder(DEFAULT_FOLDER.id,0,'',undefined,DEFAULT_FOLDER.name);
  await idbPut('kv','library',{items,at:Date.now()});
  return items;
}
export async function driveCachedLibrary(){
  const v=await idbGet('kv','library'); return (v&&Array.isArray(v.items))?v.items:null;
}

/* ---------- covers: IndexedDB first, else Drive thumbnail (never the PDF) ---------- */
export const driveCachedCoverIds=async()=>new Set(await idbKeys('covers'));
export const driveCoverCached=async it=>{ const c=await idbGet('covers',it.id); return !!(c&&c.bytes); };
// v0.9.11: one in-flight cover fetch per issue (shelf, wall and backfill
// can all ask at once), and every thumbnail attempt times out — a hung
// thumbnail host used to stall the whole missing-cover queue indefinitely.
const coverInFlight=new Map();
export function driveCoverBlob(it){
  if(coverInFlight.has(it.id)) return coverInFlight.get(it.id);
  const pr=driveCoverBlobInner(it).finally(()=>{ if(coverInFlight.get(it.id)===pr) coverInFlight.delete(it.id); });
  coverInFlight.set(it.id,pr); return pr;
}
async function driveCoverBlobInner(it){
  const c=await idbGet('covers',it.id);
  if(c&&c.bytes) return new Blob([c.bytes],{type:c.type||'image/jpeg'});
  if(!it.thumbnailLink||!driveTokenOK()) return null;
  // Ask Google for a bigger thumbnail than the default ~220px.
  let url=it.thumbnailLink;
  url=/=s\d+/.test(url)?url.replace(/=s\d+[^/]*$/,'=s800'):url+'=s800';
  let r=null;
  // Bigger thumbnail first, original link as fallback; the thumbnail host
  // sometimes refuses the Authorization header, so try plain too.
  for(const u of [...new Set([url,it.thumbnailLink])]){
    for(const h of [{Authorization:'Bearer '+tok.t},null]){
      try{ const ctl=new AbortController(), t=setTimeout(()=>ctl.abort(),6000);
        try{ const q=await fetch(u,{...(h?{headers:h}:{}),signal:ctl.signal});
          if(q.ok){ r=q; break; } }finally{ clearTimeout(t); } }catch(e){}
    }
    if(r) break;
  }
  if(!r) return null;
  const blob=await r.blob();
  if(!blob.size||!/image\//.test(blob.type||'image/jpeg')) return null;
  await idbPut('covers',it.id,{bytes:await blob.arrayBuffer(),type:blob.type});
  return blob;
}

/* ---------- one PDF, Google -> headset, cached on device ---------- */
export class DriveNeedsAuth extends Error{}
const isPdf=b=>{ try{ const u=new Uint8Array(b,0,Math.min(5,b.byteLength||0));
  return b.byteLength>1024&&String.fromCharCode(...u)==='%PDF-'; }catch(e){ return false; } };
async function pdfBytes(it,onProgress,opts={}){
  const c=await idbGet('pdfs',it.id);
  if(c&&c.bytes&&isPdf(c.bytes)) return c.bytes;
  if(c) await idbDelete('pdfs',it.id);   // truncated/bad cache must not stick
  if(!driveTokenOK()) throw new DriveNeedsAuth('not downloaded, no Google session');
  const r=await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(it.id)}?alt=media&supportsAllDrives=true`,
    {headers:{Authorization:'Bearer '+tok.t,
      ...rkHeader((it.keys||[folderKey()]).concat(it.resourceKey?[`${it.id}/${it.resourceKey}`]:[]))},
      cache:'no-store',signal:opts.signal});
  if(r.status===401){ clearToken(); throw new DriveNeedsAuth('Google session expired'); }
  if(!r.ok) throw new Error('Download failed (HTTP '+r.status+')');
  const total=+(r.headers.get('content-length')||it.size||0);
  let bytes;
  if(r.body&&r.body.getReader){ const rd=r.body.getReader(), chunks=[]; let got=0;
    for(;;){ const {done,value}=await rd.read(); if(done) break;
      chunks.push(value); got+=value.length;
      if(onProgress&&total) onProgress(Math.min(1,got/total)); }
    bytes=new Uint8Array(got); let o=0; for(const c2 of chunks){ bytes.set(c2,o); o+=c2.length; }
    bytes=bytes.buffer;
  } else bytes=await r.arrayBuffer();
  if(!isPdf(bytes)) throw new Error('Download was not a PDF');
  // Cover backfill (v0.9.7) passes cachePdf:false — hundreds of PDFs must
  // not fill the headset just to get their covers. An issue David actually
  // opens keeps the existing on-device cache.
  if(opts.cachePdf!==false) await idbPut('pdfs',it.id,{bytes,at:Date.now()});
  return bytes;
}
export const drivePdfCached=async it=>!!(await idbGet('pdfs',it.id));

/* ---------- pdf.js: pages rendered as-is; wide spreads split visually ---------- */
let pdfjsP=null;
function loadPdfjs(){ if(!pdfjsP) pdfjsP=import(PDFJS).then(m=>{
    m.GlobalWorkerOptions.workerSrc=PDFJS_WORKER; return m; })
  .catch(e=>{ pdfjsP=null; throw e; }); return pdfjsP; }

/* THE blank-issue bug (Dec 12): pdf.js paces display rendering with
   window.requestAnimationFrame, and Quest Browser stops firing window rAF
   once an immersive WebXR session starts (the XR session owns frame timing).
   Download and worker parsing finished, then every page render hung forever
   on its first frame callback — a silent blank reader. While a PDF page is
   rendering, point window.requestAnimationFrame at setTimeout instead.
   Three.js in XR uses the session's loop, so nothing else notices; the
   display intent is kept exactly (print intent could change layers). */
let rafShim=0, rafReal=null;
async function withPdfClock(fn){
  if(!rafShim){ rafReal=window.requestAnimationFrame;
    window.requestAnimationFrame=cb=>setTimeout(()=>cb(performance.now()),0); }
  rafShim++;
  try{ return await fn(); }
  finally{ if(!--rafShim&&rafReal){ window.requestAnimationFrame=rafReal; rafReal=null; } }
}
const withTimeout=(pr,ms,what)=>Promise.race([pr,new Promise((_,rej)=>
  setTimeout(()=>rej(new Error(what+' timed out')),ms))]);

async function openDoc(bytes){
  const pdfjs=await loadPdfjs().catch(()=>{ throw new Error('PDF reader failed to load'); });
  return withTimeout(pdfjs.getDocument({data:bytes.slice(0)}).promise,60000,'Opening PDF')
    .catch(e=>{ throw new Error(/password/i.test(e&&e.message||'')?
      'This PDF needs a password':'Could not open PDF: '+((e&&e.message)||e)); });
}
async function renderSheet(doc,p,wide){
  const page=await doc.getPage(p);
  const base=page.getViewport({scale:1});
  const target=wide?2200:1100;                    // ~1100px per reading page
  const vp=page.getViewport({scale:target/base.width});
  const c=document.createElement('canvas');
  c.width=Math.round(vp.width); c.height=Math.round(vp.height);
  const ctx=c.getContext('2d',{alpha:false});
  ctx.fillStyle='#fff'; ctx.fillRect(0,0,c.width,c.height);
  await withPdfClock(()=>withTimeout(
    page.render({canvasContext:ctx,viewport:vp}).promise,45000,'Page render'));
  return c;
}
const halfCanvas=(c,half)=>{ const hw=Math.floor(c.width/2), out=document.createElement('canvas');
  out.width=hw; out.height=c.height;
  out.getContext('2d',{alpha:false}).drawImage(c,half==='R'?c.width-hw:0,0,hw,c.height,0,0,hw,c.height);
  return out; };
// Exactly what opening an issue caches as its cover; false if it came out
// blank, so a blank is never cached as if it were a cover.
async function cacheCoverCanvas(it,c){
  const sm=document.createElement('canvas'); sm.width=32; sm.height=48;
  sm.getContext('2d').drawImage(c,0,0,32,48);
  const d=sm.getContext('2d').getImageData(0,0,32,48).data;
  let varied=false; for(let i=4;i<d.length;i+=16) if(Math.abs(d[i]-d[0])+Math.abs(d[i+1]-d[1])>12){ varied=true; break; }
  sm.width=sm.height=0;
  if(!varied) return false;
  const blob=await new Promise(r=>c.toBlob(r,'image/jpeg',.88));
  if(!blob) return false;
  await idbPut('covers',it.id,{bytes:await blob.arrayBuffer(),type:'image/jpeg',fromPdf:true});
  return true;
}

/* v0.9.7 cover backfill. Why covers are missing: the shelf only ever asked
   Google for a thumbnail (driveCoverBlob) — an issue with no thumbnailLink
   in the listing, or whose thumbnail fetch fails / is not an image, stays a
   dark placeholder until David opens it, when page 1 is rendered and cached
   as the cover. This does that same page-1 render without him. Full download
   on purpose: pdf.js range/streaming against Drive alt=media would need
   Range + exposed Content-Range through CORS with a bearer header in Quest
   Browser, which is not established — the sequential download is the route
   already proven in the headset. The PDF bytes are dropped afterwards. */
export async function driveBackfillCover(it,signal){
  let bytes=await pdfBytes(it,null,{cachePdf:false,signal});
  let doc=null, sheet=null, cover=null;
  try{
    doc=await openDoc(bytes); bytes=null;
    const page=await doc.getPage(1), vp=page.getViewport({scale:1});
    const wide=vp.width>vp.height*1.15;
    sheet=await renderSheet(doc,1,wide);
    cover=wide?halfCanvas(sheet,'R'):sheet;   // wide first sheet: right half is the cover
    if(!await cacheCoverCanvas(it,cover)) throw new Error('Cover rendered blank');
  }finally{
    bytes=null;
    if(cover&&cover!==sheet) cover.width=cover.height=0;
    if(sheet) sheet.width=sheet.height=0;
    try{ doc&&doc.destroy(); }catch(e){}
  }
}

// Returns {total, renderLogical(n)->canvas, upgradeCover()}.
// Logical pages: a wide first sheet contributes only its right half (the
// cover); every other wide sheet is left half then right half, in reading
// order; narrow sheets are whole. This is visual cropping of the composite
// pdf.js render only — nothing in the PDF is touched or removed.
export async function driveOpenPdf(it,onProgress,onStage){
  const [bytes]=await Promise.all([pdfBytes(it,onProgress),
    loadPdfjs().catch(e=>{ throw new Error('PDF reader failed to load'); })]);
  if(onStage) onStage('Opening PDF…');
  const doc=await openDoc(bytes);
  if(onStage) onStage('Rendering pages…');
  const logical=[];
  for(let p=1;p<=doc.numPages;p++){
    const page=await doc.getPage(p), vp=page.getViewport({scale:1});
    const wide=vp.width>vp.height*1.15;
    if(wide&&p===1) logical.push({p,half:'R'});
    else if(wide){ logical.push({p,half:'L'},{p,half:'R'}); }
    else logical.push({p,half:null});
  }
  const sheets=new Map();   // sheet -> Promise<canvas>, shared by its two halves
  let queue=Promise.resolve();   // one sheet at a time: Quest memory + frame rate
  function sheet(p,wide){
    if(sheets.has(p)){ const v=sheets.get(p); sheets.delete(p); sheets.set(p,v); return v; }
    const job=()=>renderSheet(doc,p,wide);
    const pr=queue.then(job,job); queue=pr.catch(()=>{});
    sheets.set(p,pr);
    pr.catch(()=>{ if(sheets.get(p)===pr) sheets.delete(p); });   // failures can retry
    while(sheets.size>4) sheets.delete(sheets.keys().next().value);
    return pr;
  }
  async function renderLogical(n){
    const L=logical[n-1]; if(!L) throw new Error('no such page');
    const c=await sheet(L.p,!!L.half);
    return L.half?halfCanvas(c,L.half):c;
  }
  return { total:logical.length, renderLogical,
    async upgradeCover(){ try{ await cacheCoverCanvas(it,await renderLogical(1)); }catch(e){} },
    destroy(){ try{ doc.destroy(); }catch(e){} } };
}
