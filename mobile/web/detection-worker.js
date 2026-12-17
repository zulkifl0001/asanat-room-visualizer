import {labelsFromResult,detailCrops,mergeDetailMasks} from './floor-mask.mjs';
let detector;
self.onmessage=async ({data:{id,pixels,width,height}})=>{
  const progress=text=>self.postMessage({id,type:'progress',text});
  try{
    const {pipeline,env,RawImage}=await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2');
    env.allowLocalModels=false;env.backends.onnx.wasm.numThreads=1;
    if(!detector){progress('Loading the floor detector… The first use downloads the model.');detector=await pipeline('image-segmentation','Xenova/segformer-b2-finetuned-ade-512-512',{device:'wasm',dtype:'q8'});}
    progress('Inspecting the room, furniture and windows…');
    const full=await detector(new RawImage(pixels,width,height,4));
    const base=labelsFromResult(full,width,height),views=[];
    for(const [index,crop] of detailCrops(width,height).entries()){
      progress(`Checking narrow floor areas and edges… ${index+1} of 4`);
      const data=new Uint8ClampedArray(crop.w*crop.h*4);
      for(let y=0;y<crop.h;y++){
        const start=((crop.y+y)*width+crop.x)*4;
        data.set(pixels.subarray(start,start+crop.w*4),y*crop.w*4);
      }
      const result=await detector(new RawImage(data,crop.w,crop.h,4));
      views.push({crop,labels:labelsFromResult(result,crop.w,crop.h)});
    }
    const {mask,objects}=mergeDetailMasks(base,views,width,height);
    if(!mask.some(Boolean))throw new Error('No clear floor found. Set the room boundary to mark it yourself.');
    self.postMessage({id,type:'complete',mask,objects},[mask.buffer,objects.buffer]);
  }catch(error){self.postMessage({id,type:'error',message:error.message||'Detection failed'});}
};
