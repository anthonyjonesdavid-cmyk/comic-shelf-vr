import * as THREE from 'three';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';

export const VERSION = '1.0 · Dec 10, 2026';
const button = document.querySelector('#enter');
const status = document.querySelector('#status');
const panel = document.querySelector('#panel');

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
document.body.append(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87b7d9);
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.05, 50);
camera.position.set(0, 1.6, 0);
scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 2.5);
sun.position.set(3, 6, 2); scene.add(sun);

const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: .75, ...extra });
function box(w,h,d,color,x,y,z,parent=scene){
  const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat(color)); m.position.set(x,y,z); parent.add(m); return m;
}
// Room: floor, back/side walls, baseboards and a window-like panel.
const floor=new THREE.Mesh(new THREE.PlaneGeometry(8,8),mat(0x8a6848));
floor.rotation.x=-Math.PI/2; scene.add(floor);
const grid=new THREE.GridHelper(8,16,0xffffff,0x6d5138); grid.position.y=.006; grid.material.opacity=.28; grid.material.transparent=true; scene.add(grid);
box(8,3.2,.12,0xe8e0d0,0,1.6,-3.2);
box(.12,3.2,8,0xd7e3e8,-3.4,1.6,0);
box(.12,3.2,8,0xd7e3e8,3.4,1.6,0);
box(1.5,1.15,.05,0x9fd4ef,2.15,1.85,-3.11);
box(1.62,.08,.07,0xffffff,2.15,2.46,-3.08); box(1.62,.08,.07,0xffffff,2.15,1.24,-3.08);

// Version / instruction sign drawn as a texture (no font assets needed).
function signTexture(){
  const c=document.createElement('canvas'); c.width=1024; c.height=512;
  const x=c.getContext('2d'); x.fillStyle='#14213d'; x.fillRect(0,0,1024,512);
  x.strokeStyle='#fca311'; x.lineWidth=18; x.strokeRect(18,18,988,476);
  x.textAlign='center'; x.fillStyle='#ffffff'; x.font='800 78px system-ui,sans-serif';
  x.fillText('WEBXR TEST ROOM',512,135);
  x.fillStyle='#fca311'; x.font='800 58px system-ui,sans-serif'; x.fillText('Version '+VERSION,512,225);
  x.fillStyle='#dbe7ff'; x.font='600 43px system-ui,sans-serif';
  x.fillText('Point at a ball or cube.',512,330);
  x.fillText('Hold trigger or pinch to grab.',512,400);
  x.fillText('Release to drop it.',512,462);
  const t=new THREE.CanvasTexture(c); t.colorSpace=THREE.SRGBColorSpace; return t;
}
const sign=new THREE.Mesh(new THREE.PlaneGeometry(2.2,1.1),new THREE.MeshBasicMaterial({map:signTexture()}));
sign.position.set(-.55,1.9,-3.12); scene.add(sign);

// Table within comfortable reach.
box(1.8,.08,.75,0x5d4037,0,.82,-1.25);
for(const x of [-.8,.8]) for(const z of [-1.52,-.98]) box(.07,.8,.07,0x3e2723,x,.4,z);

const interactables=[];
function addObject(mesh,x,y,z,name){
  mesh.position.set(x,y,z); mesh.userData={name,home:new THREE.Vector3(x,y,z),baseColor:mesh.material.color.getHex()};
  scene.add(mesh); interactables.push(mesh); return mesh;
}
const colors=[0xe63946,0xfca311,0x2a9d8f,0x4361ee,0x9b5de5];
colors.forEach((color,i)=>{
  const x=-.64+i*.32;
  if(i%2===0) addObject(new THREE.Mesh(new THREE.SphereGeometry(.115,32,20),mat(color,{roughness:.35})),x,.98,-1.22,'ball');
  else { const m=addObject(new THREE.Mesh(new THREE.BoxGeometry(.2,.2,.2),mat(color)),x,.965,-1.22,'cube'); m.rotation.y=.35; }
});
// A reset target: select it to put everything back.
const reset=addObject(new THREE.Mesh(new THREE.CylinderGeometry(.13,.13,.05,32),mat(0xffffff)),0,.89,-.88,'reset');
reset.userData.isReset=true;

const raycaster=new THREE.Raycaster();
const tempMatrix=new THREE.Matrix4();
const handFactory=new XRHandModelFactory();

for(let i=0;i<2;i++){
  const controller=renderer.xr.getController(i);
  controller.addEventListener('selectstart',()=>grab(controller));
  controller.addEventListener('selectend',()=>release(controller));
  const line=new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3(0,0,-4)]),
    new THREE.LineBasicMaterial({color:0xffffff,transparent:true,opacity:.85})
  );
  line.name='ray'; controller.add(line); scene.add(controller);

  const grip=renderer.xr.getControllerGrip(i);
  const handle=new THREE.Mesh(new THREE.CapsuleGeometry(.025,.09,6,12),mat(0x222222));
  handle.rotation.x=Math.PI/2.5; grip.add(handle); scene.add(grip);

  const hand=renderer.xr.getHand(i);
  hand.add(handFactory.createHandModel(hand,'spheres'));
  scene.add(hand);
}
function intersections(controller){
  tempMatrix.identity().extractRotation(controller.matrixWorld);
  raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
  raycaster.ray.direction.set(0,0,-1).applyMatrix4(tempMatrix);
  return raycaster.intersectObjects(interactables,false);
}
function grab(controller){
  if(controller.userData.held) return;
  const hit=intersections(controller)[0]; if(!hit) return;
  const object=hit.object;
  if(object.userData.isReset){
    for(const o of interactables){ if(o.parent!==scene) scene.attach(o); o.position.copy(o.userData.home); o.rotation.set(0,o.userData.name==='cube'?.35:0,0); o.material.color.setHex(o.userData.baseColor); }
    return;
  }
  controller.attach(object); controller.userData.held=object;
  object.material.color.setHex(0xffffff);
}
function release(controller){
  const object=controller.userData.held; if(!object) return;
  scene.attach(object); object.material.color.setHex(object.userData.baseColor);
  // Keep dropped objects from ending up under the floor.
  object.position.y=Math.max(object.position.y,.12);
  controller.userData.held=null;
}

async function setupButton(){
  if(!navigator.xr){ button.textContent='WebXR not available'; status.textContent='Open this link in the Meta Quest Browser to enter VR.'; return; }
  let supported=false;
  try{ supported=await navigator.xr.isSessionSupported('immersive-vr'); }catch(e){ console.error(e); }
  if(!supported){ button.textContent='VR not available here'; status.textContent='Open this link in the Meta Quest Browser on your Quest 3.'; return; }
  button.disabled=false; button.textContent='Enter VR'; status.textContent='Ready.';
  button.onclick=async()=>{
    try{
      const session=await navigator.xr.requestSession('immersive-vr',{
        optionalFeatures:['local-floor','bounded-floor','hand-tracking']
      });
      await renderer.xr.setSession(session);
      panel.style.display='none';
      session.addEventListener('end',()=>{ panel.style.display='grid'; status.textContent='Session ended. You can enter again.'; });
    }catch(e){ console.error(e); status.textContent='Could not start VR: '+(e.message||e); }
  };
}
setupButton();

addEventListener('resize',()=>{ camera.aspect=innerWidth/innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth,innerHeight); });
renderer.setAnimationLoop(()=>renderer.render(scene,camera));
