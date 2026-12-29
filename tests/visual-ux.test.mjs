import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  distanceToSegment,
  insidePolygon,
  isPointInProduct,
  wallGeometryAt,
  floorCameraHorizon,
  computeProductDimensions,
  calculateProductQuad,
  calculatePictureFrameGeometry
} from '../asanat-room-visualizer-web/wall-geometry.mjs';
import {
  findClearWallPosition,
  constrainPosition,
  fitPictureToWall
} from '../asanat-room-visualizer-web/placement-controller.mjs';
import {
  createRugLighting,
  fastAmbientLight,
  drawRug,
  drawWallPicture,
  sampleFrameColor
} from '../asanat-room-visualizer-web/rug-renderer.mjs';

const catalog = JSON.parse(
  fs.readFileSync(new URL('../asanat-room-visualizer-web/data/catalog.json', import.meta.url), 'utf8')
);
const picProducts = catalog.products.filter(p => p.mode === 'picture');

// Canonical 1200x800 exclusion zones matching app.js & SPEC.md §2
const LIVING_ZONES = [
  [[0, 0], [1200, 0], [1200, 195], [858, 242], [770, 246], [386, 210], [235, 185], [145, 125], [0, 125]],
  [[386, 200], [770, 240], [770, 280], [386, 248]],
  [[858, 185], [1162, 185], [1162, 235], [858, 242]],
  [[148, 0], [164, 0], [164, 800], [148, 800]],
  [[226, 0], [236, 0], [236, 800], [226, 800]],
  [[852, 0], [864, 0], [864, 800], [852, 800]],
  [[0, 0], [84, 0], [84, 128], [0, 128]],
  [[0, 608], [118, 608], [118, 800], [0, 800]],
  [[148, 425], [486, 425], [568, 494], [568, 800], [148, 800]],
  [[386, 244], [770, 276], [765, 513], [386, 432]],
  [[770, 235], [858, 235], [858, 535], [770, 535]],
  [[858, 226], [1162, 188], [1162, 570], [858, 514]]
];

const DINING_ZONES = [
  [[0, 0], [312, 0], [312, 800], [0, 800]],
  [[762, 0], [964, 0], [964, 800], [762, 800]],
  [[0, 0], [1200, 0], [1200, 84], [0, 84]],
  [[555, 350], [725, 350], [725, 435], [555, 435]],
  [[312, 425], [768, 425], [768, 800], [312, 800]],
  [[960, 435], [1200, 435], [1200, 800], [960, 800]],
  [[1185, 0], [1200, 0], [1200, 800], [1185, 800]]
];

const ENTRYWAY_ZONES = [
  [[0, 0], [1200, 0], [1200, 90], [0, 90]],
  [[315, 0], [476, 0], [476, 800], [315, 800]],
  [[476, 0], [750, 0], [750, 800], [476, 800]],
  [[750, 0], [872, 0], [872, 760], [750, 760]],
  [[866, 425], [930, 425], [930, 535], [866, 535]],
  [[0, 620], [1200, 620], [1200, 800], [0, 800]]
];

function buildLivingFloorMask(width = 1200, height = 800) {
  const mask = new Uint8Array(width * height);
  const poly = [[170, 555], [760, 490], [855, 498], [1200, 593], [1200, 800], [177, 800]]
    .map(([x, y]) => ({ x: x * width / 1200, y: y * height / 800 }));
  for (let y = Math.floor(485 * height / 800); y < height; y++) {
    for (let x = Math.floor(165 * width / 1200); x < width; x++) {
      if (insidePolygon({ x, y }, poly)) mask[y * width + x] = 255;
    }
  }
  return mask;
}

function buildTwoWallFloorMask(width = 1200, height = 800, cornerX = 420) {
  const mask = new Uint8Array(width * height);
  const leftSlope = (510 - 630) / cornerX;
  for (let x = 0; x < width; x++) {
    const baseY = x <= cornerX ? Math.round(630 + leftSlope * x) : 510;
    for (let y = baseY; y < height; y++) {
      mask[y * width + x] = 255;
    }
  }
  return mask;
}

function segmentsCross(a, b, c, d) {
  const ccw = (p1, p2, p3) => (p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x);
  const d1 = ccw(c, d, a), d2 = ccw(c, d, b), d3 = ccw(a, b, c), d4 = ccw(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function frameOverlapsPolygon(frame, poly) {
  const allPts = [...frame.frontQuad, ...frame.backQuad];
  for (const pt of allPts) {
    if (insidePolygon(pt, poly)) return true;
  }
  for (const v of poly) {
    if (insidePolygon(v, frame.frontQuad) || insidePolygon(v, frame.backQuad)) return true;
  }
  for (const q of [frame.frontQuad, frame.backQuad]) {
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      for (let j = 0; j < poly.length; j++) {
        if (segmentsCross(a, b, poly[j], poly[(j + 1) % poly.length])) return true;
      }
    }
  }
  return false;
}

function framesOverlap(frameA, frameB) {
  return frameOverlapsPolygon(frameA, frameB.frontQuad) ||
    frameOverlapsPolygon(frameA, frameB.backQuad) ||
    frameOverlapsPolygon(frameB, frameA.frontQuad) ||
    frameOverlapsPolygon(frameB, frameA.backQuad);
}

function quadBounds(points) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

function createSoftwareMockCanvas(width = 0, height = 0) {
  const canvas = {
    width,
    height,
    pixels: new Uint8ClampedArray(width * height * 4),
    _ctx: null,
    getContext(type) {
      if (type === 'webgl2') return null;
      if (!this._ctx || this._ctx.canvas !== this) {
        const stack = [];
        let pathPoints = [];
        this._ctx = {
          canvas,
          globalAlpha: 1,
          globalCompositeOperation: 'source-over',
          fillStyle: '#000',
          strokeStyle: '#000',
          lineWidth: 1,
          filter: 'none',
          save() {
            stack.push({
              globalAlpha: this.globalAlpha,
              globalCompositeOperation: this.globalCompositeOperation,
              fillStyle: this.fillStyle,
              strokeStyle: this.strokeStyle,
              lineWidth: this.lineWidth,
              filter: this.filter
            });
          },
          restore() {
            const prev = stack.pop();
            if (prev) Object.assign(this, prev);
          },
          clearRect(x, y, w, h) {
            const needed = canvas.width * canvas.height * 4;
            if (canvas.pixels.length !== needed) canvas.pixels = new Uint8ClampedArray(needed);
            const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
            const x1 = Math.min(canvas.width, Math.ceil(x + w)), y1 = Math.min(canvas.height, Math.ceil(y + h));
            for (let r = y0; r < y1; r++) canvas.pixels.fill(0, (r * canvas.width + x0) * 4, (r * canvas.width + x1) * 4);
          },
          createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
          getImageData(x, y, w, h) {
            const needed = canvas.width * canvas.height * 4;
            if (canvas.pixels.length !== needed) canvas.pixels = new Uint8ClampedArray(needed);
            const out = new Uint8ClampedArray(w * h * 4);
            for (let r = 0; r < h; r++) {
              const sy = y + r;
              if (sy < 0 || sy >= canvas.height) continue;
              for (let c = 0; c < w; c++) {
                const sx = x + c;
                if (sx < 0 || sx >= canvas.width) continue;
                const si = (sy * canvas.width + sx) * 4, di = (r * w + c) * 4;
                out[di] = canvas.pixels[si]; out[di + 1] = canvas.pixels[si + 1];
                out[di + 2] = canvas.pixels[si + 2]; out[di + 3] = canvas.pixels[si + 3];
              }
            }
            return { width: w, height: h, data: out };
          },
          putImageData(imgData, dx, dy) {
            const needed = canvas.width * canvas.height * 4;
            if (canvas.pixels.length !== needed) canvas.pixels = new Uint8ClampedArray(needed);
            for (let r = 0; r < imgData.height; r++) {
              const ty = dy + r;
              if (ty < 0 || ty >= canvas.height) continue;
              for (let c = 0; c < imgData.width; c++) {
                const tx = dx + c;
                if (tx < 0 || tx >= canvas.width) continue;
                const si = (r * imgData.width + c) * 4, di = (ty * canvas.width + tx) * 4;
                canvas.pixels[di] = imgData.data[si]; canvas.pixels[di + 1] = imgData.data[si + 1];
                canvas.pixels[di + 2] = imgData.data[si + 2]; canvas.pixels[di + 3] = imgData.data[si + 3];
              }
            }
          },
          drawImage(src, ...args) {
            const needed = canvas.width * canvas.height * 4;
            if (canvas.pixels.length !== needed) canvas.pixels = new Uint8ClampedArray(needed);
            let sx = 0, sy = 0, sw = src.width, sh = src.height, dx = 0, dy = 0, dw = src.width, dh = src.height;
            if (args.length === 2) [dx, dy] = args;
            else if (args.length === 4) [dx, dy, dw, dh] = args;
            else if (args.length === 8) [sx, sy, sw, sh, dx, dy, dw, dh] = args;
            if (!src.pixels) src.pixels = src.data;
            if (!src.pixels || dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) return;

            const blurMatch = /blur\(([\d.]+)px\)/.exec(this.filter || '');
            const blurR = blurMatch ? Math.max(0, Math.ceil(Number(blurMatch[1]))) : 0;
            const baseDx = Math.floor(dx);
            const baseDy = Math.floor(dy);
            const fracDx = dx - baseDx;
            const fracDy = dy - baseDy;

            const sampleSrc = (sRow, sCol) => {
              if (sRow < 0 || sRow >= Math.round(dh) || sCol < 0 || sCol >= Math.round(dw)) return [0, 0, 0, 0];
              const srcY = Math.min(src.height - 1, Math.max(0, Math.floor(sy + (sRow + 0.5) * sh / dh)));
              const srcX = Math.min(src.width - 1, Math.max(0, Math.floor(sx + (sCol + 0.5) * sw / dw)));
              const si = (srcY * src.width + srcX) * 4;
              return [src.pixels[si], src.pixels[si + 1], src.pixels[si + 2], src.pixels[si + 3]];
            };

            const rowEnd = Math.round(dh) + blurR + (fracDy > 0 ? 1 : 0);
            const colEnd = Math.round(dw) + blurR + (fracDx > 0 ? 1 : 0);
            for (let row = -blurR; row < rowEnd; row++) {
              const ty = baseDy + row;
              if (ty < 0 || ty >= canvas.height) continue;
              for (let col = -blurR; col < colEnd; col++) {
                const tx = baseDx + col;
                if (tx < 0 || tx >= canvas.width) continue;
                let accR = 0, accG = 0, accB = 0, accA = 0, taps = 0;
                for (let ky = -blurR; ky <= blurR; ky++) {
                  const sRow = row + ky;
                  for (let kx = -blurR; kx <= blurR; kx++) {
                    const sCol = col + kx;
                    taps++;
                    if (fracDx === 0 && fracDy === 0) {
                      const [r, g, b, a] = sampleSrc(sRow, sCol);
                      accR += r; accG += g; accB += b; accA += a;
                    } else {
                      const p00 = sampleSrc(sRow, sCol);
                      const p10 = sampleSrc(sRow, sCol - 1);
                      const p01 = sampleSrc(sRow - 1, sCol);
                      const p11 = sampleSrc(sRow - 1, sCol - 1);
                      const w00 = (1 - fracDx) * (1 - fracDy);
                      const w10 = fracDx * (1 - fracDy);
                      const w01 = (1 - fracDx) * fracDy;
                      const w11 = fracDx * fracDy;
                      accR += p00[0] * w00 + p10[0] * w10 + p01[0] * w01 + p11[0] * w11;
                      accG += p00[1] * w00 + p10[1] * w10 + p01[1] * w01 + p11[1] * w11;
                      accB += p00[2] * w00 + p10[2] * w10 + p01[2] * w01 + p11[2] * w11;
                      accA += p00[3] * w00 + p10[3] * w10 + p01[3] * w01 + p11[3] * w11;
                    }
                  }
                }
                const sR = accR / taps, sG = accG / taps, sB = accB / taps;
                const srcA = ((accA / taps) / 255) * this.globalAlpha;
                const di = (ty * canvas.width + tx) * 4;
                if (this.globalCompositeOperation === 'destination-in') {
                  canvas.pixels[di + 3] = Math.round(canvas.pixels[di + 3] * srcA);
                } else if (this.globalCompositeOperation === 'source-in') {
                  canvas.pixels[di] = Math.round(sR);
                  canvas.pixels[di + 1] = Math.round(sG);
                  canvas.pixels[di + 2] = Math.round(sB);
                  canvas.pixels[di + 3] = Math.round(srcA * (canvas.pixels[di + 3] / 255) * 255);
                } else if (srcA > 0) {
                  const dstA = canvas.pixels[di + 3] / 255;
                  const outA = srcA + dstA * (1 - srcA);
                  if (outA > 0) {
                    canvas.pixels[di] = Math.round((sR * srcA + canvas.pixels[di] * dstA * (1 - srcA)) / outA);
                    canvas.pixels[di + 1] = Math.round((sG * srcA + canvas.pixels[di + 1] * dstA * (1 - srcA)) / outA);
                    canvas.pixels[di + 2] = Math.round((sB * srcA + canvas.pixels[di + 2] * dstA * (1 - srcA)) / outA);
                    canvas.pixels[di + 3] = Math.round(outA * 255);
                  }
                }
              }
            }
          },
          fillRect(x, y, w, h) {
            const needed = canvas.width * canvas.height * 4;
            if (canvas.pixels.length !== needed) canvas.pixels = new Uint8ClampedArray(needed);
            const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
            const x1 = Math.min(canvas.width, Math.ceil(x + w)), y1 = Math.min(canvas.height, Math.ceil(y + h));
            for (let r = y0; r < y1; r++) {
              for (let c = x0; c < x1; c++) {
                const di = (r * canvas.width + c) * 4;
                if (this.globalCompositeOperation === 'source-in') {
                  canvas.pixels[di] = 0;
                  canvas.pixels[di + 1] = 0;
                  canvas.pixels[di + 2] = 0;
                } else {
                  canvas.pixels[di + 3] = 255;
                }
              }
            }
          },
          beginPath() { pathPoints = []; },
          moveTo(x, y) { pathPoints.push({ x, y }); },
          lineTo(x, y) { pathPoints.push({ x, y }); },
          closePath() {},
          fill() {
            const needed = canvas.width * canvas.height * 4;
            if (canvas.pixels.length !== needed) canvas.pixels = new Uint8ClampedArray(needed);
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
                  canvas.pixels[di] = r; canvas.pixels[di + 1] = g;
                  canvas.pixels[di + 2] = b; canvas.pixels[di + 3] = 255;
                }
              }
            }
          },
          stroke() {}
        };
      }
      return this._ctx;
    }
  };
  return canvas;
}

// ============================================================================
// PART 1: VISUAL PERCEPTION & DEPTH CUES
// ============================================================================

test('V1: Real lighting field & renderer shadow/bevel directionality respond to room light vector', () => {
  const prevDocument = globalThis.document;
  globalThis.document = { createElement: () => createSoftwareMockCanvas(1, 1) };

  try {
    const makeLitRoom = (brightLeft) => {
      const w = 160, h = 100;
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const nearWindow = brightLeft ? (x < 45 && y < 60) : (x > 115 && y < 60);
          const v = nearWindow ? 240 : 100;
          data.set([v, v, v, 255], (y * w + x) * 4);
        }
      }
      return { width: w, height: h, data };
    };

    const leftLight = createRugLighting(makeLitRoom(true));
    const rightLight = createRugLighting(makeLitRoom(false));
    assert(leftLight.lightDir[0] > 0.05, `Left window light must cast shadow rightwards, got lightDir=${leftLight.lightDir}`);
    assert(rightLight.lightDir[0] < -0.05, `Right window light must cast shadow leftwards, got lightDir=${rightLight.lightDir}`);
    assert(leftLight.lightDir[1] > 0.25 && rightLight.lightDir[1] > 0.25, 'Ceiling/window lightDir.y must point downward');

    const tex = {
      width: 32,
      height: 32,
      naturalWidth: 32,
      naturalHeight: 32,
      data: new Uint8ClampedArray(32 * 32 * 4).fill(180)
    };
    for (let i = 3; i < tex.data.length; i += 4) tex.data[i] = 255;

    const quad = [{ x: 200, y: 120 }, { x: 360, y: 120 }, { x: 360, y: 260 }, { x: 200, y: 260 }];
    const noShadowCanvas = createSoftwareMockCanvas(600, 400);
    drawRug(noShadowCanvas.getContext('2d'), {
      image: tex,
      quad,
      roomPixels: makeLitRoom(true),
      light: leftLight,
      opacity: 1,
      shadow: 0,
      softEdge: false
    });
    const withLeftShadowCanvas = createSoftwareMockCanvas(600, 400);
    drawRug(withLeftShadowCanvas.getContext('2d'), {
      image: tex,
      quad,
      roomPixels: makeLitRoom(true),
      light: leftLight,
      opacity: 1,
      shadow: 0.75,
      softEdge: false
    });
    const withRightShadowCanvas = createSoftwareMockCanvas(600, 400);
    drawRug(withRightShadowCanvas.getContext('2d'), {
      image: tex,
      quad,
      roomPixels: makeLitRoom(false),
      light: rightLight,
      opacity: 1,
      shadow: 0.75,
      softEdge: false
    });

    // Outside quad below bottom edge (y=262, x=280) must have alpha=0 when shadow=0 and alpha>0 when shadow>0
    const belowIdx = (262 * 600 + 280) * 4 + 3;
    assert.equal(noShadowCanvas.pixels[belowIdx], 0, 'Zero shadow must emit zero alpha outside quad');
    assert(withLeftShadowCanvas.pixels[belowIdx] > 0, 'Positive shadow must emit contact shadow pixels outside quad');

    // Directional shadow asymmetry: left window casts stronger shadow past right edge (x=362) than right window
    const rightMarginAlphaUnderLeftLight = withLeftShadowCanvas.pixels[(190 * 600 + 362) * 4 + 3];
    const rightMarginAlphaUnderRightLight = withRightShadowCanvas.pixels[(190 * 600 + 362) * 4 + 3];
    assert(
      rightMarginAlphaUnderLeftLight > rightMarginAlphaUnderRightLight,
      `Left window must cast stronger shadow on right margin (${rightMarginAlphaUnderLeftLight} vs ${rightMarginAlphaUnderRightLight})`
    );
  } finally {
    globalThis.document = prevDocument;
  }
});

test('V2: Unified camera horizon consistency, keystone monotonicity, and strict vertical plumbness', () => {
  const pictureProduct = picProducts.find(p => p.mode === 'picture');
  const canvasWidth = 1200;
  const canvasHeight = 800;

  // 1. Keystone monotonicity across angled yaws & unified horizon at two heights (y=220 vs y=440)
  const customHorizon = 320;
  let prevKeystoneRatio = 1.0;
  for (const yaw of [15, 30, 45]) {
    const horizonsObserved = [];
    let ratioAt220 = 0;

    for (const yCenter of [220, 440]) {
      const rect = computeProductDimensions({
        mode: 'picture',
        product: pictureProduct,
        scaleValue: 100,
        x: 600,
        y: yCenter,
        canvasWidth,
        canvasHeight,
        isSampleRoom: false
      });

      const quad = calculateProductQuad({
        mode: 'picture',
        product: pictureProduct,
        rect: { ...rect, wallGeom: { scale: 0.6, yaw } },
        scale: 100,
        rotation: 0,
        x: 600,
        y: yCenter,
        canvasWidth,
        canvasHeight,
        cameraHorizon: customHorizon
      });

      // Strict vertical plumbness at rotation = 0
      assert(Math.abs(quad[3].x - quad[0].x) < 1e-4, `Left edge not plumb at y=${yCenter}, yaw=${yaw}: dx=${quad[3].x - quad[0].x}`);
      assert(Math.abs(quad[2].x - quad[1].x) < 1e-4, `Right edge not plumb at y=${yCenter}, yaw=${yaw}: dx=${quad[2].x - quad[1].x}`);

      const hLeft = Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
      const hRight = Math.hypot(quad[2].x - quad[1].x, quad[2].y - quad[1].y);
      assert(hLeft > hRight, `Yaw +${yaw}° requires hLeft (${hLeft.toFixed(2)}) > hRight (${hRight.toFixed(2)})`);
      if (yCenter === 220) ratioAt220 = hLeft / hRight;

      const mTop = (quad[1].y - quad[0].y) / (quad[1].x - quad[0].x);
      const mBottom = (quad[2].y - quad[3].y) / (quad[2].x - quad[3].x);
      const bTop = quad[0].y - mTop * quad[0].x;
      const bBottom = quad[3].y - mBottom * quad[3].x;
      const xVanishing = (bBottom - bTop) / (mTop - mBottom);
      const yVanishing = mTop * xVanishing + bTop;
      horizonsObserved.push(yVanishing);

      assert(
        Math.abs(yVanishing - customHorizon) < 1.0,
        `Vanishing point y=${yVanishing.toFixed(2)} at yCenter=${yCenter} must align to unified cameraHorizon=${customHorizon}`
      );
      assert(xVanishing > 600, `Vanishing point x=${xVanishing.toFixed(2)} must lie on receding side`);
    }

    assert(
      Math.abs(horizonsObserved[0] - horizonsObserved[1]) < 1e-3,
      `Pictures at y=220 and y=440 must share ONE horizon (${horizonsObserved[0].toFixed(2)} vs ${horizonsObserved[1].toFixed(2)})`
    );
    assert(ratioAt220 > prevKeystoneRatio, `Keystone ratio must increase monotonically with yaw`);
    prevKeystoneRatio = ratioAt220;
  }

  // 2. Real presets & custom angled floorMask room: horizon unification + 3D frontQuad/backQuad plumbness
  const customMask = buildTwoWallFloorMask(canvasWidth, canvasHeight, 420);
  const roomChecks = [
    { presetId: 'living', x: 80, expectedHorizon: canvasHeight * 0.47, floorMask: null, floorHorizon: null, cameraHorizon: null },
    { presetId: 'entryway', x: 120, expectedHorizon: canvasHeight * 0.49, floorMask: null, floorHorizon: null, cameraHorizon: null },
    { presetId: 'entryway', x: 1050, expectedHorizon: canvasHeight * 0.49, floorMask: null, floorHorizon: null, cameraHorizon: null },
    { presetId: null, x: 180, expectedHorizon: floorCameraHorizon(canvasHeight, 330), floorMask: customMask, floorHorizon: 510, cameraHorizon: 330 }
  ];

  for (const rc of roomChecks) {
    const ys = [];
    for (const yCenter of [220, 440]) {
      const rect = computeProductDimensions({
        mode: 'picture',
        product: pictureProduct,
        scaleValue: 100,
        x: rc.x,
        y: yCenter,
        canvasWidth,
        canvasHeight,
        isSampleRoom: rc.presetId === 'living',
        floorMask: rc.floorMask,
        floorHorizon: rc.floorHorizon,
        presetId: rc.presetId
      });
      const fg = calculatePictureFrameGeometry({
        product: pictureProduct,
        rect,
        scale: 100,
        rotation: 0,
        x: rc.x,
        y: yCenter,
        canvasWidth,
        canvasHeight,
        isSampleRoom: rc.presetId === 'living',
        floorMask: rc.floorMask,
        floorHorizon: rc.floorHorizon,
        presetId: rc.presetId,
        cameraHorizon: rc.cameraHorizon
      });

      for (const q of [fg.frontQuad, fg.backQuad]) {
        assert(Math.abs(q[3].x - q[0].x) < 1e-4, `${rc.presetId || 'custom'} left edge must be plumb`);
        assert(Math.abs(q[2].x - q[1].x) < 1e-4, `${rc.presetId || 'custom'} right edge must be plumb`);
      }

      const q = fg.frontQuad;
      const mTop = (q[1].y - q[0].y) / (q[1].x - q[0].x);
      const mBottom = (q[2].y - q[3].y) / (q[2].x - q[3].x);
      const xV = ((q[3].y - mBottom * q[3].x) - (q[0].y - mTop * q[0].x)) / (mTop - mBottom);
      const yV = mTop * xV + (q[0].y - mTop * q[0].x);
      ys.push(yV);
      assert(
        Math.abs(yV - rc.expectedHorizon) < 1.5,
        `${rc.presetId || 'custom'} y=${yCenter} vanishing horizon ${yV.toFixed(2)} != ${rc.expectedHorizon}`
      );
    }
    assert(Math.abs(ys[0] - ys[1]) < 1e-2, `${rc.presetId || 'custom'} multi-height vanishing horizons diverge: ${ys[0]} vs ${ys[1]}`);
  }
});

test('V3: Furniture Occlusion Edge Cleanliness - Sub-pixel separation & winding containment', () => {
  const sofa = [
    [145, 430], [390, 420], [500, 465], [565, 525],
    [545, 600], [425, 650], [350, 800], [145, 800]
  ].map(([x, y]) => ({ x, y }));

  for (const pt of [
    { x: 200, y: 500, name: 'sofa center' },
    { x: 300, y: 460, name: 'sofa cushion' },
    { x: 450, y: 550, name: 'sofa base' },
    { x: 220, y: 700, name: 'sofa arm' }
  ]) {
    assert.equal(insidePolygon(pt, sofa), true, `Point ${pt.name} must be inside furniture occluder`);
  }

  for (const pt of [
    { x: 600, y: 650, name: 'open floor center' },
    { x: 700, y: 550, name: 'right floor' },
    { x: 500, y: 720, name: 'rug main placement' },
    { x: 100, y: 350, name: 'upper wall area' }
  ]) {
    assert.equal(insidePolygon(pt, sofa), false, `Point ${pt.name} must NOT be inside furniture occluder`);
  }

  let transitioned = false;
  let transitionStep = -1;
  const steps = 40;
  for (let s = 0; s <= steps; s++) {
    const y = 410 + (s / steps) * 20;
    if (!transitioned && insidePolygon({ x: 300, y }, sofa)) {
      transitioned = true;
      transitionStep = s;
    }
  }
  assert.equal(transitioned, true, 'Boundary scan must detect clear edge transition');
  assert.equal(insidePolygon({ x: 300, y: 410 + ((transitionStep - 1) / steps) * 20 }, sofa), false);
  assert.equal(insidePolygon({ x: 300, y: 410 + (transitionStep / steps) * 20 }, sofa), true);
});

test('V4: Under-Carpet Visual Layering - Dual-state layer separation and furniture priority', () => {
  const sofa = [
    [145, 430], [390, 420], [500, 465], [565, 525],
    [545, 600], [425, 650], [350, 800], [145, 800]
  ].map(([x, y]) => ({ x, y }));

  const existingCarpet = [
    [365, 560], [642, 518], [920, 682], [338, 800]
  ].map(([x, y]) => ({ x, y }));

  function isPixelOccluded(point, layeringMode) {
    if (insidePolygon(point, sofa)) return true;
    if (layeringMode === 'under' && insidePolygon(point, existingCarpet)) return true;
    return false;
  }

  const carpetTestPoint = { x: 700, y: 600 };
  assert.equal(insidePolygon(carpetTestPoint, sofa), false);
  assert.equal(insidePolygon(carpetTestPoint, existingCarpet), true);
  assert.equal(isPixelOccluded(carpetTestPoint, 'under'), true);
  assert.equal(isPixelOccluded(carpetTestPoint, 'over'), false);

  const sofaPoint = { x: 250, y: 550 };
  assert.equal(isPixelOccluded(sofaPoint, 'under'), true);
  assert.equal(isPixelOccluded(sofaPoint, 'over'), true);
});

test('V5: Depth Scaling Cues - Emmert’s law foreshortening & wall-to-ground scale concordance', () => {
  const rugProduct = catalog.products.find(p => p.mode === 'rug');
  const horizon = 340;
  const canvasWidth = 1200;
  const canvasHeight = 800;

  let prevWidth = Infinity;
  let prevHeight = Infinity;
  let prevRatio = 0;

  for (let y = 750; y >= 400; y -= 50) {
    const dims = computeProductDimensions({
      mode: 'rug',
      product: rugProduct,
      scaleValue: 100,
      perspectiveValue: 65,
      x: 600,
      y,
      canvasWidth,
      canvasHeight,
      floorHorizon: horizon
    });

    assert(dims.width < prevWidth, `Width must decrease toward horizon at y=${y}`);
    assert(dims.height < prevHeight, `Height must decrease toward horizon at y=${y}`);
    const foreshorteningRatio = dims.height / dims.width;
    if (prevRatio > 0) {
      assert(foreshorteningRatio < prevRatio, `Depth foreshortening ratio must shrink faster than width at y=${y}`);
    }
    prevWidth = dims.width;
    prevHeight = dims.height;
    prevRatio = foreshorteningRatio;
  }

  const nearHorizonSettings = {
    mode: 'rug',
    product: rugProduct,
    scaleValue: 100,
    perspectiveValue: 65,
    x: 600,
    y: horizon + 5,
    canvasWidth,
    canvasHeight,
    floorHorizon: horizon
  };
  const nearHorizonDims = computeProductDimensions(nearHorizonSettings);
  const closerToHorizon = computeProductDimensions({ ...nearHorizonSettings, y: horizon + 1 });
  for (const dimension of ['width', 'height']) {
    assert(Number.isFinite(nearHorizonDims[dimension]) && nearHorizonDims[dimension] > 0);
    assert(Number.isFinite(closerToHorizon[dimension]) && closerToHorizon[dimension] > 0);
    assert(closerToHorizon[dimension] < nearHorizonDims[dimension]);
  }

  const wallBaseY = 480;
  const samplePicture = picProducts[0];
  const picDims = computeProductDimensions({
    mode: 'picture',
    product: samplePicture,
    scaleValue: 100,
    x: 600,
    y: wallBaseY - 100,
    canvasWidth,
    canvasHeight,
    isSampleRoom: true
  });
  const rugAtBase = computeProductDimensions({
    mode: 'rug',
    product: rugProduct,
    scaleValue: 100,
    perspectiveValue: 65,
    x: 600,
    y: wallBaseY,
    canvasWidth,
    canvasHeight,
    floorHorizon: horizon
  });

  const ratio = (rugAtBase.width / rugProduct.widthCm) / (picDims.width / samplePicture.widthCm);
  assert(ratio > 0.4 && ratio < 2.5, `Wall-to-floor scale concordance ratio (${ratio.toFixed(2)}) must stay in [0.4, 2.5]`);
});

// ============================================================================
// PART 2: REAL USER EXPERIENCE (UX) & PLACEMENT CONTROLLER CONTRACTS
// ============================================================================

test('U1: Placement state transitions - drag across seam snaps planes, resize shrinks & recovers, sibling collision blocks', () => {
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  const wide = picProducts.find(p => p.id === 'picture-wide');
  const livingFloor = buildLivingFloorMask(1200, 800);

  // 1. Drag from chimney wall across corner seam onto back wall switches discrete wallId and yaw
  const chimneyPos = fitPictureToWall({
    x: 90,
    y: 280,
    product: portrait,
    scale: 100,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: true,
    floorMask: livingFloor,
    floorHorizon: 490,
    windowZones: LIVING_ZONES,
    presetId: 'living'
  });
  assert.equal(wallGeometryAt(chimneyPos.x, 1200, 800, true, livingFloor, 490, 'living').wallId, 'living-chimney');

  const backSnap = fitPictureToWall({
    x: 295,
    y: 300,
    product: portrait,
    scale: 100,
    previous: chimneyPos,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: true,
    floorMask: livingFloor,
    floorHorizon: 490,
    windowZones: LIVING_ZONES,
    presetId: 'living'
  });
  const backGeom = wallGeometryAt(backSnap.x, 1200, 800, true, livingFloor, 490, 'living');
  assert.equal(backGeom.wallId, 'living-back');
  assert.equal(backGeom.yaw, 0);

  // 2. Scaling up in tight dining right panel shrinks fit < 1; restoring scale=100 recovers fit=1
  const tightFit = fitPictureToWall({
    x: 1070,
    y: 250,
    product: wide,
    scale: 220,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 400,
    windowZones: DINING_ZONES,
    presetId: 'dining'
  });
  assert(tightFit.fit < 1, `Expected oversized wide picture in dining-right to shrink (fit=${tightFit.fit})`);

  const recoveredFit = fitPictureToWall({
    x: 1070,
    y: 250,
    product: wide,
    scale: 100,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 400,
    windowZones: DINING_ZONES,
    presetId: 'dining'
  });
  assert.equal(recoveredFit.fit, 1, 'Normal scale on clear panel must recover fit=1');

  // 3. Sibling otherPictureBounds prevents crowding during constrainPosition
  const siblingBounds = [{ minX: 430, maxX: 540, minY: 200, maxY: 340 }];
  const pushedFromSibling = constrainPosition({
    mode: 'picture',
    x: 485,
    y: 270,
    rect: computeProductDimensions({
      mode: 'picture',
      product: portrait,
      scaleValue: 100,
      x: 485,
      y: 270,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: false,
      presetId: 'dining'
    }),
    product: portrait,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 400,
    windowZones: DINING_ZONES,
    otherPictureBounds: siblingBounds,
    presetId: 'dining'
  });
  const fg = calculatePictureFrameGeometry({
    product: portrait,
    rect: computeProductDimensions({
      mode: 'picture',
      product: portrait,
      scaleValue: 100,
      x: pushedFromSibling.x,
      y: pushedFromSibling.y,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: false,
      presetId: 'dining'
    }),
    x: pushedFromSibling.x,
    y: pushedFromSibling.y,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    presetId: 'dining'
  });
  const b = quadBounds([...fg.frontQuad, ...fg.backQuad]);
  const overlapsSibling = b.maxX > siblingBounds[0].minX && b.minX < siblingBounds[0].maxX &&
    b.maxY > siblingBounds[0].minY && b.minY < siblingBounds[0].maxY;
  assert.equal(overlapsSibling, false, 'constrainPosition must keep moved picture clear of otherPictureBounds');
});

test('U2: Projected product hit-testing tracks off-center grips across skewed walls, rotated rugs, and viewport scales', () => {
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  const rug = catalog.products.find(p => p.mode === 'rug');

  // Skewed wall picture on living chimney (yaw = +58°)
  const picRect = computeProductDimensions({
    mode: 'picture',
    product: portrait,
    scaleValue: 100,
    x: 80,
    y: 280,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: true,
    presetId: 'living'
  });
  const picFrame = calculatePictureFrameGeometry({
    product: portrait,
    rect: picRect,
    x: 80,
    y: 280,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: true,
    presetId: 'living'
  });

  // Interior corner-quadrant grips on frontQuad must hit; exterior points clear of edges must miss
  for (const frac of [[0.5, 0.5], [0.2, 0.25], [0.8, 0.75]]) {
    const px = picFrame.frontQuad[0].x * (1 - frac[0]) * (1 - frac[1]) +
      picFrame.frontQuad[1].x * frac[0] * (1 - frac[1]) +
      picFrame.frontQuad[2].x * frac[0] * frac[1] +
      picFrame.frontQuad[3].x * (1 - frac[0]) * frac[1];
    const py = picFrame.frontQuad[0].y * (1 - frac[0]) * (1 - frac[1]) +
      picFrame.frontQuad[1].y * frac[0] * (1 - frac[1]) +
      picFrame.frontQuad[2].y * frac[0] * frac[1] +
      picFrame.frontQuad[3].y * (1 - frac[0]) * frac[1];
    assert.equal(isPointInProduct({ x: px, y: py }, picFrame.frontQuad, 'picture', 1200, 600), true);
  }
  assert.equal(isPointInProduct({ x: 350, y: 280 }, picFrame.frontQuad, 'picture', 1200, 600), false);

  // Rotated rug quad hit-testing
  const rugRect = computeProductDimensions({
    mode: 'rug',
    product: rug,
    scaleValue: 100,
    perspectiveValue: 65,
    x: 600,
    y: 650,
    canvasWidth: 1200,
    canvasHeight: 800,
    floorHorizon: 340
  });
  const rugQuad = calculateProductQuad({
    mode: 'rug',
    product: rug,
    rect: rugRect,
    rotation: 25,
    x: 600,
    y: 650,
    canvasWidth: 1200,
    canvasHeight: 800,
    floorHorizon: 340
  });
  assert.equal(isPointInProduct({ x: 600, y: 650 }, rugQuad, 'rug', 1200, 1200), true);
  assert.equal(isPointInProduct({ x: 600, y: 120 }, rugQuad, 'rug', 1200, 1200), false);
});

test('U3: Renderer opacity=0 suppression and flat-wall zero-bevel frame geometry contracts', () => {
  const prevDocument = globalThis.document;
  globalThis.document = { createElement: () => createSoftwareMockCanvas(1, 1) };

  try {
    const tex = {
      width: 24,
      height: 24,
      naturalWidth: 24,
      naturalHeight: 24,
      data: new Uint8ClampedArray(24 * 24 * 4).fill(200)
    };
    const roomPixels = { width: 200, height: 150, data: new Uint8ClampedArray(200 * 150 * 4).fill(140) };
    const light = createRugLighting(roomPixels);

    const canvas = createSoftwareMockCanvas(200, 150);
    const portrait = picProducts.find(p => p.id === 'picture-portrait');
    const flatRect = computeProductDimensions({
      mode: 'picture',
      product: portrait,
      scaleValue: 100,
      x: 100,
      y: 75,
      canvasWidth: 200,
      canvasHeight: 150,
      isSampleRoom: false,
      presetId: 'dining'
    });
    const flatFrame = calculatePictureFrameGeometry({
      product: portrait,
      rect: flatRect,
      x: 100,
      y: 75,
      canvasWidth: 200,
      canvasHeight: 150,
      isSampleRoom: false,
      presetId: 'dining'
    });
    assert.equal(flatFrame.sides.length, 0, 'Straight-on wall picture must not expose bevel side quads');

    drawWallPicture(canvas.getContext('2d'), {
      image: tex,
      quad: flatFrame.frontQuad,
      roomPixels,
      light,
      frameGeometry: flatFrame,
      frameColor: sampleFrameColor(tex),
      opacity: 0
    });
    assert.equal(canvas.pixels.some((v, idx) => idx % 4 === 3 && v > 0), false, 'opacity=0 must render zero pixels');
  } finally {
    globalThis.document = prevDocument;
  }
});

test('U4: Multi-Picture Congestion Avoidance - Canonical LIVING_ZONES clearance, 3D quad non-overlap & >= 180px spacing', () => {
  const livingFloor = buildLivingFloorMask(1200, 800);
  const scaledLiving = LIVING_ZONES.map(poly => poly.map(([x, y]) => ({ x, y })));
  const pictures = [];

  for (let i = 0; i < 3; i++) {
    const product = picProducts[i % picProducts.length];
    const pos = findClearWallPosition({
      canvasWidth: 1200,
      canvasHeight: 800,
      product,
      windowZones: LIVING_ZONES,
      isSampleRoom: true,
      floorMask: livingFloor,
      floorHorizon: 490,
      presetId: 'living',
      existingPictures: pictures
    });
    const rect = computeProductDimensions({
      mode: 'picture',
      product,
      scaleValue: 100,
      x: pos.x,
      y: pos.y,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: true,
      floorMask: livingFloor,
      floorHorizon: 490,
      presetId: 'living'
    });
    const fg = calculatePictureFrameGeometry({
      product,
      rect,
      x: pos.x,
      y: pos.y,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: true,
      floorMask: livingFloor,
      floorHorizon: 490,
      presetId: 'living'
    });
    pictures.push({ x: pos.x, y: pos.y, rect, product, fg });
  }

  assert.equal(pictures.length, 3, 'Visualizer must place 3 pictures');

  for (let i = 0; i < pictures.length; i++) {
    const a = pictures[i];
    for (let zi = 0; zi < scaledLiving.length; zi++) {
      assert.equal(frameOverlapsPolygon(a.fg, scaledLiving[zi]), false, `Picture ${i + 1} overlapped LIVING_ZONES[${zi}]`);
    }
    for (let j = i + 1; j < pictures.length; j++) {
      const b = pictures[j];
      assert.equal(framesOverlap(a.fg, b.fg), false, `Pictures ${i + 1} and ${j + 1} 3D frames must not overlap`);
      const centerDist = Math.hypot(a.x - b.x, a.y - b.y);
      assert(centerDist >= 180, `Gallery spacing between pictures ${i + 1} and ${j + 1} (${centerDist.toFixed(1)}px) must be >= 180px`);
    }
  }
});

test('U5: Tap Target Ergonomics & Responsive Viewport Grab Padding across desktop and mobile displayWidths', () => {
  const quad = [
    { x: 200, y: 200 },
    { x: 400, y: 200 },
    { x: 400, y: 500 },
    { x: 200, y: 500 }
  ];

  // Desktop 1:1 (1200px): edgePadding = min(6, 3 * 1) = 3px
  assert.equal(distanceToSegment(198, 300, 200, 200, 200, 500), 2);
  assert.equal(isPointInProduct({ x: 198, y: 300 }, quad, 'picture', 1200, 1200), true, '2px outside border must register hit at 1:1');
  assert.equal(isPointInProduct({ x: 185, y: 300 }, quad, 'picture', 1200, 1200), false, '15px outside border must not steal wall click');

  // Mobile scaled viewport (displayWidth = 375px): edgePadding capped at 6px canvas
  assert.equal(isPointInProduct({ x: 195, y: 300 }, quad, 'picture', 1200, 375), true, '5px outside border hits on narrow mobile display');
  assert.equal(isPointInProduct({ x: 192, y: 300 }, quad, 'picture', 1200, 375), false, '8px outside border exceeds 6px cap');

  // Rug mode stays strict regardless of mobile display scaling
  assert.equal(isPointInProduct({ x: 198, y: 300 }, quad, 'rug', 1200, 375), false, 'Rug mode must never grab outside polygon');
});

// ============================================================================
// PART 3: M4 3D FRAME EXTRUSION & PRESET MULTI-PICTURE REGRESSION TESTS
// ============================================================================

test('M4: calculatePictureFrameGeometry extrudes frontQuad, side bevels, and plumb edges across yaw angles', () => {
  const pictureProduct = picProducts[0];
  const canvasWidth = 1200;
  const canvasHeight = 800;

  for (const yaw of [0, 58, -56, 68]) {
    const x = yaw > 0 ? 150 : yaw < 0 ? 1050 : 600;
    const y = 300;
    const rect = computeProductDimensions({
      mode: 'picture',
      product: pictureProduct,
      scaleValue: 100,
      x,
      y,
      canvasWidth,
      canvasHeight,
      isSampleRoom: true
    });

    const frame = calculatePictureFrameGeometry({
      product: pictureProduct,
      rect: { ...rect, wallGeom: { scale: 0.72, yaw } },
      scale: 100,
      rotation: 0,
      x,
      y,
      canvasWidth,
      canvasHeight,
      depthCm: 3.2
    });

    assert.equal(frame.frontQuad.length, 4);
    assert.equal(frame.backQuad.length, 4);
    assert.equal(frame.yaw, yaw);

    for (const q of [frame.frontQuad, frame.backQuad]) {
      assert(Math.abs(q[3].x - q[0].x) < 1e-4, `Left edge not plumb at yaw=${yaw}`);
      assert(Math.abs(q[2].x - q[1].x) < 1e-4, `Right edge not plumb at yaw=${yaw}`);
      for (const pt of q) {
        assert(Number.isFinite(pt.x) && Number.isFinite(pt.y));
      }
    }

    const frontCenterX = frame.frontQuad.reduce((s, p) => s + p.x, 0) / 4;
    const backCenterX = frame.backQuad.reduce((s, p) => s + p.x, 0) / 4;

    if (Math.abs(yaw) > 5) {
      assert(frame.sides.length >= 1, `Extruded frame at yaw=${yaw}° must produce visible side bevel quads`);
      if (yaw > 0) {
        assert(frontCenterX > backCenterX + 1, `Positive yaw=${yaw}° must extrude frontQuad rightwards`);
      } else {
        assert(frontCenterX < backCenterX - 1, `Negative yaw=${yaw}° must extrude frontQuad leftwards`);
      }
    } else {
      assert.equal(frame.sides.length, 0, 'Straight-on 0° frame should not expose angled side bevels');
    }
  }
});

test('M4: Dining and entryway 3-picture placement maintains >=180px spacing, 3D quad non-overlap, and canonical zone avoidance', () => {
  const presets = [
    { presetId: 'dining', floorHorizon: 400, zones: DINING_ZONES },
    { presetId: 'entryway', floorHorizon: 392, zones: ENTRYWAY_ZONES }
  ];

  for (const preset of presets) {
    const scaledPolys = preset.zones.map(poly => poly.map(([x, y]) => ({ x, y })));
    const placed = [];

    for (let i = 0; i < 3; i++) {
      const product = picProducts[i % picProducts.length];
      const pos = findClearWallPosition({
        canvasWidth: 1200,
        canvasHeight: 800,
        isSampleRoom: false,
        floorHorizon: preset.floorHorizon,
        windowZones: preset.zones,
        existingPictures: placed,
        product,
        presetId: preset.presetId
      });
      const otherPictureBounds = placed.map(p => quadBounds([...p.fg.frontQuad, ...p.fg.backQuad]));
      const fitted = fitPictureToWall({
        x: pos.x,
        y: pos.y,
        product,
        scale: 100,
        canvasWidth: 1200,
        canvasHeight: 800,
        isSampleRoom: false,
        floorHorizon: preset.floorHorizon,
        windowZones: preset.zones,
        otherPictureBounds,
        presetId: preset.presetId
      });
      const rect = computeProductDimensions({
        mode: 'picture',
        product,
        scaleValue: 100 * fitted.fit,
        x: fitted.x,
        y: fitted.y,
        canvasWidth: 1200,
        canvasHeight: 800,
        isSampleRoom: false,
        floorHorizon: preset.floorHorizon,
        presetId: preset.presetId
      });
      const fg = calculatePictureFrameGeometry({
        product,
        rect,
        scale: 100 * fitted.fit,
        rotation: 0,
        x: fitted.x,
        y: fitted.y,
        canvasWidth: 1200,
        canvasHeight: 800,
        isSampleRoom: false,
        floorHorizon: preset.floorHorizon,
        presetId: preset.presetId
      });
      const wall = wallGeometryAt(fitted.x, 1200, 800, false, null, preset.floorHorizon, preset.presetId);
      for (const pt of [...fg.frontQuad, ...fg.backQuad]) {
        assert(
          pt.x >= wall.planeMinX - 0.5 && pt.x <= wall.planeMaxX + 0.5,
          `${preset.presetId} picture ${i + 1} straddled outside ${wall.wallId} [${wall.planeMinX}, ${wall.planeMaxX}]`
        );
      }
      placed.push({ x: fitted.x, y: fitted.y, rect, product, fg });
    }

    for (let i = 0; i < placed.length; i++) {
      const a = placed[i];
      for (let zi = 0; zi < scaledPolys.length; zi++) {
        assert.equal(
          frameOverlapsPolygon(a.fg, scaledPolys[zi]),
          false,
          `${preset.presetId} picture ${i + 1} overlapped canonical zone #${zi}`
        );
      }
      for (let j = i + 1; j < placed.length; j++) {
        const b = placed[j];
        assert.equal(
          framesOverlap(a.fg, b.fg),
          false,
          `${preset.presetId} pictures ${i + 1} and ${j + 1} 3D frontQuad/backQuad overlap`
        );
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        assert(
          dist >= 180,
          `${preset.presetId} pictures ${i + 1} and ${j + 1} spacing (${dist.toFixed(1)}px) must be >= 180px`
        );
      }
    }
  }
});
