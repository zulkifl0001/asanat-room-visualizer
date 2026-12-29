import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  wallGeometryAt,
  computeProductDimensions,
  calculatePictureFrameGeometry,
  insidePolygon
} from '../asanat-room-visualizer-web/wall-geometry.mjs';
import {
  findClearWallPosition,
  constrainPosition,
  fitPictureToWall
} from '../asanat-room-visualizer-web/placement-controller.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'asanat-room-visualizer-web/data/catalog.json'), 'utf8')
);
const picProducts = catalog.products.filter(p => p.mode === 'picture');

// Full canonical ENTRYWAY_ZONES matching app.js & SPEC.md §2.2
const ENTRYWAY_ZONES = [
  [[0, 0], [1200, 0], [1200, 90], [0, 90]],
  [[315, 0], [476, 0], [476, 800], [315, 800]],
  [[476, 0], [750, 0], [750, 800], [476, 800]],
  [[750, 0], [872, 0], [872, 760], [750, 760]],
  [[866, 425], [930, 425], [930, 535], [866, 535]],
  [[0, 620], [1200, 620], [1200, 800], [0, 800]]
];

function segmentsCross(a, b, c, d) {
  const ccw = (p1, p2, p3) => (p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x);
  const d1 = ccw(c, d, a), d2 = ccw(c, d, b), d3 = ccw(a, b, c), d4 = ccw(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function frameOverlapsPolygon(frame, poly) {
  for (const pt of [...frame.frontQuad, ...frame.backQuad]) {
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

test('Gate2-Reg1: Single-wall sloped floorMask stays smooth within plane AND multi-wall corner snaps cleanly without intermediate yaw', () => {
  const width = 1200;
  const height = 800;
  const horizon = 320;
  const singleWallMask = new Uint8Array(width * height);

  // Single continuous sloped wall across entire canvas (no corner)
  for (let x = 0; x < width; x++) {
    const baseY = Math.round(520 + 0.25 * (x - 600));
    for (let y = baseY; y < height; y++) {
      singleWallMask[y * width + x] = 255;
    }
  }

  let prev = wallGeometryAt(0, width, height, false, singleWallMask, horizon, null);
  for (let x = 2; x <= width; x += 2) {
    const curr = wallGeometryAt(x, width, height, false, singleWallMask, horizon, null);
    const deltaYaw = Math.abs(curr.yaw - prev.yaw);
    const deltaScale = Math.abs(curr.scale - prev.scale);
    assert(deltaScale < 0.05, `Single-wall mask scale jump at x=${x}: ${deltaScale}`);
    assert(deltaYaw < 1.0, `Single-wall mask yaw drift at x=${x}: ${deltaYaw.toFixed(2)}°`);
    prev = curr;
  }

  // Multi-wall mask with angled left wall meeting flat back wall at x=420 corner
  const multiWallMask = new Uint8Array(width * height);
  const leftSlope = (510 - 630) / 420;
  for (let x = 0; x < width; x++) {
    const baseY = x <= 420 ? Math.round(630 + leftSlope * x) : 510;
    for (let y = baseY; y < height; y++) {
      multiWallMask[y * width + x] = 255;
    }
  }

  const leftYaw = wallGeometryAt(180, width, height, false, multiWallMask, 510, null).yaw;
  const backYaw = wallGeometryAt(750, width, height, false, multiWallMask, 510, null).yaw;
  assert(leftYaw > 15, `Angled left wall yaw must be > 15°, got ${leftYaw}`);
  assert.equal(backYaw, 0, `Flat back wall yaw must snap to 0°, got ${backYaw}`);

  // Sweeping across corner x=420 must never produce intermediate blended yaws or corner-seam straddling
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  for (let x = 390; x <= 450; x += 4) {
    const g = wallGeometryAt(x, width, height, false, multiWallMask, 510, null);
    assert.ok(
      Math.abs(g.yaw - leftYaw) < 0.01 || g.yaw === 0,
      `Corner x=${x} produced blended yaw=${g.yaw}° instead of snapping to ${leftYaw}° or 0°`
    );

    const fitted = fitPictureToWall({
      x,
      y: 280,
      product: portrait,
      scale: 100,
      canvasWidth: width,
      canvasHeight: height,
      isSampleRoom: false,
      floorMask: multiWallMask,
      floorHorizon: 510,
      presetId: null
    });
    const wall = wallGeometryAt(fitted.x, width, height, false, multiWallMask, 510, null);
    const rect = computeProductDimensions({
      mode: 'picture',
      product: portrait,
      scaleValue: 100 * fitted.fit,
      x: fitted.x,
      y: fitted.y,
      canvasWidth: width,
      canvasHeight: height,
      isSampleRoom: false,
      floorMask: multiWallMask,
      floorHorizon: 510
    });
    const fg = calculatePictureFrameGeometry({
      product: portrait,
      rect,
      scale: 100 * fitted.fit,
      x: fitted.x,
      y: fitted.y,
      canvasWidth: width,
      canvasHeight: height,
      isSampleRoom: false,
      floorMask: multiWallMask,
      floorHorizon: 510
    });
    for (const pt of [...fg.frontQuad, ...fg.backQuad]) {
      assert(
        pt.x >= wall.planeMinX - 0.5 && pt.x <= wall.planeMaxX + 0.5,
        `Corner-snapped frame at drag x=${x} straddled corner seam [${wall.planeMinX}, ${wall.planeMaxX}] (pt.x=${pt.x.toFixed(1)})`
      );
    }
  }
});

test('Gate2-Reg2: Entryway placed picture projected quad (including 3D depth) clears canonical ENTRYWAY_ZONES and plane bounds', () => {
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  const pos = findClearWallPosition({
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 392,
    windowZones: ENTRYWAY_ZONES,
    product: portrait,
    presetId: 'entryway'
  });
  const rect = computeProductDimensions({
    mode: 'picture',
    product: portrait,
    scaleValue: 100,
    x: pos.x,
    y: pos.y,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 392,
    presetId: 'entryway'
  });
  const constrained = constrainPosition({
    mode: 'picture',
    x: pos.x,
    y: pos.y,
    rect,
    product: portrait,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 392,
    windowZones: ENTRYWAY_ZONES,
    presetId: 'entryway'
  });
  const finalRect = computeProductDimensions({
    mode: 'picture',
    product: portrait,
    scaleValue: 100,
    x: constrained.x,
    y: constrained.y,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 392,
    presetId: 'entryway'
  });
  const fg = calculatePictureFrameGeometry({
    product: portrait,
    rect: finalRect,
    x: constrained.x,
    y: constrained.y,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 392,
    presetId: 'entryway'
  });
  const wall = wallGeometryAt(constrained.x, 1200, 800, false, null, 392, 'entryway');
  for (const pt of [...fg.frontQuad, ...fg.backQuad]) {
    assert(pt.x >= wall.planeMinX - 0.5 && pt.x <= wall.planeMaxX + 0.5, 'Entryway portrait straddled wall plane');
  }
  for (let zi = 0; zi < ENTRYWAY_ZONES.length; zi++) {
    const poly = ENTRYWAY_ZONES[zi].map(([x, y]) => ({ x, y }));
    assert.equal(frameOverlapsPolygon(fg, poly), false, `Entryway portrait overlapped ENTRYWAY_ZONES[${zi}]`);
  }
});

test('Gate2-Reg3: 3x picture-wide (90x50) in entryway maintains 3D quad non-overlap, canonical zone clearance, and >=180px spacing', () => {
  const wide = picProducts.find(p => p.id === 'picture-wide');
  const placed = [];

  for (let i = 0; i < 3; i++) {
    const pos = findClearWallPosition({
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: false,
      floorHorizon: 392,
      windowZones: ENTRYWAY_ZONES,
      existingPictures: placed,
      product: wide,
      presetId: 'entryway'
    });
    const otherPictureBounds = placed.map(p => quadBounds([...p.fg.frontQuad, ...p.fg.backQuad]));
    const fitted = fitPictureToWall({
      x: pos.x,
      y: pos.y,
      product: wide,
      scale: 100,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: false,
      floorHorizon: 392,
      windowZones: ENTRYWAY_ZONES,
      otherPictureBounds,
      presetId: 'entryway'
    });
    const rect = computeProductDimensions({
      mode: 'picture',
      product: wide,
      scaleValue: 100 * fitted.fit,
      x: fitted.x,
      y: fitted.y,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: false,
      floorHorizon: 392,
      presetId: 'entryway'
    });
    const fg = calculatePictureFrameGeometry({
      product: wide,
      rect,
      scale: 100 * fitted.fit,
      x: fitted.x,
      y: fitted.y,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: false,
      floorHorizon: 392,
      presetId: 'entryway'
    });
    const wall = wallGeometryAt(fitted.x, 1200, 800, false, null, 392, 'entryway');
    for (const pt of [...fg.frontQuad, ...fg.backQuad]) {
      assert(pt.x >= wall.planeMinX - 0.5 && pt.x <= wall.planeMaxX + 0.5, `Wide pic ${i + 1} straddled plane`);
    }
    for (let zi = 0; zi < ENTRYWAY_ZONES.length; zi++) {
      assert.equal(
        frameOverlapsPolygon(fg, ENTRYWAY_ZONES[zi].map(([x, y]) => ({ x, y }))),
        false,
        `Wide pic ${i + 1} overlapped ENTRYWAY_ZONES[${zi}]`
      );
    }
    placed.push({ x: fitted.x, y: fitted.y, rect, product: wide, fg });
  }

  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      assert.equal(framesOverlap(placed[i].fg, placed[j].fg), false, `Entryway wide pics ${i + 1} and ${j + 1} 3D frames overlap`);
      const dist = Math.hypot(placed[i].x - placed[j].x, placed[i].y - placed[j].y);
      assert(dist >= 180, `Entryway wide pictures ${i + 1} and ${j + 1} must be >= 180px apart (got ${dist.toFixed(1)}px)`);
    }
  }
});

test('Gate2-Reg4: lighting-worker.js rejects missing/undersized buffers and completes valid round-trips', async () => {
  const prevSelf = globalThis.self;
  const messages = [];
  let listener = null;
  globalThis.self = {
    addEventListener(type, fn) {
      if (type === 'message') listener = fn;
    },
    postMessage(payload, transfer) {
      messages.push({ payload, transfer });
    }
  };
  try {
    await import('../asanat-room-visualizer-web/lighting-worker.js?gate2=' + Date.now());
    assert.equal(typeof listener, 'function', 'lighting-worker.js must register message listener');

    // 1. Null buffer rejected
    listener({ data: { id: 99, width: 16, height: 16, buffer: null } });
    assert.equal(messages.length, 1);
    assert.equal(messages[0].payload.id, 99);
    assert.ok(typeof messages[0].payload.error === 'string' && messages[0].payload.error.length > 0);

    // 2. Undersized ArrayBuffer (byteLength < width * height * 4) rejected
    const undersized = new ArrayBuffer(16 * 16 * 4 - 4);
    listener({ data: { id: 100, width: 16, height: 16, buffer: undersized } });
    assert.equal(messages.length, 2);
    assert.equal(messages[1].payload.id, 100);
    assert.ok(typeof messages[1].payload.error === 'string' && messages[1].payload.error.length > 0);

    // 3. Invalid non-positive dimensions rejected
    listener({ data: { id: 101, width: 0, height: 16, buffer: new ArrayBuffer(64) } });
    assert.equal(messages.length, 3);
    assert.equal(messages[2].payload.id, 101);
    assert.ok(typeof messages[2].payload.error === 'string' && messages[2].payload.error.length > 0);

    // 4. Valid pixel buffer completes lighting calculation and transfers outBuffer
    const validPixels = new Uint8ClampedArray(32 * 24 * 4);
    for (let i = 0; i < validPixels.length; i += 4) {
      validPixels[i] = 140;
      validPixels[i + 1] = 130;
      validPixels[i + 2] = 120;
      validPixels[i + 3] = 255;
    }
    listener({ data: { id: 102, width: 32, height: 24, buffer: validPixels.buffer } });
    assert.equal(messages.length, 4);
    const ok = messages[3];
    assert.equal(ok.payload.id, 102);
    assert.equal(ok.payload.error, undefined);
    assert.ok(ok.payload.width > 0 && ok.payload.height > 0);
    assert.ok(ok.payload.buffer instanceof ArrayBuffer);
    assert.equal(ok.payload.buffer.byteLength, ok.payload.width * ok.payload.height * 4);
    assert.ok(Array.isArray(ok.transfer) && ok.transfer[0] === ok.payload.buffer, 'Valid response must transfer outBuffer');
    assert.ok(Array.isArray(ok.payload.ambientTint) && ok.payload.ambientTint.length === 3);
    assert.ok(Array.isArray(ok.payload.lightDir) && ok.payload.lightDir.length === 2);
    assert.equal(typeof ok.payload.grainAmount, 'number');
    assert.equal(typeof ok.payload.blackLift, 'number');
    assert.equal(typeof ok.payload.contrastScale, 'number');
  } finally {
    globalThis.self = prevSelf;
  }
});
