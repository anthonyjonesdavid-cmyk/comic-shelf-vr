import * as THREE from 'three';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';
import { ISSUES } from './issues.js';
import { driveTokenOK, driveJustRedirected, drivePreload, driveSignIn, driveRedirectSignIn,
  driveRefreshLibrary, driveCachedLibrary, groupSeries, driveCoverBlob,
  driveCachedCoverIds, driveCoverCached, driveBackfillCover,
  driveOpenPdf, DriveNeedsAuth } from './drive.js?v=0.9.19-2026-12-24';

// Comic Shelf VR v0.7 — the iPad Comic Shelf coverflow (comic-shelf-fix
// src/shelf.js makeCF + style.css .cf), in Quest passthrough with NO black
// wall/backing: carousel, wood board, reader and controls float in the room.
// All 151 Uncanny X-Men #177–327, circular, in issue order. Pages stay
// code-gated; no analytics.
export const VERSION = '0.9.19 · Dec 24, 2026';
const button = document.querySelector('#enter');
const status = document.querySelector('#status');
const panel = document.querySelector('#panel');
const preview = new URLSearchParams(location.search).has('preview');
const codeInput=document.querySelector('#code');
let accessCode=localStorage.getItem('shelfCode')||'';
if(codeInput) codeInput.value=accessCode;

// ISSUES: [[n,'Sep 1990','Writer · Penciller',pageCount],...] (#177–327)
const N=ISSUES.length;
// v0.8: one clean shelf, series cycled with a thumbstick up/down flick.
// Series 0 is always the R2 Uncanny run and works with no Drive sign-in or
// cache; Drive series (alphabetical) are appended when a cached/fresh
// library list is available. Items: {key, r2:<issue>} or a Drive file.
let seriesList=[{key:'r2',name:'Uncanny X-Men',items:ISSUES.map(it=>({r2:it[0],key:'r2-'+it[0]}))}];
let si=0; const cur=()=>seriesList[si], Ncur=()=>cur().items.length;
const byN=new Map(ISSUES.map(it=>[it[0],it]));
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const mod=(i,n)=>((i%n)+n)%n;                    // iPad cfMod
function stored(key,fallback){ try{ const v=JSON.parse(localStorage.getItem(key)); return v&&typeof v==='object'?{...fallback,...v}:fallback; }catch(e){ return fallback; } }
function applyPlace(g,t){ g.position.set(t.x,t.y,t.z); g.rotation.y=t.ry||0; }
function savePlace(key,g,extra={}){ localStorage.setItem(key,JSON.stringify({x:g.position.x,y:g.position.y,z:g.position.z,ry:g.rotation.y,...extra})); }

const renderer = new THREE.WebGLRenderer({ antialias:true, alpha:true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
renderer.setClearColor(0x000000,0);
renderer.xr.setReferenceSpaceType('local-floor');
// Sharper headset image (David: covers looked low-res). Present in three
// 0.160's WebXRManager; guarded anyway, and must be set before a session.
try{ renderer.xr.setFramebufferScaleFactor?.(1.25); }catch(e){}
renderer.shadowMap.enabled = true;
renderer.localClippingEnabled = true;   // reader viewport
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.append(renderer.domElement);
const MAX_ANISO=renderer.capabilities.getMaxAnisotropy();

// v0.9.7 (David, Dec 12): haptics + soft sounds — the shelf should feel
// like objects instead of pictures. Everything is small: a controller
// thump when a book pulls out, a light tick as issues pass centre, quiet
// synthesized paper (filtered noise, no audio files) when pages move.
// Guarded everywhere: hand tracking, missing actuators and blocked audio
// simply stay silent. Feel and volume are David's headset call.
let feelSource=null;                 // input source that last acted
let audioCtx=null, noiseBuf=null;
let soundMuted=localStorage.getItem('shelfSoundMuted')==='1';
function unlockAudio(){
  try{
    if(!audioCtx){
      audioCtx=new (window.AudioContext||window.webkitAudioContext)();
      noiseBuf=audioCtx.createBuffer(1,audioCtx.sampleRate,audioCtx.sampleRate);
      const d=noiseBuf.getChannelData(0); let last=0;
      for(let i=0;i<d.length;i++){ const w=Math.random()*2-1;   // a touch brown: paper, not hiss
        last=(last+.18*w)/1.18; d[i]=(last*2.6+w*.35)*.7; }
    }
    if(audioCtx.state==='suspended') audioCtx.resume().catch(()=>{});
  }catch(e){ audioCtx=null; }
}
function haptic(intensity,ms){
  try{
    const a=feelSource?.gamepad?.hapticActuators?.[0];
    if(a&&a.pulse) Promise.resolve(a.pulse(intensity,ms)).catch(()=>{});
  }catch(e){}
}
function paper(dur,gain,freq,q=.8){
  if(soundMuted||!audioCtx||audioCtx.state!=='running') return;
  try{
    const t=audioCtx.currentTime, v=.85+Math.random()*.3;    // never twice the same
    const src=audioCtx.createBufferSource(); src.buffer=noiseBuf; src.loop=true;
    const f=audioCtx.createBiquadFilter(); f.type='bandpass';
    f.frequency.value=freq*(.88+Math.random()*.24); f.Q.value=q;
    const g=audioCtx.createGain();
    g.gain.setValueAtTime(.0001,t);
    g.gain.exponentialRampToValueAtTime(gain*v,t+Math.min(.035,dur*.3));
    g.gain.exponentialRampToValueAtTime(.0001,t+dur);
    src.connect(f); f.connect(g); g.connect(audioCtx.destination);
    src.start(t,Math.random()*.8); src.stop(t+dur+.03);
  }catch(e){}
}
let lastTick=0;
const feelBook=()=>{ if(!renderer.xr.isPresenting) return; haptic(.45,55); paper(.30,.055,850,.7); };
const feelOpen=flow=>{ if(!renderer.xr.isPresenting) return;
  haptic(flow?.4:.3,flow?60:45); paper(.24,.04,1100,.8); };
function feelTick(){                 // an issue passed centre; a fast spin is not a buzzsaw
  const now=performance.now();
  if(!renderer.xr.isPresenting||now-lastTick<100) return;
  lastTick=now; haptic(.16,16); paper(.05,.014,2400,1.1);
}
// v0.9.10 (David, Dec 12): no sound effects while scrolling inside an issue.
const feelWall=()=>{ if(!renderer.xr.isPresenting) return; haptic(.35,45); paper(.26,.045,950,.7); };
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2c2c2e); // VR fallback only
const camera = new THREE.PerspectiveCamera(70, innerWidth/innerHeight, .05, 50);
camera.position.set(0, 1.6, 0);
if (preview) { panel.style.display='none'; camera.position.set(0,1.45,.15); camera.lookAt(0,1.22,-1.25); }

scene.add(new THREE.HemisphereLight(0xffffff, 0x8e8e93, 1.7));
const key = new THREE.DirectionalLight(0xffffff, 2.0);
key.position.set(2.2, 3.4, .6); key.castShadow = true;
key.shadow.mapSize.set(1024,1024); key.shadow.camera.left=-2.5; key.shadow.camera.right=2.5;
key.shadow.camera.top=3; key.shadow.camera.bottom=-1; scene.add(key);

function canvasTexture(w,h,draw){
  const c=document.createElement('canvas'); c.width=w; c.height=h; draw(c.getContext('2d'),w,h);
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=MAX_ANISO; return t;
}
const mat=(color,extra={})=>new THREE.MeshStandardMaterial({color,roughness:.82,...extra});

// --- VR fallback only (hidden in passthrough): neutral floor, no room decor ---
const fakeRoom=[];
const floor=new THREE.Mesh(new THREE.PlaneGeometry(7,7),mat(0x3a3a3c,{roughness:1}));
floor.rotation.x=-Math.PI/2; floor.receiveShadow=true; scene.add(floor); fakeRoom.push(floor);

// iPad Comic Shelf palette (style.css :root): txt #f5f5f7, mut #8e8e93,
// el #1c1c1e, el2 #2c2c2e, el3 #3a3a3c, sep #262628, blue #0a84ff.
const UI="-apple-system,BlinkMacSystemFont,'SF Pro Text','Helvetica Neue','Segoe UI',Roboto,Arial,sans-serif";

// ================= Carousel (the main and only browse view) =================
// The 10-issue shelf row is gone — 151 issues won't fit a row. Started as
// the iPad coverflow in metres; v0.8.4 (David, in the headset: the angle
// from front to back was too dramatic) flattens it greatly — almost one
// row. The centred issue is roughly the same distance as the rest: even
// the ±7 covers are only ~0.14 m back (was ~0.60 m), barely smaller or
// dimmer, bottoms flush on the wood board. v0.8.5 (David: still want the
// comics angled themselves): each comic's own yaw rises from 14° to 30°
// max (centre square-on). v0.8.6 (David: front-and-centre comic a little
// more prominent; the issues should actually go back at an angle, sort of
// coming to a V but not too dramatic): the centre comes 0.07 m forward
// and is 8% larger, and the wings recede in a gentle V — neighbours
// 0.11 m behind the centre, ±7 about 0.30 m behind it (about 17° back
// from a straight row overall; v0.8.4/0.8.5 was ~0.14 m, the original
// dramatic layout ~0.60 m), wrapping in a circle. Side covers overlap
// like cards in a row, each
// showing a ~0.12 m strip — a touch more than the old angled layout did.
// ±7 slots, 15 pooled total; each extra one would cost a hi-res texture.
// No reflection: the iPad's -webkit-box-reflect sits on black; here the
// covers stand on a real board in passthrough, so a mirrored faded plane
// would read as clutter on the wood and double the cover draw calls.
// v0.5: the whole shelf hangs on a pivot David can grab and move around the
// room. Carousel children keep their v0.4 coordinates; the child offset
// cancels the pivot, so the default view is unchanged.
const SHELF_HOME={x:0,y:1.25,z:-1.25,ry:0};
const shelfPivot=new THREE.Group(); scene.add(shelfPivot);
applyPlace(shelfPivot,stored('shelfPlace',SHELF_HOME));
const carouselGroup=new THREE.Group(); carouselGroup.position.set(0,-1.25,1.25); shelfPivot.add(carouselGroup);
const CW=.34, CH=.526;               // comic proportions, larger than real size
const CAR_Z=-1.25, SHELF_TOP=1.14;   // centre cover ~1.25 m away, bottom on the board
const GAP=CW*.34;                    // side-cover strip, ~0.12 m (v0.8.4 flat row)
const WIN=7;

// Wood board, iPad volume shelf (style.css .vs-s grain). A little deeper
// again in v0.8.6 (.46 m) so the gentle V stands on it: the forward
// centre near the front edge, the angled ±7 inner edges still on the
// board. No backing or sides.
const boardTex=canvasTexture(1024,64,(x,w,h)=>{
  const cols=['#3e2819','#352214','#43301f'], seg=[37,24,22]; let px=0,i=0;
  while(px<w){ x.fillStyle=cols[i%3]; const sw=seg[i%3]*3; x.fillRect(px,0,sw,h); px+=sw; i++; }
  x.fillStyle='#5a3b26'; x.fillRect(0,0,w,4);
  x.fillStyle='rgba(0,0,0,.45)'; x.fillRect(0,h-5,w,5);
});
const boardMat=new THREE.MeshStandardMaterial({map:boardTex,roughness:.8});
const boardTop=new THREE.MeshStandardMaterial({color:0x3b2618,roughness:.8});
const board=new THREE.Mesh(new THREE.BoxGeometry(2.30,.04,.46),
  [boardMat,boardMat,boardTop,boardTop,boardMat,boardMat]);
board.position.set(0,SHELF_TOP-.02,-1.37); board.castShadow=true; board.receiveShadow=true; carouselGroup.add(board);

// v0.5 (David): just the shelf and the issues — no header, info card, or scrubber.

// --- Lazy cover textures: LRU of 25, never all 151 hi-res ---
const coverLoader=new THREE.TextureLoader();
const coverCache=new Map();          // n -> {tex|null, failed}; Map order = LRU order
const COVER_CACHE_MAX=25;
// v0.9.7: background cover backfill must never fight an issue David picked.
// His Drive downloads/renders are counted here, with a short grace period
// after they finish (the reader asks for its first pages a frame later).
let userPdfWork=0, userPdfUntil=0, backfillAbort=null;
const userPdfStart=()=>{ userPdfWork++; };
const userPdfEnd=()=>{ userPdfWork=Math.max(0,userPdfWork-1); userPdfUntil=performance.now()+2000; };
let inspecting=null;                 // item held in the hand, or null
function visibleNs(){
  const s=new Set(), base=Math.round(cf.pos);
  for(let k=base-WIN;k<=base+WIN;k++) s.add(cur().items[mod(k,Ncur())].key);
  if(inspecting) s.add(inspecting.key);
  return s;
}
// Drive thumbnails of two-page spreads are wide: show the right half (the
// cover), same visual crop as the reader. Returns a canvas texture.
async function blobTexture(blob){
  const bmp=await createImageBitmap(blob);
  const wide=bmp.width>bmp.height*1.15, w=wide?Math.floor(bmp.width/2):bmp.width;
  const c=document.createElement('canvas'); c.width=w; c.height=bmp.height;
  c.getContext('2d').drawImage(bmp,wide?bmp.width-w:0,0,w,bmp.height,0,0,w,bmp.height);
  bmp.close&&bmp.close();
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=MAX_ANISO; return t;
}
function requestCover(item){
  const n=item.key;
  let e=coverCache.get(n);
  if(e){ coverCache.delete(n); coverCache.set(n,e); return e; }   // touch
  e={tex:null,failed:false}; coverCache.set(n,e);
  const done=t=>{ t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=MAX_ANISO;
    if(coverCache.get(n)===e) e.tex=t; else t.dispose(); };       // evicted while loading
  if(item.r2) coverLoader.load(`covers/xmen-${item.r2}.jpg`,done,undefined,()=>{ e.failed=true; });
  else driveCoverBlob(item)      // IndexedDB, else Drive thumbnail; never the PDF
    .then(b=>b?blobTexture(b).then(done):(e.failed=true))
    .catch(()=>{ e.failed=true; });   // dark placeholder stays
  if(coverCache.size>COVER_CACHE_MAX){
    const keep=visibleNs();
    for(const [k,v] of coverCache){
      if(coverCache.size<=COVER_CACHE_MAX) break;
      if(keep.has(k)) continue;
      coverCache.delete(k); if(v.tex) v.tex.dispose();
    }
  }
  return e;
}

// --- Slot pool: one group per visible offset, pivoting on its bottom edge
// (iPad Home baseline), recycled as the carousel moves. Covers are
// MeshBasicMaterial — unlit, so room lighting can't dull or soften them;
// the iPad's black dim overlay becomes the material colour multiplier.
const slots=[];
const coverGeo=new THREE.PlaneGeometry(CW,CH);
// v0.9.1 (David, Dec 12: "make the books on the shelf look a little bit
// thicker as if there were the standard number of comic book pages in
// it"): a page block behind each cover, thickness from the issue's real
// page count (Drive/unknown = the standard 36). At the shelf's ~2x
// display size a 36-page floppy is 6 mm, 52 pages 8 mm, 68 pages 10 mm —
// a floppy, not a trade. The cover plane itself does not move a hair:
// same plane, layout, board contact and ray target as v0.9.0, thickness
// extends behind it (the block starts 0.4 mm back so its front face can
// never z-fight the cover). Unlit like the covers and dimmed by the same
// level, so edges never stay bright when a cover dims. Checked numerically:
// at rest the closest neighbours are still 31.5 mm apart even at 68
// pages; mid-spin the two centre comics already crossed as flat planes
// in v0.9.0 (the brief handover), and thickness only widens that window
// a touch — no spacing change.
const comicThick=pages=>.0015+(pages||36)*.000125;
// v0.9.2 (David, in the headset: the solid top "looks like a white strip
// on top" — add lines so it looks like multiple pages): a canvas newsprint
// texture on fore-edge/top/bottom, cached per page count so bigger issues
// get more lines at about the same spacing, never the same lines stretched.
// Stylised count, deliberately: a literal 36-page comic has 18 leaves, but
// 17 hairlines in 6 mm just mipmap-average to flat tan in the Quest, so
// about two-thirds of them are drawn, a touch stronger — 36 pages 11 lines,
// 52 pages 16, 68 pages 21 (~0.45-0.50 mm apart). Aged tan base (the old
// near-white top toned down), each leaf a slightly different shade, lines
// irregular in spacing and strength and broken up along their length, so
// it reads as paper, not a barcode.
// Orientation, from Three 0.160 BoxGeometry's buildPlane calls: +x is
// (u=z, v=y), +y and -y are (u=x, v=z). Pages are parallel to the cover,
// so a page line is constant z: vertical in the fore-edge canvas (running
// up the comic's height), horizontal in the top/bottom canvas (running
// along its width). Hence two canvases per page count, same drawing.
const pageTexCache=new Map();
function pageEdgeTex(pages,alongWidth){
  const lines=Math.max(6,Math.round(pages/3.2)), T=128, L=512;  // thickness x length
  const rnd=n=>{ const v=Math.sin(n*127.1+pages*311.7)*43758.5453; return v-Math.floor(v); };
  return canvasTexture(alongWidth?L:T,alongWidth?T:L,(x)=>{
    // rect in (along-the-edge, through-thickness) coords, mapped per face
    const rect=(a,t,al,tl)=>alongWidth?x.fillRect(a,t,al,tl):x.fillRect(t,a,tl,al);
    x.fillStyle='#ded1b6'; rect(0,0,L,T);
    const cuts=[0];
    for(let i=1;i<=lines;i++) cuts.push(T*i/(lines+1)+(rnd(i)-.5)*3);
    cuts.push(T);
    const shades=['#e2d6bd','#d9cbae','#e6dbc4','#d5c6a6','#dfd2b8','#e0d0ae'];
    for(let i=0;i<cuts.length-1;i++){           // one shade per leaf
      x.fillStyle=shades[Math.floor(rnd(i+40)*shades.length)];
      rect(0,cuts[i],L,cuts[i+1]-cuts[i]+1);
    }
    for(let i=0;i<70;i++){                      // foxing / fibre mottle
      x.fillStyle=rnd(i+90)>.5?'rgba(150,128,92,.10)':'rgba(255,250,235,.10)';
      rect(rnd(i+130)*L,rnd(i+170)*T,8+rnd(i+210)*46,2+rnd(i+250)*5);
    }
    for(let i=1;i<cuts.length-1;i++){           // the page separations
      const base=.42+rnd(i+300)*.30;            // no two lines alike
      for(let s=0;s<16;s++){                    // strength wanders along the line
        const a=base*(.62+rnd(i*16+s+400)*.55);
        x.fillStyle=`rgba(84,70,50,${a.toFixed(3)})`;
        rect(s*L/16,cuts[i]-1.2,L/16+1,2.4);
        x.fillStyle=`rgba(255,248,228,${(a*.38).toFixed(3)})`;  // leaf lip catching light
        rect(s*L/16,cuts[i]+1.2,L/16+1,1.2);
      }
    }
    x.fillStyle='rgba(96,80,58,.35)'; rect(0,0,L,2); rect(0,T-2,L,2);  // cover/back shadow
  });
}
function pageTex(pages){
  pages=pages||36;
  if(!pageTexCache.has(pages))
    pageTexCache.set(pages,{fore:pageEdgeTex(pages,false),top:pageEdgeTex(pages,true)});
  return pageTexCache.get(pages);
}
const bodyGeo=new THREE.BoxGeometry(CW,CH,1);   // z scaled per issue
// Box faces: +x fore-edge, -x spine, +y top, -y bottom, +z (hidden), -z back.
// Page faces carry the texture, so their colours here are only tints
// (bottom a touch darker); spine/back stay solid.
const BODY_COLS=[0xf5efe1,0x4a4238,0xffffff,0xcfc6b4,0xe8e0cc,0x2c2c2e];
// v0.9.3 (David, Dec 12: "Contact shadows is good. Let's do that."): a
// fake soft shadow plane per slot, deliberately not shadow mapping — the
// shelf moves, the covers are unlit, and the scene light would throw a
// harsh offset shadow from a direction the room may not agree with. It
// lives in the slot group, so carousel position, angle and the centre
// enlargement carry it exactly; 1.1 mm above the board top, depth-write
// off, raycast disabled.
// v0.9.4: David in the headset — "I can't tell any shadows have been
// added." No bug found: canvas top really is behind the comic (flipY +
// rotation.x=-PI/2), the transparent plane sits above the opaque board,
// and the Worker serves no-store with a cache-busted app.js. It was just
// too subtle: the 48% core hides under the comic itself, and the visible
// 21 mm front fringe averaged ~18% alpha (17% at 10 mm, corners faded to
// a third of that) on a 0x3b2618 board, foreshortened to ~8 mm apparent
// at the default eye height — a few RGB levels. So now two parts, like
// real ambient occlusion: a tight near-black contact line where the
// comic meets the wood (88% at the base, gone 11 mm out, full width with
// rounded ends just past the cover edges) plus a broader, gentler fade
// (46% at the base, 24% at 15 mm, reaching 36 mm in front — the centre
// comic has ~40 mm of board in front of it, so it stops just short of
// the front edge — and 42 mm behind). Board colour unchanged. Simulated
// against the layout: alpha over 3% stays on the board (x ±1.13 of
// ±1.15, back -1.59 of -1.60) and neighbours never stack past the
// single-comic core, so no black stripe.
const SH_W=CW+.050, SH_FRONT=.036, SH_BACK=.042, SH_D=SH_FRONT+SH_BACK;
const shadowTex=canvasTexture(512,128,(x,w,h)=>{
  const img=x.createImageData(w,h), smooth=(a,b,v)=>{ const t=clamp((v-a)/(b-a),0,1); return t*t*(3-2*t); };
  for(let j=0;j<h;j++) for(let i=0;i<w;i++){
    const lx=(i+.5)/w*SH_W-SH_W/2, lz=-SH_BACK+(j+.5)/h*SH_D;  // canvas top = behind the comic
    // Contact line keeps full strength to the cover edges; the broad
    // fade rounds off earlier and wider.
    const cEnds=1-smooth(.166,.188,Math.abs(lx)), aEnds=1-smooth(.150,SH_W/2,Math.abs(lx));
    let contact, ambient;
    if(lz>0){                                                    // in front of the base
      contact=.78*Math.pow(Math.max(0,1-lz/.011),1.5);
      ambient=.46*Math.pow(1-lz/SH_FRONT,1.2);
    }else if(lz>=-.007){ contact=.78; ambient=.46; }             // under the page block
    else{                                                        // behind it
      contact=.78*Math.pow(Math.max(0,1-(-lz-.007)/.014),1.5);
      ambient=.42*Math.pow(1-(-lz-.007)/(SH_BACK-.007),1.2);
    }
    contact*=cEnds; ambient*=aEnds;
    const p=(j*w+i)*4;
    img.data[p]=8; img.data[p+1]=5; img.data[p+2]=3;             // near-black, a touch warm
    img.data[p+3]=255*(1-(1-contact)*(1-ambient));
  }
  x.putImageData(img,0,0);
});
const shadowGeo=new THREE.PlaneGeometry(SH_W,SH_D);
// No hover highlight at all (David, Dec 11, after trying box, brighten/
// dim, glow, and lift): "I can just click on whatever issue I want."
// The covers themselves are the ray targets; where they overlap the
// raycaster returns the nearest, so the front cover wins.
for(let s=-WIN;s<=WIN;s++){
  const g=new THREE.Group(); carouselGroup.add(g);
  const pt=pageTex(36);
  const body=new THREE.Mesh(bodyGeo,BODY_COLS.map((c,i)=>new THREE.MeshBasicMaterial(
    {color:c,map:i===0?pt.fore:(i===2||i===3)?pt.top:null})));
  body.position.y=CH/2; body.scale.z=comicThick(36); body.position.z=-(body.scale.z/2+.0004); g.add(body);
  const mesh=new THREE.Mesh(coverGeo,new THREE.MeshBasicMaterial({color:0x1c1c1e}));
  mesh.position.y=CH/2; g.add(mesh);
  const shadow=new THREE.Mesh(shadowGeo,new THREE.MeshBasicMaterial(
    {map:shadowTex,transparent:true,depthWrite:false}));
  shadow.rotation.x=-Math.PI/2;                 // plane +y (canvas top) -> behind the comic
  shadow.position.set(0,.0011,(SH_FRONT-SH_BACK)/2);
  shadow.raycast=()=>{};                        // never a tap/drag target
  g.add(shadow);
  mesh.userData={slot:s,item:null,k:0,mesh};
  slots.push({g,mesh,body,shadow,s});
}
const slotHitMeshes=slots.map(x=>x.mesh);

// Start at the last carousel issue, else #268.
const savedIdx=+localStorage.getItem('shelfCarousel');
const cf={ pos:(Number.isInteger(savedIdx)&&savedIdx>=0&&savedIdx<N&&localStorage.getItem('shelfCarousel')!==null)
             ? savedIdx : Math.max(0,ISSUES.findIndex(it=>it[0]===268)),
           anim:null, shown:-1 };
function cfTo(target,dur){ cf.anim={from:cf.pos,to:target,t0:performance.now(),dur}; }
function cfNorm(){ cf.pos=mod(Math.round(cf.pos),Ncur()); }         // iPad norm()
// Carousel position remembered per series (R2 also keeps its legacy key).
function seriesPosMap(){ try{ return JSON.parse(localStorage.getItem('shelfSeriesPos'))||{}; }catch(e){ return {}; } }
function saveSeriesPos(){ const m=seriesPosMap(), i=mod(Math.round(cf.pos),Ncur());
  m[cur().key]=i; localStorage.setItem('shelfSeriesPos',JSON.stringify(m));
  if(cur().key==='r2') localStorage.setItem('shelfCarousel',String(i)); }
function loadSeriesPos(sr){ const i=seriesPosMap()[sr.key];
  if(Number.isInteger(i)&&i>=0&&i<sr.items.length) return i;
  return sr.key==='r2'?Math.max(0,ISSUES.findIndex(it=>it[0]===268)):0; }
function applySeries(idx,quiet){
  if(idx===si||idx<0||idx>=seriesList.length) return;
  saveSeriesPos(); si=idx;
  localStorage.setItem('shelfSeries',cur().key);
  cf.anim=null; cf.pos=loadSeriesPos(cur()); cf.shown=-1;
  for(const sl of slots) sl.mesh.userData.item=null;
  if(!quiet) showSeriesLabel(cur().name+'  ·  '+Ncur());
  startCoverBackfill();   // v0.9.11: running queue re-ranks itself; idle one restarts
}
function switchSeries(delta,quiet){
  if(seriesList.length<2){ if(!quiet) showSeriesLabel(cur().name+'  ·  '+Ncur()); return; }
  pendingSpineSelect=null;                 // a flick wins over a spine still pulling out
  const idx=mod(si+delta,seriesList.length);
  applySeries(idx,quiet);
  setSpineSelected(idx,true);              // v0.9.6: the book row follows the flick
  feelBook();
}
// Small text plane (series label / reader message) — the only added UI.
function textPlane(w,h,cw,ch){
  const c=document.createElement('canvas'); c.width=cw; c.height=ch;
  const tex=new THREE.CanvasTexture(c); tex.colorSpace=THREE.SRGBColorSpace; tex.anisotropy=MAX_ANISO;
  const mesh=new THREE.Mesh(new THREE.PlaneGeometry(w,h),
    new THREE.MeshBasicMaterial({map:tex,transparent:true,opacity:0,depthWrite:false}));
  mesh.renderOrder=10; mesh.visible=false;
  const set=lines=>{ const x=c.getContext('2d'); x.clearRect(0,0,cw,ch);
    x.fillStyle='rgba(28,28,30,.88)';
    const r=Math.min(36,ch/2); x.beginPath(); x.roundRect(2,2,cw-4,ch-4,r); x.fill();
    x.fillStyle='#f5f5f7'; x.textAlign='center'; x.textBaseline='middle';
    const fs=lines.length>1?44:52; x.font=`600 ${fs}px ${UI}`;
    lines.forEach((ln,i)=>x.fillText(ln,cw/2,ch/2+(i-(lines.length-1)/2)*(fs+14),cw-60));
    tex.needsUpdate=true; };
  return {mesh,set};
}
const seriesLabel=textPlane(.98,.12,1024,128);
seriesLabel.mesh.position.set(0,1.79,-1.25); carouselGroup.add(seriesLabel.mesh);
let seriesLabelUntil=0;
function showSeriesLabel(t){ seriesLabel.set([t]); seriesLabel.mesh.visible=true;
  seriesLabel.mesh.material.opacity=1; seriesLabelUntil=performance.now()+1600; }
function cfStep(now){
  const a=cf.anim; if(!a) return;
  const k=Math.min(1,(now-a.t0)/a.dur), e=1-Math.pow(1-k,3);      // iPad ease-out cubic
  cf.pos=a.from+(a.to-a.from)*e;
  if(k>=1){ cf.anim=null; cf.pos=a.to; cfNorm(); }
}
// Nearest-centre slots first, so the centred cover's texture is requested first.
const SLOT_ORDER=[0,-1,1,-2,2,-3,3,-4,4,-5,5,-6,6,-7,7];
function layoutCarousel(){
  const base=Math.round(cf.pos), seen=new Set();
  for(const s of SLOT_ORDER){
    const slot=slots[s+WIN], {g,mesh,body,shadow}=slot, k=base+s, o=k-cf.pos, ao=Math.abs(o);
    const idx=mod(k,Ncur()), item=cur().items[idx], n=item.key;
    // Small series: nearest copy of each issue only, never wrapping
    // duplicates on the board (SLOT_ORDER is nearest-first). Tap/hold use
    // the absolute k, so they stay correct at any series size.
    if(seen.has(idx)){ mesh.visible=body.visible=shadow.visible=false; mesh.userData.item=null; continue; }
    seen.add(idx);
    if(mesh.userData.item!==item){ mesh.userData.item=item; requestCover(item);
      const pages=item.r2?byN.get(item.r2)?.[3]:36, t=comicThick(pages), pt=pageTex(pages);
      body.scale.z=t; body.position.z=-(t/2+.0004);
      body.material[0].map=pt.fore; body.material[2].map=body.material[3].map=pt.top;
      const extra=t-comicThick(36);   // a thicker issue's shadow reaches a touch farther back
      shadow.scale.y=(SH_D+extra)/SH_D; shadow.position.z=(SH_FRONT-SH_BACK)/2-extra/2; }
    mesh.userData.k=k;
    const sg=Math.sign(o)||0, a=Math.min(ao,1);
    // x as v0.8.4: first cw*.82 then gap each (±7 edge still on the
    // 2.30 m board). v0.8.5 yaw kept: centre 0° (square-on), ±1 15°,
    // ±2 and beyond 30° toward the centre. v0.8.6 gentle V (David):
    // centre 0.07 m forward of the old row and 8% larger; neighbours
    // 0.11 m behind it at normal size, then 0.032 m farther back per
    // issue (~15° wings, ±7 about 0.30 m behind the centre, 95.8% size)
    // — a real V, half the original ~0.60 m depth. All continuous in ao,
    // so a comic grows and comes forward smoothly as it reaches centre.
    g.position.set(sg*(a*CW*.82+Math.max(0,ao-1)*GAP), SHELF_TOP,
                   CAR_Z+.07-a*.11-Math.max(0,ao-1)*.032);
    g.rotation.y=-clamp(o,-2,2)/2*30*Math.PI/180;
    g.scale.setScalar(1.08-a*.08-Math.max(0,Math.min(ao,WIN)-1)*.007);
    const tex=coverCache.get(n)?.tex||null;
    if(mesh.material.map!==tex){ mesh.material.map=tex; mesh.material.needsUpdate=true; }
    const dim=Math.min(.18,a*.06+Math.max(0,ao-1)*.02);
    const level=1-dim;
    if(tex) mesh.material.color.setScalar(level);
    else mesh.material.color.setHex(0x1c1c1e).multiplyScalar(level);  // dark placeholder
    body.material.forEach((m,i)=>m.color.setHex(BODY_COLS[i]).multiplyScalar(level));
    // Shadow eases off with the cover's dimming (centre strongest), and a
    // slot spinning past ±7 fades its shadow out rather than hanging it
    // off the end of the board.
    shadow.material.opacity=(1-dim*1.5)*clamp((WIN+.5-ao)/.4,0,1);
    mesh.visible=body.visible=shadow.visible=!(inspecting&&k===base);   // the held copy is in the hand
  }
  { const i=mod(Math.round(cf.pos),Ncur());
    if(i!==cf.shown){ if(cf.shown>=0) feelTick(); cf.shown=i; saveSeriesPos(); } }
}

// ================= Book spines under the shelf (v0.9.6) =================
// David, Dec 12, 2026: "Let's add a row of book spines beneath the shelf
// similar to my iPad comic shelf so that I can select series that way.
// And when I select one, give it an animation like the book is selected."
// The iPad row is real (comic-shelf-fix src/shelf.js volShelfHTML +
// style.css .volshelf/.spine, v30-v35) and this follows it: one book per
// series standing on its own dark wood plank, nearly black body (the
// accent mixed 94% toward black), cylindrical shading (dark edges,
// lighter centre), thin raised accent bands near top and bottom, title
// only (no count, no vol/years) in big vertical type reading top to
// bottom, near-white tint of the accent, the same per-genre display faces
// and alias map, width 50-90 iPad px by sqrt(issue count), heights within
// a few mm, 5 px gaps, and a book that slides out and tips toward you
// when picked (iPad PULL_MS 220 before the volume opens). Two honest
// differences: the iPad samples each accent from that volume's first
// cover, which VR does not have for unconnected/undownloaded Drive series
// (and fetching every cover to tint a band would be silly), so the accent
// is a stable hashed cloth colour per series; and in VR the picked book
// STAYS pulled out, because the shelf above is that series — the physical
// pull-out is the indicator, no glow or box (David removed those).
// Order is the shelf's own order (Uncanny first, then Drive alphabetical)
// so the thumbstick flick and the row always agree. The row is a child of
// carouselGroup: it moves and turns with the shelf, and the reader hides
// it with the rest of the shelf. Books are never shrunk to fit — about
// 15-25 readable books show across the 2.30 m plank (clipped at the ends
// like the iPad's scroll row) and a sideways drag on the books slides the
// rest into view, with a little momentum. Before Drive is connected the
// one Uncanny book sits pulled out in the middle, so the shelf does not
// look broken and the row is there to find.
const SPINE_H=.345, SPINE_BOTTOM=.740, SPINE_FRONT=-1.14, SPINE_DEPTH=.21;
const SPINE_VIEW=1.11, SPINE_GAP=.008, SPINE_PULL=.068;   // front flush with the board above
const spinePlank=new THREE.Mesh(new THREE.BoxGeometry(2.30,.035,.30),
  [boardMat,boardMat,boardTop,boardTop,boardMat,boardMat]);
spinePlank.position.set(0,SPINE_BOTTOM-.0175,-1.29);
spinePlank.castShadow=true; spinePlank.receiveShadow=true; carouselGroup.add(spinePlank);
const spineRowGroup=new THREE.Group(); carouselGroup.add(spineRowGroup);
// Row ends clip at the plank like the iPad scroll container; the planes
// are re-aimed every frame, so clipping follows the movable shelf.
const spineClip=[new THREE.Plane(new THREE.Vector3(1,0,0),SPINE_VIEW),
                 new THREE.Plane(new THREE.Vector3(-1,0,0),SPINE_VIEW)];
// __PURE_SPINE_LOGIC_START__
const spineWidthPx=n=>Math.round(clamp(50+Math.sqrt(Math.max(0,n-1))*9,50,90));  // iPad spineW
function spineRowClamp(offset,total,view){
  return total<=view*2?-total/2:clamp(offset,view-total,-view);
}
function spineEnsureOffset(offset,left,width,total,view){
  const m=.02;
  if(offset+left<-view+m) offset=-view+m-left;
  if(offset+left+width>view-m) offset=view-m-left-width;
  return spineRowClamp(offset,total,view);
}
// One book's pull: ease-out cubic (the carousel's ease), a small extra
// travel mid-pull, and a tip toward David that settles flat — a book
// being pulled off a shelf, not a button lighting up.
function spinePullAt(a,now){
  const k=clamp((now-a.t0)/a.dur,0,1), e=1-Math.pow(1-k,3), s=Math.sin(Math.PI*k);
  return {pull:a.from+(a.to-a.from)*e+(a.bump||0)*s, tilt:(a.tilt||0)*s, done:k>=1};
}
// __PURE_SPINE_LOGIC_END__
const hashN=t=>{ let h=2166136261; for(const ch of String(t)) h=Math.imul(h^ch.charCodeAt(0),16777619); return h>>>0; };
const hexRGB=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));
const mixHex=(c,t,k)=>'#'+c.map((v,i)=>Math.round(v+(t[i]-v)*k).toString(16).padStart(2,'0')).join('');
const relLum=([r,g,b])=>{ const f=v=>{ v/=255; return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4); };
  return .2126*f(r)+.7152*f(g)+.0722*f(b); };
const contrast=(a,b)=>{ const x=relLum(a),y=relLum(b); return (Math.max(x,y)+.05)/(Math.min(x,y)+.05); };
function liftAccent(hex,body){ const B=hexRGB(body), c=hexRGB(hex); let k=0,out=hex;
  while(contrast(hexRGB(out),B)<5&&k<1){ k+=.06; out=mixHex(c,[255,255,255],Math.min(1,k)); } return out; }
const SPINE_ACCENTS=['#c8242a','#2470c8','#d9a321','#14919b','#6c4ac8','#2e8b57',
  '#d96c27','#b83a6e','#8b98a5','#3155a4','#a63d2a','#1f7a6d'];
// iPad spine typography (shelf.js): display faces that evoke a genre,
// never a copy of a logo; loaded in index.html, system bold if they fail.
const SPINE_FONTS={bangers:{f:'Bangers',s:1.18,ls:.06},bungee:{f:'Bungee',s:.9,ls:.02,sk:1},
  lucky:{f:'Luckiest Guy',s:1,ls:.04},ops:{f:'Black Ops One',s:1,ls:.05},
  creep:{f:'Creepster',s:1.15,ls:.05},cinzel:{f:'Cinzel Decorative',s:.95,ls:.06,w:700},
  orb:{f:'Orbitron',s:.86,ls:.05,w:800,up:1},marker:{f:'Permanent Marker',s:1,ls:.02}};
const SPINE_RULES=[[/spider|venom|web[- ]?(head|slinger)|daredevil|deadpool/i,'bangers'],
  [/x-?men|x-?force|x-?factor|mutant|wolverine|excalibur|new mutants|avengers/i,'bungee'],
  [/fantastic four|hulk|thor\b|captain|iron man|incredible|silver surfer/i,'lucky'],
  [/batman|detective|gotham|nightwing|hellboy|sandman|hellblazer|lucifer|swamp thing|preacher|dracula|conan/i,'cinzel'],
  [/walking dead|zombie|creep|horror|vampire|tomb|hollow|haunt|crypt|ghost|night(fall|mare)/i,'creep'],
  [/star|space|galax|wars|trek|planet|cyber|robot|transform|moon|saga|alien|ronin|atlas/i,'orb'],
  [/punisher|g\.?i\.?|war\b|soldier|sgt|tide|commando|black ops|nick fury/i,'ops'],
  [/transmet|y the last|scott pilgrim|street|punk|road|paper|ember/i,'marker']];
const SPINE_FB=['bangers','bungee','lucky','ops','orb','marker','cinzel'];
function spineStyle(name){ for(const [re,k] of SPINE_RULES) if(re.test(name)) return k;
  return SPINE_FB[hashN(name+'f')%SPINE_FB.length]; }
const SPINE_ALIASES={asm:'Amazing Spider-Man',tasm:'The Amazing Spider-Man',usm:'Ultimate Spider-Man',
  ssm:'Spectacular Spider-Man',psm:'Peter Parker, Spider-Man',uxm:'Uncanny X-Men',xm:'X-Men',xmen:'X-Men',
  'x men':'X-Men',ff:'Fantastic Four',tmnt:'Teenage Mutant Ninja Turtles',jla:'Justice League of America',
  jsa:'Justice Society of America',gotg:'Guardians of the Galaxy',tec:'Detective Comics',ih:'Incredible Hulk',
  dd:'Daredevil',ww:'Wonder Woman',bprd:'B.P.R.D.',twd:'The Walking Dead',gl:'Green Lantern'};
function spineName(name){ const base=String(name).replace(/\s*\bvol(?:ume)?\.?\s*\d+\b/i,'').trim();
  const k=base.toLowerCase().replace(/[.\s_-]+/g,' ').trim();
  return SPINE_ALIASES[k]||SPINE_ALIASES[k.replace(/ /g,'')]||base; }
function spineTexture(sr,px,width){
  const H=768, W=Math.max(96,Math.round(width/SPINE_H*H)), name=spineName(sr.name);
  const raw=SPINE_ACCENTS[hashN(sr.name+'a')%SPINE_ACCENTS.length];
  const body=mixHex(hexRGB(raw),[0,0,0],.94), acc=liftAccent(raw,body);
  const ink=mixHex(hexRGB(acc),[255,255,255],.85);
  const tex=canvasTexture(W,H,(x)=>{
    x.fillStyle=body; x.fillRect(0,0,W,H);
    const g=x.createLinearGradient(0,0,W,0);          // iPad cylindrical shading, same stops
    [[0,'rgba(0,0,0,.62)'],[.09,'rgba(0,0,0,.28)'],[.32,'rgba(255,255,255,.07)'],
     [.50,'rgba(255,255,255,.11)'],[.68,'rgba(255,255,255,.07)'],[.91,'rgba(0,0,0,.28)'],
     [1,'rgba(0,0,0,.62)']].forEach(([p,c])=>g.addColorStop(p,c));
    x.fillStyle=g; x.fillRect(0,0,W,H);
    const sheen=x.createLinearGradient(0,0,0,H*.30);
    sheen.addColorStop(0,'rgba(255,255,255,.05)'); sheen.addColorStop(1,'rgba(255,255,255,0)');
    x.fillStyle=sheen; x.fillRect(0,0,W,H*.30);
    for(const by of [42,H-52]){                        // raised accent bands
      x.fillStyle=acc; x.globalAlpha=.9; x.fillRect(W*.08,by,W*.84,10); x.globalAlpha=1;
      x.fillStyle='rgba(255,255,255,.35)'; x.fillRect(W*.08,by,W*.84,3);
      x.fillStyle='rgba(0,0,0,.35)'; x.fillRect(W*.08,by+7,W*.84,3);
    }
    const F=SPINE_FONTS[spineStyle(name+' '+sr.name)];
    let title=F.up?name.toUpperCase():name;
    let fs=clamp((px-12)*.62,16,36)*F.s*H/220;         // iPad title size, at VR scale
    const setFont=()=>{ x.font=`${F.w||400} ${fs}px '${F.f}',${UI}`;
      try{ x.letterSpacing=(F.ls*fs)+'px'; }catch(e){} };
    setFont();
    const avail=H-182;                                 // between the bands, iPad padding
    if(x.measureText(title).width>avail){              // long titles shrink before ellipsis
      fs=Math.max(38,fs*avail/x.measureText(title).width); setFont();
      if(x.measureText(title).width>avail){
        while(title.length>4&&x.measureText(title+'…').width>avail) title=title.slice(0,-1).trimEnd();
        title+='…';
      }
    }
    x.save(); x.translate(W/2,H/2); x.rotate(Math.PI/2);   // vertical-rl: reads top to bottom
    if(F.sk) x.transform(1,0,-.12,1,0,0);
    x.textAlign='center'; x.textBaseline='middle';
    x.shadowColor='rgba(0,0,0,.75)'; x.shadowBlur=10;
    x.fillStyle=ink; x.fillText(title,0,0); x.fillText(title,0,0);
    x.restore();
  });
  return {tex,body};
}
let spineBooks=[], spineTotal=0, spineOffset=0, spineVel=0, spineOffsetAnim=null;
let spineSelected=0, pendingSpineSelect=null;
function rebuildSpines(keepOffset){
  for(const b of spineBooks){ spineRowGroup.remove(b.g); b.mesh.geometry.dispose();
    b.mesh.material.forEach(m=>m.dispose()); b.tex.dispose(); }   // shared page texture stays
  spineBooks=[]; spineVel=0; spineOffsetAnim=null; pendingSpineSelect=null;
  spineSelected=clamp(si,0,seriesList.length-1);
  let left=0;
  seriesList.forEach((sr,idx)=>{
    const px=spineWidthPx(sr.items.length), width=px*SPINE_H/220;
    const h=SPINE_H-(hashN(sr.name+'h')%4)*.0016, {tex,body}=spineTexture(sr,px,width);
    const dark=new THREE.Color(body).multiplyScalar(2.2);   // covers a touch lighter than the spine
    const side=()=>new THREE.MeshBasicMaterial({color:dark,clippingPlanes:spineClip});
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(width,h,SPINE_DEPTH),[
      side(),side(),
      new THREE.MeshBasicMaterial({map:pageTex(36).top,color:0xd8c9a8,clippingPlanes:spineClip}),
      new THREE.MeshBasicMaterial({color:0x141210,clippingPlanes:spineClip}),
      new THREE.MeshBasicMaterial({map:tex,clippingPlanes:spineClip}), side()]);
    mesh.position.y=h/2; mesh.userData.spine=idx;
    const g=new THREE.Group(); g.add(mesh); spineRowGroup.add(g);
    spineBooks.push({g,mesh,tex,idx,left,width,pull:idx===spineSelected?1:0,tilt:0,anim:null});
    left+=width+SPINE_GAP;
  });
  spineTotal=spineBooks.length?left-SPINE_GAP:0;
  if(!keepOffset){ spineOffset=spineRowClamp(-SPINE_VIEW,spineTotal,SPINE_VIEW);
    const b=spineBooks[spineSelected];
    if(b) spineOffset=spineEnsureOffset(spineOffset,b.left,b.width,spineTotal,SPINE_VIEW); }
  spineOffset=spineRowClamp(spineOffset,spineTotal,SPINE_VIEW);
  layoutSpines();
}
function layoutSpines(){
  for(const b of spineBooks){
    const x=spineOffset+b.left+b.width/2;
    b.g.position.set(x,SPINE_BOTTOM,SPINE_FRONT-SPINE_DEPTH/2+b.pull*SPINE_PULL);
    b.g.rotation.x=b.tilt;
    b.mesh.visible=x+b.width/2>-SPINE_VIEW&&x-b.width/2<SPINE_VIEW;
  }
}
function setSpineSelected(idx,ensure){
  spineSelected=idx; const now=performance.now();
  for(const b of spineBooks){
    const to=b.idx===idx?1:0;
    if(Math.abs(b.pull-to)<.001&&!b.anim) continue;
    b.anim={from:b.pull,to,t0:now,dur:to?460:380,tilt:to?.10:0,bump:to?.08:0};
  }
  const b=spineBooks[idx];
  if(ensure&&b){ const to=spineEnsureOffset(spineOffset,b.left,b.width,spineTotal,SPINE_VIEW);
    if(Math.abs(to-spineOffset)>.001){ spineVel=0;
      spineOffsetAnim={from:spineOffset,to,t0:now,dur:420}; } }
}
function selectSpine(idx){
  const b=spineBooks[idx]; if(!b) return;
  feelBook();
  if(idx===si&&!pendingSpineSelect){        // already on the shelf: pull it a little farther and settle
    spineSelected=idx;
    b.anim={from:b.pull,to:1,t0:performance.now(),dur:400,tilt:.08,bump:.24}; return; }
  setSpineSelected(idx,true);
  // The book is visibly on its way out before the covers change (iPad
  // waits its full 220 ms; 180 here keeps browsing snappy), and the pull
  // itself finishes in 460 ms. No series label: the title is on the book.
  pendingSpineSelect={idx,at:performance.now()+180};
}
function spineStep(now,dt){
  carouselGroup.updateMatrixWorld();
  spineClip[0].set(new THREE.Vector3(1,0,0),SPINE_VIEW).applyMatrix4(carouselGroup.matrixWorld);
  spineClip[1].set(new THREE.Vector3(-1,0,0),SPINE_VIEW).applyMatrix4(carouselGroup.matrixWorld);
  if(pendingSpineSelect&&now>=pendingSpineSelect.at){
    const idx=pendingSpineSelect.idx; pendingSpineSelect=null;
    if(carouselGroup.visible) applySeries(idx,true);
    else setSpineSelected(si,false);         // opened an issue meanwhile: never switch under the reader
  }
  if(spineOffsetAnim){ const a=spineOffsetAnim, k=clamp((now-a.t0)/a.dur,0,1);
    spineOffset=a.from+(a.to-a.from)*(1-Math.pow(1-k,3));
    if(k>=1) spineOffsetAnim=null; }
  else if(spineVel&&gesture?.type!=='spines'){
    spineOffset=spineRowClamp(spineOffset+spineVel*dt,spineTotal,SPINE_VIEW);
    spineVel*=Math.exp(-3*dt); if(Math.abs(spineVel)<.01) spineVel=0; }
  for(const b of spineBooks) if(b.anim){ const r=spinePullAt(b.anim,now);
    b.pull=r.pull; b.tilt=r.tilt;
    if(r.done){ b.pull=b.anim.to; b.tilt=0; b.anim=null; } }
  layoutSpines();
}
// Nearest visible book under the ray (raycaster already aimed); the clipped
// ends are not clickable, so a hit has to land inside the plank.
function spineHit(){
  carouselGroup.updateMatrixWorld();
  for(const h of raycaster.intersectObjects(spineBooks.filter(b=>b.mesh.visible).map(b=>b.mesh),false))
    if(Math.abs(carouselGroup.worldToLocal(h.point.clone()).x)<=SPINE_VIEW+.01) return h;
  return null;
}
rebuildSpines();
// Display faces arrive after first paint; redraw the titles once they are in.
if(document.fonts?.load) Promise.all(Object.values(SPINE_FONTS)
    .map(F=>document.fonts.load(`${F.w||400} 60px '${F.f}'`)))
  .then(()=>{ const redraw=()=>(pendingSpineSelect||spineBooks.some(b=>b.anim))
      ?setTimeout(redraw,500):rebuildSpines(true); redraw(); }).catch(()=>{});

// v0.9.9 cover wall state (implementation after the reader, below): a
// separate temporary view David deliberately opens — never a replacement
// for the carousel, which stays the default and unchanged.
let wallOpen=false, readerFromWall=false, wallLoading=false;
const wallGroup=new THREE.Group(); wallGroup.visible=false; scene.add(wallGroup);

// No move handle to look at: the wood board itself is grabbed to move the shelf.

// --- Hold-to-inspect copy: real-ish comic with its back cover, in the hand ---
const IW=.20, IH=.31;
const pagesMat=mat(0xe9e2d2,{roughness:.95});
const inspectFront=new THREE.MeshBasicMaterial({color:0x1c1c1e});
const inspectBack=new THREE.MeshBasicMaterial({color:0x1c1c1e});
const inspectMesh=new THREE.Mesh(new THREE.BoxGeometry(IW,IH,.007),
  [pagesMat,mat(0x3a3a3c),pagesMat,pagesMat,inspectFront,inspectBack]);
inspectMesh.visible=false; scene.add(inspectMesh);
let inspectBackN=0, inspectBackTex=null;
function startInspect(controller,item){
  inspecting=item; const n=item.r2||0;
  const tex=requestCover(item).tex;
  inspectFront.map=tex; inspectFront.color.setHex(tex?0xffffff:0x1c1c1e); inspectFront.needsUpdate=true;
  // Drive issues: front cover only, dark back (no PDF download to inspect).
  if(!n){ inspectBackN=0; inspectBack.map=null; inspectBack.color.setHex(0x1c1c1e); inspectBack.needsUpdate=true; }
  else if(inspectBackN!==n){
    inspectBackN=n; inspectBack.map=null; inspectBack.color.setHex(0x1c1c1e); inspectBack.needsUpdate=true;
    coverLoader.load(`covers/xmen-${n}-back.jpg`,t=>{
      t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=MAX_ANISO;
      if(inspectBackN!==n){ t.dispose(); return; }
      if(inspectBackTex) inspectBackTex.dispose();
      inspectBackTex=t; inspectBack.map=t; inspectBack.color.setHex(0xffffff); inspectBack.needsUpdate=true;
    },undefined,()=>{});
  }
  controller.add(inspectMesh);
  inspectMesh.position.set(0,.02,-.42); inspectMesh.rotation.set(-.12,0,0); inspectMesh.scale.setScalar(1);
  inspectMesh.visible=true;
}
function endInspect(){
  inspecting=null; inspectMesh.visible=false; scene.add(inspectMesh);
}

// --- Reader v0.7: just the comic and two edge handles, now much wider ---
// Pages are one column behind a fixed viewport (clipping planes), lazy-loaded
// in a small window around the scroll position. Drag the page or use the
// thumbstick to scroll continuously; drag a small handle on either edge to
// make the issue wider/narrower; hold the controller grip while pointing at
// the comic to move it (thumbstick while holding pushes/pulls and turns it);
// B goes back. No title, buttons, or progress track (David, Dec 11).
// Position, width and scroll are remembered. Page assets stay code-gated.
const pageCount=()=>reader.total||1;   // R2 count, or logical pdf.js pages
const scrollKey=it=>it.r2?'shelfScroll'+it.r2:'shelfScroll-d-'+it.id;
const READER_HOME={x:0,y:1.36,z:-1.02,ry:0,rx:0,width:.545};
// v0.9.15 (David, Dec 12): reclined reading — a second reader position
// tilted up for the couch or bed. Upright is exactly the old saved place
// (and the default); each posture remembers its own transform.
const RECLINED_TILT=.70, POSTURE_HOLD_MS=650;   // ~40 degrees; hold A/X this long
const readerSaved=stored('shelfReaderPlace',READER_HOME);
const savedUpright=clampReaderPlace(readerSaved.upright||readerSaved,false);
const savedReclined=readerSaved.reclined?clampReaderPlace(readerSaved.reclined,true):null;
const savedPosture=readerSaved.posture==='reclined'&&savedReclined?'reclined':'upright';
const readerGroup=new THREE.Group(); readerGroup.rotation.order='YXZ';   // yaw, then tilt
applyReaderPlace(savedPosture==='reclined'?savedReclined:savedUpright);
readerGroup.visible=false; scene.add(readerGroup);
const VIEW_Y=.04, PAGE_RATIO=.83/.545, PAGE_GAP=.018;
const WIDTH_MIN=.30, WIDTH_MAX=1.20;   // v0.7 (David): was .72, now 1.20 m
const SPREAD_WIDTH_MIN=.50, SPREAD_WIDTH_MAX=1.70, SPREAD_GAP=.006;
// v0.9.13 (David): whole-page can be dragged a little bigger, 1.20 ->
// 1.45 m tall. Its single/spread widths are remembered separately from
// scrolling, so a big whole page never enlarges the scrolling reader.
const WHOLE_MAX_H=1.45, WHOLE_SINGLE_MAX=WHOLE_MAX_H/PAGE_RATIO;
const WHOLE_SPREAD_MAX=2*WHOLE_SINGLE_MAX+SPREAD_GAP;
const OVERSCROLL=.35;   // v0.9: deliberate scroll past the end, in row strides
// __PURE_READER_LOGIC_START__
// Facing pages. The source PDFs are themselves two-page sheets: front cover
// alone, then (2,3), (4,5), ... and, for the usual even page count, the back
// cover alone (36 pages = 1 + 17 spreads + 36). That is also the physical
// pairing for narrow-sheet Drive PDFs (inside front faces the next page).
// An odd count has no separate back cover to isolate, so its last two pages
// stay a spread rather than inventing a gap.
function rowsFor(total){
  total=Math.max(1,total|0); if(total===1) return [[1]];
  const rows=[[1]], last=total%2===0?total-1:total;
  for(let pg=2;pg<=last;pg+=2) rows.push(pg+1<=last?[pg,pg+1]:[pg]);
  if(total%2===0) rows.push([total]);
  return rows;
}
// Scroll is saved in single-page strides whatever mode David read in, so a
// place survives toggling and reopening. These convert the viewport top
// between single-page strides and spread-row strides (same page height).
function singleToRow(v,total){
  const rows=rowsFor(total), p=clamp(Math.floor(v),0,total-1);
  const ri=rows.findIndex(r=>r.includes(p+1));
  return (ri<0?rows.length-1:ri)+(v-Math.floor(v));
}
function rowToSingle(v,total){
  const rows=rowsFor(total), ri=clamp(Math.floor(v),0,rows.length-1);
  return rows[ri][0]-1+(v-Math.floor(v));
}
function overscrollReached(v,max,hasNext){ return !!hasNext&&v>=max+OVERSCROLL-1e-6; }
// v0.9.12 whole-page mode: one row (one page, or the current spread when
// spreads are on), fitted whole. Entering it picks the row at the centre
// of the scrolling viewport; a page turn moves exactly one row, and one
// more deliberate next on the last row is the next-issue flow.
function wholeRowAt(v,rowCount,view,stride){
  if(v<=0) return 0;   // the cover stays the cover, however small the issue
  return clamp(Math.floor(v+(view/2)/stride),0,Math.max(0,rowCount-1)); }
function wholeFitScale(pageHeight,maxH=WHOLE_MAX_H){ return Math.min(1,maxH/Math.max(.001,pageHeight)); }
function readerWidthLimits(whole,spread){
  return spread?[SPREAD_WIDTH_MIN,whole?WHOLE_SPREAD_MAX:SPREAD_WIDTH_MAX]
               :[WIDTH_MIN,whole?WHOLE_SINGLE_MAX:WIDTH_MAX]; }
function clampReaderWidth(w,whole,spread){ const [a,b]=readerWidthLimits(whole,spread); return clamp(w,a,b); }
// Migration from v0.9.12, where whole-page was the scrolling width fitted
// to 1.20 m tall: start at exactly that displayed size, not suddenly bigger.
function oldWholeWidth(w,spread){
  const page=spread?(w-SPREAD_GAP)/2:w;
  return w*wholeFitScale(page*PAGE_RATIO,1.20); }
function pageTurn(row,dir,rowCount){
  row=clamp(Math.round(row),0,Math.max(0,rowCount-1));
  if(dir>0&&row>=rowCount-1) return {row,nextIssue:true};
  return {row:clamp(row+(dir>0?1:-1),0,Math.max(0,rowCount-1)),nextIssue:false}; }
// v0.9.15 reclined reading. A place is {x,y,z,ry,rx}: yaw then pitch
// (YXZ), rx positive tips the top of the comic back over David so the
// page faces a reclined gaze. Upright always has rx 0 — the old reader,
// untouched. Clamps keep either posture inside the 4 m ray and out of
// the floor/ceiling, however a saved value was mangled.
function clampReaderPlace(t,reclined){
  const n=(v,d)=>Number.isFinite(v)?v:d;
  const ry=Math.atan2(Math.sin(n(t?.ry,0)),Math.cos(n(t?.ry,0)));
  return {x:clamp(n(t?.x,0),-2.5,2.5), y:clamp(n(t?.y,1.36),.45,2.35),
    z:clamp(n(t?.z,-1.02),-3.2,1.5), ry,
    rx:reclined?clamp(n(t?.rx,RECLINED_TILT),.12,1.20):0}; }
// First reclined use in the headset: keep the direction David already
// reads in (head -> upright comic, horizontally), put the comic on a
// ~40-degree gaze from his actual head at about his usual distance, and
// face it at him — higher and a touch nearer, never stranded. From the
// landing page (no head yet) it lifts the upright spot and tilts it.
function defaultReclinedPlace(up,head){
  if(!head||![head.x,head.y,head.z].every(Number.isFinite)){
    const nx=Math.sin(up.ry||0), nz=Math.cos(up.ry||0);   // toward the viewer
    return clampReaderPlace({x:up.x+nx*.18,y:up.y+.48,z:up.z+nz*.18,
      ry:up.ry||0,rx:RECLINED_TILT},true); }
  let dx=up.x-head.x, dz=up.z-head.z; const flat=Math.hypot(dx,dz);
  if(flat<.05){ dx=-Math.sin(up.ry||0); dz=-Math.cos(up.ry||0); }
  else { dx/=flat; dz/=flat; }
  const d=clamp(Math.hypot(up.x-head.x,up.y-head.y,up.z-head.z),.80,1.20);
  return clampReaderPlace({x:head.x+dx*d*Math.cos(RECLINED_TILT),
    y:head.y+d*Math.sin(RECLINED_TILT), z:head.z+dz*d*Math.cos(RECLINED_TILT),
    ry:Math.atan2(-dx,-dz), rx:RECLINED_TILT},true); }
// Grip-moving a reclined comic re-aims its tilt at David's head, so
// placing it higher or lower is also how the tilt is adjusted.
function reclinedTiltFor(t,head){
  if(!head) return clamp(Number.isFinite(t?.rx)?t.rx:RECLINED_TILT,.12,1.20);
  return clamp(Math.atan2(t.y-head.y,Math.max(.15,Math.hypot(t.x-head.x,t.z-head.z))),.12,1.20); }
function lerpReaderPlace(a,b,k){
  let dry=(b.ry||0)-(a.ry||0); dry=Math.atan2(Math.sin(dry),Math.cos(dry));
  const m=(u,v)=>u+(v-u)*k;
  return {x:m(a.x,b.x),y:m(a.y,b.y),z:m(a.z,b.z),ry:(a.ry||0)+dry*k,rx:m(a.rx||0,b.rx||0)}; }
// __PURE_READER_LOGIC_END__
function applyReaderPlace(t){ readerGroup.position.set(t.x,t.y,t.z);
  readerGroup.rotation.set(t.rx||0,t.ry||0,0); }
function currentReaderPlace(){ return {x:readerGroup.position.x,y:readerGroup.position.y,
  z:readerGroup.position.z,ry:readerGroup.rotation.y,rx:readerGroup.rotation.x}; }
function headPlace(){
  if(!renderer.xr.isPresenting) return null;
  const p=new THREE.Vector3(); renderer.xr.getCamera().getWorldPosition(p);
  return {x:p.x,y:p.y,z:p.z}; }
let postureAnim=null;
function rawPageW(){ return reader.spread?(reader.width-SPREAD_GAP)/2:reader.width; }
function scrollingRawPageW(){ return reader.spread?(reader.spreadWidth-SPREAD_GAP)/2:reader.singleWidth; }
function syncReaderWidth(){
  reader.width=reader.whole?(reader.spread?reader.wholeSpreadWidth:reader.wholeSingleWidth)
                           :(reader.spread?reader.spreadWidth:reader.singleWidth); }
function fitScale(){ return reader.whole?wholeFitScale(rawPageW()*PAGE_RATIO):1; }
function pageW(){ return rawPageW()*fitScale(); }
function displayWidth(){ return reader.width*fitScale(); }
function readerRows(){ return reader.spread?rowsFor(pageCount())
  :Array.from({length:pageCount()},(_,i)=>[i+1]); }
function canonicalScroll(v=reader.scroll){
  return reader.spread?rowToSingle(clamp(v,0,maxScroll()),pageCount()):clamp(v,0,maxScroll()); }
// Viewport height: unchanged .84 m up to the old .72 m max, then grows
// .75 m per extra metre of width, reaching 1.20 m at full width. A fixed
// .84 m would show under half a 1.83 m-tall page; scaling it in full
// proportion would run floor-to-ceiling. At 1.20 x 1.20 m about two-thirds
// of a page shows, so continuous scrolling still has somewhere to go.
const scrollViewH=()=>Math.min(1.20,.84+Math.max(0,scrollingRawPageW()-.72)*.75);   // per-page width, so spreads keep the single-page viewport feel
const viewH=()=>reader.whole?pageW()*PAGE_RATIO+.004:scrollViewH();   // whole: the full fitted page/spread, no neighbours
const clipTop=new THREE.Plane(new THREE.Vector3(0,-1,0),1);
const clipBottom=new THREE.Plane(new THREE.Vector3(0,1,0),1);
const pagePool=[];
for(let i=0;i<12;i++){   // up to a few two-page rows, plus small-width rows
  const m=new THREE.Mesh(new THREE.PlaneGeometry(1,1),
    new THREE.MeshBasicMaterial({color:0x1c1c1e,clippingPlanes:[clipTop,clipBottom]}));
  m.position.z=.002; m.visible=false; m.userData.page=0; readerGroup.add(m); pagePool.push(m);
}
// Subtle width handles on the comic's edges, with generous invisible hit
// planes so a controller ray can catch them without precision aiming.
// v0.8.1 (David): the visible bars are NOT persistent — shown on open,
// they fade out after a few idle seconds; pointing near an edge or using
// a handle brings it back. The opacity-0 hit planes stay live the whole
// time, so a handle can still be grabbed even while faded out.
const edgeHandles=[];
for(const side of [-1,1]){
  const g=new THREE.Group(); g.position.y=VIEW_Y; g.position.z=.008; readerGroup.add(g);
  const bar=new THREE.Mesh(new THREE.CapsuleGeometry(.008,.13,6,12),
    new THREE.MeshBasicMaterial({color:0x8e8e93,transparent:true,opacity:0}));
  bar.visible=false;
  g.add(bar);
  const hit=new THREE.Mesh(new THREE.PlaneGeometry(.09,.34),
    new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false}));
  hit.userData.side=side; g.add(hit);
  edgeHandles.push({g,hit,bar,side,fade:0,until:0});
}
const savedSingleWidth=clamp(readerSaved.width||READER_HOME.width,WIDTH_MIN,WIDTH_MAX);
const savedSpreadWidth=clamp(readerSaved.spreadWidth||Math.min(1.50,savedSingleWidth*2),SPREAD_WIDTH_MIN,SPREAD_WIDTH_MAX);
const savedWholeSingleWidth=clampReaderWidth(readerSaved.wholeSingleWidth||oldWholeWidth(savedSingleWidth,false),true,false);
const savedWholeSpreadWidth=clampReaderWidth(readerSaved.wholeSpreadWidth||oldWholeWidth(savedSpreadWidth,true),true,true);
const reader={n:0,item:null,total:1,doc:null,ready:false,scroll:0,vel:0,shown:0,
  spread:!!readerSaved.spread, singleWidth:savedSingleWidth, spreadWidth:savedSpreadWidth,
  wholeSingleWidth:savedWholeSingleWidth, wholeSpreadWidth:savedWholeSpreadWidth,
  width:savedSingleWidth, error:false, stickHold:false, overAt:0,
  whole:!!readerSaved.whole, wholeOffset:0, pageArmed:true,
  posture:savedPosture, upright:savedUpright, reclined:savedReclined};   // v0.9.12 scrolling default; v0.9.15 upright default
syncReaderWidth();
function syncActivePosture(){   // edits save to the posture in use; an animation's middle never does
  if(postureAnim) return;
  reader[reader.posture]=clampReaderPlace(currentReaderPlace(),reader.posture==='reclined'); }
const readerPlaceExtra=()=>{ syncActivePosture();
  return {width:reader.singleWidth,spreadWidth:reader.spreadWidth,
    wholeSingleWidth:reader.wholeSingleWidth,wholeSpreadWidth:reader.wholeSpreadWidth,
    spread:reader.spread,whole:reader.whole,posture:reader.posture,
    upright:reader.upright,reclined:reader.reclined}; };
function updatePostureButton(){
  const b=document.querySelector('#posture');
  if(b) b.textContent=reader.posture==='reclined'?'Reader: reclined':'Reader: upright'; }
function finishPostureAnim(){
  if(!postureAnim) return; const t=postureAnim.to; postureAnim=null; applyReaderPlace(t); }
function setPosture(name){
  name=name==='reclined'?'reclined':'upright';
  finishPostureAnim(); syncActivePosture();
  if(name==='reclined'&&!reader.reclined)
    reader.reclined=defaultReclinedPlace(reader.upright,headPlace());
  reader.posture=name;
  const target={...reader[name]};
  if(readerGroup.visible&&renderer.xr.isPresenting){
    postureAnim={t0:performance.now(),dur:650,from:currentReaderPlace(),to:target};
    haptic(.2,25);   // a feel, no reader sound
  }else applyReaderPlace(target);
  savePlace('shelfReaderPlace',readerGroup,readerPlaceExtra());
  updatePostureButton();
}
function postureStep(now){
  if(!postureAnim) return;
  const k=clamp((now-postureAnim.t0)/postureAnim.dur,0,1), e=k*k*(3-2*k);
  applyReaderPlace(lerpReaderPlace(postureAnim.from,postureAnim.to,e));
  if(k>=1){ postureAnim=null;
    savePlace('shelfReaderPlace',readerGroup,readerPlaceExtra()); }
}
// Reader message (downloading / needs sign-in) — hidden while reading.
const readerMsg=textPlane(.68,.20,1024,300);
readerMsg.mesh.position.set(0,VIEW_Y,.03); readerGroup.add(readerMsg.mesh);
function showReaderMsg(lines){ readerMsg.set(lines); readerMsg.mesh.visible=true; readerMsg.mesh.material.opacity=1; }
// Passthrough dimming (David, Dec 11): a big translucent-black sphere around
// the viewer, reader only. The comic is unlit and opaque and writes depth
// first; the sphere is transparent, depth-tested, depthWrite off and drawn
// after (renderOrder 1, handles/message above it), so it darkens the room
// everywhere except where the issue is. Control (David, corrected Dec 11 —
// NOT thumbstick left/right, too easy to confuse with scroll): a little
// slider under the comic, click/drag its thumb or tap the track; left =
// clear, right = near black (.93), remembered. In immersive-ar transparent
// black composites over
// passthrough the same way; exact feel is a headset test.
let readerDim=clamp(parseFloat(localStorage.getItem('shelfReaderDim'))||0,0,.93);
const dimSphere=new THREE.Mesh(new THREE.SphereGeometry(9,32,20),
  new THREE.MeshBasicMaterial({color:0x000000,transparent:true,opacity:readerDim,
    side:THREE.BackSide,depthWrite:false}));
dimSphere.renderOrder=1; dimSphere.visible=false; dimSphere.position.set(0,1.6,0);
dimSphere.frustumCulled=false; scene.add(dimSphere);
for(const h of edgeHandles){ h.g.traverse(o=>o.renderOrder=5); }
const DIM_MAX=.93, DIM_TRACK=.34;
const dimSlider=new THREE.Group(); dimSlider.position.z=.012; readerGroup.add(dimSlider);
const dimTrack=new THREE.Mesh(new THREE.CapsuleGeometry(.0045,DIM_TRACK,4,10),
  new THREE.MeshBasicMaterial({color:0x8e8e93,transparent:true,opacity:0,depthWrite:false}));
dimTrack.rotation.z=Math.PI/2; dimSlider.add(dimTrack);
const dimThumb=new THREE.Mesh(new THREE.CircleGeometry(.017,28),
  new THREE.MeshBasicMaterial({color:0xf5f5f7,transparent:true,opacity:0,depthWrite:false}));
dimThumb.position.z=.004; dimSlider.add(dimThumb);
const dimHit=new THREE.Mesh(new THREE.PlaneGeometry(DIM_TRACK+.10,.08),
  new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false}));
dimSlider.add(dimHit); dimSlider.traverse(o=>o.renderOrder=6);
dimTrack.visible=false; dimThumb.visible=false;
let dimFade=0, dimUntil=0;   // v0.8.1: slider hides like the edge bars (hit plane stays live)
function setReaderDim(v,save){ readerDim=clamp(v,0,DIM_MAX);
  dimSphere.material.opacity=readerDim;
  dimThumb.position.x=(readerDim/DIM_MAX-.5)*DIM_TRACK;
  if(save) localStorage.setItem('shelfReaderDim',String(readerDim)); }
setReaderDim(readerDim,false);
const pageH=()=>pageW()*PAGE_RATIO;
const stride=()=>pageH()+PAGE_GAP;
const maxScroll=()=>reader.whole?Math.max(0,readerRows().length-1)
  :Math.max(0,((readerRows().length-1)*stride()+pageH()-viewH())/stride());
function setReaderWidth(w){
  reader.width=clampReaderWidth(w,reader.whole,reader.spread);
  if(reader.whole){ if(reader.spread) reader.wholeSpreadWidth=reader.width; else reader.wholeSingleWidth=reader.width; }
  else if(reader.spread) reader.spreadWidth=reader.width; else reader.singleWidth=reader.width;
  reader.scroll=reader.whole?clamp(Math.round(reader.scroll),0,maxScroll()):clamp(reader.scroll,0,maxScroll());
}
// v0.9.12 (David, Dec 12): "my preference is the scrolling but I'd like to
// sometimes see the whole page and then turn to the next page one at a
// time." Thumbstick click inside an issue toggles (free there — on the
// shelf it is the cover wall); a landing button sets it too. Scrolling
// stays the default. Whole-page respects the single/spread choice: one
// full page, or one full spread, at most 1.45 m tall (v0.9.13, David
// wanted the maximum a little bigger; separate whole-page widths). The row at the centre of the
// scrolling viewport is the page shown, and toggling straight back
// restores the exact scroll he left (a page turn clears that offset).
function updateReadingButton(){
  const b=document.querySelector('#reading');
  if(b) b.textContent=reader.whole?'Reading: whole page':'Reading: scrolling';
}
function setWhole(on){
  reader.whole=!!on; reader.vel=0; reader.stickHold=true; reader.pageArmed=false; syncReaderWidth();
  savePlace('shelfReaderPlace',readerGroup,readerPlaceExtra());
  updateReadingButton();
}
function toggleWhole(){
  if(!readerGroup.visible||!reader.ready) return;
  if(!reader.whole){
    const rows=readerRows(), row=wholeRowAt(reader.scroll,rows.length,scrollViewH(),stride());
    reader.wholeOffset=reader.scroll-row; reader.scroll=row; setWhole(true);
  }else{
    const row=clamp(Math.round(reader.scroll),0,Math.max(0,readerRows().length-1));
    setWhole(false);
    reader.scroll=clamp(row+reader.wholeOffset,0,maxScroll()); reader.wholeOffset=0;
  }
  layoutReader(performance.now());
}
function turnPage(dir){
  if(!readerGroup.visible||!reader.ready||!reader.whole) return;
  const t=pageTurn(reader.scroll,dir,readerRows().length);
  if(t.nextIssue){ if(nextReaderItem()) advanceToNextIssue(); return; }  // series end: nothing
  if(t.row!==Math.round(reader.scroll)){ reader.scroll=t.row; reader.wholeOffset=0; reader.vel=0;
    haptic(.18,20); }   // a feel, no sound (David removed reader scrolling sounds)
}
function settleOpenScroll(){
  if(reader.whole){   // a saved fractional scroll opens on its centre row
    reader.scroll=wholeRowAt(reader.scroll,readerRows().length,scrollViewH(),
      scrollingRawPageW()*PAGE_RATIO+PAGE_GAP);
    reader.wholeOffset=0;
  }
}
// v0.9 spreads: A (right) / X (left) toggles. No new on-screen control —
// David removed the reader chrome, and the fading handles/slider stay the
// only controls. Single and spread widths are remembered separately, so
// returning to single pages restores exactly the width he left.
function toggleSpread(){
  if(!readerGroup.visible||!reader.ready) return;
  const place=canonicalScroll();
  reader.spread=!reader.spread; reader.vel=0;
  syncReaderWidth();
  reader.scroll=clamp(reader.spread?singleToRow(place,pageCount()):place,0,maxScroll());
  if(reader.whole){ reader.scroll=clamp(Math.round(reader.scroll),0,maxScroll()); reader.wholeOffset=0; }
  savePlace('shelfReaderPlace',readerGroup,readerPlaceExtra());
  layoutReader(performance.now());
}
function nextReaderItem(){
  if(!reader.ready||!reader.item) return null;
  const items=cur().items, i=items.findIndex(it=>it.key===reader.item.key);
  return i>=0&&i<items.length-1?{item:items[i+1],index:i+1}:null;   // series end: nothing, never wrap
}
const scrollLimit=()=>maxScroll()+(nextReaderItem()?OVERSCROLL:0);
function advanceToNextIssue(){
  const nxt=nextReaderItem(); if(!nxt) return false;
  localStorage.setItem(scrollKey(reader.item),String(canonicalScroll(maxScroll())));
  cf.anim=null; cf.pos=nxt.index; cf.shown=-1; saveSeriesPos();   // B returns to the new issue
  gesture=null; reader.stickHold=true;   // a still-held thumbstick must not skip the cover
  openIssue(nxt.item,true); return true;
}
// Lazy page textures: at most 14 kept (two-page rows), only the window around the scroll.
const texCache=new Map();   // key -> {tex|null,failed}; Map order = LRU
function requestPage(page){
  const item=reader.item; if(!item||!reader.ready) return {tex:null};
  const key=item.key+'-'+page; let e=texCache.get(key);
  if(e){ texCache.delete(key); texCache.set(key,e); return e; }
  e={tex:null,failed:false}; texCache.set(key,e);
  if(!item.r2) userPdfStart();
  (async()=>{
    let t;
    if(item.r2){
      const r=await fetch(`pages/${item.r2}/${page}.jpg`,{headers:{'x-shelf-code':accessCode}});
      if(!r.ok) throw new Error('page '+r.status);
      const url=URL.createObjectURL(await r.blob());
      t=await new THREE.TextureLoader().loadAsync(url);
      URL.revokeObjectURL(url);
    }else{   // pdf.js composite render, as-is; uniform PAGE_RATIO stride
      const doc=reader.doc; if(!doc) throw new Error('no doc');
      t=new THREE.CanvasTexture(await doc.renderLogical(page));
    }
    t.colorSpace=THREE.SRGBColorSpace; t.anisotropy=MAX_ANISO;
    if(texCache.get(key)===e) e.tex=t; else t.dispose();
    if(reader.item===item&&reader.stageMsg){ reader.stageMsg=false; readerMsg.mesh.visible=false; }
  })().catch(err=>{ e.failed=true;
    // Never a silent blank again: name the stage that failed, in the headset.
    if(reader.item===item&&readerGroup.visible&&!reader.errShown){ reader.errShown=true; reader.stageMsg=false;
      showReaderMsg(['Page render failed.',String((err&&err.message)||err).slice(0,42),
        'Press B and reopen to retry.']); } })
  .finally(()=>{ if(!item.r2) userPdfEnd(); });
  while(texCache.size>14){
    const [k,v]=texCache.entries().next().value;
    if(k===key) break;
    texCache.delete(k); if(v.tex) v.tex.dispose();
  }
  return e;
}
function currentPage(){
  const rows=readerRows();
  const ri=reader.whole?clamp(Math.round(reader.scroll),0,rows.length-1)
    :clamp(Math.floor(reader.scroll+(viewH()/2)/stride()),0,rows.length-1);
  return rows[ri][0];
}
let saveAt=0;
function layoutReader(now){
  readerGroup.updateMatrixWorld();
  // Viewport clipping follows the issue wherever David moves it.
  clipTop.copy(new THREE.Plane(new THREE.Vector3(0,-1,0),VIEW_Y+viewH()/2)).applyMatrix4(readerGroup.matrixWorld);
  clipBottom.copy(new THREE.Plane(new THREE.Vector3(0,1,0),-(VIEW_Y-viewH()/2))).applyMatrix4(readerGroup.matrixWorld);
  for(const h of edgeHandles){ h.g.position.x=h.side*(displayWidth()/2+.028);
    // Handles stay at mid-height and grow a little past the old max, so
    // they stay easy to see and catch when a wide comic sits farther away.
    h.g.scale.setScalar(1+Math.max(0,displayWidth()-.72)*.5); }
  dimSlider.position.y=VIEW_Y-viewH()/2-.065;
  const rows=readerRows();
  const first=reader.whole?clamp(Math.round(reader.scroll),0,rows.length-1)
    :clamp(Math.floor(reader.scroll),0,rows.length-1);
  const rowCount=reader.whole?1:Math.ceil(viewH()/stride())+2;
  const wanted=reader.ready?rows.slice(first,first+rowCount).map((r,i)=>({row:first+i,pages:r})):[];
  if(reader.ready&&first>0) rows[first-1].forEach(pg=>requestPage(pg));          // prefetch above
  if(reader.ready&&first+rowCount<rows.length) rows[first+rowCount].forEach(pg=>requestPage(pg));
  const cells=[];
  for(const w of wanted) w.pages.forEach((pg,j)=>cells.push({row:w.row,pg,side:w.pages.length===2?(j?1:-1):0}));
  pagePool.forEach((m,i)=>{
    const cell=cells[i];
    if(!cell){ m.visible=false; m.userData.page=0; return; }
    m.visible=true; m.userData.page=cell.pg;
    const top=VIEW_Y+viewH()/2-(cell.row-reader.scroll)*stride();
    m.scale.set(pageW(),pageH(),1); m.position.y=top-pageH()/2;
    m.position.x=cell.side*(pageW()+SPREAD_GAP*fitScale())/2;   // a lone cover stays centred, never stretched
    const tex=requestPage(cell.pg).tex;
    if(m.material.map!==tex){ m.material.map=tex; m.material.needsUpdate=true; }
    m.material.color.setHex(tex?0xffffff:0x1c1c1e);
  });
  const pg=currentPage();
  reader.shown=pg; reader.error=false;
  if(reader.ready&&now-saveAt>600){ saveAt=now;
    localStorage.setItem(scrollKey(reader.item),String(canonicalScroll()));
    if(reader.item.r2) localStorage.setItem('shelfPage'+reader.item.r2,String(pg)); }
}
function openIssue(item,fromFlow=false){
  // fromFlow (v0.9): arriving by scrolling past the previous back cover
  // always starts this issue at its cover, replacing any older saved place
  // once it is ready — predictable reading order over a stale bookmark.
  feelOpen(fromFlow);
  finishPostureAnim(); applyReaderPlace(reader[reader.posture]);   // v0.9.15: last posture
  if(reader.doc){ reader.doc.destroy(); reader.doc=null; }
  reader.item=item; reader.n=item.r2||0; reader.vel=0; reader.shown=0; reader.error=false;
  reader.ready=false; reader.total=1; reader.scroll=0;
  readerMsg.mesh.visible=false; dimSphere.visible=true;
  // Controls shown on open, then fade after a few idle seconds (David).
  { const t=performance.now()+3500;
    for(const h of edgeHandles){ h.fade=1; h.until=t; } dimFade=1; dimUntil=t; }
  const saved=parseFloat(localStorage.getItem(scrollKey(item)));
  const want=fromFlow?0:(Number.isFinite(saved)?saved:(item.r2?Math.max(0,(+localStorage.getItem('shelfPage'+item.r2)||1)-1):0));
  carouselGroup.visible=false; wallGroup.visible=false; readerGroup.visible=true;
  if(item.r2){ reader.total=byN.get(item.r2)?.[3]||36; reader.ready=true;
    reader.scroll=clamp(reader.spread?singleToRow(want,pageCount()):want,0,maxScroll());
    settleOpenScroll(); layoutReader(performance.now()); return; }
  // Drive: IndexedDB PDF first, else one download Google -> headset.
  // David's pick wins the connection: stop a backfill download in flight
  // (that cover is simply retried when the queue resumes).
  backfillAbort?.abort(); userPdfStart();
  showReaderMsg(['Opening…']); layoutReader(performance.now());
  let lastPct=-1;
  reader.errShown=false; reader.stageMsg=true;
  driveOpenPdf(item,fr=>{ const pct=Math.round(fr*100);
      if(reader.item===item&&pct!==lastPct){ lastPct=pct; showReaderMsg(['Downloading… '+pct+'%']); } },
    st=>{ if(reader.item===item) showReaderMsg([st]); })
    .then(doc=>{ if(reader.item!==item||!readerGroup.visible){ doc.destroy(); return; }
      reader.doc=doc; reader.total=doc.total; reader.ready=true; reader.shown=0;
      reader.scroll=clamp(reader.spread?singleToRow(want,pageCount()):want,0,maxScroll());
      settleOpenScroll();
      // 'Rendering pages…' stays until the first page texture actually lands.
      return doc.upgradeCover().then(()=>{ const e=coverCache.get(item.key);
        if(e){ coverCache.delete(item.key); if(e.tex) e.tex.dispose(); }
        for(const sl of slots) if(sl.mesh.userData.item===item) sl.mesh.userData.item=null; });
    })
    .catch(e=>{ if(reader.item!==item) return;
      showReaderMsg(e instanceof DriveNeedsAuth
        ? ['Not downloaded yet.','Press B, exit, tap Connect','Google Drive, then reopen.']
        : ['Could not open this issue.',String(e.message||e).slice(0,42)]); })
    .finally(()=>userPdfEnd());
}
function closeReader(){
  if(reader.ready&&reader.item){
    localStorage.setItem(scrollKey(reader.item),String(canonicalScroll()));
    if(reader.item.r2) localStorage.setItem('shelfPage'+reader.item.r2,String(currentPage())); }
  readerGroup.visible=false; reader.vel=0; dimSphere.visible=false; readerMsg.mesh.visible=false;
  if(readerFromWall&&wallOpen){        // back to the wall, carousel synced for when he leaves it
    const i=cur().items.findIndex(it=>it.key===reader.item?.key);
    if(i>=0){ cf.anim=null; cf.pos=i; saveSeriesPos(); }
    wallGroup.visible=true; cf.shown=-1; return;
  }
  carouselGroup.visible=true; cf.shown=-1;
}
// ================= Cover wall (v0.9.9) =================
// David's pick, Dec 12, 2026, with his clarification: it does NOT replace
// the carousel. The carousel stays the default and unchanged; the wall is
// a separate temporary view he deliberately opens (thumbstick click on the
// shelf — buttons[3], free until now) and closes (thumbstick click again,
// or B/Y). The current run spreads across the room as a curved grid of
// full covers in issue order, left to right, top to bottom, so years of a
// series can be taken in by turning his head; click any cover to read it,
// B returns to the wall, B again to the carousel (synced to that issue).
// No menus, panels, labels, or hover highlight. The wall opens in front of
// wherever David is standing and looking (upright, yaw only), and the
// shelf and spines hide only while it is open and come back
// exactly as they were — the saved shelf position is never touched.
// Layout adapts to the run: cols/rows aim at a ~3:1 panoramic grid, cover
// size fits a 1.92 m height and a ~140° arc, never bigger than 27 cm wide.
// Uncanny's 151 = 26 x 6 at 2.35 m, covers ~19.7 x 30.5 cm, ~136° across,
// 0.46-2.38 m high; a 12-issue run = 6 x 2 at 1.8 m, 27 x 41.8 cm, ~54°,
// centred, not stretched. Bigger Drive runs shrink the covers, not the room.
// Performance: never 151 full textures. Every cover is downscaled to a
// 256 px-wide canvas texture (~0.5 MB with mipmaps, ~80 MB for 151), loaded
// 4 at a time outward from the current/centre issue, reusing the carousel
// texture cache, the browser's cover cache, and Drive's IndexedDB covers/
// thumbnails/backfill results (a backfilled cover pops in if it lands while
// the wall is up). Missing covers stay dark placeholders. Loading pauses
// while David reads or his own issue downloads, and the missing-cover
// backfill stands aside while the wall loads. Everything is disposed on
// exit. Honest cost: R2 has no thumbnail variant, so a first Uncanny wall
// still downloads the full cover JPEGs once (browser-cached after) — only
// the GPU textures are small. One shared geometry, no per-frame work at
// all; raycasting happens only on a trigger press.
// __PURE_WALL_LOGIC_START__
function wallLayout(n){
  n=Math.max(1,n|0);
  let cols=Math.ceil(Math.sqrt(n*4.2));
  const rows=Math.ceil(n/cols); cols=Math.ceil(n/rows);
  const radius=n<=16?1.8:n<=40?2.0:n<=80?2.2:2.35, gap=.018, ratio=CH/CW;
  const wH=((1.92-(rows-1)*gap)/rows)/ratio;                 // fits the height
  const wA=(radius*2.45-(cols-1)*gap)/cols;                  // fits a ~140° arc
  const w=Math.min(.27,wH,wA), h=w*ratio;
  return {cols,rows,radius,w,h,pitchX:w+gap,pitchY:h+gap,centerY:1.42};
}
// __PURE_WALL_LOGIC_END__
let wallMeshes=[], wallGeo=null, wallGen=0;
function wallDownscale(img,sx,sy,sw,sh){
  const w=Math.min(256,sw), h=Math.max(1,Math.round(w*sh/sw));
  const c=document.createElement('canvas'); c.width=w; c.height=h;
  c.getContext('2d').drawImage(img,sx,sy,sw,sh,0,0,w,h);
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace;
  t.anisotropy=Math.min(4,MAX_ANISO); return t;
}
async function wallTexture(item){
  const cached=coverCache.get(item.key)?.tex?.image;
  if(cached?.width) return wallDownscale(cached,0,0,cached.width,cached.height);
  let blob=null;
  if(item.r2){ const r=await fetch(`covers/xmen-${item.r2}.jpg`).catch(()=>null);
    if(!r?.ok) return null; blob=await r.blob(); }
  else blob=await driveCoverBlob(item).catch(()=>null);      // IndexedDB/thumbnail, never the PDF
  if(!blob) return null;
  const bmp=await createImageBitmap(blob);
  const wide=bmp.width>bmp.height*1.15, sw=wide?Math.floor(bmp.width/2):bmp.width;
  const t=wallDownscale(bmp,wide?bmp.width-sw:0,0,sw,bmp.height);   // wide sheet: the cover half, full
  bmp.close&&bmp.close(); return t;
}
async function loadWallMesh(mesh,gen){
  if(mesh.userData.loading||mesh.material.map) return;
  mesh.userData.loading=true;
  try{ const t=await wallTexture(mesh.userData.item);
    if(!t) return;
    if(gen!==wallGen||!wallOpen){ t.dispose(); return; }
    mesh.material.map=t; mesh.material.color.setHex(0xffffff); mesh.material.needsUpdate=true;
  }catch(e){}finally{ mesh.userData.loading=false; }
}
function wallCoverArrived(item){       // backfill landed while the wall is up
  if(!wallOpen) return;
  const m=wallMeshes.find(x=>x.userData.item===item);
  if(m) loadWallMesh(m,wallGen);
}
async function loadWallCovers(gen,current){
  wallLoading=true;
  const centre=Math.floor((wallMeshes.length-1)/2);
  const order=wallMeshes.map((m,i)=>i).sort((a,b)=>
    Math.min(Math.abs(a-current),Math.abs(a-centre))-Math.min(Math.abs(b-current),Math.abs(b-centre))
    ||Math.abs(a-current)-Math.abs(b-current));
  let next=0;
  await Promise.all(Array.from({length:4},async()=>{
    for(;;){
      while(gen===wallGen&&(readerGroup.visible||userPdfWork>0))   // David's issue wins
        await new Promise(r=>setTimeout(r,250));
      if(gen!==wallGen) return;
      const i=order[next++]; if(i===undefined) return;
      await loadWallMesh(wallMeshes[i],gen);
    }
  }));
  if(gen===wallGen) wallLoading=false;
}
function disposeWall(){
  for(const m of wallMeshes){ wallGroup.remove(m);
    if(m.material.map) m.material.map.dispose(); m.material.dispose(); }
  wallMeshes=[]; if(wallGeo){ wallGeo.dispose(); wallGeo=null; }
}
function openWall(){
  if(wallOpen||readerGroup.visible||inspecting) return;
  const items=cur().items, L=wallLayout(items.length), gen=++wallGen;
  disposeWall(); wallGeo=new THREE.PlaneGeometry(L.w,L.h);
  items.forEach((item,i)=>{
    const col=i%L.cols, row=Math.floor(i/L.cols);
    const a=(col-(L.cols-1)/2)*L.pitchX/L.radius;
    const m=new THREE.Mesh(wallGeo,new THREE.MeshBasicMaterial({color:0x1c1c1e}));
    m.position.set(Math.sin(a)*L.radius,
      L.centerY+((L.rows-1)/2-row)*L.pitchY,-Math.cos(a)*L.radius);
    m.rotation.y=-a;                   // facing David, upright
    m.userData={item,index:i,loading:false};
    wallGroup.add(m); wallMeshes.push(m);
  });
  // In front of wherever he is standing and looking; shelf place untouched.
  let x=0,z=0,ry=shelfPivot.rotation.y;
  if(renderer.xr.isPresenting){
    const c=renderer.xr.getCamera(), p=new THREE.Vector3(), q=new THREE.Quaternion();
    c.getWorldPosition(p); c.getWorldQuaternion(q); x=p.x; z=p.z;
    const f=new THREE.Vector3(0,0,-1).applyQuaternion(q); f.y=0;
    if(f.lengthSq()>.01){ f.normalize(); ry=Math.atan2(-f.x,-f.z); }
  }
  wallGroup.position.set(x,0,z); wallGroup.rotation.set(0,ry,0);
  wallOpen=true; carouselGroup.visible=false; wallGroup.visible=true;
  feelWall();
  loadWallCovers(gen,mod(Math.round(cf.pos),items.length));
}
function closeWall(feel=true){
  if(!wallOpen) return;
  wallOpen=false; readerFromWall=false; wallGen++; wallLoading=false;
  disposeWall(); wallGroup.visible=false;
  if(!readerGroup.visible){ carouselGroup.visible=true; cf.shown=-1; }
  if(feel) feelWall();
}

// --- Interaction: ray + trigger / pinch ---
// Carousel: drag anywhere (cover or background) with momentum + snap, tap a
// side cover to centre it (420 ms, iPad), tap the centre to open, hold the
// centre >450 ms to inspect it in the hand,
// thumbstick scrolls continuously and snaps on release.
const raycaster=new THREE.Raycaster(); raycaster.far=4;
const tempMatrix=new THREE.Matrix4();
const handFactory=new XRHandModelFactory();
const controllers=[];
for(let i=0;i<2;i++){
  const controller=renderer.xr.getController(i);
  controller.addEventListener('selectstart',()=>press(controller));
  controller.addEventListener('selectend',()=>release(controller));
  controller.addEventListener('squeezestart',()=>gripPress(controller));
  controller.addEventListener('squeezeend',()=>release(controller,'grip'));
  controller.addEventListener('connected',e=>{ controller.userData.source=e.data; });
  controller.addEventListener('disconnected',()=>{ controller.userData.source=null; });
  const line=new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3(0,0,-3)]),
    new THREE.LineBasicMaterial({color:0xffffff,transparent:true,opacity:.8}));
  controller.add(line); scene.add(controller); controllers.push(controller);
  const grip=renderer.xr.getControllerGrip(i);
  const handle=new THREE.Mesh(new THREE.CapsuleGeometry(.024,.085,6,12),mat(0x222222));
  handle.rotation.x=Math.PI/2.5; grip.add(handle); scene.add(grip);
  const hand=renderer.xr.getHand(i);
  hand.add(handFactory.createHandModel(hand,'spheres')); scene.add(hand);
}
function setRay(controller){
  tempMatrix.identity().extractRotation(controller.matrixWorld);
  raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
  raycaster.ray.direction.set(0,0,-1).applyMatrix4(tempMatrix);
}
// Where the ray crosses a group's local z plane, in that group's coords —
// so drags keep working wherever the shelf or issue has been moved to.
function rayLocal(controller,group,localZ){
  setRay(controller); group.updateMatrixWorld();
  const plane=new THREE.Plane(new THREE.Vector3(0,0,1),-localZ).applyMatrix4(group.matrixWorld);
  const pt=new THREE.Vector3();
  return raycaster.ray.intersectPlane(plane,pt)?group.worldToLocal(pt):null;
}
function stickAxes(){
  let best={x:0,y:0};
  if(!renderer.xr.isPresenting) return best;
  for(const src of renderer.xr.getSession().inputSources){
    const a=src.gamepad&&src.gamepad.axes; if(!a) continue;
    const v={x:(a.length>2?a[2]:a[0])||0, y:(a.length>3?a[3]:a[1])||0};
    if(Math.hypot(v.x,v.y)>Math.hypot(best.x,best.y)){ best=v;
      if(Math.hypot(v.x,v.y)>.15) feelSource=src; }
  }
  return best;
}
let gesture=null;   // one at a time, either controller
function startMove(controller,group,hitPoint,key,extra,input='select',clampPos=null,onDrop=null){
  setRay(controller);
  gesture={type:'move',controller,group,key,extra,input,clampPos,onDrop,
    dist:raycaster.ray.origin.distanceTo(hitPoint),
    offset:group.position.clone().sub(hitPoint)};
}
function press(controller){
  feelSource=controller.userData.source||feelSource; unlockAudio();
  if(gesture) return;
  setRay(controller);
  if(readerGroup.visible){
    if(raycaster.intersectObject(dimHit,false)[0]){
      const l=rayLocal(controller,readerGroup,.012); reader.vel=0;
      if(l) setReaderDim(clamp((l.x+DIM_TRACK/2)/DIM_TRACK,0,1)*DIM_MAX,false);
      gesture={type:'dim',controller}; return; }
    const eh=raycaster.intersectObjects(edgeHandles.map(h=>h.hit),false)[0];
    const local=rayLocal(controller,readerGroup,.002);
    if(eh&&local){ const side=eh.object.userData.side; reader.vel=0;
      gesture={type:'resize',controller,side,grabOffset:local.x-side*(displayWidth()/2)}; return; }
    if(local&&Math.abs(local.x)<=displayWidth()/2+.05&&Math.abs(local.y-VIEW_Y)<=viewH()/2){
      reader.vel=0;
      gesture={type:'read',controller,x0:local.x,y0:local.y,y1:local.y,t0:performance.now(),
        s0:reader.scroll,samples:[[performance.now(),reader.scroll]]};
      return;
    }
    gesture={type:'ui',controller}; return;
  }
  if(wallOpen){                        // nearest cover under the ray, nothing else is live
    const hit=raycaster.intersectObjects(wallMeshes,false)[0];
    gesture=hit?{type:'wall',controller,item:hit.object.userData.item,t0:performance.now()}
               :{type:'ui',controller};
    return;
  }
  // v0.9.6: books under the shelf vs the board above — nearest hit wins,
  // so clicking a spine never grabs the board and the board still moves
  // the shelf.
  const bd=raycaster.intersectObject(board,false)[0], sp=spineHit();
  const pl=sp?null:raycaster.intersectObject(spinePlank,false)[0];   // lower plank drags the row too
  const hit=raycaster.intersectObjects(slotHitMeshes.filter(m=>m.visible),false)[0];
  if((sp||pl)&&(!bd||(sp||pl).distance<=bd.distance)){
    spineVel=0; spineOffsetAnim=null;
    const l=rayLocal(controller,carouselGroup,SPINE_FRONT);
    gesture={type:'spines',controller,idx:sp?sp.object.userData.spine:null,drag:false,t0:performance.now(),
      x0:l?l.x:null,o0:spineOffset,samples:[[performance.now(),spineOffset]]};
    return;
  }
  if(bd){ cf.anim=null; startMove(controller,shelfPivot,bd.point,'shelfPlace',()=>({})); return; }
  cf.anim=null;                                   // iPad: touch stops the animation
  const local=rayLocal(controller,carouselGroup,CAR_Z);
  gesture={ type:'carousel', controller, drag:false, t0:performance.now(),
            x0:local?local.x:null, p0:cf.pos, samples:[[performance.now(),cf.pos]],
            k:hit?hit.object.userData.k:null, item:hit?hit.object.userData.item:null };
}
function gripPress(controller){
  feelSource=controller.userData.source||feelSource; unlockAudio();
  if(gesture||!readerGroup.visible) return;
  const local=rayLocal(controller,readerGroup,.002);
  if(!local||Math.abs(local.x)>displayWidth()/2+.10||Math.abs(local.y-VIEW_Y)>viewH()/2+.05) return;
  reader.vel=0; finishPostureAnim();
  startMove(controller,readerGroup,readerGroup.localToWorld(local.clone()),
    'shelfReaderPlace',readerPlaceExtra,'grip',
    p=>clampReaderPlace({x:p.x,y:p.y,z:p.z,ry:readerGroup.rotation.y,
      rx:readerGroup.rotation.x},reader.posture==='reclined'));
}
function release(controller,input='select'){
  const g=gesture; if(!g||g.controller!==controller||(g.input||'select')!==input) return; gesture=null;
  if(g.type==='ui') return;
  if(g.type==='move'){ savePlace(g.key,g.group,g.extra()); g.onDrop?.(); return; }
  if(g.type==='dim'){
    const l=rayLocal(g.controller,readerGroup,.012);
    if(l) setReaderDim(clamp((l.x+DIM_TRACK/2)/DIM_TRACK,0,1)*DIM_MAX,false);
    setReaderDim(readerDim,true); return;
  }
  if(g.type==='dim'){
    const l=rayLocal(g.controller,readerGroup,.012);
    if(l) setReaderDim(clamp((l.x+DIM_TRACK/2)/DIM_TRACK,0,1)*DIM_MAX,false);
    return;
  }
  if(g.type==='resize'){ savePlace('shelfReaderPlace',readerGroup,readerPlaceExtra()); return; }
  const now=performance.now();
  if(g.type==='read'){
    if(reader.whole){   // one page per gesture: a swipe, or a tap on a side
      const dy=(g.y1??g.y0)-g.y0;
      if(Math.abs(dy)>.08) turnPage(dy<0?1:-1);          // same direction as scrolling
      else if(now-g.t0<=600) turnPage(g.x0>=0?1:-1);     // right side next, left back
      return;
    }
    const q=g.samples.filter(v=>now-v[0]<=110);
    if(q.length>1){ const dt=(q[q.length-1][0]-q[0][0])/1000;
      if(dt>0) reader.vel=clamp((q[q.length-1][1]-q[0][1])/dt*.4,-1.4,1.4); } // drag stays 1:1; fling momentum gentler again (David: still too fast)
    return;
  }
  if(g.type==='spines'){
    if(g.drag){                              // slid the row: a little momentum, no selection
      const q=g.samples.filter(v=>now-v[0]<=110);
      if(q.length>1&&now-q[q.length-1][0]<90){ const dt=(q[q.length-1][0]-q[0][0])/1000;
        if(dt>0) spineVel=clamp((q[q.length-1][1]-q[0][1])/dt,-1.4,1.4); }
    }else if(g.idx!==null) selectSpine(g.idx);   // a click pulls that book out
    return;
  }
  if(g.type==='wall'){
    if(now-g.t0<=600&&wallOpen){ readerFromWall=true; openIssue(g.item); }
    return;
  }
  if(inspecting){ endInspect(); cfTo(Math.round(cf.pos),300); return; }
  if(g.drag){
    const q=g.samples.filter(v=>now-v[0]<=100);
    let vel=0;
    if(q.length>1&&now-q[q.length-1][0]<90){
      const dt=(q[q.length-1][0]-q[0][0])/1000;
      if(dt>0) vel=(q[q.length-1][1]-q[0][1])/dt;
    }
    const target=Math.round(cf.pos+clamp(vel*.28,-25,25));
    cfTo(target,clamp(300+Math.abs(target-cf.pos)*75,300,1400));
    return;
  }
  if(now-g.t0>600||g.k===null){ cfTo(Math.round(cf.pos),300); return; }
  if(g.k===Math.round(cf.pos)&&g.item){ readerFromWall=false; openIssue(g.item); }
  else cfTo(g.k,420);
}
function gestureStep(now,dt){
  const g=gesture; if(!g||g.type==='ui'||g.type==='wall') return;
  if(g.type==='move'){
    const a=stickAxes();
    if(Math.abs(a.y)>.15) g.dist=clamp(g.dist-a.y*dt*.85,.40,g.maxDist||2.6);   // stick up = farther, down = closer
    if(Math.abs(a.x)>.15) g.group.rotation.y+=a.x*dt*1.1;
    setRay(g.controller);
    const pt=raycaster.ray.origin.clone().addScaledVector(raycaster.ray.direction,g.dist).add(g.offset);
    if(g.clampPos){ const q=g.clampPos(pt); g.group.position.set(q.x,q.y,q.z); }
    else g.group.position.set(clamp(pt.x,-2.5,2.5),clamp(pt.y,.45,2.1),clamp(pt.z,-3.2,1.5));
    if(g.group===readerGroup&&reader.posture==='reclined')
      readerGroup.rotation.x=reclinedTiltFor(currentReaderPlace(),headPlace());
    return;
  }
  if(g.type==='resize'){
    const local=rayLocal(g.controller,readerGroup,.002);
    if(local) setReaderWidth(2*g.side*(local.x-g.grabOffset));
    return;
  }
  if(g.type==='read'){
    const local=rayLocal(g.controller,readerGroup,.002);
    if(local&&reader.whole){ g.y1=local.y; return; }   // the page itself never drags
    if(local){ reader.scroll=clamp(g.s0-(local.y-g.y0)/stride(),0,scrollLimit()); reader.overAt=now;
      if(overscrollReached(reader.scroll,maxScroll(),nextReaderItem())){ advanceToNextIssue(); return; }
      g.samples.push([now,Math.min(reader.scroll,maxScroll())]); if(g.samples.length>14) g.samples.shift(); }
    return;
  }
  if(g.type==='spines'){                     // sideways drag slides the book row, 1:1 with the ray
    if(g.x0!==null){ const l=rayLocal(g.controller,carouselGroup,SPINE_FRONT);
      if(l){ const dx=l.x-g.x0;
        if(!g.drag&&Math.abs(dx)>.015) g.drag=true;
        if(g.drag){ spineOffset=spineRowClamp(g.o0+dx,spineTotal,SPINE_VIEW);
          g.samples.push([now,spineOffset]); if(g.samples.length>12) g.samples.shift(); } } }
    return;
  }
  if(inspecting) return;
  if(g.x0!==null){
    const local=rayLocal(g.controller,carouselGroup,CAR_Z);
    if(local){
      const dx=local.x-g.x0;
      if(!g.drag&&Math.abs(dx)>.02) g.drag=true;
      if(g.drag){
        cf.pos=g.p0-dx/(CW*.82);
        g.samples.push([now,cf.pos]); if(g.samples.length>12) g.samples.shift();
        return;
      }
    }
  }
  if(g.k!==null&&g.k===Math.round(cf.pos)&&now-g.t0>450) startInspect(g.controller,g.item);
}
// B = Back. Quest xr-standard: right controller buttons[5] is B
// (left buttons[5] is Y, which does the same thing). Edge-triggered.
let backWas=false, spreadWas=false, wallWas=false, wallStickHold=false, spreadHold=null;
function backStep(){
  if(!renderer.xr.isPresenting){ backWas=false; spreadWas=false; wallWas=false; return; }
  let down=false, spreadDown=false, spreadSrc=null, wallDown=false, wallSrc=null;
  for(const src of renderer.xr.getSession().inputSources){
    if(src.gamepad?.buttons?.[5]?.pressed) down=true;
    if(src.gamepad?.buttons?.[4]?.pressed){ spreadDown=true; spreadSrc=src; }   // A right / X left
    if(src.gamepad?.buttons?.[3]?.pressed){ wallDown=true; wallSrc=src; }       // thumbstick click
  }
  if(wallDown&&!wallWas&&!gesture&&!inspecting){
    feelSource=wallSrc||feelSource; unlockAudio();
    if(readerGroup.visible) toggleWhole();   // v0.9.12: free inside an issue
    else { wallStickHold=true; if(wallOpen) closeWall(); else openWall(); }
  }
  wallWas=wallDown;
  if(spreadDown&&!spreadWas&&!gesture){
    feelSource=spreadSrc||feelSource; unlockAudio();
    // v0.9.15: inside an issue a tap of A/X is still spreads, holding it
    // ~650 ms switches upright/reclined — no free button was left, and a
    // hold cannot be hit by accident while scrolling. Shelf A is unchanged.
    if(readerGroup.visible) spreadHold={t0:performance.now(),consumed:false};
  }
  if(spreadHold){
    if(gesture||!readerGroup.visible) spreadHold=null;   // a drag or B cancels it
    else if(spreadDown&&!spreadHold.consumed
        &&performance.now()-spreadHold.t0>=POSTURE_HOLD_MS){
      spreadHold.consumed=true;
      setPosture(reader.posture==='reclined'?'upright':'reclined'); }
    else if(!spreadDown){ if(!spreadHold.consumed) toggleSpread(); spreadHold=null; }
  }
  spreadWas=spreadDown;
  if(down&&!backWas){
    if(readerGroup.visible){ gesture=null; closeReader(); }
    else if(wallOpen){ gesture=null; closeWall(); }
    else if(inspecting){ endInspect(); if(gesture) gesture.type='ui'; cfTo(Math.round(cf.pos),300); }
  }
  backWas=down;
}
let stickActive=false, flickArmed=true;
function stickStep(dt){
  if(!renderer.xr.isPresenting||gesture) { if(gesture) stickActive=false; return; }
  const a=stickAxes();
  if(readerGroup.visible){
    if(Math.abs(a.y)<=.14){ reader.stickHold=false; reader.pageArmed=true; }
    else if(reader.whole&&!reader.stickHold){
      if(Math.abs(a.y)<.3) reader.pageArmed=true;
      else if(reader.pageArmed&&Math.abs(a.y)>.65&&Math.abs(a.y)>Math.abs(a.x)){
        reader.pageArmed=false; turnPage(a.y>0?1:-1); }   // flick down next, up back; held never repeats
    }
    else if(!reader.whole&&!reader.stickHold){ reader.vel=0; reader.overAt=performance.now();
      const k=(Math.abs(a.y)-.14)/.86;
      reader.scroll=clamp(reader.scroll+Math.sign(a.y)*(.07+.8*k*k)*dt,0,scrollLimit()); // half of 0.8.3's .14+1.6k² (David: still too fast)
      if(overscrollReached(reader.scroll,maxScroll(),nextReaderItem())) advanceToNextIssue(); }
    stickActive=false; return;
  }
  if(wallOpen){ stickActive=false; return; }   // the wall is looked at, not spun
  if(wallStickHold){                           // a click's wobble must not spin the shelf
    if(Math.hypot(a.x,a.y)>.15) return; wallStickHold=false; }
  // Shelf: thumbstick up/down flick cycles series (edge-triggered, re-arms
  // near centre; dominant-axis so it never fights the left/right spin).
  if(Math.abs(a.y)<.3) flickArmed=true;
  else if(flickArmed&&Math.abs(a.y)>.65&&Math.abs(a.y)>Math.abs(a.x)&&!inspecting){
    flickArmed=false; switchSeries(a.y>0?1:-1); return; }
  if(Math.abs(a.x)>.15){
    cf.anim=null; stickActive=true;
    const k=(Math.abs(a.x)-.15)/.85;
    cf.pos+=Math.sign(a.x)*(.7+13*k*k)*dt;
  }else if(stickActive){ stickActive=false; cfTo(Math.round(cf.pos),300); }
}

// Reader controls fade (v0.8.1, David's pick): the translucent edge bars
// and the dim slider at the bottom are visible on open, then fade out
// after a few idle seconds — not persistent. Pointing near an edge brings
// that bar back, pointing near the bottom brings the slider back, and
// dragging a control keeps it fully visible (each refreshes its own 3 s
// idle timer). Scrolling or grip-moving reveals nothing new. Only the
// visible meshes fade — the opacity-0 hit planes are never hidden, so
// grabbing works exactly as before, faded or not.
function readerControlsStep(dt){
  if(!readerGroup.visible) return;
  const now=performance.now(), hold=now+3000;
  if(gesture?.type==='resize') for(const h of edgeHandles) h.until=hold;
  else if(gesture?.type==='dim') dimUntil=hold;
  else if(!gesture&&renderer.xr.isPresenting){
    const sources=renderer.xr.getSession()?.inputSources||[];
    controllers.forEach((c,i)=>{
      if(!sources[i]) return;
      const l=rayLocal(c,readerGroup,.008); if(!l) return;
      for(const h of edgeHandles){
        const sc=h.g.scale.x||1;
        if(Math.abs(l.x-h.g.position.x)<=.11*sc&&Math.abs(l.y-VIEW_Y)<=.26*sc) h.until=hold;
      }
      if(Math.abs(l.x)<=.30&&Math.abs(l.y-dimSlider.position.y)<=.09) dimUntil=hold;
    });
  }
  const step=(v,t)=>t>v?Math.min(t,v+8*dt):Math.max(t,v-2.2*dt);   // quick in, gentle out
  for(const h of edgeHandles){ h.fade=step(h.fade,now<h.until?1:0);
    h.bar.visible=h.fade>.01; h.bar.material.opacity=.75*h.fade; }
  dimFade=step(dimFade,now<dimUntil?1:0);
  dimTrack.visible=dimThumb.visible=dimFade>.01;
  dimTrack.material.opacity=.65*dimFade; dimThumb.material.opacity=.92*dimFade;
}

async function setupButton(){
  if(preview) return;
  if(!navigator.xr){ button.textContent='WebXR not available'; status.textContent='Open shelf.djapps.workers.dev in the Meta Quest Browser.'; return; }
  let ar=false, vr=false;
  try{ ar=await navigator.xr.isSessionSupported('immersive-ar'); }catch(e){}
  try{ vr=await navigator.xr.isSessionSupported('immersive-vr'); }catch(e){}
  if(!ar&&!vr){ button.textContent='Not available here'; status.textContent='Open shelf.djapps.workers.dev in the Meta Quest Browser on your Quest 3.'; return; }
  const mode=ar?'immersive-ar':'immersive-vr';
  let verified=false;
  async function verify(){
    accessCode=(codeInput.value||'').trim(); verified=false; button.disabled=true;
    if(accessCode.length<4){ status.textContent='Enter your reading code.'; return; }
    try{
      const r=await fetch('api/check',{headers:{'x-shelf-code':accessCode}});
      verified=r.ok;
    }catch(e){}
    if(verified){ localStorage.setItem('shelfCode',accessCode); button.disabled=false;
      button.textContent=ar?'Enter mixed reality':'Enter VR';
      status.textContent=ar?'Ready — carousel in your actual room.':'Passthrough unavailable here; VR room ready.';
    }else status.textContent='That code did not work.';
  }
  let timer; codeInput.addEventListener('input',()=>{ clearTimeout(timer); timer=setTimeout(verify,350); });
  button.textContent=ar?'Enter mixed reality':'Enter VR';
  await verify();
  button.onclick=async()=>{
    unlockAudio();
    if(!verified) return;
    try{
      const session=await navigator.xr.requestSession(mode,{
        optionalFeatures:ar?['local-floor','bounded-floor','hand-tracking']
          :['local-floor','bounded-floor','hand-tracking']});
      const passthrough=mode==='immersive-ar';
      scene.background=passthrough?null:new THREE.Color(0x2c2c2e);
      fakeRoom.forEach(o=>o.visible=!passthrough);
      await renderer.xr.setSession(session);
      panel.style.display='none';
      session.addEventListener('end',()=>{ panel.style.display='grid'; status.textContent='Session ended. You can enter again.'; });
    }catch(e){ console.error(e); status.textContent='Could not start: '+(e.message||e); }
  };
}
document.querySelector('#reset-place')?.addEventListener('click',()=>{
  localStorage.removeItem('shelfPlace'); localStorage.removeItem('shelfReaderPlace');
  applyPlace(shelfPivot,SHELF_HOME);
  postureAnim=null; reader.posture='upright';
  reader.upright=clampReaderPlace(READER_HOME,false); reader.reclined=null;
  applyReaderPlace(reader.upright); updatePostureButton();
  reader.singleWidth=READER_HOME.width; reader.spreadWidth=Math.min(1.50,READER_HOME.width*2);
  reader.wholeSingleWidth=READER_HOME.width; reader.wholeSpreadWidth=reader.spreadWidth; syncReaderWidth();
  status.textContent='Shelf and reader positions reset.';
});
{ const b=document.querySelector('#sound');
  if(b){ const label=()=>b.textContent=soundMuted?'Sound off':'Sound on'; label();
    b.addEventListener('click',()=>{ soundMuted=!soundMuted;
      try{ localStorage.setItem('shelfSoundMuted',soundMuted?'1':'0'); }catch(e){}
      label(); if(!soundMuted) unlockAudio(); }); } }
{ const b=document.querySelector('#reading');
  if(b){ updateReadingButton(); b.addEventListener('click',()=>setWhole(!reader.whole)); } }
{ const b=document.querySelector('#posture');
  if(b){ updatePostureButton();
    b.addEventListener('click',()=>setPosture(reader.posture==='reclined'?'upright':'reclined')); } }
// --- Drive landing UI: never blocks the X-Men shelf ---
const driveBtn=document.querySelector('#drive'), driveStatus=document.querySelector('#drive-status'),
      driveRedirectBtn=document.querySelector('#drive-redirect'),
      driveCovers=document.querySelector('#drive-covers');
// v0.9.7 (David, Dec 12): "the issues that were missing covers can be
// selected and after they download to 100% their covers show. Is there any
// way to have them all do that rather than having to select each one
// individually?" Yes — in the background, once the Drive library is in and
// a Google session is live. Cached covers are skipped; everything else is
// first asked for Google's thumbnail (cheap, and most work); only issues
// with no thumbnail, or a thumbnail that does not load, get the full PDF
// download, one at a time, page 1 rendered and cached exactly as opening
// the issue does, PDF bytes dropped. Current series first, then shelf
// order. It pauses while David's own issue downloads/renders, resumes
// across reloads through the cover cache, skips a broken PDF for the rest
// of the session (retried next time), and stops cleanly if the ~1 hour
// Google session dies. Progress is one landing-page line; nothing in VR.
let backfillGen=0, backfillRunning=false;
const backfillFailed=new Set();      // this session only
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const coverLine=t=>{ if(driveCovers) driveCovers.textContent=t; };
function coverArrived(item){         // pop it onto the shelf if it is showing
  const e=coverCache.get(item.key);
  if(e){ coverCache.delete(item.key); if(e.tex) e.tex.dispose(); }
  for(const sl of slots) if(sl.mesh.userData.item===item) sl.mesh.userData.item=null;
  if(inspecting===item) requestCover(item);
  wallCoverArrived(item);
}
async function backfillTurn(gen){
  // Only David's own PDF work pauses the PDF lane. v0.9.11: the cover wall
  // no longer blocks it — a wall texture fetch with no timeout could leave
  // wallLoading true forever and starve backfill for the whole session.
  while(gen===backfillGen&&(userPdfWork>0||performance.now()<userPdfUntil)) await sleep(250);
  return gen===backfillGen;
}
function backfillAuthStopped(left){
  coverLine('Cover filling paused — Google session expired'
    +(left?` (${left} left)`:'')+'. Tap Connect Google Drive and it will resume.');
  if(driveBtn) driveBtn.textContent='Connect Google Drive';
}
// v0.9.11 (David, in the headset: "There's a blank cover there, but I have
// to click on an issue, have it download before the cover shows"). The
// v0.9.7 queue could indeed leave a visible blank for a very long time:
// it scanned EVERY uncached thumbnail in the library before the first PDF
// was allowed to start, thumbnail fetches had no timeout (four hung
// fetches stalled the scan indefinitely), order was frozen at start
// (series changes never re-ranked it, visible covers were not first), the
// cover wall could block it forever, and failures/token expiry cleared
// the landing line instead of saying so. Now: two lanes from the start —
// three thumbnail workers and one PDF worker (no-thumbnail issues go
// straight to the PDF lane), every pick re-ranked live so the covers in
// front of David, then his current series nearest centre, go first
// however he moves, thumbnail fetches time out in drive.js, and the
// landing line always says how many are left / failed / paused.
async function runCoverBackfill(gen){
  const metas=[];
  seriesList.forEach((sr,sIdx)=>{ if(sIdx) sr.items.forEach((item,index)=>
    metas.push({item,sIdx,index})); });
  if(!metas.length) return;
  if(!driveTokenOK()){ backfillAuthStopped(0); return; }
  const cached=await driveCachedCoverIds();
  if(gen!==backfillGen) return;
  const uncached=metas.filter(m=>!cached.has(m.item.id));
  if(!uncached.length){ coverLine('Covers: all present on this headset.'); return; }
  let done=0, failed=0, authLost=false, thumbActive=0;
  const thumbPending=new Map(), pdfNeeded=new Map();
  for(const m of uncached){
    if(backfillFailed.has(m.item.id)) failed++;
    else if(m.item.thumbnailLink) thumbPending.set(m.item.id,m);
    else pdfNeeded.set(m.item.id,m);
  }
  const total=uncached.length;
  const status=()=>coverLine(`Covers: ${total-done-failed} left · ${done} filled`
    +(failed?` · ${failed} failed`:'')+' — visible first.');
  const rank=m=>{
    if(m.sIdx===si){ const n=Math.max(1,Ncur()), c=mod(Math.round(cf.pos),n);
      const raw=Math.abs(m.index-c), d=Math.min(raw,n-raw);
      return d<=WIN?d:100+d; }                       // on the board, then nearest centre
    return 10000+m.sIdx*1000+m.index;
  };
  const pick=map=>{ let best=null;
    for(const m of map.values()) if(!best||rank(m)<rank(best)) best=m;
    if(best) map.delete(best.item.id); return best; };
  status();
  const thumbWorker=async()=>{
    for(;;){
      if(gen!==backfillGen||authLost) return;
      if(!driveTokenOK()){ authLost=true; return; }
      const m=pick(thumbPending); if(!m) return;
      thumbActive++;
      let blob=null; try{ blob=await driveCoverBlob(m.item); }catch(e){}
      thumbActive--;
      if(gen!==backfillGen) return;
      if(blob){ done++; coverArrived(m.item); }
      else if(!driveTokenOK()){ authLost=true; thumbPending.set(m.item.id,m); return; }
      else pdfNeeded.set(m.item.id,m);               // PDF lane starts on it at once
      status();
    }
  };
  const pdfWorker=async()=>{
    for(;;){
      if(gen!==backfillGen||authLost) return;
      if(!pdfNeeded.size){
        if(!thumbPending.size&&!thumbActive) return;
        await sleep(200); continue; }
      if(!driveTokenOK()){ authLost=true; return; }
      if(!await backfillTurn(gen)) return;
      const m=pick(pdfNeeded); if(!m) continue;      // re-ranked after the pause
      if(await driveCoverCached(m.item)){ done++; coverArrived(m.item); status(); continue; }
      const ctl=new AbortController(); backfillAbort=ctl;
      try{ await driveBackfillCover(m.item,ctl.signal); done++; coverArrived(m.item); }
      catch(e){
        if(gen!==backfillGen) return;
        if(e&&e.name==='AbortError'){ pdfNeeded.set(m.item.id,m); await sleep(250); continue; }
        if(e instanceof DriveNeedsAuth||!driveTokenOK()){
          authLost=true; pdfNeeded.set(m.item.id,m); return; }
        backfillFailed.add(m.item.id); failed++;
      }finally{ if(backfillAbort===ctl) backfillAbort=null; }
      status(); await sleep(150);                    // breathe between PDFs
    }
  };
  await Promise.all([thumbWorker(),thumbWorker(),thumbWorker(),pdfWorker()]);
  if(gen!==backfillGen) return;
  if(authLost){ backfillAuthStopped(total-done-failed); return; }
  coverLine(failed
    ? `Covers: ${done} filled · ${failed} couldn't be rendered — tried again next time.`
    : `Covers: all present on this headset (${done} filled).`);
}
function startCoverBackfill(force=false){
  if(backfillRunning&&!force) return;   // a running queue re-ranks itself live
  if(seriesList.length<2) return;
  const gen=++backfillGen; backfillAbort?.abort();
  if(!driveTokenOK()){ backfillAuthStopped(0); return; }
  backfillRunning=true;
  runCoverBackfill(gen)
    .catch(e=>{ if(gen===backfillGen)
      coverLine('Cover filling stopped: '+String((e&&e.message)||e).slice(0,60)+'. Reconnect Drive to retry.'); })
    .finally(()=>{ if(gen===backfillGen) backfillRunning=false; });
}
function setDriveLibrary(items){
  closeWall(false);                    // a new library never leaves a stale wall up
  const keepKey=cur().key;
  const drive=groupSeries(items).map(sr=>({...sr,items:sr.items.map(it=>({...it,key:'d-'+it.id}))}));
  seriesList=[seriesList[0],...drive];
  for(const [k,v] of coverCache) if(v.failed) coverCache.delete(k);  // retry after sign-in
  const want=localStorage.getItem('shelfSeries')||keepKey;
  const idx=seriesList.findIndex(sr=>sr.key===(readerGroup.visible?keepKey:want));
  si=idx>=0?idx:0;
  if(!readerGroup.visible){ cf.anim=null; cf.pos=loadSeriesPos(cur()); cf.shown=-1;
    for(const sl of slots) sl.mesh.userData.item=null; }
  rebuildSpines();                           // v0.9.6: one book per series now on the shelf
  const n=drive.reduce((a,sr)=>a+sr.items.length,0);
  if(driveStatus) driveStatus.textContent=drive.length
    ? `Drive: ${drive.length} more series · ${n} issues, cached on this headset. Pick a book under the shelf, or flick the thumbstick up/down, to change series.`
    : 'Drive connected, but no extra series found.';
  if(driveBtn) driveBtn.textContent=driveTokenOK()?'Refresh Google Drive':'Connect Google Drive';
  startCoverBackfill(true);          // v0.9.7/v0.9.11: missing covers, visible first
}
async function driveConnect(){
  if(driveBtn) driveBtn.disabled=true;
  let signedIn=false;
  try{
    if(driveStatus) driveStatus.textContent='Connecting to Google…';
    await driveSignIn(); signedIn=true;
    if(driveStatus) driveStatus.textContent='Listing your Comics folder…';
    setDriveLibrary(await driveRefreshLibrary());
    if(driveRedirectBtn) driveRedirectBtn.style.display='none';
  }catch(e){
    // Sign-in and listing fail for different reasons; say which. A brand-new
    // Google client can also take a few minutes to propagate.
    if(driveStatus) driveStatus.textContent=(signedIn
      ? 'Signed in, but listing Drive failed ('
      : 'Google sign-in didn\'t finish (')+String(e.message||e).slice(0,70)+'). '
      +(signedIn?'Tap Connect to try again.':'Try "Sign in here instead", or wait a few minutes and tap Connect again.')
      +' The X-Men shelf works as usual.';
    if(driveRedirectBtn&&!signedIn) driveRedirectBtn.style.display='';
  }finally{ if(driveBtn) driveBtn.disabled=false; }
}
driveBtn?.addEventListener('click',driveConnect);
driveRedirectBtn?.addEventListener('click',()=>driveRedirectSignIn());
(async()=>{ try{ navigator.storage&&navigator.storage.persist&&navigator.storage.persist(); }catch(e){}
  drivePreload();
  const cached=await driveCachedLibrary();
  if(cached) setDriveLibrary(cached);
  else if(driveStatus) driveStatus.textContent='Optional: connect Drive for your other series. Downloaded issues stay on this headset.';
  if(driveJustRedirected&&driveTokenOK()) driveConnect();   // back from same-window sign-in
})();
setupButton();
addEventListener('resize',()=>{ camera.aspect=innerWidth/innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth,innerHeight); });
const clock=new THREE.Clock();
renderer.setAnimationLoop((time,xrFrame)=>{
  const dt=Math.min(clock.getDelta(),.05), now=performance.now();
  gestureStep(now,dt); postureStep(now);
  if(carouselGroup.visible) cfStep(now);
  if(readerGroup.visible){
    if(!gesture&&!reader.whole&&reader.vel){ reader.scroll=clamp(reader.scroll+reader.vel*dt,0,maxScroll());   // a fling alone never changes issue
      reader.vel*=Math.exp(-3.2*dt); if(Math.abs(reader.vel)<.02) reader.vel=0; }
    if(!gesture&&!reader.whole&&reader.scroll>maxScroll()&&now-reader.overAt>250){   // unfinished overscroll settles back
      reader.scroll=maxScroll()+(reader.scroll-maxScroll())*Math.exp(-8*dt);
      if(reader.scroll-maxScroll()<.002) reader.scroll=maxScroll(); }
    layoutReader(now);
  }
  backStep(); stickStep(dt); readerControlsStep(dt);
  if(seriesLabel.mesh.visible&&now>seriesLabelUntil){
    seriesLabel.mesh.material.opacity-=.04;
    if(seriesLabel.mesh.material.opacity<=0) seriesLabel.mesh.visible=false; }
  if(dimSphere.visible&&renderer.xr.isPresenting){
    const cp=new THREE.Vector3(); renderer.xr.getCamera().getWorldPosition(cp);
    dimSphere.position.copy(cp); }
  spineStep(now,dt);
  if(carouselGroup.visible) layoutCarousel();
  if(inspecting&&!inspectFront.map){   // cover arrived after the hold started
    const t=coverCache.get(inspecting.key)?.tex;
    if(t){ inspectFront.map=t; inspectFront.color.setHex(0xffffff); inspectFront.needsUpdate=true; }
  }
  renderer.render(scene,camera);
});
