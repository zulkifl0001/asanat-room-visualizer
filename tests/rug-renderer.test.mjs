import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRugLighting,
  inverseRugTransform,
  visibleRugBounds
} from '../asanat-room-visualizer-web/rug-renderer.mjs';

function project(matrix, { x, y }) {
  const [a, b, c, d, e, f, g, h, i] = matrix;
  const scale = g * x + h * y + i;
  return [(a * x + b * y + c) / scale, (d * x + e * y + f) / scale];
}

function closeTo(actual, expected) {
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-8));
}

test('the inverse maps skewed corners and the diagonal intersection into texture space', () => {
  const quad = [{ x: 60, y: 20 }, { x: 140, y: 20 }, { x: 200, y: 140 }, { x: 0, y: 140 }];
  const matrix = inverseRugTransform(quad);
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
  quad.forEach((point, i) => closeTo(project(matrix, point), corners[i]));
  closeTo(project(matrix, { x: 100, y: 20 + 120 * 2 / 7 }), [.5, .5]);
});

test('rotation and translation preserve texture correspondence', () => {
  const quad = [{ x: 1200, y: 970 }, { x: 1200, y: 1010 }, { x: 1160, y: 1010 }, { x: 1160, y: 970 }];
  const matrix = inverseRugTransform(quad);
  closeTo(project(matrix, { x: 1180, y: 1000 }), [.75, .5]);
  assert.equal(inverseRugTransform([quad[0], quad[2], quad[1], quad[3]]), null);
});

test('visible alpha determines the physical footprint of transparent artwork', () => {
  const image = { width: 6, height: 5, data: new Uint8ClampedArray(6 * 5 * 4) };
  assert.equal(visibleRugBounds(image), null);
  image.data[3] = 5;
  image.data[(1 * 6 + 2) * 4 + 3] = 64;
  image.data[(3 * 6 + 4) * 4 + 3] = 255;
  assert.deepEqual(visibleRugBounds(image), { x: 2, y: 1, width: 3, height: 3 });
});

test('lighting retains broad gradients and smooths fine texture', () => {
  const room = { width: 240, height: 120, data: new Uint8ClampedArray(240 * 120 * 4) };
  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      const value = (x < room.width / 2 ? 75 : 205) + ((x + y) % 2 ? -35 : 35);
      room.data.set([value, value, value, 255], (y * room.width + x) * 4);
    }
  }
  const field = createRugLighting(room);
  const middle = Math.floor(field.height / 2) * field.width;
  assert.equal(field.data[(middle + 1) * 4], field.data[(middle + 3) * 4]);
  assert.ok(field.data[(middle + 1) * 4] < field.data[(middle + field.width - 2) * 4]);
  assert.equal(createRugLighting(room), field);
  assert.equal(createRugLighting().data[0], 128);
});

test('lighting retains diagonal sun bands and local shade without repeating the underlying pattern', () => {
  const room = { width: 384, height: 240, data: new Uint8ClampedArray(384 * 240 * 4) };
  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      const acrossBand = x - Math.floor(y * .24);
      const pattern = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 ? 28 : -28;
      let value = 122 + pattern;
      if (acrossBand >= 146 && acrossBand < 163) value = 238 + pattern * .2;
      if (acrossBand >= 250 && acrossBand < 280) value = 49 + pattern * .35;
      room.data.set([value + 15, value, value - 15, 255], (y * room.width + x) * 4);
    }
  }
  const field = createRugLighting(room);
  const gain = (x, y = 128) => {
    const row = Math.floor(y * field.height / room.height);
    const col = Math.floor(x * field.width / room.width);
    return 1 + (field.data[(row * field.width + col) * 4] - 128) / 320;
  };
  const surface = gain(110);
  assert.ok(gain(183) > surface + .27, 'direct sunlight should noticeably brighten the rug');
  assert.ok(gain(178) - gain(174) > .15, 'the sunlight boundary should remain sharp');
  assert.ok(gain(288) < surface - .13, 'a nearby shadow should lower the rug brightness');
  const repeating = Array.from({ length: 40 }, (_, i) => gain(i + 64));
  assert.ok(Math.max(...repeating) - Math.min(...repeating) < .015, 'fine carpet pattern should not transfer');
});

test('direct-light confidence crosses a darker fabric stripe but preserves a window-bar shadow', () => {
  const width = 192;
  const height = 105;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inPane = x > 64 && x < 105 && y > 35 && y < 65;
      let value = 105;
      if (inPane) {
        value = 232;
        if (y >= 48 && y <= 50) value = 153;
        if (x === 84 || x === 85) value = 102;
      }
      data.set([value + 17, value, value - 14, 255], (y * width + x) * 4);
    }
  }
  const field = createRugLighting({ data, width, height });
  const direct = (x, y) => field.data[(y * width + x) * 4 + 1];
  assert.ok(direct(73, 45) >= 60);
  assert.ok(direct(73, 49) >= 20);
  assert.equal(direct(84, 49), 0);
  assert.equal(direct(64, 49), 0);
});

test('pale carpet with isolated nearly clipped yarn does not seed direct light', () => {
  const width = 240;
  const height = 150;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pale = x > 50 && x < 190 && y > 35 && y < 115;
      let value = pale ? 218 + 8 * ((x + y) % 2) : 105;
      if (pale && x % 6 === 0 && y % 6 === 0) value = 251;
      data.set([value + 9, value, value - 12, 255], (y * width + x) * 4);
    }
  }
  const field = createRugLighting({ data, width, height });
  assert.equal(field.data.some((value, index) => index % 4 === 1 && value > 0), false);
});
