import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRugLighting,
  drawRug,
  drawWallPicture,
  sampleFrameColor
} from '../asanat-room-visualizer-web/rug-renderer.mjs';
import {
  calculatePictureFrameGeometry,
  computeProductDimensions,
  insidePolygon
} from '../asanat-room-visualizer-web/wall-geometry.mjs';

function createMockCanvas(width = 0, height = 0) {
  return {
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
  const recordedBevels = [];
  const recordedStrokes = [];
  const recordedClips = [];
  return {
    canvas,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    recordedBevels,
    recordedStrokes,
    recordedClips,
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
          } else if (this.globalCompositeOperation === 'source-atop') {
            const dstA = canvas.pixels[di + 3] / 255;
            if (dstA > 0 && srcA > 0) {
              canvas.pixels[di] = Math.round(src.pixels[si] * srcA + canvas.pixels[di] * (1 - srcA));
              canvas.pixels[di + 1] = Math.round(src.pixels[si + 1] * srcA + canvas.pixels[di + 1] * (1 - srcA));
              canvas.pixels[di + 2] = Math.round(src.pixels[si + 2] * srcA + canvas.pixels[di + 2] * (1 - srcA));
            }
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
      const hex = /^#([0-9a-f]{6})$/i.exec(this.fillStyle);
      const [fr, fg, fb] = hex
        ? [parseInt(hex[1].slice(0, 2), 16), parseInt(hex[1].slice(2, 4), 16), parseInt(hex[1].slice(4, 6), 16)]
        : [0, 0, 0];
      for (let row = y0; row < y1; row++) {
        for (let col = x0; col < x1; col++) {
          const di = (row * canvas.width + col) * 4;
          if (this.globalCompositeOperation === 'source-in') {
            if (canvas.pixels[di + 3] > 0) {
              canvas.pixels[di] = fr;
              canvas.pixels[di + 1] = fg;
              canvas.pixels[di + 2] = fb;
            }
          } else {
            canvas.pixels[di] = fr;
            canvas.pixels[di + 1] = fg;
            canvas.pixels[di + 2] = fb;
            canvas.pixels[di + 3] = 255;
          }
        }
      }
    },
    clip() {
      recordedClips.push(pathPoints.length);
    },
    beginPath() { pathPoints = []; },
    moveTo(x, y) { pathPoints.push({ x, y }); },
    lineTo(x, y) { pathPoints.push({ x, y }); },
    closePath() {},
    fill() {
      resizePixels(canvas);
      if (pathPoints.length < 3) return;
      const match = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(this.fillStyle);
      const [r, g, b] = match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [40, 35, 30];
      if (match) recordedBevels.push([r, g, b]);
      const minX = Math.max(0, Math.floor(Math.min(...pathPoints.map(p => p.x))));
      const maxX = Math.min(canvas.width - 1, Math.ceil(Math.max(...pathPoints.map(p => p.x))));
      const minY = Math.max(0, Math.floor(Math.min(...pathPoints.map(p => p.y))));
      const maxY = Math.min(canvas.height - 1, Math.ceil(Math.max(...pathPoints.map(p => p.y))));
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
    stroke() {
      recordedStrokes.push({ lineWidth: this.lineWidth, strokeStyle: this.strokeStyle });
    }
  };
}

function withMockDocument(fn) {
  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return createMockCanvas(1, 1);
    }
  };
  try {
    return fn();
  } finally {
    globalThis.document = prevDocument;
  }
}

test('drawWallPicture dims extruded 3D side bevels proportionally with dark-room exposureScale', () => {
  withMockDocument(() => {
    const artW = 40;
    const artH = 56;
    const frameColor = [200, 195, 190];
    const artData = new Uint8ClampedArray(artW * artH * 4);
    for (let y = 0; y < artH; y++) {
      for (let x = 0; x < artW; x++) {
        const isBorder = x < 3 || x >= artW - 3 || y < 3 || y >= artH - 3;
        const i = (y * artW + x) * 4;
        artData.set(isBorder ? [...frameColor, 255] : [45, 85, 160, 255], i);
      }
    }
    const artImage = { width: artW, height: artH, naturalWidth: artW, naturalHeight: artH, data: artData };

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
    assert.ok(frameGeometry.sides.length >= 1, 'Expected extruded side bevels at 58° yaw');

    // Bright neutral room -> exposureScale = 1
    const brightRoom = { width: 320, height: 240, data: new Uint8ClampedArray(320 * 240 * 4).fill(140) };
    const brightLight = createRugLighting(brightRoom);
    assert.equal(brightLight.exposureScale, 1);

    const brightCanvas = createMockCanvas(320, 240);
    const brightCtx = brightCanvas.getContext('2d');
    drawWallPicture(brightCtx, {
      image: artImage,
      quad: frameGeometry.frontQuad,
      roomPixels: brightRoom,
      light: brightLight,
      frameGeometry,
      frameColor,
      opacity: 1
    });

    // Dark tungsten room (Room 10 profile) -> exposureScale < 0.55
    const darkData = new Uint8ClampedArray(320 * 240 * 4);
    for (let i = 0; i < darkData.length; i += 4) {
      darkData.set([42, 30, 18, 255], i);
    }
    const darkRoom = { width: 320, height: 240, data: darkData };
    const darkLight = createRugLighting(darkRoom);
    assert.ok(darkLight.exposureScale < 0.55, `Expected dark tungsten exposureScale < 0.55, got ${darkLight.exposureScale}`);

    const darkCanvas = createMockCanvas(320, 240);
    const darkCtx = darkCanvas.getContext('2d');
    drawWallPicture(darkCtx, {
      image: artImage,
      quad: frameGeometry.frontQuad,
      roomPixels: darkRoom,
      light: darkLight,
      frameGeometry,
      frameColor,
      opacity: 1
    });

    assert.equal(brightCtx.recordedBevels.length, frameGeometry.sides.length);
    assert.equal(darkCtx.recordedBevels.length, frameGeometry.sides.length);

    for (let s = 0; s < frameGeometry.sides.length; s++) {
      const side = frameGeometry.sides[s];
      const shadeMul = side.shade === 'side' ? 0.70 : side.shade === 'top' ? 0.62 : 0.58;
      const [brightR, brightG, brightB] = brightCtx.recordedBevels[s];
      const [darkR, darkG, darkB] = darkCtx.recordedBevels[s];

      const expectedDarkR = Math.round(frameColor[0] * shadeMul * darkLight.ambientTint[0] * darkLight.exposureScale);
      const expectedDarkG = Math.round(frameColor[1] * shadeMul * darkLight.ambientTint[1] * darkLight.exposureScale);
      const expectedDarkB = Math.round(frameColor[2] * shadeMul * darkLight.ambientTint[2] * darkLight.exposureScale);

      assert.deepEqual([darkR, darkG, darkB], [expectedDarkR, expectedDarkG, expectedDarkB]);
      assert.ok(darkR < brightR * 0.65 && darkG < brightG * 0.65 && darkB < brightB * 0.65,
        `Dark-room bevel [${darkR},${darkG},${darkB}] must be dimmed relative to bright bevel [${brightR},${brightG},${brightB}]`);
    }

    // Fallback when light.exposureScale is omitted -> defaults to 1
    const fallbackCanvas = createMockCanvas(320, 240);
    const fallbackCtx = fallbackCanvas.getContext('2d');
    const customLight = { ...brightLight };
    delete customLight.exposureScale;
    drawWallPicture(fallbackCtx, {
      image: artImage,
      quad: frameGeometry.frontQuad,
      roomPixels: brightRoom,
      light: customLight,
      frameGeometry,
      frameColor,
      opacity: 1
    });
    assert.deepEqual(fallbackCtx.recordedBevels, brightCtx.recordedBevels);
  });
});

test('createRugLighting produces crisp mullion-bar castDrop contrast in sunlit rooms without darkening non-sunlit rooms', () => {
  const width = 240;
  const height = 140;
  const sunlitData = new Uint8ClampedArray(width * height * 4);
  const noSeedData = new Uint8ClampedArray(width * height * 4);
  const nonSunlitData = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      // Non-sunlit room: neutral floor (~184, no clipping sun seeds) with a mild narrow dip (-10 luma)
      const tex = ((x + y) % 2) ? 4 : -4;
      let neutralVal = 184 + tex;
      if (x >= 118 && x <= 122 && y >= 35 && y < 105) {
        neutralVal = 174 + tex;
      }
      nonSunlitData.set([neutralVal, neutralVal, neutralVal, 255], i);

      // Sunlit concrete-loft profile (Room 05): sunlit panes (val=242) with mullion bar (val=105 >= 74 so castDrop executes)
      let val = 85;
      let noSeedVal = 85;
      if (x >= 96 && x < 144 && y >= 50 && y < 88) {
        val = 242;
        noSeedVal = 205; // Below 244 clipping seed threshold -> maxNB = 0 (first-pass shadow only control)
        if (x >= 118 && x <= 122) {
          val = 105;
          noSeedVal = 105;
        }
      }
      sunlitData.set([Math.min(255, val + 12), val, Math.max(0, val - 12), 255], i);
      noSeedData.set([Math.min(255, noSeedVal + 12), noSeedVal, Math.max(0, noSeedVal - 12), 255], i);
    }
  }

  const nonSunlitField = createRugLighting({ width, height, data: nonSunlitData });
  // Non-sunlit room has zero direct sun seeds and neutral Channel R near 128
  assert.equal(nonSunlitField.data.some((v, idx) => idx % 4 === 1 && v > 0), false);
  const nonSunlitCenterR = nonSunlitField.data[(70 * width + 120) * 4];
  assert.ok(nonSunlitCenterR >= 122 && nonSunlitCenterR <= 134,
    `Non-sunlit room Channel R should stay neutral near 128, got ${nonSunlitCenterR}`);

  const noSeedField = createRugLighting({ width, height, data: noSeedData });
  assert.equal(noSeedField.data.some((v, idx) => idx % 4 === 1 && v > 0), false,
    'Control scene with pane=205 must produce zero direct sun seeds');
  const noSeedMullionR = noSeedField.data[(70 * noSeedField.width + 120) * 4];

  const sunlitField = createRugLighting({ width, height, data: sunlitData });
  const cellR = (x, y) => sunlitField.data[(y * sunlitField.width + x) * 4];
  const cellSun = (x, y) => sunlitField.data[(y * sunlitField.width + x) * 4 + 1];

  const sunlitR = cellR(106, 70);
  const sunlitDirect = cellSun(106, 70);
  const mullionR = cellR(120, 70);
  const mullionDirect = cellSun(120, 70);
  const ambientR = cellR(30, 70);

  assert.ok(sunlitDirect > 60, `Expected strong direct sunlight in sunlit patch, got ${sunlitDirect}`);
  assert.equal(mullionDirect, 0, 'Window-mullion bar must have 0 direct sunlight');
  assert.ok(mullionR < 25,
    `Expected strengthened castDrop (0.68) to drive mullion Channel R < 25, got ${mullionR}`);
  assert.ok(mullionR <= noSeedMullionR - 30,
    `Expected castDrop darkening >= 30 below first-pass-only control (mullionR=${mullionR}, noSeedMullionR=${noSeedMullionR})`);
  assert.ok(mullionR < ambientR - 40,
    `Expected strong castDrop inside mullion bar (mullionR=${mullionR} vs ambientR=${ambientR})`);
  assert.ok(sunlitR - mullionR >= 140,
    `Expected crisp sunlit-to-mullion Channel R contrast >= 140, got ${sunlitR - mullionR}`);

  // Verify rendered rug contrast across the sunlit-to-mullion boundary
  withMockDocument(() => {
    const rugW = 48;
    const rugH = 32;
    const rugData = new Uint8ClampedArray(rugW * rugH * 4);
    for (let i = 0; i < rugData.length; i += 4) {
      rugData.set([185, 165, 145, 255], i);
    }
    const rugImage = { width: rugW, height: rugH, naturalWidth: rugW, naturalHeight: rugH, data: rugData };
    const rugCanvas = createMockCanvas(width, height);
    const quad = [{ x: 98, y: 52 }, { x: 142, y: 52 }, { x: 142, y: 86 }, { x: 98, y: 86 }];
    drawRug(rugCanvas.getContext('2d'), {
      image: rugImage,
      quad,
      roomPixels: { width, height, data: sunlitData },
      light: sunlitField,
      opacity: 1,
      shadow: 0,
      softEdge: false
    });

    const sunlitLuma = rugCanvas.pixels[(70 * width + 106) * 4];
    const mullionLuma = rugCanvas.pixels[(70 * width + 120) * 4];
    assert.ok(sunlitLuma - mullionLuma > 85,
      `Rendered rug must preserve crisp mullion shadow contrast (sunlit=${sunlitLuma}, mullion=${mullionLuma})`);
  });
});

test('sampleFrameColor extracts thin 2px dark frame without cream-mat bleed and drawWallPicture keeps strokes dark', () => {
  withMockDocument(() => {
    const makeFramedArt = (borderPx) => {
      const w = 120;
      const h = 80;
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const isFrame = x < borderPx || x >= w - borderPx || y < borderPx || y >= h - borderPx;
          const i = (y * w + x) * 4;
          data.set(isFrame ? [24, 22, 20, 255] : [245, 240, 230, 255], i);
        }
      }
      return { width: w, height: h, naturalWidth: w, naturalHeight: h, data };
    };

    const twoPxArt = makeFramedArt(2);
    const sampled2px = sampleFrameColor(twoPxArt);
    assert.ok(sampled2px.every(c => c < 60),
      `sampleFrameColor on 2px black border + cream mat must return dark RGB (<60), got ${JSON.stringify(sampled2px)}`);
    assert.deepEqual(sampled2px, [24, 22, 20]);

    const onePxArt = makeFramedArt(1);
    const sampled1px = sampleFrameColor(onePxArt);
    assert.ok(sampled1px.every(c => c < 60),
      `sampleFrameColor on 1px black border + cream mat must return dark RGB (<60), got ${JSON.stringify(sampled1px)}`);

    const darkData = new Uint8ClampedArray(320 * 240 * 4);
    for (let i = 0; i < darkData.length; i += 4) darkData.set([38, 28, 18, 255], i);
    const darkRoom = { width: 320, height: 240, data: darkData };
    const darkLight = createRugLighting(darkRoom);

    const brightRoom = { width: 320, height: 240, data: new Uint8ClampedArray(320 * 240 * 4).fill(140) };
    const brightLight = createRugLighting(brightRoom);

    const product = { widthCm: 90, heightCm: 50 };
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
      depthCm: 2.2
    });

    const darkCanvas = createMockCanvas(320, 240);
    const darkCtx = darkCanvas.getContext('2d');
    drawWallPicture(darkCtx, {
      image: twoPxArt,
      quad: frameGeometry.frontQuad,
      roomPixels: darkRoom,
      light: darkLight,
      frameGeometry,
      opacity: 1
    });

    const brightCanvas = createMockCanvas(320, 240);
    const brightCtx = brightCanvas.getContext('2d');
    drawWallPicture(brightCtx, {
      image: twoPxArt,
      quad: frameGeometry.frontQuad,
      roomPixels: brightRoom,
      light: brightLight,
      frameGeometry,
      opacity: 1
    });

    assert.ok(darkCtx.recordedBevels.every(rgb => rgb.every(c => c < 20)),
      `Dark-room bevel fill must stay near-black (<20), got ${JSON.stringify(darkCtx.recordedBevels)}`);

    const darkSideStrokes = darkCtx.recordedStrokes.filter(s => s.lineWidth === 0.75);
    const brightSideStrokes = brightCtx.recordedStrokes.filter(s => s.lineWidth === 0.75);
    assert.equal(darkSideStrokes.length, frameGeometry.sides.length);
    for (let s = 0; s < darkSideStrokes.length; s++) {
      const dm = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(darkSideStrokes[s].strokeStyle);
      const bm = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(brightSideStrokes[s].strokeStyle);
      assert.ok(dm && bm);
      const darkRgb = [Number(dm[1]), Number(dm[2]), Number(dm[3])];
      const brightRgb = [Number(bm[1]), Number(bm[2]), Number(bm[3])];
      assert.ok(darkRgb.every((c, idx) => c <= Math.round(darkCtx.recordedBevels[s][idx] * 0.55) && c < brightRgb[idx]),
        `Dark-frame 0.75px side stroke ${JSON.stringify(darkRgb)} must be <=0.55x bevel fill ${JSON.stringify(darkCtx.recordedBevels[s])} and < bright ${JSON.stringify(brightRgb)}`);
    }

    const darkHairline = darkCtx.recordedStrokes.find(s => s.lineWidth === 1.25);
    const brightHairline = brightCtx.recordedStrokes.find(s => s.lineWidth === 1.25);
    assert.ok(darkHairline && brightHairline, 'Dark frames must draw clipped 1.25px inner stroke');
    assert.ok(darkCtx.recordedClips.length >= 1 && brightCtx.recordedClips.length >= 1,
      'Dark-frame drawWallPicture must clip the 1.25px inner stroke inside artQuad');
    assert.equal(brightHairline.strokeStyle, 'rgb(24, 22, 20)');
    const expectedDarkStroke = `rgb(${Math.round(24 * darkLight.ambientTint[0] * darkLight.exposureScale)}, ${Math.round(22 * darkLight.ambientTint[1] * darkLight.exposureScale)}, ${Math.round(20 * darkLight.ambientTint[2] * darkLight.exposureScale)})`;
    assert.equal(darkHairline.strokeStyle, expectedDarkStroke,
      `Dark-room 1.25px inner stroke must match frameColor * ambientTint * exposureScale`);

    // Light frame (frameLuma >= 65) keeps 0.14 hairline and does not clip
    const lightFrameCtx = createMockCanvas(320, 240).getContext('2d');
    drawWallPicture(lightFrameCtx, {
      image: twoPxArt,
      quad: frameGeometry.frontQuad,
      roomPixels: brightRoom,
      light: brightLight,
      frameGeometry,
      frameColor: [200, 195, 190],
      opacity: 1
    });
    const lightHairline = lightFrameCtx.recordedStrokes.find(s => s.lineWidth === 0.85);
    assert.equal(lightHairline?.strokeStyle, 'rgba(0,0,0,0.14)');
    assert.equal(lightFrameCtx.recordedClips.length, 0);
  });
});

test('createRugLighting tracks longitudinal hallway ambient spill/trim shadow and stronger 0.92 mullion castDrop', () => {
  // 1. Hallway longitudinal light & trim shadow profile (Room 02)
  const w = 240;
  const h = 160;
  const hallwayData = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Bright doorway spill on left -> mid hallway -> trim shadow on right
      const t = x / (w - 1);
      const val = Math.round(195 - 115 * t);
      hallwayData.set([val + 6, val, Math.max(0, val - 6), 255], (y * w + x) * 4);
    }
  }
  const hallwayField = createRugLighting({ width: w, height: h, data: hallwayData });
  const gainAtX = (x) => {
    const r = hallwayField.data[(80 * hallwayField.width + x) * 4];
    return 1 + (r - 128) / 320;
  };
  const leftGain = gainAtX(20);
  const midGain = gainAtX(120);
  const rightGain = gainAtX(220);

  assert.equal(hallwayField.data.some((v, idx) => idx % 4 === 1 && v > 0), false,
    'Smooth hallway light gradient must not trigger false direct-sun seeds');
  assert.ok(leftGain > midGain && midGain > rightGain,
    `Hallway gain must decrease monotonically from doorway spill (${leftGain.toFixed(3)}) -> mid (${midGain.toFixed(3)}) -> trim shadow (${rightGain.toFixed(3)})`);
  assert.ok(leftGain - rightGain >= 0.16,
    `Hallway longitudinal ambient modulation must be >= 0.16, got ${(leftGain - rightGain).toFixed(3)}`);
  assert.ok(rightGain >= 0.60 && leftGain <= 1.36,
    `Hallway gains must stay within [0.60, 1.36], got [${rightGain.toFixed(3)}, ${leftGain.toFixed(3)}]`);

  // 2. Strengthened 0.92 mullion castDrop in sunlit concrete loft (Room 05)
  const sw = 240;
  const sh = 140;
  const sunlitData = new Uint8ClampedArray(sw * sh * 4);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      let val = 85;
      if (x >= 88 && x < 152 && y >= 48 && y < 90) {
        val = (x >= 118 && x <= 122) ? 95 : 246;
      }
      sunlitData.set([Math.min(255, val + 12), val, Math.max(0, val - 12), 255], (y * sw + x) * 4);
    }
  }
  const sunlitField = createRugLighting({ width: sw, height: sh, data: sunlitData });
  const mullionR = sunlitField.data[(70 * sunlitField.width + 120) * 4];
  assert.ok(mullionR <= 10,
    `Strengthened 0.92 castDrop must push sunlit concrete mullion Channel R <= 10, got ${mullionR}`);
});

test('drawRug applies deepened 0.62 furnitureAoLayer and 0.30 furnitureMaskLayer under-furniture contact shadows', () => {
  withMockDocument(() => {
    const w = 160;
    const h = 120;
    const rugW = 32;
    const rugH = 32;
    const rugData = new Uint8ClampedArray(rugW * rugH * 4);
    for (let i = 0; i < rugData.length; i += 4) rugData.set([200, 180, 160, 255], i);
    const rugImage = { width: rugW, height: rugH, naturalWidth: rugW, naturalHeight: rugH, data: rugData };

    const roomPixels = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(140) };
    const light = createRugLighting(roomPixels);
    const quad = [{ x: 30, y: 20 }, { x: 130, y: 20 }, { x: 130, y: 100 }, { x: 30, y: 100 }];

    const aoLayer = createMockCanvas(w, h);
    const maskLayer = createMockCanvas(w, h);
    for (let y = 40; y < 80; y++) {
      for (let x = 60; x < 100; x++) {
        const idx = (y * w + x) * 4;
        aoLayer.pixels.set([10, 8, 6, 255], idx);
        maskLayer.pixels.set([255, 255, 255, 255], idx);
      }
    }

    const baseCanvas = createMockCanvas(w, h);
    drawRug(baseCanvas.getContext('2d'), {
      image: rugImage,
      quad,
      roomPixels,
      light,
      opacity: 1,
      shadow: 0,
      softEdge: false
    });

    const aoCanvas = createMockCanvas(w, h);
    drawRug(aoCanvas.getContext('2d'), {
      image: rugImage,
      quad,
      roomPixels,
      furnitureAoLayer: aoLayer,
      light,
      opacity: 1,
      shadow: 0,
      softEdge: false
    });

    const maskCanvas = createMockCanvas(w, h);
    drawRug(maskCanvas.getContext('2d'), {
      image: rugImage,
      quad,
      roomPixels,
      furnitureMaskLayer: maskLayer,
      light,
      opacity: 1,
      shadow: 0,
      softEdge: false
    });

    const insideIdx = (60 * w + 80) * 4;
    const outsideIdx = (30 * w + 45) * 4;
    const baseR = baseCanvas.pixels[insideIdx];
    const aoR = aoCanvas.pixels[insideIdx];
    const maskR = maskCanvas.pixels[insideIdx];

    // Exact 0.68 AO alpha and 0.30 mask fallback alpha checks
    assert.equal(aoR, Math.round(10 * 0.68 + baseR * 0.32),
      `furnitureAoLayer must apply 0.68 alpha (expected ${Math.round(10 * 0.68 + baseR * 0.32)}, got ${aoR})`);
    assert.equal(maskR, Math.round(12 * 0.30 + baseR * 0.70),
      `furnitureMaskLayer fallback must apply 0.30 alpha (expected ${Math.round(12 * 0.30 + baseR * 0.70)}, got ${maskR})`);
    assert.equal(aoCanvas.pixels[outsideIdx], baseCanvas.pixels[outsideIdx]);
    assert.equal(maskCanvas.pixels[outsideIdx], baseCanvas.pixels[outsideIdx]);
  });
});

test('prepareFramedTexture strips baked white matte anti-aliasing fringe around dark frames in drawWallPicture', () => {
  withMockDocument(() => {
    const makeFringedArt = (fringeWidth) => {
      const w = 120;
      const h = 80;
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const d = Math.min(x, y, w - 1 - x, h - 1 - y);
          let rgba;
          if (d < fringeWidth) {
            rgba = d === 0 ? [242, 240, 238, 255] : [195, 192, 190, 255];
          } else if (d < fringeWidth + 4) {
            rgba = [25, 22, 20, 255];
          } else {
            rgba = [245, 240, 230, 255];
          }
          data.set(rgba, (y * w + x) * 4);
        }
      }
      return { width: w, height: h, naturalWidth: w, naturalHeight: h, data };
    };

    const twoPxFringeArt = makeFringedArt(2);
    const onePxFringeArt = makeFringedArt(1);

    assert.deepEqual(sampleFrameColor(twoPxFringeArt), [25, 22, 20],
      'sampleFrameColor must strip 2px white matte fringe and extract dark [25, 22, 20] frame');
    assert.deepEqual(sampleFrameColor(onePxFringeArt), [25, 22, 20],
      'sampleFrameColor must strip 1px white matte fringe and extract dark [25, 22, 20] frame');

    // Dark tungsten wall room (Room 10 profile)
    const cw = 320;
    const ch = 220;
    const darkData = new Uint8ClampedArray(cw * ch * 4);
    for (let i = 0; i < darkData.length; i += 4) darkData.set([34, 26, 20, 255], i);
    const darkRoom = { width: cw, height: ch, data: darkData };
    const darkLight = createRugLighting(darkRoom);

    for (const art of [twoPxFringeArt, onePxFringeArt]) {
      const wallCanvas = createMockCanvas(cw, ch);
      for (let i = 0; i < wallCanvas.pixels.length; i += 4) {
        wallCanvas.pixels.set([28, 22, 18, 255], i);
      }
      const quad = [
        { x: 80, y: 60 },
        { x: 240, y: 60 },
        { x: 240, y: 160 },
        { x: 80, y: 160 }
      ];
      drawWallPicture(wallCanvas.getContext('2d'), {
        image: art,
        quad,
        roomPixels: darkRoom,
        light: darkLight,
        opacity: 1
      });

      let maxOuterLuma = 0;
      for (let y = 58; y <= 162; y++) {
        for (let x = 78; x <= 242; x++) {
          const onOuterBand = (
            x <= 81 || x >= 239 || y <= 61 || y >= 159
          );
          if (!onOuterBand) continue;
          const idx = (y * cw + x) * 4;
          const luma = 0.2126 * wallCanvas.pixels[idx] + 0.7152 * wallCanvas.pixels[idx + 1] + 0.0722 * wallCanvas.pixels[idx + 2];
          if (luma > maxOuterLuma) maxOuterLuma = luma;
        }
      }
      assert.ok(maxOuterLuma < 45,
        `Outer frame perimeter on dark wall must have zero bright fringe pixels (maxOuterLuma=${maxOuterLuma.toFixed(1)} >= 45)`);
    }
  });
});

test('drawRug applies asymmetric dark-shadow gain (delta < 0 -> /255, delta >= 0 -> /320) and deeper 0.91..1.0 rimShade', () => {
  withMockDocument(() => {
    const w = 180;
    const h = 120;
    const rugW = 24;
    const rugH = 24;
    const rugData = new Uint8ClampedArray(rugW * rugH * 4);
    for (let i = 0; i < rugData.length; i += 4) rugData.set([200, 200, 200, 255], i);
    const rugImage = { width: rugW, height: rugH, naturalWidth: rugW, naturalHeight: rugH, data: rugData };

    // 3-zone lighting field: left third dark shadow (R=40, delta=-88), middle neutral (R=128), right third bright (R=208, delta=+80)
    const lWidth = 3;
    const lHeight = 1;
    const lData = Uint8Array.of(
      40, 0, 128, 255,
      128, 0, 128, 255,
      208, 0, 128, 255
    );
    const light = {
      width: lWidth,
      height: lHeight,
      data: lData,
      ambientTint: [1, 1, 1],
      exposureScale: 1,
      lightDir: [0, 1],
      grainAmount: 0,
      blackLift: 0,
      contrastScale: 1
    };

    const quad = [{ x: 15, y: 20 }, { x: 165, y: 20 }, { x: 165, y: 100 }, { x: 15, y: 100 }];
    const canvas = createMockCanvas(w, h);
    drawRug(canvas.getContext('2d'), {
      image: rugImage,
      quad,
      roomPixels: null,
      light,
      opacity: 1,
      shadow: 0,
      softEdge: true
    });

    // Sample interior row (y=60) in dark shadow (x=25), neutral (x=90), and bright (x=155)
    const darkR = canvas.pixels[(60 * w + 25) * 4];
    const neutralR = canvas.pixels[(60 * w + 90) * 4];
    const brightR = canvas.pixels[(60 * w + 155) * 4];

    const linearDark = Math.round(200 * (1 - 88 / 320)); // 145
    const asymDark = Math.round(200 * Math.max(0.45, 1 - 88 / 255)); // 131
    assert.equal(neutralR, 200, 'Neutral R=128 should preserve 200');
    assert.equal(brightR, Math.round(200 * (1 + 80 / 320)), 'Positive delta >= 0 must preserve /320 linear gain (250)');
    assert.ok(darkR <= asymDark + 1 && darkR < linearDark - 10,
      `Negative delta < 0 must darken asymmetrically via /255 (~${asymDark}), noticeably deeper than linear /320 (${linearDark}), got ${darkR}`);

    // Verify 0.91..1.0 edge-pile rimShade over 0..3.0px at neutral center column (x=90)
    // At y=20 (pixel center y=20.5 -> minDist = 0.5), rt = 0.5 / 3.0 -> rimShade ~ 0.917
    const borderIdx = (20 * w + 90) * 4;
    const borderR = canvas.pixels[borderIdx];
    const borderA = canvas.pixels[borderIdx + 3];
    assert.ok(borderA > 128 && borderA < 255, `Expected feathered border alpha at y=20, got ${borderA}`);
    assert.ok(borderR < Math.round(neutralR * 0.94),
      `Edge-pile rimShade (0.91..1.0 over 3px) must darken border pixel below 0.94*interior (${Math.round(neutralR * 0.94)}), got ${borderR}`);
  });
});

test('Pass3-WallPictureBlackLift: drawWallPicture lifts pure blacks when light.blackLift > 0 while keeping dark-room blacks deep', () => {
  withMockDocument(() => {
    const w = 120, h = 100;
    const artData = new Uint8ClampedArray(20 * 20 * 4);
    for (let i = 0; i < artData.length; i += 4) artData.set([0, 0, 0, 255], i);
    const art = { width: 20, height: 20, naturalWidth: 20, naturalHeight: 20, data: artData };
    const quad = [{ x: 20, y: 20 }, { x: 100, y: 20 }, { x: 100, y: 80 }, { x: 20, y: 80 }];

    const lData = new Uint8Array(40 * 40 * 4);
    for (let i = 0; i < lData.length; i += 4) lData.set([128, 0, 128, 255], i);
    const hazyLight = {
      width: 40, height: 40,
      data: lData,
      ambientTint: [1, 1, 1], exposureScale: 1, lightDir: [0, 1],
      grainAmount: 0, blackLift: 0.08, contrastScale: 0.98
    };
    const hazyCanvas = createMockCanvas(w, h);
    drawWallPicture(hazyCanvas.getContext('2d'), {
      image: art, quad, roomPixels: null, light: hazyLight,
      frameColor: [20, 20, 20], opacity: 1
    });
    const liftedR = hazyCanvas.pixels[(50 * w + 60) * 4];
    assert.ok(liftedR >= 18 && liftedR <= 24, `Expected blackLift=0.08 to lift #000000 to ~20, got ${liftedR}`);

    const darkLight = { ...hazyLight, blackLift: 0, contrastScale: 1 };
    const darkCanvas = createMockCanvas(w, h);
    drawWallPicture(darkCanvas.getContext('2d'), {
      image: art, quad, roomPixels: null, light: darkLight,
      frameColor: [20, 20, 20], opacity: 1
    });
    const darkR = darkCanvas.pixels[(50 * w + 60) * 4];
    assert.equal(darkR, 0, `Expected blackLift=0 to keep #000000 at 0, got ${darkR}`);
  });
});
