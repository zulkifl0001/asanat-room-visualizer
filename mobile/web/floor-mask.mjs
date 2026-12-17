// Geometry cleanup is deliberately conservative: never paint known objects to close gaps.
export function components(binary,w,h){
  const seen=new Uint8Array(binary.length),groups=[],queue=new Int32Array(binary.length);
  for(let start=0;start<binary.length;start++)if(binary[start]&&!seen[start]){
    let head=0,tail=1;queue[0]=start;seen[start]=1;const pixels=[];
    while(head<tail){const i=queue[head++];pixels.push(i);const x=i%w,y=Math.floor(i/w);
      for(const j of [x?i-1:-1,x<w-1?i+1:-1,y?i-w:-1,y<h-1?i+w:-1])if(j>=0&&binary[j]&&!seen[j]){seen[j]=1;queue[tail++]=j;}
    }groups.push(pixels);
  }return groups;
}
function hull(points){
  points.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  const lower=[],upper=[];for(const p of points){while(lower.length>1&&cross(lower.at(-2),lower.at(-1),p)<=0)lower.pop();lower.push(p)}
  for(let i=points.length-1;i>=0;i--){const p=points[i];while(upper.length>1&&cross(upper.at(-2),upper.at(-1),p)<=0)upper.pop();upper.push(p)}return lower.slice(0,-1).concat(upper.slice(0,-1));
}
function fillPolygon(target,polygon,w,h){
  if(polygon.length<3)return;const minY=Math.max(0,Math.floor(Math.min(...polygon.map(p=>p[1])))),maxY=Math.min(h-1,Math.ceil(Math.max(...polygon.map(p=>p[1]))));
  for(let y=minY;y<=maxY;y++){const xs=[];for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){const a=polygon[i],b=polygon[j];if((a[1]>y)!==(b[1]>y))xs.push(a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1]));}xs.sort((a,b)=>a-b);for(let n=0;n+1<xs.length;n+=2)for(let x=Math.max(0,Math.ceil(xs[n]));x<=Math.min(w-1,Math.floor(xs[n+1]));x++)target[y*w+x]=1;}
}
export function refineFloor(floor,protectedPixels,windows,w,h){
  const blocked=new Uint8Array(protectedPixels),out=new Uint8Array(floor.length);
  // Fill holes inside each window separately. A single hull across different windows
  // would incorrectly exclude the wall and floor between them.
  for(const group of components(windows,w,h))if(group.length>=Math.max(12,w*h*.00015)){
    const extrema=new Map();for(const i of group){const x=i%w,y=Math.floor(i/w),row=extrema.get(y);if(row){row[0]=Math.min(row[0],x);row[1]=Math.max(row[1],x)}else extrema.set(y,[x,x]);}
    const pts=[];for(const [y,[a,b]] of extrema)pts.push([a,y],[b,y]);fillPolygon(blocked,hull(pts),w,h);
  }
  for(let i=0;i<out.length;i++)out[i]=floor[i]&&!blocked[i]?1:0;
  // Remove tiny floating predictions, without dropping separate visible floor patches.
  const groups=components(out,w,h),largest=groups.reduce((max,g)=>Math.max(max,g.length),0);
  for(const g of groups)if(g.length<Math.max(8,largest*.0015))for(const i of g)out[i]=0;
  // Close only narrow gaps next to existing floor; protected objects are a hard stop.
  const radius=Math.max(1,Math.round(Math.min(w,h)/180)),dilated=new Uint8Array(out.length);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(out[y*w+x])for(let dy=-radius;dy<=radius;dy++)for(let dx=-radius;dx<=radius;dx++){const xx=x+dx,yy=y+dy;if(xx>=0&&xx<w&&yy>=0&&yy<h&&!blocked[yy*w+xx])dilated[yy*w+xx]=1;}
  const closed=new Uint8Array(out);for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*w+x;if(out[i]||blocked[i]||!dilated[i])continue;let solid=true;for(let dy=-radius;dy<=radius&&solid;dy++)for(let dx=-radius;dx<=radius;dx++){const xx=Math.max(0,Math.min(w-1,x+dx)),yy=Math.max(0,Math.min(h-1,y+dy));if(!dilated[yy*w+xx]){solid=false;break}}if(solid)closed[i]=1;}
  return {mask:Uint8ClampedArray.from(closed,v=>v*255),blocked};
}
export function buildFloorMask(result,w,h){
  const floor=new Uint8Array(w*h),protectedPixels=new Uint8Array(w*h),windows=new Uint8Array(w*h);
  // Other model labels are explicit exclusions, including walls, furniture, rugs,
  // outdoor ground and vegetation. Only unresolved pixels may be gap-filled.
  for(const entry of result){const m=entry.mask,target=entry.label==='floor'?floor:protectedPixels;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const src=(Math.min(m.height-1,Math.floor(y*m.height/h))*m.width+Math.min(m.width-1,Math.floor(x*m.width/w)))*(m.channels||1);
      if(m.data[src]>127){target[y*w+x]=1;if(entry.label==='windowpane'||entry.label==='window')windows[y*w+x]=1;}
    }
  }return refineFloor(floor,protectedPixels,windows,w,h);
}

// Overlapping close-up views give narrow strips more model pixels. Feather only
// internal crop boundaries, never the original image edges we need to recover.
export function detailCrops(w,h){
  const cw=Math.ceil(w*.65),ch=Math.ceil(h*.65);
  return [{x:0,y:0,w:cw,h:ch},{x:w-cw,y:0,w:cw,h:ch},
    {x:0,y:h-ch,w:cw,h:ch},{x:w-cw,y:h-ch,w:cw,h:ch}];
}
export function labelsFromResult(result,w,h){
  const floor=new Uint8Array(w*h),windows=new Uint8Array(w*h),objects=new Uint8Array(w*h);
  const structure=new Set(['floor','wall','ceiling','building','house','road','sidewalk','earth','land','path','step','stairs']);
  for(const r of result){const m=r.mask;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const src=(Math.min(m.height-1,Math.floor(y*m.height/h))*m.width+Math.min(m.width-1,Math.floor(x*m.width/w)))*(m.channels||1);
      if(m.data[src]<=127)continue;const i=y*w+x;
      if(r.label==='floor')floor[i]=1;
      if(r.label==='windowpane'||r.label==='window')windows[i]=1;
      if(!structure.has(r.label))objects[i]=1;
    }
  }return {floor,windows,objects};
}
export function mergeDetailMasks(base,views,w,h){
  const score=Float32Array.from(base.floor,v=>v?1:-1),objectScore=Float32Array.from(base.objects,v=>v?1:-1);
  for(const {crop,labels} of views){
    for(let y=0;y<crop.h;y++)for(let x=0;x<crop.w;x++){
      const distances=[1];
      if(crop.x>0)distances.push(x/(crop.w*.14));
      if(crop.y>0)distances.push(y/(crop.h*.14));
      if(crop.x+crop.w<w)distances.push((crop.w-1-x)/(crop.w*.14));
      if(crop.y+crop.h<h)distances.push((crop.h-1-y)/(crop.h*.14));
      const weight=2.5*Math.max(0,Math.min(...distances)),i=(y+crop.y)*w+x+crop.x,j=y*crop.w+x;
      score[i]+=weight*(labels.floor[j]?1:-1);objectScore[i]+=weight*(labels.objects[j]?1:-1);
    }
  }
  const floor=Uint8Array.from(score,v=>v>0?1:0),objects=Uint8Array.from(objectScore,v=>v>0?1:0);
  // Full-room context remains the authority for glass and outdoor openings.
  const windowProtection=refineFloor(new Uint8Array(w*h),base.windows,base.windows,w,h).blocked;
  const protectedPixels=new Uint8Array(w*h);
  for(let i=0;i<floor.length;i++){if(windowProtection[i]){floor[i]=0;objects[i]=1;}protectedPixels[i]=floor[i]?0:1;}
  const refined=refineFloor(floor,protectedPixels,base.windows,w,h);
  return {mask:refined.mask,objects};
}
