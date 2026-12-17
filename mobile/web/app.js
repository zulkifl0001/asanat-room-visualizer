import {installPreviewViewer} from './preview-viewer.js';
import {texturePyramid,roomLight,renderFloor,renderWall} from './floor-renderer.mjs';
let textureLevels=null,wallLevels=null,carpetLevels=null,lightField=null,lightRevision=-1,planeAnchor=null;
import {availableQualityDetector,detectQuality} from './quality-detector.js';

const qualityReady=availableQualityDetector();
qualityReady.then(ready=>{if(ready&&!room)status('High-quality detection is ready. Photos are processed on your laptop.');});
const $=id=>document.getElementById(id), canvas=$('canvas'), ctx=canvas.getContext('2d',{willReadFrequently:true});
const makeCanvas=(w,h)=>Object.assign(document.createElement('canvas'),{width:w,height:h});

let activeSurface='floor';
let room=null,original=null,mask=null,wallsMask=null,carpetsMask=null,mode='',points=[],history=[],drawing=false,job=0,segmenter=null,busy=false,customImage=null,current='oak',currentWall='',currentCarpet='',frame=0,objectMask=null,boundary=null,maskRevision=0;

const materials=[{id:'paint_white',color:'#F5F5F0'},{id:'paint_sage',color:'#A8B5A1'},{id:'paint_yellow',color:'#FFE066'},{id:'oak',name:'Natural oak',type:'wood',detail:'Warm · classic',src:'assets/wood.jpg',filter:'none'},{id:'marble',name:'Ivory marble',type:'stone',detail:'Soft · polished',src:'assets/marble.jpg',filter:'none'},{id:'checker',name:'Heritage check',type:'stone',detail:'Bold · timeless',src:'assets/checker.jpg',filter:'none'},
{id:'wall_white',src:'assets/wall_white.jpg'},{id:'wall_brick',src:'assets/wall_brick.jpg'},{id:'wall_gray',src:'assets/wall_gray.jpg'},
{id:'carpet_beige',src:'assets/carpet_beige.jpg'},{id:'carpet_gray',src:'assets/carpet_gray.jpg'},{id:'carpet_pattern',src:'assets/carpet_pattern.jpg'}];

function status(s){if($('status'))$('status').textContent=s}
function loadImage(src){return new Promise((resolve,reject)=>{const im=new Image();im.onload=()=>resolve(im);im.onerror=()=>reject(new Error('Could not open this image.'));im.src=src})}
async function fileImage(file){if(!file) return null;if(file.size>20*1024*1024)throw new Error('Please choose an image smaller than 20 MB.');const url=URL.createObjectURL(file);try{return await loadImage(url)}finally{URL.revokeObjectURL(url)}}

let materialJob=0;
async function selectMaterial(id, type='floor'){
  if(id==='original'){if(type==='floor'){textureLevels=null;current=id;}else if(type==='wall'){wallLevels=null;currentWall=id;}else if(type==='carpet'){carpetLevels=null;currentCarpet=id;}schedule();return;}
    const m=materials.find(x=>x.id===id);if(!m)throw new Error('Unknown material');
  const t=++materialJob;
  try{
    const c=makeCanvas(1024,1024),g=c.getContext('2d');if(m.color){g.fillStyle=m.color;g.fillRect(0,0,1024,1024);}else{const im=await loadImage(m.src);if(t!==materialJob)return;g.filter=m.filter||'none';g.drawImage(im,0,0,1024,1024);}
    const tex=g.getImageData(0,0,1024,1024);
    const levels=texturePyramid(tex);
    if(type==='floor'){textureLevels=levels;current=id;if($('materialName'))$('materialName').textContent=m.name;}
    else if(type==='wall'){wallLevels=levels;currentWall=id;}
    else if(type==='carpet'){carpetLevels=levels;currentCarpet=id;}
    schedule();
  }catch(e){status(e.message)}
}

function remember(){
  if(!mask)return;
  history.push({mask:new Uint8ClampedArray(mask),boundary:boundary?new Uint8ClampedArray(boundary):null,wallsMask:wallsMask?new Uint8ClampedArray(wallsMask):null,carpetsMask:carpetsMask?new Uint8ClampedArray(carpetsMask):null});
  maskRevision++;if(history.length>12)history.shift();if($('undo'))$('undo').disabled=false;
}

function setMode(m){mode=m;points=[];document.querySelectorAll('.toolbar button').forEach(b=>b.classList.toggle('active',b.id===m));if($('outlineActions'))$('outlineActions').hidden=m!=='outline';if($('editHelp'))$('editHelp').hidden=!m;canvas.style.cursor=m?'crosshair':'default';schedule()}

async function setRoom(im,label){
  job++;maskRevision++;planeAnchor=null;lightRevision=-1;objectMask=null;boundary=null;room=im;
  const k=Math.min(1,1000/im.width,1000/im.height);canvas.width=Math.round(im.width*k);canvas.height=Math.round(im.height*k);ctx.drawImage(im,0,0,canvas.width,canvas.height);original=ctx.getImageData(0,0,canvas.width,canvas.height);
  mask=new Uint8ClampedArray(canvas.width*canvas.height);
  wallsMask=new Uint8ClampedArray(canvas.width*canvas.height);
  carpetsMask=new Uint8ClampedArray(canvas.width*canvas.height);
  history=[];if($('empty'))$('empty').hidden=true;canvas.hidden=false;if($('roomBar'))$('roomBar').hidden=false;if($('previewLabel'))$('previewLabel').hidden=false;if($('roomLabel'))$('roomLabel').textContent=label;if($('stage'))$('stage').style.minHeight='0';
  ['save','detect','outline','add','erase','compare'].forEach(id=>{if($(id))$(id).disabled=false});if($('undo'))$('undo').disabled=true;setMode('');schedule();await detectFloor();
}

async function detectFloor(){
  if(!room||busy)return;const token=job,revision=maskRevision;busy=true;if($('detect'))$('detect').disabled=true;
  status('Inspecting the room and its edges...');
  try{
    const quality=await availableQualityDetector(); if(!quality)throw new Error('Laptop detector unavailable.');
    const refined=await detectQuality(original);if(token!==job)return;
    if(revision!==maskRevision){status('Kept your manual corrections.');return;}
    objectMask=refined.objects;wallsMask=refined.walls;carpetsMask=refined.carpets;remember();mask=refined.mask;planeAnchor=null;
    for(let y=0;y<canvas.height;y++){let count=0;for(let x=0;x<canvas.width;x++)if(mask[y*canvas.width+x]>127)count++;if(count>canvas.width*.01){planeAnchor=y;break;}}
    if(boundary)for(let i=0;i<mask.length;i++)mask[i]=boundary[i]&&!objectMask[i]?255:0;
    status('Room and edge checks complete.');schedule();
  }catch(e){if(token===job)status(e.message);}
  finally{busy=false;if($('detect'))$('detect').disabled=!room;if(token!==job&&room)detectFloor();}
}

function schedule(){if(!frame)frame=requestAnimationFrame(()=>{frame=0;render()})}

function render(){
  try{
  if(!original)return;const w=canvas.width,h=canvas.height;let out=new ImageData(new Uint8ClampedArray(original.data),w,h);
  if(lightRevision!==maskRevision){lightField=roomLight(original,mask);lightRevision=maskRevision;}
  
  const cfg = {scale:+$('scale')?.value/100||1,angle:+$('angle')?.value*Math.PI/180||0,depth:+$('depth')?.value/100||0.6,shade:+$('shade')?.value/100||0.55,compare: document.getElementById('compare') ? Number(document.getElementById('compare').value)/100 : 1,anchor:planeAnchor};
  
  if((activeSurface==='floor'||activeSurface==='carpet') && textureLevels && mask) { out = new ImageData(renderFloor(out, mask, textureLevels, lightField, cfg), w, h); } else if(activeSurface==='wall' && wallLevels && wallsMask) { out = new ImageData(renderWall(out, original, wallsMask, wallLevels, cfg), w, h); }

  ctx.putImageData(out,0,0);
  if(points.length){ctx.beginPath();points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.strokeStyle='#ddf898';ctx.lineWidth=3;ctx.stroke();for(const p of points){ctx.beginPath();ctx.arc(p.x,p.y,5,0,Math.PI*2);ctx.fillStyle='#ddf898';ctx.fill();}}
  }catch(e){status("Render Error: "+e.message);console.error(e);}
}

function position(e){const r=canvas.getBoundingClientRect();return{x:(e.clientX-r.left)*canvas.width/r.width,y:(e.clientY-r.top)*canvas.height/r.height}}
let lastPoint=null;function paint(p){const radius=+($('brush')?.value||25)/2*canvas.width/canvas.getBoundingClientRect().width;const from=lastPoint||p,steps=Math.max(1,Math.ceil(Math.hypot(p.x-from.x,p.y-from.y)/Math.max(1,radius/2)));for(let s=0;s<=steps;s++){const xx=from.x+(p.x-from.x)*s/steps,yy=from.y+(p.y-from.y)*s/steps;for(let y=Math.max(0,Math.floor(yy-radius));y<Math.min(canvas.height,yy+radius);y++)for(let x=Math.max(0,Math.floor(xx-radius));x<Math.min(canvas.width,xx+radius);x++)if((x-xx)**2+(y-yy)**2<radius**2)mask[y*canvas.width+x]=mode==='erase'?0:(!boundary||boundary[y*canvas.width+x]?255:0)}lastPoint=p;schedule()}

canvas.onpointerdown=e=>{if(!mode)return;e.preventDefault();const p=position(e);if(mode==='outline'){points.push(p);schedule();return}remember();drawing=true;lastPoint=null;canvas.setPointerCapture(e.pointerId);paint(p)};canvas.onpointermove=e=>{if(drawing)paint(position(e))};canvas.onpointerup=canvas.onpointercancel=()=>{drawing=false;lastPoint=null;maskRevision++;schedule()};

['scale','angle','depth','shade','compare','brush'].forEach(id=>{if(document.getElementById(id))document.getElementById(id).oninput=()=>{if(document.getElementById(id+'Value'))document.getElementById(id+'Value').textContent=document.getElementById(id).value+(id==='angle'?'deg':'%');schedule()}});
if(document.getElementById('save'))document.getElementById('save').onclick=()=>{if(!room)return;const old=points;points=[];render();const image=canvas.toDataURL('image/png');points=old;schedule();if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify({type:'share',image}));};

selectMaterial('oak', 'floor');
selectMaterial('paint_white', 'wall');
selectMaterial('carpet_beige', 'carpet');

import {installNativeBridge} from './native-bridge.js';
installNativeBridge({canvas,error:status,state:()=>{
 return {hasRoom:!!room,busy,mode,canUndo:!!history.length,current,wall:currentWall,carpet:currentCarpet,name:(document.getElementById('materialName')?document.getElementById('materialName').textContent:''),status:(document.getElementById('status')?document.getElementById('status').textContent:''),crop:''};
},command:async({command,id,value})=>{
 if(command==='material')await selectMaterial(id, 'floor');
 else if(command==='wall')await selectMaterial(id, 'wall');
 else if(command==='carpet')await selectMaterial(id, 'carpet');
 else if(command==='image'&&id&&id.image){const im=await loadImage(id.image);if(id.type==='room')await setRoom(im,'Your photo');}
 else if(command==='surface'){activeSurface=id;schedule();} else if(command==='control'&&['scale','angle','depth','shade','compare','brush'].includes(id)){
  const input=document.getElementById(id);if(!input||!Number.isFinite(value))return;input.value=Math.max(+input.min,Math.min(+input.max,value));input.dispatchEvent(new Event('input'));
 }else if(command==='tool'&&['','add','erase','outline'].includes(id)&&room)setMode(mode===id?'':id);
 else if(command==='action'&&['demo','detect','undo','finish','cancel','applyCrop','save'].includes(id)&&document.getElementById(id)&&!document.getElementById(id).disabled)await document.getElementById(id).onclick();
}});




