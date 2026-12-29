import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

test('catalog.json entries and .webp image/thumbnail assets are valid and exist on disk', () => {
 const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
 const webRoot = path.join(repoRoot, 'asanat-room-visualizer-web');
 const catalog = JSON.parse(fs.readFileSync(path.join(webRoot, 'data', 'catalog.json'), 'utf8'));

 assert.ok(Array.isArray(catalog.products) && catalog.products.length > 0, 'catalog.products must be non-empty');
 const seenIds = new Set();
 for (const product of catalog.products) {
  assert.ok(typeof product.id === 'string' && product.id.length > 0, 'product.id must be non-empty');
  assert.equal(seenIds.has(product.id), false, `Duplicate catalog product id: ${product.id}`);
  seenIds.add(product.id);
  assert.ok(product.mode === 'rug' || product.mode === 'picture', `${product.id} invalid mode ${product.mode}`);
  assert.ok(typeof product.name === 'string' && product.name.length > 0, `${product.id} missing name`);
  assert.ok(typeof product.nameTr === 'string' && product.nameTr.length > 0, `${product.id} missing nameTr`);
  assert.ok(Number.isFinite(product.widthCm) && product.widthCm > 0, `${product.id} invalid widthCm`);
  assert.ok(Number.isFinite(product.heightCm) && product.heightCm > 0, `${product.id} invalid heightCm`);
  assert.ok(product.image && product.image.endsWith('.webp'), `${product.id} image must use .webp (${product.image})`);
  assert.ok(product.thumbnail && product.thumbnail.endsWith('.webp'), `${product.id} thumbnail must use .webp (${product.thumbnail})`);
  const imageFile = path.join(webRoot, product.image);
  const thumbFile = path.join(webRoot, product.thumbnail);
  assert.equal(fs.existsSync(imageFile), true, `Missing catalog image on disk: ${imageFile}`);
  assert.equal(fs.existsSync(thumbFile), true, `Missing catalog thumbnail on disk: ${thumbFile}`);
  assert.ok(fs.statSync(imageFile).size > 0, `Empty catalog image: ${imageFile}`);
  assert.ok(fs.statSync(thumbFile).size > 0, `Empty catalog thumbnail: ${thumbFile}`);
 }

 const buildSiteSource = fs.readFileSync(path.join(repoRoot, 'scripts', 'build-site.mjs'), 'utf8');
 assert.match(buildSiteSource, /'\.webp'\s*:\s*'image\/webp'/, 'scripts/build-site.mjs must map .webp to image/webp');
});

test('ROOM_PRESETS room images and bundled masks exist on disk and site-worker serves .webp with image/webp', async () => {
 const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
 const webRoot = path.join(repoRoot, 'asanat-room-visualizer-web');
 const presetAssets = [
  'assets/sample-room.jpg',
  'assets/room-bedroom.webp',
  'assets/room-lounge.webp',
  'assets/masks/bedroom-floor.png',
  'assets/masks/bedroom-objects.png',
  'assets/masks/bedroom-carpets.png',
  'assets/masks/bedroom-walls.png',
  'assets/masks/bedroom-ceiling.png',
  'assets/masks/bedroom-windows.png',
  'assets/masks/bedroom-doors.png',
  'assets/masks/lounge-floor.png',
  'assets/masks/lounge-objects.png',
  'assets/masks/lounge-carpets.png',
  'assets/masks/lounge-walls.png',
  'assets/masks/lounge-ceiling.png',
  'assets/masks/lounge-windows.png',
  'assets/masks/lounge-doors.png'
 ];

 for (const relPath of presetAssets) {
  const fullPath = path.join(webRoot, relPath);
  assert.equal(fs.existsSync(fullPath), true, `Missing preset asset on disk: ${fullPath}`);
  assert.ok(fs.statSync(fullPath).size > 0, `Empty preset asset: ${fullPath}`);
 }

 const bedroomBytes = fs.readFileSync(path.join(webRoot, 'assets/room-bedroom.webp'));
 const bedroomWorker = createWorker({
  '/assets/room-bedroom.webp': {
   type: 'image/webp',
   data: bedroomBytes.subarray(0, 64).toString('base64')
  }
 });

 const getRes = await bedroomWorker.fetch(new Request('https://floor.test/assets/room-bedroom.webp'), {});
 assert.equal(getRes.status, 200);
 assert.equal(getRes.headers.get('Content-Type'), 'image/webp');
 assert.equal(getRes.headers.get('X-Content-Type-Options'), 'nosniff');
 assert.deepEqual(new Uint8Array(await getRes.arrayBuffer()), new Uint8Array(bedroomBytes.subarray(0, 64)));

 const headRes = await bedroomWorker.fetch(new Request('https://floor.test/assets/room-bedroom.webp', { method: 'HEAD' }), {});
 assert.equal(headRes.status, 200);
 assert.equal(headRes.headers.get('Content-Type'), 'image/webp');
});
