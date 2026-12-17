import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorker} from '../server/site-worker.mjs';
const worker=createWorker({'/index.html':{type:'text/html',data:btoa('Floor studio')}});
test('static assets and restricted API routes',async()=>{
 assert.equal(await (await worker.fetch(new Request('https://floor.test/'),{})).text(),'Floor studio');
 assert.equal((await worker.fetch(new Request('https://floor.test/api/arbitrary'),{})).status,404);
 assert.equal((await worker.fetch(new Request('https://floor.test/api/floor-mask',{method:'POST',body:'x'}),{})).status,403);
 assert.equal((await worker.fetch(new Request('https://floor.test/api/floor-health'),{})).status,503);
});
test('proxy keeps secret server-side and forwards only PNG to fixed endpoint',async()=>{
 const originalFetch=globalThis.fetch;let seen;
 globalThis.fetch=async(url,options)=>{seen={url,options};return new Response(new Uint8Array([1,2]),{headers:{'Content-Type':'application/octet-stream'}})};
 try{
  const response=await worker.fetch(new Request('https://floor.test/api/floor-mask',{method:'POST',headers:{Origin:'https://floor.test','Content-Type':'image/png'},body:new Uint8Array([4,5])}),{FLOOR_API_URL:'https://model.test',FLOOR_API_TOKEN:'secret'});
  assert.equal(response.status,200);assert.equal(seen.url.href,'https://model.test/api/floor-mask');assert.equal(seen.options.headers.Authorization,'Bearer secret');assert.deepEqual([...seen.options.body],[4,5]);assert.equal(response.headers.has('Authorization'),false);
 }finally{globalThis.fetch=originalFetch;}
});
test('rejects oversized photos before forwarding',async()=>{
 const response=await worker.fetch(new Request('https://floor.test/api/floor-mask',{method:'POST',headers:{Origin:'https://floor.test','Content-Type':'image/png','Content-Length':'9000000'},body:'x'}),{FLOOR_API_URL:'https://model.test',FLOOR_API_TOKEN:'secret'});
 assert.equal(response.status,413);
});
