const MAX_PHOTO = 8 * 1024 * 1024;
const unavailable = () => Response.json({error:'Laptop detector is offline. Keep the laptop and its testing connection running.'},{status:503,headers:{'Cache-Control':'no-store'}});
export function createWorker(assets) {
 return {async fetch(request,env){
  const url=new URL(request.url),path=url.pathname;
  if(path.startsWith('/api/')){
   const allowed=path==='/api/floor-health'?'GET':path==='/api/floor-mask'?'POST':null;
   if(!allowed)return new Response('Not found',{status:404});
   if(request.method!==allowed)return new Response('Method not allowed',{status:405});
   if(request.method==='POST'&&request.headers.get('Origin')!==url.origin)return new Response('Forbidden',{status:403});
   if(!env.FLOOR_API_URL||!env.FLOOR_API_TOKEN)return unavailable();
   let body;
   if(allowed==='POST'){
    if(request.headers.get('Content-Type')!=='image/png')return new Response('PNG required',{status:415});
    if(Number(request.headers.get('Content-Length'))>MAX_PHOTO)return new Response('Photo too large',{status:413});
    const reader=request.body?.getReader();if(!reader)return new Response('Photo required',{status:400});
    const chunks=[];let length=0;
    for(;;){const {value,done}=await reader.read();if(done)break;length+=value.length;if(length>MAX_PHOTO){await reader.cancel();return new Response('Photo too large',{status:413});}chunks.push(value);}
    body=new Uint8Array(length);let offset=0;for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.length;}
   }
   try{
    const upstream=new URL(env.FLOOR_API_URL);if(upstream.protocol!=='https:')return unavailable();
    upstream.pathname=path;upstream.search='';
    const response=await fetch(upstream,{method:allowed,headers:{Authorization:'Bearer '+env.FLOOR_API_TOKEN,'Content-Type':'image/png'},body,redirect:'error',signal:AbortSignal.timeout(115000)});
    if(!response.ok)return unavailable();
    return new Response(response.body,{status:200,headers:{'Content-Type':response.headers.get('Content-Type')||'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
   }catch{return unavailable();}
  }
  if(!['GET','HEAD'].includes(request.method))return new Response('Method not allowed',{status:405});
  const asset=assets[path==='/'?'/index.html':path];
  if(!asset)return new Response('Not found',{status:404});
  const bytes=Uint8Array.from(atob(asset.data),c=>c.charCodeAt(0));
  return new Response(request.method==='HEAD'?null:bytes,{headers:{'Content-Type':asset.type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'}});
 }};
}
