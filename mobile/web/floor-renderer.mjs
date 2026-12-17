// Inverse mapping of a plane, continuous all the way to zero perspective.
export function planePoint(x,y,w,h,top,depth) {
  const q=Math.max(.08,1-depth+depth*(y-top)/Math.max(1,h-top));
  return [(x-w/2)/q,(y-h)/q];
}

export function texturePyramid(texture) {
  const levels=[texture];
  while(levels.at(-1).width>1){
    const prev=levels.at(-1),w=Math.max(1,prev.width>>1),h=Math.max(1,prev.height>>1),data=new Uint8ClampedArray(w*h*4);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++)for(let c=0;c<4;c++){
      const p=((y*2)*prev.width+x*2)*4+c;
      data[(y*w+x)*4+c]=(prev.data[p]+prev.data[p+4]+prev.data[p+prev.width*4]+prev.data[p+prev.width*4+4])/4;
    }
    levels.push({width:w,height:h,data});
  }
  return levels;
}

function blur(values,w,h,r){
  const tmp=new Float32Array(values.length),out=new Float32Array(values.length);
  for(let y=0;y<h;y++){
    let sum=0;for(let x=-r;x<=r;x++)sum+=values[y*w+Math.max(0,Math.min(w-1,x))];
    for(let x=0;x<w;x++){tmp[y*w+x]=sum/(2*r+1);sum+=values[y*w+Math.min(w-1,x+r+1)]-values[y*w+Math.max(0,x-r)];}
  }
  for(let x=0;x<w;x++){
    let sum=0;for(let y=-r;y<=r;y++)sum+=tmp[Math.max(0,Math.min(h-1,y))*w+x];
    for(let y=0;y<h;y++){out[y*w+x]=sum/(2*r+1);sum+=tmp[Math.min(h-1,y+r+1)*w+x]-tmp[Math.max(0,y-r)*w+x];}
  }
  return out;
}

export function roomLight(original,mask){
  const {width:w,height:h,data}=original,weights=Float32Array.from(mask,v=>v/255),lum=new Float32Array(mask.length),samples=[];
  for(let i=0;i<lum.length;i++){
    const p=i*4,l=(.2126*data[p]+.7152*data[p+1]+.0722*data[p+2])/255;
    lum[i]=l*weights[i];if(mask[i]>240&&i%8===0)samples.push(l);
  }
  samples.sort((a,b)=>a-b);const median=Math.max(.08,samples[Math.floor(samples.length*.5)]||.5);
  // Normalize blur by floor coverage so nearby furniture doesn't darken the floor.
  const r=Math.max(3,Math.round(Math.min(w,h)*.05)),smooth=blur(lum,w,h,r),coverage=blur(weights,w,h,r);
  const local=blur(lum,w,h,2),localCoverage=blur(weights,w,h,2),distance=Float32Array.from(mask,v=>v>127?w+h:0);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*w+x;if(x)distance[i]=Math.min(distance[i],distance[i-1]+1);if(y)distance[i]=Math.min(distance[i],distance[i-w]+1);}
  for(let y=h-1;y>=0;y--)for(let x=w-1;x>=0;x--){const i=y*w+x;if(x<w-1)distance[i]=Math.min(distance[i],distance[i+1]+1);if(y<h-1)distance[i]=Math.min(distance[i],distance[i+w]+1);}
  return Float32Array.from(smooth,(v,i)=>{
    const broad=v/Math.max(.001,coverage[i]),base=Math.max(.65,Math.min(1.25,broad/median));
    const contact=Math.max(.35,Math.min(1,(local[i]/Math.max(.001,localCoverage[i]))/Math.max(.04,broad)));
    return base*(1-(1-contact)*Math.exp(-distance[i]/5));
  });
}

function bilinear(level,u,v,c){
  const w=level.width,h=level.height,x=((u*w%w)+w)%w,y=((v*h%h)+h)%h;
  const x0=Math.floor(x),y0=Math.floor(y),dx=x-x0,dy=y-y0,x1=(x0+1)%w,y1=(y0+1)%h,d=level.data;
  return (d[(y0*w+x0)*4+c]*(1-dx)+d[(y0*w+x1)*4+c]*dx)*(1-dy)+(d[(y1*w+x0)*4+c]*(1-dx)+d[(y1*w+x1)*4+c]*dx)*dy;
}

export function renderFloor(original,mask,levels,light,{scale=1,angle=0,depth=.6,shade=.55,compare=1,anchor=null}={}){
  const {width:w,height:h}=original,out=new Uint8ClampedArray(original.data);let top=h;
  for(let y=0;y<h;y++)if(mask.subarray(y*w,(y+1)*w).some(v=>v>100)){top=y;break;}
  if(anchor!==null)top=anchor;
  const size=scale*w*.5,cs=Math.cos(angle),sn=Math.sin(angle),cut=Math.floor(w*(1-compare));
  for(let y=top;y<h;y++)for(let x=cut;x<w;x++){
    const i=y*w+x,a=mask[i]/255;if(!a)continue;
    const [px,py]=planePoint(x,y,w,h,top,depth),u=(px*cs-py*sn)/size,v=(px*sn+py*cs)/size;
    const [nx,ny]=planePoint(x,y+1,w,h,top,depth),[rx]=planePoint(x+1,y,w,h,top,depth);
    const footprint=Math.max(Math.abs(rx-px),Math.hypot(nx-px,ny-py))*levels[0].width/size;
    const lod=Math.max(0,Math.min(levels.length-1,Math.log2(Math.max(1,footprint)))),lo=Math.floor(lod),hi=Math.min(levels.length-1,lo+1),blend=lod-lo;
    // Illumination is multiplicative in linear light, independent of old material color.
    const illumination=1+shade*((light?.[i]||1)-1),p=i*4;
    for(let c=0;c<3;c++){
      const t=bilinear(levels[lo],u,v,c)*(1-blend)+bilinear(levels[hi],u,v,c)*blend;
      const corrected=255*Math.pow(Math.max(0,Math.min(1,Math.pow(t/255,2.2)*illumination)),1/2.2);
      out[p+c]=original.data[p+c]*(1-a)+corrected*a;
    }
  }
  return out;
}

export function renderWall(original, source, mask, levels, {scale=1, shade=0.55, compare=1}={}) {
  const {width:w, height:h} = original;
  const out = new Uint8ClampedArray(original.data);
  const size = scale * w;
  const cut = Math.floor(w * (1 - compare));
  for(let y=0; y<h; y++) {
    for(let x=cut; x<w; x++) {
      const i = y*w+x, a = mask[i]/255;
      if(!a) continue;
      
      const p = i*4;
      const r = source.data[p]/255, g = source.data[p+1]/255, b = source.data[p+2]/255;
      
      // Convert sRGB to linear for physically accurate lighting preservation
      const lr = Math.pow(r, 2.2), lg = Math.pow(g, 2.2), lb = Math.pow(b, 2.2);
      const lum = Math.max(0.001, 0.2126 * lr + 0.7152 * lg + 0.0722 * lb);
      
      const u = x/size, v = y/size;
      const pr = bilinear(levels[0], u, v, 0) / 255;
      const pg = bilinear(levels[0], u, v, 1) / 255;
      const pb = bilinear(levels[0], u, v, 2) / 255;
      
      // Paint color (albedo) in linear space
      const p_r = Math.pow(pr, 2.2), p_g = Math.pow(pg, 2.2), p_b = Math.pow(pb, 2.2);
      
      // We scale the illumination by (shade * 2) so 0.5 shade is exactly 1x (neutral)
      const illumination = lum * (shade * 2.0);
      
      // Final color in linear space (Albedo * Illumination)
      const fr = p_r * illumination;
      const fg = p_g * illumination;
      const fb = p_b * illumination;
      
      // Convert back to sRGB display space
      out[p]   = original.data[p]   * (1-a) + Math.min(255, Math.pow(fr, 1/2.2) * 255) * a;
      out[p+1] = original.data[p+1] * (1-a) + Math.min(255, Math.pow(fg, 1/2.2) * 255) * a;
      out[p+2] = original.data[p+2] * (1-a) + Math.min(255, Math.pow(fb, 1/2.2) * 255) * a;
    }
  }
  return out;
}
