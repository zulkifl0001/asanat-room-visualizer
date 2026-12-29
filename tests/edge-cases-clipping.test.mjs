import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  wallBaseAtCoordinates,
  wallGeometryAt,
  getWallPlanes,
  computeProductDimensions,
  calculateProductQuad,
  calculatePictureFrameGeometry,
  calculateRugProjection,
  insidePolygon
} from '../asanat-room-visualizer-web/wall-geometry.mjs';
import {
  findClearWallPosition,
  constrainPosition
} from '../asanat-room-visualizer-web/placement-controller.mjs';
import * as placementModule from '../asanat-room-visualizer-web/placement-controller.mjs';
import {
  createRugLighting,
  fastAmbientLight,
  drawRug,
  drawWallPicture,
  sampleFrameColor
} from '../asanat-room-visualizer-web/rug-renderer.mjs';
import { estimateCamera } from '../asanat-room-visualizer-web/scene-camera.mjs';
import { filterSunlitFloorGlare } from '../asanat-room-visualizer-web/floor-mask.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'asanat-room-visualizer-web/data/catalog.json'), 'utf8')
);
const picProducts = catalog.products.filter(p => p.mode === 'picture');
const rugProducts = catalog.products.filter(p => p.mode === 'rug');

// Reference 1200x800 exclusion zones matching SPEC.md Section 2
const LIVING_ZONES = [
  // Sloping wooden ceiling soffit
  [[0, 0], [1200, 0], [1200, 195], [858, 242], [770, 246], [386, 210], [235, 185], [145, 125], [0, 125]],
  // Narrow window headers above win1 and win2
  [[386, 200], [770, 240], [770, 280], [386, 248]],
  [[858, 185], [1162, 185], [1162, 235], [858, 242]],
  // Sliding door / windows / radiator
  [[386, 244], [770, 276], [765, 513], [386, 432]],
  [[770, 235], [858, 235], [858, 535], [770, 535]],
  [[858, 226], [1162, 188], [1162, 570], [858, 514]],
  // 3D chimney-to-left-wall and interior corner seams
  [[148, 0], [164, 0], [164, 800], [148, 800]],
  [[226, 0], [236, 0], [236, 800], [226, 800]],
  [[852, 0], [864, 0], [864, 800], [852, 800]],
  // Top-left vent, bottom-left fireplace & sofa back
  [[0, 0], [84, 0], [84, 128], [0, 128]],
  [[0, 608], [118, 608], [118, 800], [0, 800]],
  [[148, 425], [486, 425], [568, 494], [568, 800], [148, 800]]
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
  [[722, 0], [734, 0], [734, 800], [722, 800]],
  [[750, 0], [872, 0], [872, 760], [750, 760]],
  [[866, 425], [930, 425], [930, 535], [866, 535]],
  [[0, 620], [1200, 620], [1200, 800], [0, 800]]
];

function scaleZones(zones, width, height) {
  return zones.map(poly => poly.map(([x, y]) => ({ x: x * width / 1200, y: y * height / 800 })));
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

function framesOverlap(fgA, fgB) {
  return (
    frameOverlapsPolygon(fgA, fgB.frontQuad) ||
    frameOverlapsPolygon(fgA, fgB.backQuad) ||
    frameOverlapsPolygon(fgB, fgA.frontQuad) ||
    frameOverlapsPolygon(fgB, fgA.backQuad)
  );
}

function assertPlumbFrame(fg, label, tol = 1e-3) {
  for (const [qName, q] of [['frontQuad', fg.frontQuad], ['backQuad', fg.backQuad]]) {
    const leftDx = Math.abs(q[3].x - q[0].x);
    const rightDx = Math.abs(q[2].x - q[1].x);
    assert(leftDx <= tol, `${label} ${qName} left edge must hang plumb (|x3-x0|=${leftDx.toFixed(4)} > ${tol})`);
    assert(rightDx <= tol, `${label} ${qName} right edge must hang plumb (|x2-x1|=${rightDx.toFixed(4)} > ${tol})`);
  }
}

function assertSinglePlaneContainment(fg, wallGeom, label) {
  assert(
    Number.isFinite(wallGeom.planeMinX) && Number.isFinite(wallGeom.planeMaxX),
    `${label} wallGeometryAt must expose finite planeMinX/planeMaxX`
  );
  for (const pt of [...fg.frontQuad, ...fg.backQuad]) {
    assert(
      pt.x >= wallGeom.planeMinX - 0.5 && pt.x <= wallGeom.planeMaxX + 0.5,
      `${label} corner x=${pt.x.toFixed(2)} straddled plane ${wallGeom.wallId} [${wallGeom.planeMinX.toFixed(1)}..${wallGeom.planeMaxX.toFixed(1)}]`
    );
  }
}

function buildMultiWallFloorMask(width = 1200, height = 800) {
  const mask = new Uint8Array(width * height);
  const poly = [[0, 630], [420, 510], [1200, 510], [1200, 800], [0, 800]]
    .map(([x, y]) => ({ x: x * width / 1200, y: y * height / 800 }));
  for (let y = Math.floor(505 * height / 800); y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (insidePolygon({ x, y }, poly)) mask[y * width + x] = 255;
    }
  }
  return mask;
}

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

function createMockCanvas(width = 0, height = 0) {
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
            for (let row = 0; row < Math.round(dh); row++) {
              const ty = Math.round(dy) + row;
              if (ty < 0 || ty >= canvas.height) continue;
              const srcY = Math.min(src.height - 1, Math.max(0, Math.floor(sy + (row + 0.5) * sh / dh)));
              for (let col = 0; col < Math.round(dw); col++) {
                const tx = Math.round(dx) + col;
                if (tx < 0 || tx >= canvas.width) continue;
                const srcX = Math.min(src.width - 1, Math.max(0, Math.floor(sx + (col + 0.5) * sw / dw)));
                const si = (srcY * src.width + srcX) * 4, di = (ty * canvas.width + tx) * 4;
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
            const needed = canvas.width * canvas.height * 4;
            if (canvas.pixels.length !== needed) canvas.pixels = new Uint8ClampedArray(needed);
            const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
            const x1 = Math.min(canvas.width, Math.ceil(x + w)), y1 = Math.min(canvas.height, Math.ceil(y + h));
            for (let r = y0; r < y1; r++) {
              for (let c = x0; c < x1; c++) canvas.pixels[(r * canvas.width + c) * 4 + 3] = 255;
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
                const di = (py * canvas.width + px) * 4;
                canvas.pixels[di] = r; canvas.pixels[di + 1] = g;
                canvas.pixels[di + 2] = b; canvas.pixels[di + 3] = 255;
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
// 1. Preset 3-Picture Placement & Zero-Clipping Boundary Probes
// ============================================================================

test('Edge-Clip1: Living, Dining, and Entryway 3-picture layouts clear all exclusion zones (including ceiling soffit)', () => {
  const livingFloor = buildLivingFloorMask(1200, 800);
  const presets = [
    {
      presetId: 'living',
      width: 1200,
      height: 800,
      isSampleRoom: true,
      floorMask: livingFloor,
      floorHorizon: 490,
      zones: LIVING_ZONES
    },
    {
      presetId: 'living',
      width: 1500,
      height: 1000,
      isSampleRoom: true,
      floorMask: buildLivingFloorMask(1500, 1000),
      floorHorizon: 613,
      zones: LIVING_ZONES
    },
    {
      presetId: 'dining',
      width: 938,
      height: 1250,
      isSampleRoom: false,
      floorMask: null,
      floorHorizon: 625,
      zones: DINING_ZONES
    },
    {
      presetId: 'entryway',
      width: 1250,
      height: 834,
      isSampleRoom: false,
      floorMask: null,
      floorHorizon: 409,
      zones: ENTRYWAY_ZONES
    }
  ];

  for (const p of presets) {
    const scaledPolys = scaleZones(p.zones, p.width, p.height);
    const placed = [];

    for (let i = 0; i < 3; i++) {
      const product = picProducts[i % picProducts.length];
      const pos = findClearWallPosition({
        canvasWidth: p.width,
        canvasHeight: p.height,
        isSampleRoom: p.isSampleRoom,
        floorMask: p.floorMask,
        floorHorizon: p.floorHorizon,
        windowZones: p.zones,
        existingPictures: placed,
        product,
        presetId: p.presetId
      });

      const rect = computeProductDimensions({
        mode: 'picture',
        product,
        scaleValue: 100,
        x: pos.x,
        y: pos.y,
        canvasWidth: p.width,
        canvasHeight: p.height,
        isSampleRoom: p.isSampleRoom,
        floorMask: p.floorMask,
        floorHorizon: p.floorHorizon,
        presetId: p.presetId
      });

      const constrained = constrainPosition({
        mode: 'picture',
        x: pos.x,
        y: pos.y,
        rect,
        product,
        canvasWidth: p.width,
        canvasHeight: p.height,
        isSampleRoom: p.isSampleRoom,
        floorMask: p.floorMask,
        floorHorizon: p.floorHorizon,
        windowZones: p.zones,
        presetId: p.presetId
      });
      assert.deepEqual(Object.keys(constrained).sort(), ['x', 'y'], 'constrainPosition must return { x, y }');

      const finalRect = computeProductDimensions({
        mode: 'picture',
        product,
        scaleValue: 100,
        x: constrained.x,
        y: constrained.y,
        canvasWidth: p.width,
        canvasHeight: p.height,
        isSampleRoom: p.isSampleRoom,
        floorMask: p.floorMask,
        floorHorizon: p.floorHorizon,
        presetId: p.presetId
      });

      const fg = calculatePictureFrameGeometry({
        product,
        rect: finalRect,
        scale: 100,
        rotation: 0,
        x: constrained.x,
        y: constrained.y,
        canvasWidth: p.width,
        canvasHeight: p.height,
        isSampleRoom: p.isSampleRoom,
        floorMask: p.floorMask,
        floorHorizon: p.floorHorizon,
        presetId: p.presetId,
        depthCm: 2.2
      });

      for (const pt of [...fg.frontQuad, ...fg.backQuad]) {
        assert(pt.x >= 0 && pt.x <= p.width, `${p.presetId} pic ${i + 1} corner x=${pt.x} out of canvas`);
        assert(pt.y >= 0 && pt.y <= p.height, `${p.presetId} pic ${i + 1} corner y=${pt.y} out of canvas`);
      }

      for (let zi = 0; zi < scaledPolys.length; zi++) {
        assert.equal(
          frameOverlapsPolygon(fg, scaledPolys[zi]),
          false,
          `${p.presetId} pic ${i + 1} (${product.id}) at (${constrained.x}, ${constrained.y}) overlapped exclusion zone #${zi}`
        );
      }

      placed.push({ x: constrained.x, y: constrained.y, rect: finalRect, product });
    }

    const minGallery = 180 * (p.width / 1200);
    for (let a = 0; a < placed.length; a++) {
      for (let b = a + 1; b < placed.length; b++) {
        const dist = Math.hypot(placed[a].x - placed[b].x, placed[a].y - placed[b].y);
        assert(dist >= minGallery - 1, `${p.presetId} pics ${a + 1}&${b + 1} spacing ${dist.toFixed(1)} < ${minGallery.toFixed(1)}`);
      }
    }
  }

  // Verify exact pre-fix soffit defect coordinate (711, 231) in living room is pushed clear of soffit & win1
  const wide = picProducts.find(p => p.id === 'picture-wide');
  const wideRect = computeProductDimensions({
    mode: 'picture',
    product: wide,
    scaleValue: 100,
    x: 711,
    y: 231,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: true,
    floorMask: livingFloor,
    floorHorizon: 490,
    presetId: 'living'
  });
  const pushedSoffit = constrainPosition({
    mode: 'picture',
    x: 711,
    y: 231,
    rect: wideRect,
    product: wide,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: true,
    floorMask: livingFloor,
    floorHorizon: 490,
    windowZones: LIVING_ZONES,
    presetId: 'living'
  });
  const pushedRect = computeProductDimensions({
    mode: 'picture',
    product: wide,
    scaleValue: 100,
    x: pushedSoffit.x,
    y: pushedSoffit.y,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: true,
    floorMask: livingFloor,
    floorHorizon: 490,
    presetId: 'living'
  });
  const pushedFg = calculatePictureFrameGeometry({
    product: wide,
    rect: pushedRect,
    x: pushedSoffit.x,
    y: pushedSoffit.y,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: true,
    floorMask: livingFloor,
    floorHorizon: 490,
    presetId: 'living',
    depthCm: 2.2
  });
  const livingPolys = scaleZones(LIVING_ZONES, 1200, 800);
  for (let zi = 0; zi < livingPolys.length; zi++) {
    assert.equal(
      frameOverlapsPolygon(pushedFg, livingPolys[zi]),
      false,
      `Soffit defect probe (711,231) pushed to (${pushedSoffit.x},${pushedSoffit.y}) still overlapped zone #${zi}`
    );
  }
});

// ============================================================================
// 2. Extreme Picture Scales, Rotations, Wall Angles, Drag Probes & Fit Recovery
// ============================================================================

test('Edge-Clip2: Extreme picture scales, auto corner snapping, plumbness, and manual wallAngle obey single-plane & zone constraints', () => {
  const livingFloor = buildLivingFloorMask(1200, 800);
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  const wide = picProducts.find(p => p.id === 'picture-wide');
  const fitHelper = placementModule.fitPictureToWall;
  assert.equal(typeof fitHelper, 'function', 'placement-controller.mjs must export fitPictureToWall');

  const scenarios = [
    { presetId: 'living', width: 1200, height: 800, isSampleRoom: true, floorMask: livingFloor, floorHorizon: 490, zones: LIVING_ZONES, probeX: 280, probeY: 290, dragProbes: [[700, 220], [50, 50], [155, 260], [231, 290], [858, 290], [580, 400]] },
    { presetId: 'dining', width: 938, height: 1250, isSampleRoom: false, floorMask: null, floorHorizon: 625, zones: DINING_ZONES, probeX: 430, probeY: 380, dragProbes: [[150, 200], [700, 380], [440, 20], [460, 620]] },
    { presetId: 'entryway', width: 1250, height: 834, isSampleRoom: false, floorMask: null, floorHorizon: 409, zones: ENTRYWAY_ZONES, probeX: 200, probeY: 280, dragProbes: [[600, 140], [1100, 260], [900, 480], [728, 260], [200, 40]] }
  ];

  for (const sc of scenarios) {
    const scaledPolys = scaleZones(sc.zones, sc.width, sc.height);

    for (const product of [portrait, wide]) {
      for (const scale of [30, 220]) {
        for (const wallYaw of [null, -75, 0, 75]) {
          const rotations = wallYaw === null ? [0] : [0, -135, 45, 90];
          for (const rotation of rotations) {
            for (const [dragX, dragY] of [[sc.probeX, sc.probeY], ...sc.dragProbes]) {
              const fitted = fitHelper({
                x: dragX,
                y: dragY,
                product,
                scale,
                rotation,
                wallYaw,
                canvasWidth: sc.width,
                canvasHeight: sc.height,
                isSampleRoom: sc.isSampleRoom,
                floorMask: sc.floorMask,
                floorHorizon: sc.floorHorizon,
                windowZones: sc.zones,
                presetId: sc.presetId
              });
              const pos = { x: fitted.x, y: fitted.y };
              const effFit = fitted.fit;
              assert(effFit >= 0.25 && effFit <= 1.0, `fit=${effFit} must stay in [0.25, 1.0]`);
              assert(Number.isFinite(pos.x) && Number.isFinite(pos.y));

              const wallGeom = wallGeometryAt(pos.x, sc.width, sc.height, sc.isSampleRoom, sc.floorMask, sc.floorHorizon, sc.presetId);
              const finalRect = computeProductDimensions({
                mode: 'picture',
                product,
                scaleValue: scale * effFit,
                x: pos.x,
                y: pos.y,
                canvasWidth: sc.width,
                canvasHeight: sc.height,
                isSampleRoom: sc.isSampleRoom,
                floorMask: sc.floorMask,
                floorHorizon: sc.floorHorizon,
                presetId: sc.presetId
              });
              const fg = calculatePictureFrameGeometry({
                product,
                rect: finalRect,
                scale: scale * effFit,
                rotation,
                x: pos.x,
                y: pos.y,
                canvasWidth: sc.width,
                canvasHeight: sc.height,
                isSampleRoom: sc.isSampleRoom,
                floorMask: sc.floorMask,
                floorHorizon: sc.floorHorizon,
                presetId: sc.presetId,
                wallYawOverride: wallYaw,
                depthCm: 2.2
              });

              for (const pt of [...fg.frontQuad, ...fg.backQuad]) {
                assert(pt.x >= -0.5 && pt.x <= sc.width + 0.5, `${sc.presetId} (${scale}%, rot=${rotation}, yaw=${wallYaw}) x=${pt.x.toFixed(1)} clipped`);
                assert(pt.y >= -0.5 && pt.y <= sc.height + 0.5, `${sc.presetId} (${scale}%, rot=${rotation}, yaw=${wallYaw}) y=${pt.y.toFixed(1)} clipped`);
              }

              assertSinglePlaneContainment(fg, wallGeom, `${sc.presetId} ${product.id} (${scale}%, rot=${rotation}, yaw=${wallYaw})`);

              if (rotation === 0) {
                assertPlumbFrame(fg, `${sc.presetId} ${product.id} (${scale}%, yaw=${wallYaw})`);
              }

              for (let zi = 0; zi < scaledPolys.length; zi++) {
                assert.equal(
                  frameOverlapsPolygon(fg, scaledPolys[zi]),
                  false,
                  `${sc.presetId} ${product.id} (${scale}%, rot=${rotation}, yaw=${wallYaw}) at (${pos.x.toFixed(1)},${pos.y.toFixed(1)}) clipped zone #${zi}`
                );
              }
            }
          }
        }
      }
    }
  }
});

test('Edge-Clip3: fitPictureToWall shrinks inside tight pocket, preserves chimney-pocket locality, and re-expands on open wall', () => {
  assert.equal(typeof placementModule.fitPictureToWall, 'function', 'fitPictureToWall must be exported');
  const wide = picProducts.find(p => p.id === 'picture-wide');
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  const livingFloor = buildLivingFloorMask(1200, 800);

  const tight = placementModule.fitPictureToWall({
    x: 420,
    y: 310,
    product: wide,
    scale: 220,
    rotation: 0,
    wallYaw: 0,
    canvasWidth: 938,
    canvasHeight: 1250,
    isSampleRoom: false,
    floorHorizon: 625,
    windowZones: DINING_ZONES,
    presetId: 'dining'
  });
  assert(tight.fit < 1, `Expected 220% wide picture in dining panel to shrink (fit=${tight.fit})`);

  // Chimney-pocket locality test: living (85, 250) at scale=200 must stay on chimney face (x < 148)
  for (const prod of [portrait, wide]) {
    const chimneyFit = placementModule.fitPictureToWall({
      x: 85,
      y: 250,
      product: prod,
      scale: 200,
      rotation: 0,
      wallYaw: null,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: true,
      floorMask: livingFloor,
      floorHorizon: 490,
      windowZones: LIVING_ZONES,
      presetId: 'living'
    });
    assert(chimneyFit.x < 148, `Chimney pocket (${prod.id}) at (85,250) scale=200 must stay on chimney face x < 148, got x=${chimneyFit.x}`);
    const chimneyGeom = wallGeometryAt(chimneyFit.x, 1200, 800, true, livingFloor, 490, 'living');
    assert.equal(chimneyGeom.wallId, 'living-chimney');
    assert.equal(chimneyGeom.yaw, 58);
    const chimneyRect = computeProductDimensions({
      mode: 'picture',
      product: prod,
      scaleValue: 200 * chimneyFit.fit,
      x: chimneyFit.x,
      y: chimneyFit.y,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: true,
      floorMask: livingFloor,
      floorHorizon: 490,
      presetId: 'living'
    });
    const chimneyFg = calculatePictureFrameGeometry({
      product: prod,
      rect: chimneyRect,
      scale: 200 * chimneyFit.fit,
      rotation: 0,
      x: chimneyFit.x,
      y: chimneyFit.y,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: true,
      floorMask: livingFloor,
      floorHorizon: 490,
      presetId: 'living',
      depthCm: 2.2
    });
    assertSinglePlaneContainment(chimneyFg, chimneyGeom, `chimney ${prod.id}`);
    assertPlumbFrame(chimneyFg, `chimney ${prod.id}`);
  }

  const open = placementModule.fitPictureToWall({
    x: 600,
    y: 350,
    product: wide,
    scale: 120,
    rotation: 0,
    wallYaw: 0,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 520,
    windowZones: [],
    presetId: null
  });
  assert.equal(open.fit, 1, 'Open wall must cleanly restore fit=1 without latching shrinkage');
});

// ============================================================================
// 3. Extreme Rug Transforms & Unseen/Custom Synthetic Room Masks
// ============================================================================

test('Edge-Clip4: Extreme rug scales (30%, 220%), rotations (±55°), perspectives (25%, 100%) stay convex & floor-bounded', () => {
  const livingFloor = buildLivingFloorMask(1200, 800);
  for (const product of rugProducts) {
    for (const scaleValue of [30, 220]) {
      for (const rotation of [-55, 0, 55]) {
        for (const perspectiveValue of [25, 100]) {
          for (const [dragX, dragY] of [[0, 0], [1199, 799], [700, 495], [880, 640]]) {
            const settings = {
              mode: 'rug',
              product,
              scaleValue,
              perspectiveValue,
              x: dragX,
              y: dragY,
              canvasWidth: 1200,
              canvasHeight: 800,
              floorHorizon: 340
            };
            const pos = constrainPosition({
              mode: 'rug',
              x: dragX,
              y: dragY,
              floorMask: livingFloor,
              canvasWidth: 1200,
              canvasHeight: 800,
              floorHorizon: 340,
              projectAt: (px, py) => calculateRugProjection({
                product,
                rect: computeProductDimensions({ ...settings, x: px, y: py }),
                scale: scaleValue,
                rotation,
                perspective: perspectiveValue,
                x: px,
                y: py,
                canvasWidth: 1200,
                canvasHeight: 800,
                floorHorizon: 340
              }).quad
            });
            assert.deepEqual(Object.keys(pos).sort(), ['x', 'y']);
            assert(pos.x >= 0 && pos.x < 1200 && pos.y >= 340 && pos.y < 800);

            const rect = computeProductDimensions({ ...settings, x: pos.x, y: pos.y });
            const proj = calculateRugProjection({
              product,
              rect,
              scale: scaleValue,
              rotation,
              perspective: perspectiveValue,
              x: pos.x,
              y: pos.y,
              canvasWidth: 1200,
              canvasHeight: 800,
              floorHorizon: 340
            });
            assert(proj.fit > 0 && proj.fit <= 1);
            assert(proj.quad.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
            const turns = proj.quad.map((a, i) => {
              const b = proj.quad[(i + 1) % 4];
              const c = proj.quad[(i + 2) % 4];
              return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
            });
            assert(turns.every(t => t > 0), `Quad must remain strictly convex for ${product.id} (${scaleValue}%, rot=${rotation})`);
          }
        }
      }
    }
  }
});

test('Edge-Clip5: Unseen synthetic room enforces within-plane smoothness and discrete multi-wall plane segmentation', () => {
  const width = 1000;
  const height = 800;
  const horizon = 310;
  const floorMask = new Uint8Array(width * height);
  const objects = new Uint8Array(width * height);
  const data = new Uint8ClampedArray(width * height * 4).fill(130);

  // Single sloped wall-floor boundary from left (y=580) to right (y=460), with a 140px furniture gap [380..520]
  for (let x = 0; x < width; x++) {
    const baseY = Math.round(580 - 120 * (x / width));
    for (let y = baseY; y < height; y++) {
      if (x >= 380 && x <= 520) {
        objects[y * width + x] = 255;
      } else {
        floorMask[y * width + x] = 255;
      }
    }
  }

  let prev = wallGeometryAt(0, width, height, false, floorMask, horizon, null);
  for (let x = 2; x <= width; x += 2) {
    const curr = wallGeometryAt(x, width, height, false, floorMask, horizon, null);
    assert(Number.isFinite(curr.scale) && curr.scale > 0);
    assert(Number.isFinite(curr.yaw));
    const dScale = Math.abs(curr.scale - prev.scale);
    const dYaw = Math.abs(curr.yaw - prev.yaw);
    assert(dScale < 0.05, `Unseen room gap scale jump at x=${x}: ${dScale}`);
    assert(dYaw < 3.0, `Unseen room gap yaw jump at x=${x}: ${dYaw.toFixed(2)}°`);
    prev = curr;
  }

  const cam = estimateCamera({ roomPixels: { width, height, data }, floorMask, objects });
  assert(Number.isFinite(cam.horizon) && Number.isFinite(cam.direction));

  // Multi-wall synthetic room: angled left wall [(0,630)->(420,510)] meeting flat back wall [(420,510)->(1200,510)]
  const multiW = 1200;
  const multiH = 800;
  const multiHorizon = 320;
  const multiMask = buildMultiWallFloorMask(multiW, multiH);
  const leftSample = wallGeometryAt(200, multiW, multiH, false, multiMask, multiHorizon, null);
  const backSample = wallGeometryAt(760, multiW, multiH, false, multiMask, multiHorizon, null);
  assert(leftSample.yaw > 15, `Angled left wall yaw must be > 15°, got ${leftSample.yaw.toFixed(2)}°`);
  assert.equal(backSample.yaw, 0, `Flat back wall yaw must snap cleanly to 0°, got ${backSample.yaw}`);
  assert(leftSample.planeMaxX <= 420, `Left plane maxX=${leftSample.planeMaxX} must not cross corner x=420`);
  assert(backSample.planeMinX >= 420, `Back plane minX=${backSample.planeMinX} must not cross corner x=420`);

  for (let x = 0; x <= multiW; x += 4) {
    const g = wallGeometryAt(x, multiW, multiH, false, multiMask, multiHorizon, null);
    assert(
      Math.abs(g.yaw) < 0.1 || Math.abs(g.yaw) >= 15,
      `Multi-wall corner at x=${x} must not emit intermediate blended yaw=${g.yaw.toFixed(2)}°`
    );
    if (x <= 400) {
      assert(Math.abs(g.yaw - leftSample.yaw) < 0.5, `Left wall yaw must stay constant within plane at x=${x}, got ${g.yaw}`);
    } else if (x >= 440) {
      assert.equal(g.yaw, 0, `Back wall yaw must stay strictly 0° within plane at x=${x}, got ${g.yaw}`);
    }
  }

  // Unified camera horizon check: two pictures at y=240 and y=400 on the same angled left wall
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  for (const py of [240, 400]) {
    const rect = computeProductDimensions({
      mode: 'picture',
      product: portrait,
      scaleValue: 100,
      x: 200,
      y: py,
      canvasWidth: multiW,
      canvasHeight: multiH,
      isSampleRoom: false,
      floorMask: multiMask,
      floorHorizon: multiHorizon,
      presetId: null
    });
    const fg = calculatePictureFrameGeometry({
      product: portrait,
      rect,
      scale: 100,
      rotation: 0,
      x: 200,
      y: py,
      canvasWidth: multiW,
      canvasHeight: multiH,
      isSampleRoom: false,
      floorMask: multiMask,
      floorHorizon: multiHorizon,
      cameraHorizon: multiHorizon,
      presetId: null,
      depthCm: 2.2
    });
    assertPlumbFrame(fg, `multi-wall left pic y=${py}`);
    const q = fg.frontQuad;
    const mTop = (q[1].y - q[0].y) / (q[1].x - q[0].x);
    const mBot = (q[2].y - q[3].y) / (q[2].x - q[3].x);
    const vx = (q[3].y - q[0].y + mTop * q[0].x - mBot * q[3].x) / (mTop - mBot);
    const vy = q[0].y + mTop * (vx - q[0].x);
    assert(Math.abs(vy - multiHorizon) < 1.0, `Multi-wall left pic y=${py} vanishing point vy=${vy.toFixed(2)} must match cameraHorizon=${multiHorizon}`);
  }
});

// ============================================================================
// 4. Lighting blackLift / contrastScale & drawWallPicture Mock-Canvas Contract
// ============================================================================

test('Edge-Real1: createRugLighting & fastAmbientLight expose safe blackLift & contrastScale bounds', () => {
  const nullLight = fastAmbientLight(null);
  assert.equal(nullLight.blackLift ?? 0, 0);
  assert.equal(nullLight.contrastScale ?? 1, 1);

  const makeRoom = (minLuma, maxLuma) => {
    const w = 120, h = 80;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const l = Math.round(minLuma + (maxLuma - minLuma) * ((x + y) / (w + h)));
        data.set([l, l, l, 255], (y * w + x) * 4);
      }
    }
    return { width: w, height: h, data };
  };

  const liftedRoom = makeRoom(32, 180);
  const deepRoom = makeRoom(2, 180);

  for (const field of [
    fastAmbientLight(liftedRoom),
    createRugLighting(liftedRoom),
    fastAmbientLight(deepRoom),
    createRugLighting(deepRoom)
  ]) {
    assert.equal(typeof field.blackLift, 'number', 'lighting field must expose numeric blackLift');
    assert.equal(typeof field.contrastScale, 'number', 'lighting field must expose numeric contrastScale');
    assert(field.blackLift >= 0 && field.blackLift <= 0.12, `blackLift=${field.blackLift} out of safe bounds`);
    assert(field.contrastScale >= 0.85 && field.contrastScale <= 1.0, `contrastScale=${field.contrastScale} out of safe bounds`);
  }

  const liftedFull = createRugLighting(liftedRoom);
  const deepFull = createRugLighting(deepRoom);
  assert(liftedFull.blackLift >= deepFull.blackLift, 'Lifted-shadow room must have >= blackLift than near-black room');
});

test('Edge-Real2: drawRug (softEdge=true) & drawWallPicture (softEdge=false) preserve mock-canvas contracts', () => {
  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: () => createMockCanvas(1, 1)
  };
  try {
    const artW = 40, artH = 40;
    const artData = new Uint8ClampedArray(artW * artH * 4);
    for (let y = 0; y < artH; y++) {
      for (let x = 0; x < artW; x++) {
        const border = x < 3 || x >= artW - 3 || y < 3 || y >= artH - 3;
        artData.set(border ? [140, 95, 60, 255] : [180, 40, 40, 255], (y * artW + x) * 4);
      }
    }
    const artImage = { width: artW, height: artH, naturalWidth: artW, naturalHeight: artH, data: artData };
    const roomPixels = { width: 200, height: 150, data: new Uint8ClampedArray(200 * 150 * 4).fill(140) };
    const light = createRugLighting(roomPixels);

    const rugCanvas = createMockCanvas(200, 150);
    drawRug(rugCanvas.getContext('2d'), {
      image: artImage,
      quad: [{ x: 40, y: 40 }, { x: 160, y: 40 }, { x: 160, y: 120 }, { x: 40, y: 120 }],
      roomPixels,
      light,
      opacity: 1,
      shadow: 0.35,
      softEdge: true
    });
    const centerAlpha = rugCanvas.pixels[(80 * 200 + 100) * 4 + 3];
    assert(centerAlpha > 200, `drawRug softEdge=true center must be opaque, got alpha=${centerAlpha}`);

    const picCanvas = createMockCanvas(240, 180);
    const product = { widthCm: 50, heightCm: 70 };
    const rect = computeProductDimensions({
      mode: 'picture',
      product,
      scaleValue: 100,
      x: 60,
      y: 90,
      canvasWidth: 240,
      canvasHeight: 180,
      isSampleRoom: true
    });
    const fg = calculatePictureFrameGeometry({
      product,
      rect: { ...rect, wallGeom: { scale: 0.9, yaw: 58 } },
      x: 60,
      y: 90,
      canvasWidth: 240,
      canvasHeight: 180,
      depthCm: 2.2
    });
    drawWallPicture(picCanvas.getContext('2d'), {
      image: artImage,
      quad: fg.frontQuad,
      roomPixels,
      light,
      frameGeometry: fg,
      frameColor: sampleFrameColor(artImage),
      opacity: 1
    });

    let sawBevel = false;
    for (let i = 0; i < picCanvas.pixels.length; i += 4) {
      if (picCanvas.pixels[i + 3] > 0 &&
          picCanvas.pixels[i] === Math.round(140 * 0.70) &&
          picCanvas.pixels[i + 1] === Math.round(95 * 0.70)) {
        sawBevel = true;
        break;
      }
    }
    assert.equal(sawBevel, true, 'drawWallPicture must preserve 0.70 bevel shade contract on mock 2D context');
  } finally {
    globalThis.document = prevDocument;
  }
});

// ============================================================================
// 5. Challenger Boundary Stress: Multi-Wide, 320x240 / 4000x3000, ±180° & Empty Mask
// ============================================================================

test('Edge-Clip6: 3x picture-wide multi-picture stress across presets at 320x240 & 4000x3000 plus ±180° rotation', () => {
  const wide = picProducts.find(p => p.id === 'picture-wide');
  const fitHelper = placementModule.fitPictureToWall;
  const presets = [
    { presetId: 'living', width: 320, height: 240, isSampleRoom: true, floorMask: buildLivingFloorMask(320, 240), floorHorizon: 147, zones: LIVING_ZONES },
    { presetId: 'living', width: 4000, height: 3000, isSampleRoom: true, floorMask: buildLivingFloorMask(4000, 3000), floorHorizon: 1837, zones: LIVING_ZONES },
    { presetId: 'dining', width: 320, height: 240, isSampleRoom: false, floorMask: null, floorHorizon: 120, zones: DINING_ZONES },
    { presetId: 'entryway', width: 320, height: 240, isSampleRoom: false, floorMask: null, floorHorizon: 118, zones: ENTRYWAY_ZONES }
  ];

  for (const p of presets) {
    const scaledPolys = scaleZones(p.zones, p.width, p.height);
    const placed = [];
    const placedFrames = [];
    for (let i = 0; i < 3; i++) {
      const pos = findClearWallPosition({
        canvasWidth: p.width,
        canvasHeight: p.height,
        isSampleRoom: p.isSampleRoom,
        floorMask: p.floorMask,
        floorHorizon: p.floorHorizon,
        windowZones: p.zones,
        existingPictures: placed,
        product: wide,
        presetId: p.presetId
      });
      const fitted = fitHelper({
        x: pos.x,
        y: pos.y,
        product: wide,
        scale: 100,
        rotation: 0,
        canvasWidth: p.width,
        canvasHeight: p.height,
        isSampleRoom: p.isSampleRoom,
        floorMask: p.floorMask,
        floorHorizon: p.floorHorizon,
        windowZones: p.zones,
        otherPictureBounds: placedFrames.map(pf => pf.bounds),
        presetId: p.presetId
      });
      const rect = computeProductDimensions({
        mode: 'picture',
        product: wide,
        scaleValue: 100 * fitted.fit,
        x: fitted.x,
        y: fitted.y,
        canvasWidth: p.width,
        canvasHeight: p.height,
        isSampleRoom: p.isSampleRoom,
        floorMask: p.floorMask,
        floorHorizon: p.floorHorizon,
        presetId: p.presetId
      });
      const fg = calculatePictureFrameGeometry({
        product: wide,
        rect,
        scale: 100 * fitted.fit,
        rotation: 0,
        x: fitted.x,
        y: fitted.y,
        canvasWidth: p.width,
        canvasHeight: p.height,
        isSampleRoom: p.isSampleRoom,
        floorMask: p.floorMask,
        floorHorizon: p.floorHorizon,
        presetId: p.presetId,
        depthCm: 2.2
      });
      for (const pt of [...fg.frontQuad, ...fg.backQuad]) {
        assert(pt.x >= -0.5 && pt.x <= p.width + 0.5, `${p.presetId} ${p.width}x${p.height} pic#${i + 1} x=${pt.x} OOB`);
        assert(pt.y >= -0.5 && pt.y <= p.height + 0.5, `${p.presetId} ${p.width}x${p.height} pic#${i + 1} y=${pt.y} OOB`);
      }
      for (let zi = 0; zi < scaledPolys.length; zi++) {
        assert.equal(
          frameOverlapsPolygon(fg, scaledPolys[zi]),
          false,
          `${p.presetId} ${p.width}x${p.height} pic#${i + 1} overlapped zone #${zi}`
        );
      }
      const pts = [...fg.frontQuad, ...fg.backQuad];
      const bounds = {
        minX: Math.min(...pts.map(pt => pt.x)),
        maxX: Math.max(...pts.map(pt => pt.x)),
        minY: Math.min(...pts.map(pt => pt.y)),
        maxY: Math.max(...pts.map(pt => pt.y))
      };
      placed.push({ x: fitted.x, y: fitted.y, rect, product: wide });
      placedFrames.push({ x: fitted.x, y: fitted.y, fg, bounds });
    }

    const minGallery = 180 * (p.width / 1200);
    for (let a = 0; a < placedFrames.length; a++) {
      for (let b = a + 1; b < placedFrames.length; b++) {
        assert.equal(
          framesOverlap(placedFrames[a].fg, placedFrames[b].fg),
          false,
          `${p.presetId} ${p.width}x${p.height} 3x wide pics ${a + 1}&${b + 1} 3D quads overlapped`
        );
        const dist = Math.hypot(placedFrames[a].x - placedFrames[b].x, placedFrames[a].y - placedFrames[b].y);
        assert(
          dist >= minGallery - 1,
          `${p.presetId} ${p.width}x${p.height} 3x wide pics ${a + 1}&${b + 1} spacing ${dist.toFixed(1)} < ${minGallery.toFixed(1)}`
        );
      }
    }
  }

  for (const rot of [-180, 180]) {
    const fitted = fitHelper({
      x: 280,
      y: 290,
      product: wide,
      scale: 220,
      rotation: rot,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: true,
      floorMask: buildLivingFloorMask(1200, 800),
      floorHorizon: 490,
      windowZones: LIVING_ZONES,
      presetId: 'living'
    });
    assert(Number.isFinite(fitted.x) && Number.isFinite(fitted.y) && fitted.fit >= 0.25 && fitted.fit <= 1);
  }
});

test('Edge-Clip7: Empty 0-pixel floorMask & degenerate room sizes produce finite wallGeometryAt & createRugLighting', () => {
  const emptyMask = new Uint8Array(320 * 240);
  for (const x of [-20, 0, 160, 320, 340]) {
    const g = wallGeometryAt(x, 320, 240, false, emptyMask, 108, null);
    assert(Number.isFinite(g.scale) && g.scale > 0, `Invalid scale for empty mask at x=${x}`);
    assert(Number.isFinite(g.yaw), `Invalid yaw for empty mask at x=${x}`);
  }
  const zeroGeom = wallGeometryAt(0, 0, 0, false, null, null, null);
  assert(Number.isFinite(zeroGeom.scale) && Number.isFinite(zeroGeom.yaw));

  for (const room of [
    null,
    { width: 0, height: 0, data: new Uint8ClampedArray(0) },
    { width: 1, height: 1, data: new Uint8ClampedArray([90, 90, 90, 255]) },
    { width: 320, height: 240, data: new Uint8ClampedArray(320 * 240 * 4).fill(128) }
  ]) {
    const light = createRugLighting(room);
    assert(light.width >= 1 && light.height >= 1);
    assert(Number.isFinite(light.blackLift) && Number.isFinite(light.contrastScale));
  }
});

test('Edge-Clip8: constrainPosition invalidates scaledZonesCache on element replacement AND in-place inner-coordinate mutation', () => {
  const zones = [[[0, 0], [300, 0], [300, 800], [0, 800]]];
  const r1 = constrainPosition({
    mode: 'picture',
    x: 200,
    y: 300,
    rect: { width: 100, height: 60 },
    canvasWidth: 1200,
    canvasHeight: 800,
    windowZones: zones,
    isSampleRoom: false,
    presetId: null
  });
  assert(r1.x > 300, `Expected first placement clear of [0..300] zone, got x=${r1.x}`);

  // In-place inner-coordinate mutation #1: expand right boundary [300 -> 600] without changing zones[0] or zones[0][0]
  zones[0][1][0] = 600;
  zones[0][2][0] = 600;
  const rInnerX = constrainPosition({
    mode: 'picture',
    x: 450,
    y: 300,
    rect: { width: 100, height: 60 },
    canvasWidth: 1200,
    canvasHeight: 800,
    windowZones: zones,
    isSampleRoom: false,
    presetId: null
  });
  assert(rInnerX.x - 50 >= 600, `Expected inner-coordinate zones[0][1][0]=600 mutation to push past 600, got x=${rInnerX.x}`);

  // In-place inner-coordinate mutation #2: shrink top boundary [0 -> 300] via zones[0][0][1] & zones[0][1][1]
  zones[0][0][1] = 300;
  zones[0][1][1] = 300;
  const rInnerY = constrainPosition({
    mode: 'picture',
    x: 300,
    y: 220,
    rect: { width: 100, height: 60 },
    canvasWidth: 1200,
    canvasHeight: 800,
    windowZones: zones,
    isSampleRoom: false,
    presetId: null
  });
  assert(rInnerY.y + 30 <= 300 && rInnerY.x < 400, `Expected inner-coordinate zones[0][0][1]=300 mutation to leave y=220 clear, got (${rInnerY.x}, ${rInnerY.y})`);

  // Replace element 0 in-place (same array reference and length)
  zones[0] = [[500, 0], [1200, 0], [1200, 800], [500, 800]];
  const r2 = constrainPosition({
    mode: 'picture',
    x: 250,
    y: 300,
    rect: { width: 100, height: 60 },
    canvasWidth: 1200,
    canvasHeight: 800,
    windowZones: zones,
    isSampleRoom: false,
    presetId: null
  });
  assert(r2.x + 50 <= 500, `Expected updated placement clear of replaced [500..1200] zone, got x=${r2.x}`);
});

test('Edge-Clip9: constrainPosition (picture), calculateRugProjection, and wallBaseAtCoordinates sanitize NaN inputs', () => {
  const picPos = constrainPosition({
    mode: 'picture',
    x: NaN,
    y: NaN,
    rect: { width: 100, height: 60 },
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    presetId: null
  });
  assert.deepEqual(Object.keys(picPos).sort(), ['x', 'y']);
  assert(Number.isFinite(picPos.x) && Number.isFinite(picPos.y), `Expected finite picture pos, got ${JSON.stringify(picPos)}`);

  const rug = rugProducts[0];
  const rugProj = calculateRugProjection({
    product: rug,
    rect: { widthCm: 200, heightCm: 300, perspectiveValue: 65 },
    x: NaN,
    y: NaN,
    canvasWidth: 1200,
    canvasHeight: 800,
    floorHorizon: 340
  });
  assert(Number.isFinite(rugProj.fit), `Expected finite rugProj.fit, got ${rugProj.fit}`);
  assert(rugProj.quad.every(pt => Number.isFinite(pt.x) && Number.isFinite(pt.y)), 'Expected finite rugProj.quad corners');

  const emptyMask = new Uint8Array(1200 * 800);
  const wb = wallBaseAtCoordinates(600, 1200, 800, emptyMask, NaN);
  assert(Number.isFinite(wb), `Expected finite wallBaseAtCoordinates with NaN horizon, got ${wb}`);
});

test('Edge-Clip10: Corner-straddling & single-plane drag sweep across all corners of living, dining, entryway, and custom multi-wall rooms', () => {
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  const livingMask = buildLivingFloorMask(1200, 800);
  const multiMask = buildMultiWallFloorMask(1200, 800);

  const sweepCases = [
    {
      name: 'living',
      presetId: 'living',
      width: 1200,
      height: 800,
      isSampleRoom: true,
      floorMask: livingMask,
      floorHorizon: 490,
      zones: LIVING_ZONES,
      allowedYaws: [58, 0, -56],
      seams: [[148, 164], [226, 236], [852, 864]],
      sweepRanges: [[100, 260, 280], [820, 910, 280]]
    },
    {
      name: 'dining',
      presetId: 'dining',
      width: 938,
      height: 1250,
      isSampleRoom: false,
      floorMask: null,
      floorHorizon: 625,
      zones: DINING_ZONES,
      allowedYaws: [0],
      seams: [[762 * 938 / 1200, 964 * 938 / 1200]],
      sweepRanges: [[550, 850, 320]]
    },
    {
      name: 'entryway',
      presetId: 'entryway',
      width: 1250,
      height: 834,
      isSampleRoom: false,
      floorMask: null,
      floorHorizon: 409,
      zones: ENTRYWAY_ZONES,
      allowedYaws: [68, 0, -68],
      seams: [[315 * 1250 / 1200, 476 * 1250 / 1200], [722 * 1250 / 1200, 734 * 1250 / 1200]],
      sweepRanges: [[240, 520, 280], [690, 960, 280]]
    },
    {
      name: 'custom-multi-wall',
      presetId: null,
      width: 1200,
      height: 800,
      isSampleRoom: false,
      floorMask: multiMask,
      floorHorizon: 320,
      zones: [],
      allowedYaws: null,
      seams: [[412, 428]],
      sweepRanges: [[350, 490, 280]]
    }
  ];

  for (const sc of sweepCases) {
    for (const [startX, endX, dragY] of sc.sweepRanges) {
      for (let dragX = startX; dragX <= endX; dragX += 5) {
        const fitted = placementModule.fitPictureToWall({
          x: dragX,
          y: dragY,
          product: portrait,
          scale: 100,
          rotation: 0,
          wallYaw: null,
          canvasWidth: sc.width,
          canvasHeight: sc.height,
          isSampleRoom: sc.isSampleRoom,
          floorMask: sc.floorMask,
          floorHorizon: sc.floorHorizon,
          windowZones: sc.zones,
          presetId: sc.presetId
        });

        const wallGeom = wallGeometryAt(fitted.x, sc.width, sc.height, sc.isSampleRoom, sc.floorMask, sc.floorHorizon, sc.presetId);
        if (sc.allowedYaws) {
          assert(
            sc.allowedYaws.includes(Math.round(wallGeom.yaw)),
            `${sc.name} drag(${dragX},${dragY})->(${fitted.x.toFixed(1)},${fitted.y.toFixed(1)}) produced impossible yaw=${wallGeom.yaw}`
          );
        } else {
          assert(
            Math.abs(wallGeom.yaw) < 0.1 || Math.abs(wallGeom.yaw) >= 15,
            `${sc.name} drag(${dragX},${dragY}) produced intermediate yaw=${wallGeom.yaw}`
          );
        }

        const rect = computeProductDimensions({
          mode: 'picture',
          product: portrait,
          scaleValue: 100 * fitted.fit,
          x: fitted.x,
          y: fitted.y,
          canvasWidth: sc.width,
          canvasHeight: sc.height,
          isSampleRoom: sc.isSampleRoom,
          floorMask: sc.floorMask,
          floorHorizon: sc.floorHorizon,
          presetId: sc.presetId
        });
        const fg = calculatePictureFrameGeometry({
          product: portrait,
          rect,
          scale: 100 * fitted.fit,
          rotation: 0,
          x: fitted.x,
          y: fitted.y,
          canvasWidth: sc.width,
          canvasHeight: sc.height,
          isSampleRoom: sc.isSampleRoom,
          floorMask: sc.floorMask,
          floorHorizon: sc.floorHorizon,
          cameraHorizon: sc.floorHorizon,
          presetId: sc.presetId,
          depthCm: 2.2
        });

        assertSinglePlaneContainment(fg, wallGeom, `${sc.name} sweep (${dragX},${dragY})`);
        assertPlumbFrame(fg, `${sc.name} sweep (${dragX},${dragY})`);

        for (const [sMin, sMax] of sc.seams) {
          for (const pt of [...fg.frontQuad, ...fg.backQuad]) {
            assert(
              pt.x <= sMin + 0.5 || pt.x >= sMax - 0.5,
              `${sc.name} sweep (${dragX},${dragY}) corner x=${pt.x.toFixed(1)} straddled seam [${sMin.toFixed(1)}..${sMax.toFixed(1)}]`
            );
          }
        }
      }
    }
  }
});

test('Edge-Clip10: Custom unseen rooms compute exact 3D projective yaw, vanishing point, and foreshortening on left & right walls', () => {
  const width = 1200;
  const height = 800;
  const camH = 320;
  const portrait = picProducts.find(p => p.id === 'picture-portrait');

  // 1. Left receding wall: (0, 745) -> (420, 510), converging to vanishing point (760, 320)
  const leftMask = new Uint8ClampedArray(width * height);
  for (let x = 0; x < width; x++) {
    const baseY = x < 420 ? Math.round(745 - (235 * x) / 420) : 510;
    for (let y = baseY; y < height; y++) leftMask[y * width + x] = 255;
  }

  const leftGeom = wallGeometryAt(200, width, height, false, leftMask, 510, null, camH);
  const expectedLeftYaw = Math.atan2(Math.max(width, height) * 1.05, 760 - 600) * (180 / Math.PI);
  assert(
    Math.abs(leftGeom.yaw - expectedLeftYaw) < 2.0,
    `Left wall yaw=${leftGeom.yaw.toFixed(2)}° must match projective ${expectedLeftYaw.toFixed(2)}°`
  );

  // Also verify omitting cameraHorizon (passing only floorHorizon = 510) still produces steep projective yaw
  const leftGeomAutoH = wallGeometryAt(200, width, height, false, leftMask, 510, null);
  assert(leftGeomAutoH.yaw >= 70, `Left wall yaw without explicit cameraHorizon must still be >= 70°, got ${leftGeomAutoH.yaw.toFixed(2)}°`);

  const leftRect = computeProductDimensions({
    mode: 'picture',
    product: portrait,
    scaleValue: 100,
    x: 200,
    y: 360,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask: leftMask,
    floorHorizon: 510,
    cameraHorizon: camH,
    presetId: null
  });
  const leftFg = calculatePictureFrameGeometry({
    product: portrait,
    rect: leftRect,
    scale: 100,
    rotation: 0,
    x: 200,
    y: 360,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask: leftMask,
    floorHorizon: 510,
    cameraHorizon: camH,
    presetId: null,
    depthCm: 2.2
  });
  assertPlumbFrame(leftFg, 'Edge-Clip10 left wall');
  const lq = leftFg.frontQuad;
  const hLeft = Math.hypot(lq[3].x - lq[0].x, lq[3].y - lq[0].y);
  const hRight = Math.hypot(lq[2].x - lq[1].x, lq[2].y - lq[1].y);
  assert(hLeft > hRight, 'Left wall picture must taper toward corner (hLeft > hRight)');
  assert(Math.abs(lq[1].x - lq[0].x) / hLeft < 0.35, 'Left wall picture must be foreshortened');
  const lmTop = (lq[1].y - lq[0].y) / (lq[1].x - lq[0].x);
  const lmBot = (lq[2].y - lq[3].y) / (lq[2].x - lq[3].x);
  const lvx = (lq[3].y - lq[0].y + lmTop * lq[0].x - lmBot * lq[3].x) / (lmTop - lmBot);
  const lvy = lq[0].y + lmTop * (lvx - lq[0].x);
  assert(Math.abs(lvx - 760) < 4.0, `Left wall vanishing point vx=${lvx.toFixed(2)} must equal 760`);
  assert(Math.abs(lvy - camH) < 1.0, `Left wall vanishing point vy=${lvy.toFixed(2)} must equal ${camH}`);

  // 2. Right receding wall: (780, 510) -> (1200, 745), converging to vanishing point (440, 320)
  const rightMask = new Uint8ClampedArray(width * height);
  for (let x = 0; x < width; x++) {
    const baseY = x > 780 ? Math.round(510 + (235 * (x - 780)) / 420) : 510;
    for (let y = baseY; y < height; y++) rightMask[y * width + x] = 255;
  }

  const rightGeom = wallGeometryAt(1000, width, height, false, rightMask, 510, null, camH);
  const expectedRightYaw = -Math.atan2(Math.max(width, height) * 1.05, 600 - 440) * (180 / Math.PI);
  assert(
    Math.abs(rightGeom.yaw - expectedRightYaw) < 2.0,
    `Right wall yaw=${rightGeom.yaw.toFixed(2)}° must match projective ${expectedRightYaw.toFixed(2)}°`
  );

  const rightRect = computeProductDimensions({
    mode: 'picture',
    product: portrait,
    scaleValue: 100,
    x: 1000,
    y: 360,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask: rightMask,
    floorHorizon: 510,
    cameraHorizon: camH,
    presetId: null
  });
  const rightFg = calculatePictureFrameGeometry({
    product: portrait,
    rect: rightRect,
    scale: 100,
    rotation: 0,
    x: 1000,
    y: 360,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask: rightMask,
    floorHorizon: 510,
    cameraHorizon: camH,
    presetId: null,
    depthCm: 2.2
  });
  assertPlumbFrame(rightFg, 'Edge-Clip10 right wall');
  const rq = rightFg.frontQuad;
  const rhLeft = Math.hypot(rq[3].x - rq[0].x, rq[3].y - rq[0].y);
  const rhRight = Math.hypot(rq[2].x - rq[1].x, rq[2].y - rq[1].y);
  assert(rhRight > rhLeft, 'Right wall picture must taper toward corner (hRight > hLeft)');
  const rmTop = (rq[1].y - rq[0].y) / (rq[1].x - rq[0].x);
  const rmBot = (rq[2].y - rq[3].y) / (rq[2].x - rq[3].x);
  const rvx = (rq[3].y - rq[0].y + rmTop * rq[0].x - rmBot * rq[3].x) / (rmTop - rmBot);
  const rvy = rq[0].y + rmTop * (rvx - rq[0].x);
  assert(Math.abs(rvx - 440) < 4.0, `Right wall vanishing point vx=${rvx.toFixed(2)} must equal 440`);
  assert(Math.abs(rvy - camH) < 1.0, `Right wall vanishing point vy=${rvy.toFixed(2)} must equal ${camH}`);
});

test('Edge-Clip11: Furniture-occluded floor uses ceiling/wall co-prior for flat back wall and extrapolates outer corridor walls past 15%', () => {
  const w = 1200, h = 800;
  // 1. Flat back wall with heavy sofa/chair occlusion denting floorMask, plus clean ceilingMask + wallMask
  const floorMask = new Uint8ClampedArray(w * h);
  const objectMask = new Uint8ClampedArray(w * h);
  const wallMask = new Uint8ClampedArray(w * h);
  const ceilingMask = new Uint8ClampedArray(w * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < 180; y++) ceilingMask[y * w + x] = 255;
    for (let y = 180; y < 520; y++) wallMask[y * w + x] = 255;
    const isSofa = x >= 350 && x <= 760;
    const floorStart = isSofa ? 640 : 520;
    if (isSofa) {
      for (let y = 420; y < 640; y++) objectMask[y * w + x] = 255;
    }
    for (let y = floorStart; y < h; y++) floorMask[y * w + x] = 255;
  }
  for (const x of [150, 450, 650, 950]) {
    const g = wallGeometryAt(x, w, h, false, floorMask, 520, null, 400, objectMask, wallMask, ceilingMask);
    assert.equal(g.yaw, 0, `Flat back wall at x=${x} must remain 0° despite furniture occlusion, got ${g.yaw}`);
  }

  // 2. Narrow corridor where floor enters at 30% from left/right (x=360..840) -> outer walls must NOT collapse to 0°
  const corrFloor = new Uint8ClampedArray(w * h);
  for (let x = 360; x <= 840; x++) {
    const baseY = x < 520
      ? Math.round(799 - (279 * (x - 360)) / 160)
      : x > 680
        ? Math.round(520 + (279 * (x - 680)) / 160)
        : 520;
    for (let y = baseY; y < h; y++) corrFloor[y * w + x] = 255;
  }
  const leftCorr = wallGeometryAt(180, w, h, false, corrFloor, 520, null, 400);
  const rightCorr = wallGeometryAt(1020, w, h, false, corrFloor, 520, null, 400);
  assert(leftCorr.yaw >= 60, `Left corridor outer wall (x=180, >15% gap) must extrapolate steep yaw >= 60°, got ${leftCorr.yaw}`);
  assert(rightCorr.yaw <= -60, `Right corridor outer wall (x=1020, >15% gap) must extrapolate steep yaw <= -60°, got ${rightCorr.yaw}`);
});

test('Edge-Clip12: findClearWallPosition strictly rejects windowMask, doorMask, and non-wallMask regions', () => {
  const w = 1200, h = 800;
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  const floorMask = new Uint8ClampedArray(w * h);
  for (let y = 520; y < h; y++) floorMask.fill(255, y * w, (y + 1) * w);

  const wallMask = new Uint8ClampedArray(w * h);
  const doorMask = new Uint8ClampedArray(w * h);
  const winData = new Uint8ClampedArray(w * h * 4);

  // Wall covers y=100..520, EXCEPT left x<400 is doorMask, right x>800 is windowMaskData, only x=420..780 is clean wall
  for (let y = 100; y < 520; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (x < 400) {
        doorMask[idx] = 255;
      } else if (x > 800) {
        winData[idx * 4 + 3] = 255;
      } else {
        wallMask[idx] = 255;
      }
    }
  }

  const pos = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 520,
    cameraHorizon: 380,
    windowMaskData: winData,
    wallMask,
    doorMask,
    product: portrait,
    presetId: null
  });
  assert(pos.x >= 420 && pos.x <= 780, `Placed picture x=${pos.x} must stay inside clean wall [420..780], avoiding door and window`);
});

test('Edge-Real3: Dark tungsten room in createRugLighting lowers dark exposure and warms ambientTint', () => {
  const w = 160, h = 120;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 68;
    data[i * 4 + 1] = 44;
    data[i * 4 + 2] = 22;
    data[i * 4 + 3] = 255;
  }
  const light = createRugLighting({ width: w, height: h, data });
  assert((light.exposureScale ?? 1) < 0.70, `Dark room exposureScale (${light.exposureScale}) must drop below 0.70`);
  assert(light.ambientTint[0] > light.ambientTint[2] * 1.10, `Warm tungsten tint R=${light.ambientTint[0].toFixed(3)} must exceed B=${light.ambientTint[2].toFixed(3)}`);
});

test('Edge-Real4: filterSunlitFloorGlare recovers interior sunlit glare islands while preserving dark furniture', () => {
  const w = 120, h = 80;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) pixels.set([120, 118, 115, 255], i * 4);

  // Sunlit glare island (20x15) in center: bright neutral [235, 234, 230]
  for (let y = 30; y < 45; y++) {
    for (let x = 50; x < 70; x++) {
      const idx = y * w + x;
      mask[idx] = 0;
      objects[idx] = 255;
      pixels.set([235, 234, 230, 255], idx * 4);
    }
  }
  // Dark furniture island (10x10) on left: [45, 35, 28] -> must be preserved!
  for (let y = 30; y < 40; y++) {
    for (let x = 15; x < 25; x++) {
      const idx = y * w + x;
      mask[idx] = 0;
      objects[idx] = 255;
      pixels.set([45, 35, 28, 255], idx * 4);
    }
  }

  filterSunlitFloorGlare({ mask, objects, windows }, pixels, w, h);
  assert.equal(objects[37 * w + 60], 0, 'Sunlit glare island must be removed from objects');
  assert.equal(mask[37 * w + 60], 255, 'Sunlit glare island must be restored to floor mask');
  assert.equal(objects[35 * w + 20], 255, 'Dark furniture island must remain protected in objects');
});

test('Edge-Clip11b: Angled 3-wall ceiling-assisted room preserves distinct angled side walls (no NaN 0° collapse)', () => {
  const w = 1200, h = 800;
  const floorMask = new Uint8ClampedArray(w * h);
  const wallMask = new Uint8ClampedArray(w * h);
  const ceilingMask = new Uint8ClampedArray(w * h);

  // Left wall (x=0..360): ceilY 20->180, floorY 740->540
  // Back wall (x=360..840): ceilY 180, floorY 540
  // Right wall (x=840..1200): ceilY 180->20, floorY 540->740
  for (let x = 0; x < w; x++) {
    let ceilY, floorY;
    if (x < 360) {
      const t = x / 360;
      ceilY = Math.round(20 + t * 160);
      floorY = Math.round(740 - t * 200);
    } else if (x <= 840) {
      ceilY = 180;
      floorY = 540;
    } else {
      const t = (x - 840) / 360;
      ceilY = Math.round(180 - t * 160);
      floorY = Math.round(540 + t * 200);
    }
    for (let y = 0; y < ceilY; y++) ceilingMask[y * w + x] = 255;
    for (let y = ceilY; y < floorY; y++) wallMask[y * w + x] = 255;
    for (let y = floorY; y < h; y++) floorMask[y * w + x] = 255;
  }

  const planes = getWallPlanes({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 360,
    wallMask,
    ceilingMask
  });
  assert(planes.length >= 2, `Expected >=2 distinct wall planes for 3-wall room, got ${planes.length}`);
  const leftGeom = wallGeometryAt(180, w, h, false, floorMask, 540, null, 360, null, wallMask, ceilingMask);
  const backGeom = wallGeometryAt(600, w, h, false, floorMask, 540, null, 360, null, wallMask, ceilingMask);
  const rightGeom = wallGeometryAt(1020, w, h, false, floorMask, 540, null, 360, null, wallMask, ceilingMask);
  assert(leftGeom.yaw >= 25, `Left angled wall yaw must be >= 25°, got ${leftGeom.yaw}`);
  assert.equal(backGeom.yaw, 0, `Back flat wall yaw must be 0°, got ${backGeom.yaw}`);
  assert(rightGeom.yaw <= -25, `Right angled wall yaw must be <= -25°, got ${rightGeom.yaw}`);
});

test('Edge-Real5: Very dark room lowers exposureScale < 0.58 and lighting-worker forwards exposureScale', () => {
  const w = 160, h = 120;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = 50;
    data[i * 4 + 1] = 32;
    data[i * 4 + 2] = 16;
    data[i * 4 + 3] = 255;
  }
  const light = createRugLighting({ width: w, height: h, data });
  assert(light.exposureScale < 0.58, `Very dark room exposureScale (${light.exposureScale}) must be < 0.58`);

  const workerSrc = fs.readFileSync(path.join(repoRoot, 'asanat-room-visualizer-web/lighting-worker.js'), 'utf8');
  assert(workerSrc.includes('exposureScale: field.exposureScale'), 'lighting-worker.js must forward exposureScale');
});


