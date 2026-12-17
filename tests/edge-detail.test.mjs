import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {mergeDetailMasks,detailCrops} from '../dist/floor-mask.mjs';
// Frozen model output from the actual sample room, not a synthetic perfect mask.
const {w,h,base,views}=JSON.parse(gunzipSync(fs.readFileSync(new URL('./fixtures/sample-room-labels.json.gz',import.meta.url))));
const {mask}=mergeDetailMasks(base,views,w,h);
for(const [x,y] of [[299,520],[294,550],[282,590],[272,630],[268,651]])assert.equal(mask[y*w+x],255,`recover narrow floor at ${x},${y}`);
for(const [x,y] of [[230,520],[240,430],[420,530],[520,545],[820,330],[600,350]])assert.equal(mask[y*w+x],0,`protect sofa/rug/furniture/exterior at ${x},${y}`);
for(const [width,height] of [[1000,667],[667,1000],[50,50]]){
  const crops=detailCrops(width,height);
  for(const [x,y] of [[0,0],[width-1,0],[0,height-1],[width-1,height-1]])assert(crops.some(c=>x>=c.x&&x<c.x+c.w&&y>=c.y&&y<c.y+c.h));
}
console.log('Sample-room narrow-strip, object, exterior and crop-edge regression checks passed');
