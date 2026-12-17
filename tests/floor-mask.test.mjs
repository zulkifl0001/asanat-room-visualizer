import assert from 'node:assert/strict';
import {refineFloor} from '../dist/floor-mask.mjs';
const w=80,h=60,n=w*h;
const rect=(a,x0,y0,x1,y1,v=1)=>{for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)a[y*w+x]=v};
const f=new Uint8Array(n),b=new Uint8Array(n),win=new Uint8Array(n);
rect(f,0,35,80,60);rect(b,22,40,30,50);rect(f,22,40,30,50,0);
// A one-pixel missed strip at the image edge, without any protected object.
rect(f,0,45,1,48,0);
// Two windows with wrongly labelled floor patches enclosed by their frames.
rect(win,5,4,25,25);rect(win,8,8,22,21,0);rect(f,8,8,22,21);
rect(win,45,4,65,25);rect(win,48,8,62,21,0);rect(f,48,8,62,21);
// A real separate visible floor patch between the windows must survive.
rect(f,31,20,39,30);
const r=refineFloor(f,b,win,w,h);
assert.equal(r.mask[12*w+12],0,'outdoor false floor inside first window removed');
assert.equal(r.mask[12*w+52],0,'second window handled separately');
assert.equal(r.mask[23*w+35],255,'space between windows not excluded');
assert.equal(r.mask[45*w+25],0,'furniture remains protected');
assert.equal(r.mask[46*w],255,'small edge gap closed');
assert.equal(r.mask[59*w+79],255,'bottom corner preserved');
const empty=refineFloor(new Uint8Array(n),b,win,w,h);
assert.equal(empty.mask.some(Boolean),false,'no floor invented for empty detection');
console.log('7 mask regression checks passed');
