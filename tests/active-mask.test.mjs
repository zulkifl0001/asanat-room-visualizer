import assert from 'node:assert/strict';
import test from 'node:test';
import {detectRoom} from '../asanat-room-visualizer-web/detection-worker.js';
import {buildFloorMask, inferPatternedCarpet, refineFurnitureEdges} from '../asanat-room-visualizer-web/floor-mask.mjs';

const width = 80;
const height = 60;
const indexOf = (x, y) => y * width + x;
const labels = ['wall', 'floor', 'rug', 'chair', 'windowpane'];
const noop = () => {};

function roomFixture() {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let classId = y >= 32 ? 1 : 0;
      if (x >= 25 && x < 49 && y >= 37 && y < 52) classId = 2;
      if (x === 36 && y >= 34 && y <= 53) classId = 3;
      if ((x === 15 && y === 44) || (x === 0 && y > 44 && y < 48)) classId = 0;
      if (x >= 5 && x <= 24 && y >= 5 && y <= 20) {
        classId = x === 5 || x === 24 || y === 5 || y === 20 ? 4 : 1;
      }
      pixels.set([classId, x, y, 255], indexOf(x, y) * 4);
    }
  }
  return {pixels, width, height};
}

class RawImage {
  constructor(data, width, height, channels) {
    assert.equal(data.length, width * height * channels);
    Object.assign(this, {data, width, height, channels});
  }
}

function segment(image, remap = classId => classId) {
  return labels.map((label, classId) => ({
    label,
    mask: {
      width: image.width,
      height: image.height,
      channels: 1,
      data: Uint8Array.from({length: image.width * image.height}, (_, index) => {
        const start = index * image.channels;
        return Number(remap(image.data[start], image.data[start + 1], image.data[start + 2]) === classId) * 255;
      }),
    },
  }));
}

test('active worker preserves carpet support, narrow furniture, windows and image edges', async () => {
  let calls = 0;
  const detector = async image => {
    assert.ok(image.data.every((value, index) => index % 4 !== 3 || value === 255));
    if (calls++ === 0) return segment(image);
    // Simulate detail passes missing a chair leg and recovering a separate edge patch.
    return segment(image, (classId, x, y) => {
      if (classId === 3) return 2;
      if (x >= 73 && y >= 28 && y < 32) return 1;
      return classId;
    });
  };
  const {mask, objects, windows, carpets} = await detectRoom(roomFixture(), {detector, RawImage}, noop);
  assert.equal(calls, 2);
  for (const layer of [mask, objects, windows, carpets]) {
    assert.ok(layer instanceof Uint8ClampedArray);
    assert.equal(layer.length, width * height);
    assert.ok(layer.every(value => value === 0 || value === 255));
  }
  assert.equal(mask[indexOf(15, 44)], 255, 'a missed point inside the floor closes');
  assert.equal(mask[indexOf(0, 46)], 255, 'a narrow gap at the image edge closes');
  assert.equal(mask[indexOf(79, 29)], 255, 'detail recovers floor at the original image edge');
  assert.equal(mask[indexOf(28, 42)], 255, 'rug is valid floor support');
  assert.equal(carpets[indexOf(28, 42)], 255, 'rug has its own opacity mask');
  assert.equal(objects[indexOf(28, 42)], 0, 'rug does not occlude as furniture');
  assert.equal(mask[indexOf(36, 42)], 0, 'chair leg stays excluded under carpet');
  assert.equal(carpets[indexOf(36, 42)], 0, 'chair leg is excluded from the carpet mask');
  assert.equal(objects[indexOf(36, 42)], 255, 'chair leg remains opaque after missed detail predictions');
  assert.equal(mask[indexOf(12, 14)], 0, 'window interior rejects false floor');
  assert.equal(windows[indexOf(12, 14)], 255, 'window interior is filled');
  assert.equal(mask[indexOf(12, 21)], 0, 'the region outside the window stays excluded');
});

test('active worker retains the full-room result when detail inference fails', async () => {
  let calls = 0;
  const detector = async image => {
    if (calls++ === 0) return segment(image);
    throw new Error('Detail pass unavailable');
  };
  const result = await detectRoom(roomFixture(), {detector, RawImage}, noop);
  assert.equal(calls, 2);
  assert.equal(result.carpets[indexOf(26, 40)], 255);
  assert.equal(result.mask[indexOf(0, 46)], 255);
});

test('active worker previews transferable full-room masks before detail inference', async () => {
  let calls = 0;
  let preview;
  const detector = async image => {
    if (calls++ === 0) return segment(image);
    assert.ok(preview, 'full-room preview is available before the first detail pass');
    return segment(image, (classId, x, y) => x >= 73 && y >= 28 && y < 32 ? 1 : classId);
  };
  const complete = await detectRoom(roomFixture(), {detector, RawImage}, noop, masks => {
    assert.equal(calls, 1);
    preview = structuredClone(masks, {transfer: Object.values(masks).map(mask => mask.buffer)});
  });
  assert.deepEqual(Object.keys(preview).sort(), ['carpets', 'mask', 'objects', 'windows']);
  assert.equal(preview.carpets[indexOf(26, 40)], 255);
  assert.equal(preview.mask[indexOf(79, 29)], 0);
  assert.equal(complete.mask[indexOf(79, 29)], 255);
});

test('stable floor detection needs only one model pass', async () => {
  let calls = 0;
  const detector = async image => {
    calls++;
    return segment(image, (_label, _x, y) => y >= 32 ? 1 : 0);
  };
  const result = await detectRoom(roomFixture(), {detector, RawImage}, noop);
  assert.equal(calls, 1);
  assert.equal(result.mask[indexOf(30, 45)], 255);
});

test('45 degree full-frame fallback recovers weak rug evidence in room coordinates', async () => {
  let calls = 0;
  const detector = async image => {
    calls++;
    if (calls === 3) {
      assert.equal(image.width, image.height);
      assert.ok(image.width > width);
      return segment(image);
    }
    return segment(image, (label, x, y) => label === 2 && !(x < 29 && y < 40) ? 1 : label);
  };
  const {mask, carpets, objects} = await detectRoom(roomFixture(), {detector, RawImage}, noop);
  assert.equal(calls, 3);
  assert.equal(carpets[indexOf(28, 42)], 255);
  assert.equal(mask[indexOf(28, 42)], 255);
  assert.equal(carpets[indexOf(36, 42)], 0);
  assert.equal(objects[indexOf(36, 42)], 255);
});

test('image-guided extension recovers a thin leg and leaves a broad shadow on the floor', () => {
  const makeMask = () => new Uint8ClampedArray(width * height);
  const result = {mask: makeMask().fill(255), objects: makeMask(), windows: makeMask(), carpets: makeMask()};
  const pixels = new Uint8ClampedArray(width * height * 4).fill(160);
  const setGray = (x, y, value) => pixels.fill(value, indexOf(x, y) * 4, indexOf(x, y) * 4 + 3);
  for (let y = 10; y <= 22; y++) {
    setGray(20, y, 40);
    for (let x = 30; x <= 36; x++) setGray(x, y, 40);
  }
  for (const x of [20, 33]) {
    result.objects[indexOf(x, 10)] = 255;
    result.mask[indexOf(x, 10)] = 0;
  }
  refineFurnitureEdges(result, pixels, width, height);
  assert.equal(result.objects[indexOf(20, 11)], 255);
  assert.equal(result.mask[indexOf(20, 11)], 0);
  assert.equal(result.mask[indexOf(33, 11)], 255);
  assert.equal(result.mask[indexOf(20, 20)], 255);
});

function textureFixture(texture) {
  const width = 240;
  const height = 200;
  const makeMask = () => new Uint8ClampedArray(width * height);
  const result = {mask: makeMask().fill(255), objects: makeMask(), windows: makeMask(), carpets: makeMask()};
  const pixels = new Uint8ClampedArray(width * height * 4);
  const pattern = (x, y) => 112 + (Math.imul(x + 17, y + 29) % 79 < 40 ? 31 : -31);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const inPatch = x >= 60 && x < 177 && y >= 67 && y < 149;
      const value = texture === 'everywhere' || (texture === 'rug' && inPatch) ? pattern(x, y)
        : 115 + (x % 13 < 3 ? 17 : 0);
      pixels.set([value, value, value, 255], i * 4);
      if (x >= 103 && x < 137 && y >= 98 && y < 123) {
        result.objects[i] = 255;
        result.mask[i] = 0;
      }
    }
  }
  return {result, pixels, width, height};
}

test('pattern fallback marks supported rug texture and leaves furniture and plain planks alone', () => {
  const {result, pixels, width, height} = textureFixture('rug');
  inferPatternedCarpet(result, pixels, width, height);
  assert.equal(result.carpets[88 * width + 90], 255);
  assert.equal(result.carpets[112 * width + 115], 0);
  assert.equal(result.carpets[160 * width + 90], 0);
  assert.ok(result.carpets.filter(Boolean).length > 0.7 * (117 * 82 - 34 * 25));
});

test('pattern fallback rejects bare plank floors and continuous patterned floors without a smoother surround', () => {
  for (const texture of ['planks', 'everywhere']) {
    const {result, pixels, width, height} = textureFixture(texture);
    inferPatternedCarpet(result, pixels, width, height);
    assert.equal(result.carpets.some(Boolean), false);
  }
});

test('carpet refinement fills a smooth interruption inside the rug while keeping the nearby floor open', () => {
  const {result, pixels, width, height} = textureFixture('rug');
  for (let y = 88; y < 110; y++) {
    for (let x = 76; x < 100; x++) pixels.set([116, 116, 116, 255], (y * width + x) * 4);
  }
  inferPatternedCarpet(result, pixels, width, height);
  assert.equal(result.carpets[99 * width + 88], 255, 'smooth rug interior');
  assert.equal(result.carpets[112 * width + 115], 0, 'occluding furniture');
  assert.equal(result.carpets[99 * width + 50], 0, 'visible bare wood next to the rug');
});

test('direct mask builder treats carpet labels as floor, and keeps steps excluded', () => {
  const makeMask = (label, active) => ({
    label,
    mask: {width: 8, height: 8, data: Uint8Array.from({length: 64}, (_, index) => active(index) ? 255 : 0)},
  });
  const {mask, carpets, objects, blocked} = buildFloorMask([
    makeMask(' Carpet ', index => index !== 27),
    makeMask('step', index => index === 27),
  ], 8, 8);
  assert.equal(mask[26], 255);
  assert.equal(carpets[26], 255);
  assert.equal(objects[26], 0);
  assert.equal(mask[27], 0);
  assert.equal(blocked[27], 255);
});

test('active worker rejects a scene with no floor support', async () => {
  const detector = async image => segment(image, () => 0);
  await assert.rejects(
    detectRoom(roomFixture(), {detector, RawImage}, noop, () => assert.fail('Empty mask was previewed')),
    /No clear floor found/,
  );
});

test('tiny stray carpet specks do not block fallback carpet recovery', () => {
  const {result, pixels, width, height} = textureFixture('rug');
  for (let y = 10; y < 16; y++) {
    for (let x = 10; x < 20; x++) result.carpets[y * width + x] = 255;
  }
  inferPatternedCarpet(result, pixels, width, height);
  assert.equal(result.carpets[88 * width + 90], 255);
  assert.equal(result.carpets[10 * width + 12], 0, 'stray speck is cleared when fallback recovers rug');
});

test('majority-floor mottled brown rug under chair legs is recovered while wood edges stay bare', () => {
  const w = 300;
  const h = 200;
  const makeMask = () => new Uint8ClampedArray(w * h);
  const result = {mask: makeMask().fill(255), objects: makeMask(), windows: makeMask(), carpets: makeMask()};
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const onWood = x < 36 || x >= 264 || y < 22;
      if (onWood) {
        const plank = (x % 18 < 2) ? 8 : 0;
        pixels.set([220 - plank, 184 - plank, 140 - plank, 255], i * 4);
      } else {
        const mottle = ((Math.imul(x + 11, y + 7) % 53) < 26) ? 18 : -18;
        pixels.set([88 + mottle, 64 + mottle, 44 + mottle, 255], i * 4);
      }
      // Wide dining-chair leg occlusions (up to 36px wide) splitting rug center from wood-bordered sides
      if ((x >= 95 && x < 131 && y >= 15 && y < 195) || (x >= 185 && x < 200 && y >= 50 && y < 165)) {
        result.objects[i] = 255;
        result.mask[i] = 0;
      }
    }
  }
  inferPatternedCarpet(result, pixels, w, h);
  assert.equal(result.carpets[100 * w + 150], 255, 'center of mottled brown rug is recovered');
  assert.equal(result.carpets[100 * w + 70], 255, 'left side across chair leg is recovered');
  assert.equal(result.carpets[100 * w + 15], 0, 'exposed honey wood edge stays bare');
  assert.equal(result.carpets[100 * w + 110], 0, 'chair leg stays excluded');
});

test('solid low-contrast tonal rug is recovered while smooth lighting gradient on bare wood is rejected', () => {
  const w = 240;
  const h = 180;
  const makeMask = () => new Uint8ClampedArray(w * h);
  const rugRes = {mask: makeMask().fill(255), objects: makeMask(), windows: makeMask(), carpets: makeMask()};
  const rugPx = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const inRug = x >= 60 && x < 180 && y >= 45 && y < 135;
      if (inRug) rugPx.set([92, 68, 52, 255], i * 4);
      else rugPx.set([212, 178, 132, 255], i * 4);
    }
  }
  inferPatternedCarpet(rugRes, rugPx, w, h);
  assert.equal(rugRes.carpets[90 * w + 120], 255, 'solid tonal rug center recovered');
  assert.equal(rugRes.carpets[90 * w + 20], 0, 'surrounding wood stays bare');

  const gradRes = {mask: makeMask().fill(255), objects: makeMask(), windows: makeMask(), carpets: makeMask()};
  const gradPx = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = x / (w - 1);
      const scale = 0.55 + 0.45 * t;
      gradPx.set([Math.round(212 * scale), Math.round(178 * scale), Math.round(132 * scale), 255], (y * w + x) * 4);
    }
  }
  inferPatternedCarpet(gradRes, gradPx, w, h);
  assert.equal(gradRes.carpets.some(Boolean), false, 'smooth lighting gradient on wood is not marked as rug');
});
