import assert from 'node:assert/strict';
import test from 'node:test';
import { refineLegs } from '../asanat-room-visualizer-web/leg-refinement.mjs';

const width = 140;
const height = 160;
const boundary = 80;

function sample() {
  const mask = new Uint8Array(width * height).fill(255, boundary * width);
  const pixels = new Uint8ClampedArray(mask.length * 4).fill(100);
  const objects = new Uint8Array(mask.length);
  const carpets = mask.slice();
  const windows = new Uint8Array(mask.length);
  return { mask, objects, carpets, windows, pixels };
}

function line(data, startX, startY, endY, { slope = 0, lineWidth = 2, color = 172, anchor = false } = {}) {
  for (let y = startY; y < endY; y++) {
    const x = startX + Math.round((y - boundary) * slope);
    for (let dx = 0; dx < lineWidth; dx++) {
      const index = y * width + x + dx;
      data.pixels.fill(color, index * 4, index * 4 + 3);
      if (anchor && y < boundary) data.objects[index] = 255;
    }
  }
}

test('extends a thin anchored leg over carpet and updates the three masks', () => {
  const data = sample();
  line(data, 58, 64, 100, { slope: 0.07, anchor: true });
  assert.equal(refineLegs(data, data.pixels, width, height), data);
  const recovered = 94 * width + 59;
  const adjacent = 94 * width + 63;
  assert.equal(data.objects[recovered], 255);
  assert.equal(data.mask[recovered], 0);
  assert.equal(data.carpets[recovered], 0);
  assert.equal(data.objects[adjacent], 0);
  assert.equal(data.objects[112 * width + 60], 0, 'does not extend beyond the visible leg');
});

test('rejects carpet stripes, broad shadows and steep edges even beside furniture', () => {
  const data = sample();
  for (let y = 65; y < boundary; y++) data.objects.fill(255, y * width + 20, y * width + 125);
  line(data, 30, boundary, 130);
  line(data, 64, 65, 120, { lineWidth: 15, color: 58 });
  line(data, 105, 65, 110, { slope: 0.7, color: 150 });
  const original = data.objects.slice();
  refineLegs(data, data.pixels, width, height);
  assert.deepEqual(data.objects, original);
});

test('an existing window exclusion interrupts an otherwise recoverable trace', () => {
  const data = sample();
  line(data, 75, 65, 110, { anchor: true });
  for (let y = 84; y < 89; y++) data.windows.fill(255, y * width + 69, y * width + 82);
  const original = data.objects.slice();
  refineLegs(data, data.pixels, width, height);
  assert.deepEqual(data.objects, original);
});

test('reconnects a leg past a crossbar covered by the furniture mask', () => {
  const data = sample();
  line(data, 58, 58, 100, { anchor: true });
  for (let y = 74; y < boundary; y++) data.pixels.fill(101, (y * width + 45) * 4, (y * width + 70) * 4);
  refineLegs(data, data.pixels, width, height);
  assert.equal(data.objects[94 * width + 58], 255);
  assert.equal(data.objects[94 * width + 55], 0);
});

test('bridges a short, visible metal rail gap between matching detected endpoints', () => {
  const data = sample();
  for (let x = 48; x < 71; x++) {
    const index = 108 * width + x;
    data.pixels.fill(41, index * 4, index * 4 + 3);
    if (x < 56 || x >= 60) { data.objects[index] = 255; data.mask[index] = 0; }
  }
  const gap = 108 * width + 58;
  refineLegs(data, data.pixels, width, height);
  assert.equal(data.objects[gap], 255);
  assert.equal(data.objects[gap + width], 0);
});

test('keeps projected floor inside a short gap when the rail is not visible there', () => {
  const data = sample();
  for (let x = 48; x < 71; x++) {
    if (x >= 56 && x < 60) continue;
    const index = 108 * width + x;
    data.pixels.fill(41, index * 4, index * 4 + 3);
    data.objects[index] = 255;
    data.mask[index] = 0;
  }
  const original = data.objects.slice();
  refineLegs(data, data.pixels, width, height);
  assert.deepEqual(data.objects, original);
});
