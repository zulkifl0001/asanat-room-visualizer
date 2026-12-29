import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRugLighting,
  fastAmbientLight,
  getCachedRugLighting,
  setCachedRugLighting,
  sampleFrameColor,
  drawRug,
  drawWallPicture,
  inverseRugTransform,
  visibleRugBounds
} from '../asanat-room-visualizer-web/rug-renderer.mjs';
import {
  calculatePictureFrameGeometry,
  computeProductDimensions,
  insidePolygon
} from '../asanat-room-visualizer-web/wall-geometry.mjs';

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

test('high-res narrow cast shadow stays deep and crisp while fine neutral pattern stays flat', () => {
  const width = 1000;
  const height = 660;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pattern = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 ? 22 : -22;
      let value = 120 + pattern;
      // 12px wide narrow cast shadow on sunlit floor
      if (x >= 494 && x < 506 && y >= 240 && y < 420) value = 48;
      // Sunlit patch beside shadow
      else if (x >= 440 && x < 560 && y >= 240 && y < 420) value = 244;
      data.set([Math.min(255, value + 10), value, Math.max(0, value - 10), 255], (y * width + x) * 4);
    }
  }
  const field = createRugLighting({ data, width, height });
  assert.equal(field.height <= 512 && field.width === 512, true);
  const gainAt = (x, y) => {
    const col = Math.floor(x * field.width / width);
    const row = Math.floor(y * field.height / height);
    return 1 + (field.data[(row * field.width + col) * 4] - 128) / 320;
  };
  assert.ok(gainAt(500, 330) < 0.72, `narrow cast shadow gain should drop below 0.72, got ${gainAt(500, 330)}`);
  assert.ok(gainAt(470, 330) > 1.25, 'adjacent sunlit area should stay bright');
  const neutral = Array.from({ length: 40 }, (_, i) => gainAt(100 + i, 330));
  assert.ok(Math.max(...neutral) - Math.min(...neutral) < 0.015, 'fine pattern in neutral light should stay flat');
});

test('dark sunlit surface bridged between bright patches carries direct light while shadow stays dark', () => {
  const width = 240;
  const height = 140;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let value = 38;
      if (x >= 85 && x < 145 && y >= 48 && y < 86) {
        // Bright sunlit floor on left/right, darker sunlit rug strip in middle, and a cast bar shadow
        value = (x >= 108 && x < 122) ? 136 : 240;
        if (x >= 114 && x <= 116) value = 36;
      }
      data.set([Math.min(255, value + 14), value, Math.max(0, value - 12), 255], (y * width + x) * 4);
    }
  }
  const field = createRugLighting({ data, width, height });
  const direct = (x, y) => field.data[(y * width + x) * 4 + 1];
  assert.ok(direct(112, 70) > 0, 'bridged dark sunlit surface should receive direct light');
  assert.equal(direct(115, 70), 0, 'cast bar shadow inside dark sunlit surface stays dark');
});

test('createRugLighting encodes neutral Channel B=128, ambientTint, lightDir, and grainAmount', () => {
  const width = 120;
  const height = 80;
  const neutralData = new Uint8ClampedArray(width * height * 4);
  const warmData = new Uint8ClampedArray(width * height * 4);
  const coolData = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const noise = ((x * 7 + y * 13) % 5) - 2;
      const base = 120 + noise;
      neutralData.set([base, base, base, 255], i);
      warmData.set([Math.min(255, base + 45), base + 10, Math.max(0, base - 35), 255], i);
      coolData.set([Math.max(0, base - 35), base, Math.min(255, base + 45), 255], i);
    }
  }

  const neutralField = createRugLighting({ width, height, data: neutralData });
  const warmField = createRugLighting({ width, height, data: warmData });
  const coolField = createRugLighting({ width, height, data: coolData });

  const midIdx = (Math.floor(neutralField.height / 2) * neutralField.width + Math.floor(neutralField.width / 2)) * 4;
  assert.equal(neutralField.data[midIdx + 2], 128, 'Neutral room must encode Channel B = 128');
  assert.ok(warmField.data[midIdx + 2] > 128, 'Warm room must encode Channel B > 128');
  assert.ok(coolField.data[midIdx + 2] < 128, 'Cool room must encode Channel B < 128');

  assert.deepEqual(neutralField.ambientTint, [1, 1, 1], 'Neutral room ambientTint must be [1, 1, 1]');
  assert.ok(warmField.ambientTint[0] > warmField.ambientTint[2], 'Warm room ambientTint must favor red over blue');
  assert.ok(coolField.ambientTint[2] > coolField.ambientTint[0], 'Cool room ambientTint must favor blue over red');
  for (const field of [neutralField, warmField, coolField]) {
    assert.ok(field.ambientTint.every(c => c >= 0.92 && c <= 1.08), 'ambientTint must stay clamped in [0.92, 1.08]');
    assert.equal(field.lightDir.length, 2, 'lightDir must be a 2D vector');
    const dirMag = Math.hypot(field.lightDir[0], field.lightDir[1]);
    assert.ok(Math.abs(dirMag - 1) < 1e-6, 'lightDir must be unit-normalized');
    assert.ok(field.lightDir[1] > 0, 'lightDir y component must point downward');
    assert.ok(field.grainAmount >= 0.006 && field.grainAmount <= 0.022, 'grainAmount must fall in [0.006, 0.022]');
  }
});

test('fastAmbientLight and lighting WeakMap cache helpers behave consistently', () => {
  assert.equal(fastAmbientLight(null).data[0], 128, 'fastAmbientLight(null) returns neutral light');
  assert.equal(fastAmbientLight(null).data[2], 128, 'fastAmbientLight(null) neutral Channel B is 128');

  const room = { width: 160, height: 100, data: new Uint8ClampedArray(160 * 100 * 4) };
  for (let y = 0; y < room.height; y++) {
    for (let x = 0; x < room.width; x++) {
      const luma = y < 50 ? 180 : 100;
      room.data.set([luma, luma, luma, 255], (y * room.width + x) * 4);
    }
  }

  assert.equal(getCachedRugLighting(room), null, 'Fresh room has no cached full lighting');
  const fast = fastAmbientLight(room);
  assert.ok(fast.width > 0 && fast.height > 0 && fast.data.length === fast.width * fast.height * 4);
  assert.equal(fast.data[2], 128, 'Neutral fastAmbientLight Channel B is 128');
  assert.equal(fast.ambientTint.length, 3);
  assert.equal(fast.lightDir.length, 2);
  assert.ok(fast.grainAmount >= 0.006 && fast.grainAmount <= 0.022);
  assert.equal(fastAmbientLight(room), fast, 'fastAmbientLight caches per room object');

  const customField = {
    width: 2,
    height: 2,
    data: Uint8Array.of(128, 0, 128, 255, 128, 0, 128, 255, 128, 0, 128, 255, 128, 0, 128, 255),
    ambientTint: [1, 1, 1],
    lightDir: [0, 1],
    grainAmount: 0.01
  };
  assert.equal(setCachedRugLighting(room, customField), customField);
  assert.equal(getCachedRugLighting(room), customField);
  assert.equal(createRugLighting(room), customField, 'createRugLighting returns cached field when present');
});

test('sampleFrameColor and drawWallPicture render 3D extruded wall pictures cleanly', () => {
  function createMockCanvas(width = 0, height = 0) {
    const canvas = {
      width,
      height,
      pixels: new Uint8ClampedArray(width * height * 4),
      _ctx: null,
      getContext(type) {
        if (type === 'webgl2') return null;
        if (!this._ctx || this._ctx.canvas !== this) {
          this._ctx = createMockContext(this);
        }
        return this._ctx;
      }
    };
    return canvas;
  }

  function resizePixels(canvas) {
    const needed = canvas.width * canvas.height * 4;
    if (canvas.pixels.length !== needed) {
      canvas.pixels = new Uint8ClampedArray(needed);
    }
  }

  function createMockContext(canvas) {
    let pathPoints = [];
    const stack = [];
    return {
      canvas,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      save() {
        stack.push({
          globalAlpha: this.globalAlpha,
          globalCompositeOperation: this.globalCompositeOperation,
          fillStyle: this.fillStyle,
          strokeStyle: this.strokeStyle,
          lineWidth: this.lineWidth
        });
      },
      restore() {
        const prev = stack.pop();
        if (prev) Object.assign(this, prev);
      },
      clearRect(x, y, w, h) {
        resizePixels(canvas);
        const x0 = Math.max(0, Math.floor(x));
        const y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(canvas.width, Math.ceil(x + w));
        const y1 = Math.min(canvas.height, Math.ceil(y + h));
        for (let row = y0; row < y1; row++) {
          canvas.pixels.fill(0, (row * canvas.width + x0) * 4, (row * canvas.width + x1) * 4);
        }
      },
      createImageData(w, h) {
        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
      },
      getImageData(x, y, w, h) {
        resizePixels(canvas);
        const out = new Uint8ClampedArray(w * h * 4);
        for (let row = 0; row < h; row++) {
          const sy = y + row;
          if (sy < 0 || sy >= canvas.height) continue;
          for (let col = 0; col < w; col++) {
            const sx = x + col;
            if (sx < 0 || sx >= canvas.width) continue;
            const si = (sy * canvas.width + sx) * 4;
            const di = (row * w + col) * 4;
            out[di] = canvas.pixels[si];
            out[di + 1] = canvas.pixels[si + 1];
            out[di + 2] = canvas.pixels[si + 2];
            out[di + 3] = canvas.pixels[si + 3];
          }
        }
        return { width: w, height: h, data: out };
      },
      putImageData(imgData, dx, dy) {
        resizePixels(canvas);
        for (let row = 0; row < imgData.height; row++) {
          const ty = dy + row;
          if (ty < 0 || ty >= canvas.height) continue;
          for (let col = 0; col < imgData.width; col++) {
            const tx = dx + col;
            if (tx < 0 || tx >= canvas.width) continue;
            const si = (row * imgData.width + col) * 4;
            const di = (ty * canvas.width + tx) * 4;
            canvas.pixels[di] = imgData.data[si];
            canvas.pixels[di + 1] = imgData.data[si + 1];
            canvas.pixels[di + 2] = imgData.data[si + 2];
            canvas.pixels[di + 3] = imgData.data[si + 3];
          }
        }
      },
      drawImage(src, ...args) {
        resizePixels(canvas);
        let sx = 0, sy = 0, sw = src.width, sh = src.height, dx = 0, dy = 0, dw = src.width, dh = src.height;
        if (args.length === 2) {
          [dx, dy] = args;
        } else if (args.length === 4) {
          [dx, dy, dw, dh] = args;
        } else if (args.length === 8) {
          [sx, sy, sw, sh, dx, dy, dw, dh] = args;
        }
        if (!src.pixels) src.pixels = src.data;
        if (!src.pixels || dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) return;
        for (let row = 0; row < Math.round(dh); row++) {
          const ty = Math.round(dy) + row;
          if (ty < 0 || ty >= canvas.height) continue;
          const srcY = Math.min(src.height - 1, Math.max(0, Math.floor(sy + (row + 0.5) * sh / dh)));
          for (let col = 0; col < Math.round(dw); col++) {
            const tx = Math.round(dx) + col;
            if (tx < 0 || tx >= canvas.width) continue;
            const srcX = Math.min(src.width - 1, Math.max(0, Math.floor(sx + (col + 0.5) * sw / dw)));
            const si = (srcY * src.width + srcX) * 4;
            const di = (ty * canvas.width + tx) * 4;
            const srcA = (src.pixels[si + 3] / 255) * this.globalAlpha;
            if (this.globalCompositeOperation === 'destination-in') {
              canvas.pixels[di + 3] = Math.round(canvas.pixels[di + 3] * srcA);
            } else if (srcA > 0) {
              const dstA = canvas.pixels[di + 3] / 255;
              const outA = srcA + dstA * (1 - srcA);
              if (outA > 0) {
                canvas.pixels[di] = Math.round((src.pixels[si] * srcA + canvas.pixels[di] * dstA * (1 - srcA)) / outA);
                canvas.pixels[di + 1] = Math.round((src.pixels[si + 1] * srcA + canvas.pixels[di + 1] * dstA * (1 - srcA)) / outA);
                canvas.pixels[di + 2] = Math.round((src.pixels[si + 2] * srcA + canvas.pixels[di + 2] * dstA * (1 - srcA)) / outA);
                canvas.pixels[di + 3] = Math.round(outA * 255);
              }
            }
          }
        }
      },
      fillRect(x, y, w, h) {
        resizePixels(canvas);
        const x0 = Math.max(0, Math.floor(x));
        const y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(canvas.width, Math.ceil(x + w));
        const y1 = Math.min(canvas.height, Math.ceil(y + h));
        for (let row = y0; row < y1; row++) {
          for (let col = x0; col < x1; col++) {
            const di = (row * canvas.width + col) * 4;
            canvas.pixels[di + 3] = 255;
          }
        }
      },
      beginPath() { pathPoints = []; },
      moveTo(x, y) { pathPoints.push({ x, y }); },
      lineTo(x, y) { pathPoints.push({ x, y }); },
      closePath() {},
      fill() {
        resizePixels(canvas);
        if (pathPoints.length < 3) return;
        const minX = Math.max(0, Math.floor(Math.min(...pathPoints.map(p => p.x))));
        const maxX = Math.min(canvas.width - 1, Math.ceil(Math.max(...pathPoints.map(p => p.x))));
        const minY = Math.max(0, Math.floor(Math.min(...pathPoints.map(p => p.y))));
        const maxY = Math.min(canvas.height - 1, Math.ceil(Math.max(...pathPoints.map(p => p.y))));
        const match = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(this.fillStyle);
        const [r, g, b] = match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [40, 35, 30];
        for (let py = minY; py <= maxY; py++) {
          for (let px = minX; px <= maxX; px++) {
            if (insidePolygon({ x: px + 0.5, y: py + 0.5 }, pathPoints)) {
              const di = (py * canvas.width + px) * 4;
              canvas.pixels[di] = r;
              canvas.pixels[di + 1] = g;
              canvas.pixels[di + 2] = b;
              canvas.pixels[di + 3] = 255;
            }
          }
        }
      },
      stroke() {}
    };
  }

  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return createMockCanvas(1, 1);
    }
  };

  try {
    // 40x56 artwork with warm wood frame border [140, 95, 60] and blue center
    const artW = 40;
    const artH = 56;
    const artData = new Uint8ClampedArray(artW * artH * 4);
    for (let y = 0; y < artH; y++) {
      for (let x = 0; x < artW; x++) {
        const isBorder = x < 3 || x >= artW - 3 || y < 3 || y >= artH - 3;
        const i = (y * artW + x) * 4;
        if (isBorder) {
          artData.set([140, 95, 60, 255], i);
        } else {
          artData.set([30, 70, 180, 255], i);
        }
      }
    }
    const artImage = { width: artW, height: artH, naturalWidth: artW, naturalHeight: artH, data: artData };

    const sampledColor = sampleFrameColor(artImage);
    assert.deepEqual(sampledColor, [140, 95, 60], 'sampleFrameColor must extract border frame RGB');

    const destCanvas = createMockCanvas(320, 240);
    const destCtx = destCanvas.getContext('2d');
    const roomPixels = { width: 320, height: 240, data: new Uint8ClampedArray(320 * 240 * 4).fill(140) };
    const product = { widthCm: 50, heightCm: 70 };
    const rect = computeProductDimensions({
      mode: 'picture',
      product,
      scaleValue: 100,
      x: 80,
      y: 120,
      canvasWidth: 320,
      canvasHeight: 240,
      isSampleRoom: true
    });
    const frameGeometry = calculatePictureFrameGeometry({
      product,
      rect: { ...rect, wallGeom: { scale: 0.9, yaw: 58 } },
      scale: 100,
      rotation: 0,
      x: 80,
      y: 120,
      canvasWidth: 320,
      canvasHeight: 240,
      depthCm: 3.2
    });
    assert.ok(frameGeometry.sides.length >= 1, 'Expected extruded bevel sides for 58° yaw');

    drawWallPicture(destCtx, {
      image: artImage,
      quad: frameGeometry.frontQuad,
      roomPixels,
      light: createRugLighting(roomPixels),
      frameGeometry,
      frameColor: sampledColor,
      opacity: 1
    });

    let nonEmptyPixels = 0;
    let sawBevelShade = false;
    for (let i = 0; i < destCanvas.pixels.length; i += 4) {
      if (destCanvas.pixels[i + 3] > 0) {
        nonEmptyPixels++;
        if (destCanvas.pixels[i] === Math.round(140 * 0.70) && destCanvas.pixels[i + 1] === Math.round(95 * 0.70)) {
          sawBevelShade = true;
        }
      }
    }
    assert.ok(nonEmptyPixels > 100, `drawWallPicture must render non-empty pixels, got ${nonEmptyPixels}`);
    assert.equal(sawBevelShade, true, 'drawWallPicture must render shaded 3D side bevel pixels');

    // Verify plumb vertical rendered edges at rotation = 0 on straight wall (yaw = 0)
    const flatCanvas = createMockCanvas(320, 240);
    const flatFrame = calculatePictureFrameGeometry({
      product,
      rect: { ...rect, wallGeom: { scale: 1.0, yaw: 0 } },
      scale: 100,
      rotation: 0,
      x: 160,
      y: 120,
      canvasWidth: 320,
      canvasHeight: 240,
      depthCm: 2.2
    });
    drawWallPicture(flatCanvas.getContext('2d'), {
      image: artImage,
      quad: flatFrame.frontQuad,
      roomPixels,
      light: createRugLighting(roomPixels),
      frameGeometry: flatFrame,
      frameColor: sampledColor,
      opacity: 1
    });
    const rowBounds = (row) => {
      let minX = 320, maxX = -1;
      for (let x = 0; x < 320; x++) {
        if (flatCanvas.pixels[(row * 320 + x) * 4 + 3] > 128) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
      return { minX, maxX };
    };
    const topY = Math.ceil(flatFrame.frontQuad[0].y) + 2;
    const botY = Math.floor(flatFrame.frontQuad[3].y) - 2;
    const topSpan = rowBounds(topY);
    const botSpan = rowBounds(botY);
    assert.ok(topSpan.maxX > topSpan.minX && botSpan.maxX > botSpan.minX, 'Rendered flat frame rows must be non-empty');
    assert.ok(Math.abs(topSpan.minX - botSpan.minX) <= 1, `Left rendered edge must be plumb (top=${topSpan.minX}, bot=${botSpan.minX})`);
    assert.ok(Math.abs(topSpan.maxX - botSpan.maxX) <= 1, `Right rendered edge must be plumb (top=${topSpan.maxX}, bot=${botSpan.maxX})`);

    // Strengthen drawRug drawSoftware checks: softEdge, rimShade, floorMaskLayer clipping, and transparent corner preservation
    const rugW = 48, rugH = 48;
    const rugData = new Uint8ClampedArray(rugW * rugH * 4);
    for (let y = 0; y < rugH; y++) {
      for (let x = 0; x < rugW; x++) {
        const i = (y * rugW + x) * 4;
        const inCornerCutout = (x < 6 && y < 6) || (x >= rugW - 6 && y < 6);
        if (!inCornerCutout) {
          rugData.set([170, 60, 50, 255], i);
        }
      }
    }
    const rugImage = { width: rugW, height: rugH, naturalWidth: rugW, naturalHeight: rugH, data: rugData };

    // Lifted-shadow room so blackLift > 0
    const liftedRoomData = new Uint8ClampedArray(240 * 180 * 4);
    for (let i = 0; i < liftedRoomData.length; i += 4) {
      liftedRoomData.set([95, 95, 95, 255], i);
    }
    const liftedRoom = { width: 240, height: 180, data: liftedRoomData };
    const liftedLight = createRugLighting(liftedRoom);
    assert.ok(liftedLight.blackLift > 0, 'Expected blackLift > 0 on lifted room');

    const rugQuad = [{ x: 60, y: 40 }, { x: 180, y: 40 }, { x: 180, y: 140 }, { x: 60, y: 140 }];
    const softCanvas = createMockCanvas(240, 180);
    drawRug(softCanvas.getContext('2d'), {
      image: rugImage,
      quad: rugQuad,
      roomPixels: liftedRoom,
      light: liftedLight,
      opacity: 1,
      shadow: 0,
      softEdge: true
    });

    // Transparent corner cutout inside quad top-left must remain [0, 0, 0, 0] (no blackLift halo leak)
    const cornerIdx = (43 * 240 + 63) * 4;
    assert.equal(softCanvas.pixels[cornerIdx + 3], 0, 'Transparent texture corner must preserve alpha=0');
    assert.equal(softCanvas.pixels[cornerIdx], 0, 'Transparent texture corner must preserve R=0 under blackLift');

    // Bottom edge pixel (y=139, x=120) must show softEdge feathering and rimShade darkening vs interior (y=90, x=120)
    const edgeIdx = (139 * 240 + 120) * 4;
    const interiorIdx = (90 * 240 + 120) * 4;
    assert.ok(softCanvas.pixels[edgeIdx + 3] > 0 && softCanvas.pixels[edgeIdx + 3] < 255, `Expected feathered softEdge alpha at edge, got ${softCanvas.pixels[edgeIdx + 3]}`);
    assert.equal(softCanvas.pixels[interiorIdx + 3], 255, 'Expected opaque interior alpha');
    assert.ok(softCanvas.pixels[edgeIdx] < softCanvas.pixels[interiorIdx], 'rimShade must darken edge pixels relative to interior');

    // floorMaskLayer clipping: mask allows only x >= 120
    const floorMaskCanvas = createMockCanvas(240, 180);
    for (let y = 0; y < 180; y++) {
      for (let x = 120; x < 240; x++) {
        floorMaskCanvas.pixels[(y * 240 + x) * 4 + 3] = 255;
      }
    }
    const clippedCanvas = createMockCanvas(240, 180);
    drawRug(clippedCanvas.getContext('2d'), {
      image: rugImage,
      quad: rugQuad,
      roomPixels: liftedRoom,
      floorMaskLayer: floorMaskCanvas,
      light: liftedLight,
      opacity: 1,
      shadow: 0,
      softEdge: true
    });
    assert.equal(clippedCanvas.pixels[(90 * 240 + 90) * 4 + 3], 0, 'floorMaskLayer must clip pixels outside mask (x=90)');
    assert.ok(clippedCanvas.pixels[(90 * 240 + 140) * 4 + 3] > 200, 'floorMaskLayer must preserve pixels inside mask (x=140)');
  } finally {
    globalThis.document = prevDocument;
  }
});
