import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  wallGeometryAt,
  getWallPlanes,
  computeProductDimensions,
  calculatePictureFrameGeometry
} from '../asanat-room-visualizer-web/wall-geometry.mjs';
import {
  findClearWallPosition,
  fitPictureToWall,
  constrainPosition
} from '../asanat-room-visualizer-web/placement-controller.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'asanat-room-visualizer-web/data/catalog.json'), 'utf8')
);
const portrait = catalog.products.find(p => p.id === 'picture-portrait');
const wide = catalog.products.find(p => p.id === 'picture-wide');

function buildCustomRoomMasks(width, height, profileFn) {
  const floorMask = new Uint8ClampedArray(width * height);
  const wallMask = new Uint8ClampedArray(width * height);
  const ceilingMask = new Uint8ClampedArray(width * height);
  for (let x = 0; x < width; x++) {
    const { ceilY, floorY } = profileFn(x);
    const cY = Math.max(0, Math.min(height, Math.round(ceilY)));
    const fY = Math.max(cY, Math.min(height, Math.round(floorY)));
    for (let y = 0; y < cY; y++) ceilingMask[y * width + x] = 255;
    for (let y = cY; y < fY; y++) wallMask[y * width + x] = 255;
    for (let y = fY; y < height; y++) floorMask[y * width + x] = 255;
  }
  return { floorMask, wallMask, ceilingMask };
}

function getFrameBounds(x, y, product, opts) {
  const {
    canvasWidth = 1200,
    canvasHeight = 800,
    floorMask = null,
    floorHorizon = null,
    cameraHorizon = null,
    wallMask = null,
    ceilingMask = null
  } = opts;
  const rect = computeProductDimensions({
    mode: 'picture',
    product,
    scaleValue: 100,
    x,
    y,
    canvasWidth,
    canvasHeight,
    isSampleRoom: false,
    floorMask,
    floorHorizon,
    cameraHorizon,
    presetId: null,
    wallMask,
    ceilingMask
  });
  const fg = calculatePictureFrameGeometry({
    product,
    rect,
    scale: 100,
    rotation: 0,
    x,
    y,
    canvasWidth,
    canvasHeight,
    isSampleRoom: false,
    floorMask,
    floorHorizon,
    cameraHorizon,
    presetId: null,
    depthCm: 3.2
  });
  const pts = [...fg.frontQuad, ...fg.backQuad];
  return {
    fg,
    rect,
    projWidth: Math.abs(fg.frontQuad[1].x - fg.frontQuad[0].x),
    bounds: {
      minX: Math.min(...pts.map(p => p.x)),
      maxX: Math.max(...pts.map(p => p.x)),
      minY: Math.min(...pts.map(p => p.y)),
      maxY: Math.max(...pts.map(p => p.y))
    }
  };
}

test('Pass3-1: Sloped attic eave (|yaw| >= 65 with sloping ceilingMask/wallMask) is strictly rejected in favor of clean gable wall', () => {
  const w = 1200, h = 800;
  // Left wall (x=0..420): sloped attic eave dropping down toward outer left (ceilY 430 -> 140), floorY 740 -> 520
  // Right/back wall (x=420..1200): clean flat wall (ceilY=140, floorY=520)
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, (x) => {
    if (x < 420) {
      const t = x / 420;
      return { ceilY: 430 - t * 290, floorY: 740 - t * 220 };
    }
    return { ceilY: 140, floorY: 520 };
  });

  // Verify test scene geometry produces steep |yaw| >= 65 on the eave wall and flat 0 on the back wall
  const eaveGeom = wallGeometryAt(210, w, h, false, floorMask, 520, null, 400, null, wallMask, ceilingMask);
  const backGeom = wallGeometryAt(800, w, h, false, floorMask, 520, null, 400, null, wallMask, ceilingMask);
  assert(Math.abs(eaveGeom.yaw) >= 65, `Expected steep eave yaw >= 65°, got ${eaveGeom.yaw}`);
  assert.equal(backGeom.yaw, 0, `Expected clean back wall yaw 0°, got ${backGeom.yaw}`);

  const pos = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 520,
    cameraHorizon: 400,
    wallMask,
    ceilingMask,
    product: portrait,
    presetId: null
  });

  const placedGeom = wallGeometryAt(pos.x, w, h, false, floorMask, 520, null, 400, null, wallMask, ceilingMask);
  assert(pos.x >= 440, `Expected placement off sloped attic eave (>= 440), got x=${pos.x}`);
  assert.equal(placedGeom.yaw, 0, `Expected placement on clean frontal wall (yaw=0), got yaw=${placedGeom.yaw}`);
});

test('Pass3-1b: Sloped attic eave rejection beats an equally steep non-eave wall when frontal wall is windowed', () => {
  const w = 1200, h = 800;
  // Left wall (x=0..380): steep |yaw|>=65 WITH sloped attic eave (ceilY 420 -> 160)
  // Center wall (x=380..820): flat wall blocked by windowMaskData
  // Right wall (x=820..1200): steep |yaw|>=65 WITHOUT sloped eave (normal flat-ceiling perspective: ceilY 160 -> 20)
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, (x) => {
    if (x < 380) {
      const t = x / 380;
      return { ceilY: 420 - t * 260, floorY: 740 - t * 200 };
    }
    if (x <= 820) {
      return { ceilY: 160, floorY: 540 };
    }
    const t = (x - 820) / 380;
    return { ceilY: 160 - t * 140, floorY: 540 + t * 200 };
  });

  const windowMaskData = new Uint8ClampedArray(w * h * 4);
  for (let y = 160; y < 540; y++) {
    for (let x = 380; x <= 820; x++) {
      windowMaskData[(y * w + x) * 4 + 3] = 255;
    }
  }

  const leftGeom = wallGeometryAt(190, w, h, false, floorMask, 540, null, 380, null, wallMask, ceilingMask);
  const rightGeom = wallGeometryAt(1010, w, h, false, floorMask, 540, null, 380, null, wallMask, ceilingMask);
  assert(Math.abs(leftGeom.yaw) >= 65, `Expected left eave yaw >= 65°, got ${leftGeom.yaw}`);
  assert(Math.abs(rightGeom.yaw) >= 65, `Expected right steep wall |yaw| >= 65°, got ${rightGeom.yaw}`);

  const pos = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 380,
    windowMaskData,
    wallMask,
    ceilingMask,
    product: portrait,
    presetId: null
  });

  assert(pos.x >= 820, `Expected placement on non-eave right wall (>= 820) over sloped left attic eave, got x=${pos.x}`);
});

test('Pass3-1c: Inward-narrowing sloped attic eave / dormer ridge (topSlope >= 0.55) is rejected in favor of normal steep wall', () => {
  const w = 1200, h = 800;
  // Left wall (x=0..380): inward-narrowing steep attic eave/dormer (ceilY: 60 -> 360, topSlope = 0.79, yaw ~ 85°)
  // Center wall (x=380..820): blocked by windowMaskData
  // Right wall (x=820..1200): normal flat-ceiling perspective side wall (ceilY: 160 -> 20, topSlope = 0.368, |yaw| >= 65°)
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, (x) => {
    if (x < 380) {
      const t = x / 380;
      return { ceilY: 60 + t * 300, floorY: 740 - t * 180 };
    }
    if (x <= 820) {
      return { ceilY: 160, floorY: 540 };
    }
    const t = (x - 820) / 380;
    return { ceilY: 160 - t * 140, floorY: 540 + t * 200 };
  });

  const windowMaskData = new Uint8ClampedArray(w * h * 4);
  for (let y = 160; y < 540; y++) {
    for (let x = 380; x <= 820; x++) {
      windowMaskData[(y * w + x) * 4 + 3] = 255;
    }
  }

  const leftGeom = wallGeometryAt(190, w, h, false, floorMask, 540, null, 380, null, wallMask, ceilingMask);
  const rightGeom = wallGeometryAt(1010, w, h, false, floorMask, 540, null, 380, null, wallMask, ceilingMask);
  assert(Math.abs(leftGeom.yaw) >= 65, `Expected inward eave yaw >= 65°, got ${leftGeom.yaw}`);
  assert(Math.abs(rightGeom.yaw) >= 65, `Expected normal right wall |yaw| >= 65°, got ${rightGeom.yaw}`);

  const pos = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 380,
    windowMaskData,
    wallMask,
    ceilingMask,
    product: portrait,
    presetId: null
  });

  assert(pos.x >= 820, `Expected placement on normal steep right wall (>= 820) over inward-narrowing eave, got x=${pos.x}`);
});

test('Pass3-1d: Single-mask sloped-eave rejection works with wallMask-only and ceilingMask-only', () => {
  const w = 1200, h = 800;
  // Left wall (x=0..380): steep |yaw|>=65 WITH sloped attic eave (ceilY 420 -> 160)
  // Center wall (x=380..820): blocked by windowMaskData
  // Right wall (x=820..1200): steep |yaw|>=65 WITHOUT sloped eave (ceilY 160 -> 20)
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, (x) => {
    if (x < 380) {
      const t = x / 380;
      return { ceilY: 420 - t * 260, floorY: 740 - t * 200 };
    }
    if (x <= 820) {
      return { ceilY: 160, floorY: 540 };
    }
    const t = (x - 820) / 380;
    return { ceilY: 160 - t * 140, floorY: 540 + t * 200 };
  });

  const windowMaskData = new Uint8ClampedArray(w * h * 4);
  for (let y = 160; y < 540; y++) {
    for (let x = 380; x <= 820; x++) {
      windowMaskData[(y * w + x) * 4 + 3] = 255;
    }
  }

  // Case A: wallMask only (ceilingMask = null)
  const posWallOnly = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 380,
    windowMaskData,
    wallMask,
    ceilingMask: null,
    product: portrait,
    presetId: null
  });
  assert(posWallOnly.x >= 820, `wallMask-only should reject left sloped eave and pick right wall (>= 820), got x=${posWallOnly.x}`);

  // Case B: ceilingMask only (wallMask = null)
  const posCeilOnly = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 380,
    windowMaskData,
    wallMask: null,
    ceilingMask,
    product: portrait,
    presetId: null
  });
  assert(posCeilOnly.x >= 820, `ceilingMask-only should reject left sloped eave and pick right wall (>= 820), got x=${posCeilOnly.x}`);
});

test('Pass3-2: Custom room prefers broad clean frontal wall over steep perspective side wall (|yaw| > 50 / sliver)', () => {
  const w = 1200, h = 800;
  // Normal steep perspective left wall (x=0..380) where preferredX=300 sits, plus broad frontal wall (x=380..1200)
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, (x) => {
    if (x < 380) {
      const t = x / 380;
      return { ceilY: 20 + t * 160, floorY: 740 - t * 200 };
    }
    return { ceilY: 180, floorY: 540 };
  });

  const leftGeom = wallGeometryAt(190, w, h, false, floorMask, 540, null, 360, null, wallMask, ceilingMask);
  assert(Math.abs(leftGeom.yaw) > 70, `Expected steep left side wall |yaw| > 70°, got ${leftGeom.yaw}`);

  const pos = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 360,
    wallMask,
    ceilingMask,
    product: portrait,
    presetId: null
  });

  const placedGeom = wallGeometryAt(pos.x, w, h, false, floorMask, 540, null, 360, null, wallMask, ceilingMask);
  const { projWidth } = getFrameBounds(pos.x, pos.y, portrait, {
    canvasWidth: w,
    canvasHeight: h,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 360,
    wallMask,
    ceilingMask
  });
  assert.equal(placedGeom.yaw, 0, `Expected frontal wall (yaw=0), got x=${pos.x} yaw=${placedGeom.yaw}`);
  assert(projWidth >= Math.max(24, w * 0.045), `Expected projWidth >= ${Math.max(24, w * 0.045)}, got ${projWidth}`);
});

test('Pass3-2b: Custom minSliverW rejects narrow slivers independently of yawPenalty, and frontal wall beats moderate 30-45° side wall', () => {
  const w = 1200, h = 800;

  // 1. Sliver check independent of yawPenalty: both halves have identical yaw=65,
  //    but left half (preferredX=300) has scale=0.30 -> projWidth ~ 15px < 54px,
  //    while right half has scale=0.90 -> projWidth ~ 44px... use yaw=55 (cos55=0.573) & scale=0.40 vs 1.0:
  //    portrait width at scale=1.0 is ~116.7px -> 116.7*0.40*0.573 = 26.7px (< 54px) vs 116.7*1.0*0.573 = 66.8px (>= 54px).
  const posSliver = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorHorizon: 600,
    cameraHorizon: 380,
    product: portrait,
    presetId: null,
    wallScaleFn: (cx) => (cx < 550 ? { scale: 0.40, yaw: 55 } : { scale: 1.0, yaw: 55 })
  });
  assert(posSliver.x >= 550, `Expected minSliverW (>=54px) to reject narrow left sliver and place on right (>=550), got x=${posSliver.x}`);

  // 2. Moderate 30-45° side wall (left x=0..460 where preferredX=300 sits) vs clean 0° frontal wall (x=460..1200)
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, (x) => {
    if (x < 460) {
      const t = x / 460;
      return { ceilY: 140 + t * 40, floorY: 610 - t * 70 };
    }
    return { ceilY: 180, floorY: 540 };
  });
  const modGeom = wallGeometryAt(240, w, h, false, floorMask, 540, null, 380, null, wallMask, ceilingMask);
  assert(Math.abs(modGeom.yaw) > 20 && Math.abs(modGeom.yaw) <= 50, `Expected moderate side wall yaw in (20°, 50°], got ${modGeom.yaw}`);

  const posFront = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 380,
    wallMask,
    ceilingMask,
    product: portrait,
    presetId: null
  });
  const frontGeom = wallGeometryAt(posFront.x, w, h, false, floorMask, 540, null, 380, null, wallMask, ceilingMask);
  assert.equal(frontGeom.yaw, 0, `Expected frontal wall (yaw=0) to beat moderate ${modGeom.yaw.toFixed(1)}° side wall, got x=${posFront.x} yaw=${frontGeom.yaw}`);
});

test('Pass3-3: Tall loft anchors idealY near gallery eye level instead of hugging high ceiling', () => {
  const w = 1200, h = 800;
  // Tall loft wall: ceiling at y=40, floor at y=680, cameraHorizon=440 -> eye-level target ~ 440 - 48 = 392
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, () => ({
    ceilY: 40,
    floorY: 680
  }));

  const pos = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 680,
    cameraHorizon: 440,
    wallMask,
    ceilingMask,
    product: portrait,
    presetId: null
  });

  const expectedEyeY = Math.round(440 - h * 0.06); // 392
  assert(
    Math.abs(pos.y - expectedEyeY) <= 4,
    `Tall-loft placement y=${pos.y} should anchor near gallery eye level ${expectedEyeY} (old high-wall heuristic was ~260)`
  );
});

test('Pass3-4: Interior corner-seam clearance keeps picture >= 36px clear of interior wall seam on broad planes', () => {
  const w = 1200, h = 800;
  // 3-wall room: left angled wall (0..260), broad frontal wall (260..940, width > 220), right angled wall (940..1200)
  // Notice default preferredX = 1200 * 0.25 = 300 sits right next to the left interior corner seam around x=260..270.
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, (x) => {
    if (x < 260) {
      const t = x / 260;
      return { ceilY: 80 + t * 100, floorY: 680 - t * 140 };
    }
    if (x <= 940) {
      return { ceilY: 180, floorY: 540 };
    }
    const t = (x - 940) / 260;
    return { ceilY: 180 - t * 100, floorY: 540 + t * 140 };
  });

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
  const frontPlane = planes.find(p => Math.abs(p.yaw) < 5);
  assert(frontPlane, 'Expected a frontal wall plane');
  assert(frontPlane.planeMaxX - frontPlane.planeMinX > 220, 'Expected broad frontal wall plane > 220px');

  const pos = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 360,
    wallMask,
    ceilingMask,
    product: portrait,
    presetId: null
  });

  const { rect, bounds } = getFrameBounds(pos.x, pos.y, portrait, {
    canvasWidth: w,
    canvasHeight: h,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 360,
    wallMask,
    ceilingMask
  });

  assert.equal(rect.wallGeom.yaw, 0, `Expected placement on frontal wall, got yaw=${rect.wallGeom.yaw}`);
  const leftSeamGap = bounds.minX - rect.wallGeom.planeMinX;
  const rightSeamGap = rect.wallGeom.planeMaxX - bounds.maxX;
  assert(
    leftSeamGap >= 35.5,
    `Expected >= 36px clearance from left interior seam (planeMinX=${rect.wallGeom.planeMinX.toFixed(1)}, bounds.minX=${bounds.minX.toFixed(1)}, gap=${leftSeamGap.toFixed(1)})`
  );
  assert(
    rightSeamGap >= 35.5,
    `Expected >= 36px clearance from right interior seam (planeMaxX=${rect.wallGeom.planeMaxX.toFixed(1)}, bounds.maxX=${bounds.maxX.toFixed(1)}, gap=${rightSeamGap.toFixed(1)})`
  );
});

test('Pass3-5: Medium 416px back wall (1560x1040) keeps picture-portrait + picture-wide aligned at eye level without shin-height stagger', () => {
  const w = 1560, h = 1040;
  // Simulate Room 05: angled side walls (0..476, 916..1560) and a ~416px back frontal wall (476..916 -> ~488..904 after seamHalf)
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, (x) => {
    if (x < 476) {
      const t = x / 476;
      return { ceilY: 60 + t * 140, floorY: 960 - t * 200 };
    }
    if (x <= 916) {
      return { ceilY: 200, floorY: 760 };
    }
    const t = (x - 916) / (w - 916);
    return { ceilY: 200 - t * 140, floorY: 760 + t * 200 };
  });

  const planes = getWallPlanes({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 760,
    cameraHorizon: 486,
    wallMask,
    ceilingMask
  });
  const backPlane = planes.find(p => Math.abs(p.yaw) < 5);
  assert(backPlane, 'Expected a frontal back wall plane');
  const backSpan = backPlane.planeMaxX - backPlane.planeMinX;
  assert(backSpan >= 390 && backSpan <= 440, `Expected ~416px back wall span, got ${backSpan.toFixed(1)}`);

  const pos1 = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 760,
    cameraHorizon: 486,
    wallMask,
    ceilingMask,
    product: portrait,
    presetId: null
  });
  const frame1 = getFrameBounds(pos1.x, pos1.y, portrait, {
    canvasWidth: w,
    canvasHeight: h,
    floorMask,
    floorHorizon: 760,
    cameraHorizon: 486,
    wallMask,
    ceilingMask
  });

  const pos2 = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 760,
    cameraHorizon: 486,
    wallMask,
    ceilingMask,
    existingPictures: [{ x: pos1.x, y: pos1.y, product: portrait, rect: frame1.rect }],
    product: wide,
    presetId: null
  });
  const frame2 = getFrameBounds(pos2.x, pos2.y, wide, {
    canvasWidth: w,
    canvasHeight: h,
    floorMask,
    floorHorizon: 760,
    cameraHorizon: 486,
    wallMask,
    ceilingMask
  });

  assert.equal(frame1.rect.wallGeom.yaw, 0, 'First picture should be on frontal back wall');
  assert.equal(frame2.rect.wallGeom.yaw, 0, 'Second picture (wide) should stay on frontal back wall');
  assert(
    Math.abs(pos2.y - pos1.y) <= 30,
    `Expected eye-level row alignment (|y2-y1| <= 30px), got y1=${pos1.y}, y2=${pos2.y}`
  );
  assert(pos2.y < 480, `Expected picture-wide above shin height (y2 < 480), got y2=${pos2.y}`);

  const gapX = Math.max(frame2.bounds.minX - frame1.bounds.maxX, frame1.bounds.minX - frame2.bounds.maxX);
  const minEdgeGapX = Math.max(18, w * 0.025);
  assert(
    gapX >= minEdgeGapX,
    `Expected clean horizontal edge clearance >= ${minEdgeGapX}px, got ${gapX.toFixed(1)}px`
  );
});

test('Pass3-6: Furniture-clearance halo keeps frames vertically clear of lampshades and horizontally clear of floor lamps', () => {
  const w = 1200, h = 800;
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, () => ({
    ceilY: 100,
    floorY: 680
  }));

  // Case A: Lampshade top at y=502 across x=250..950 (would kiss bottom of frame at idealY=432 where y_bot ~ 500)
  const occLampshade = new Uint8ClampedArray(w * h * 4);
  for (let y = 502; y < 680; y++) {
    for (let x = 250; x <= 950; x++) {
      occLampshade[(y * w + x) * 4 + 3] = 255;
    }
  }
  const posAboveLamp = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 680,
    cameraHorizon: 480,
    occlusionMaskData: occLampshade,
    wallMask,
    ceilingMask,
    product: portrait,
    presetId: null
  });
  const frameAbove = getFrameBounds(posAboveLamp.x, posAboveLamp.y, portrait, {
    canvasWidth: w,
    canvasHeight: h,
    floorMask,
    floorHorizon: 680,
    cameraHorizon: 480,
    wallMask,
    ceilingMask
  });
  const furnPadY = Math.max(18, Math.round(h * 0.028));
  assert(
    frameAbove.bounds.maxY <= 502 - furnPadY + 6,
    `Frame bottom (${frameAbove.bounds.maxY.toFixed(1)}) should clear lampshade top (502) by ~furnPadY=${furnPadY}px`
  );

  // Case B: Slender brass floor lamp (12px wide at x=532..544, y=180..680) near the left-of-center pair spot
  const occFloorLamp = new Uint8ClampedArray(w * h * 4);
  for (let y = 180; y < 680; y++) {
    for (let x = 532; x <= 544; x++) {
      occFloorLamp[(y * w + x) * 4 + 3] = 255;
    }
  }
  const posBesideLamp = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 680,
    cameraHorizon: 400,
    occlusionMaskData: occFloorLamp,
    wallMask,
    ceilingMask,
    product: portrait,
    presetId: null
  });
  const frameBeside = getFrameBounds(posBesideLamp.x, posBesideLamp.y, portrait, {
    canvasWidth: w,
    canvasHeight: h,
    floorMask,
    floorHorizon: 680,
    cameraHorizon: 400,
    wallMask,
    ceilingMask
  });
  const furnPadX = Math.max(12, Math.round(w * 0.012));
  const lampGapX = Math.max(532 - frameBeside.bounds.maxX, frameBeside.bounds.minX - 544);
  assert(
    lampGapX >= furnPadX - 4,
    `Frame [${frameBeside.bounds.minX.toFixed(1)}..${frameBeside.bounds.maxX.toFixed(1)}] should clear brass floor lamp [532..544] by ~furnPadX=${furnPadX}px (gap=${lampGapX.toFixed(1)})`
  );
});

test('Pass3-7: Broad clean frontal wall produces cohesive centered gallery pair with generous corner clearance', () => {
  const w = 1200, h = 800;
  // Left angled wall (0..180), broad frontal wall (180..1020, ~820px wide), right angled wall (1020..1200)
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, (x) => {
    if (x < 180) {
      const t = x / 180;
      return { ceilY: 80 + t * 80, floorY: 720 - t * 140 };
    }
    if (x <= 1020) {
      return { ceilY: 160, floorY: 580 };
    }
    const t = (x - 1020) / 180;
    return { ceilY: 160 - t * 80, floorY: 580 + t * 140 };
  });

  const pos1 = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 580,
    cameraHorizon: 380,
    wallMask,
    ceilingMask,
    product: portrait,
    presetId: null
  });
  const frame1 = getFrameBounds(pos1.x, pos1.y, portrait, {
    canvasWidth: w,
    canvasHeight: h,
    floorMask,
    floorHorizon: 580,
    cameraHorizon: 380,
    wallMask,
    ceilingMask
  });

  const pos2 = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 580,
    cameraHorizon: 380,
    wallMask,
    ceilingMask,
    existingPictures: [{ x: pos1.x, y: pos1.y, product: portrait, rect: frame1.rect }],
    product: portrait,
    presetId: null
  });
  const frame2 = getFrameBounds(pos2.x, pos2.y, portrait, {
    canvasWidth: w,
    canvasHeight: h,
    floorMask,
    floorHorizon: 580,
    cameraHorizon: 380,
    wallMask,
    ceilingMask
  });

  assert.equal(frame1.rect.wallGeom.yaw, 0, 'Pic 1 must be on frontal wall');
  assert.equal(frame2.rect.wallGeom.yaw, 0, 'Pic 2 must be on frontal wall');

  const pairDist = Math.abs(pos2.x - pos1.x);
  const pairMid = (pos1.x + pos2.x) * 0.5;
  assert(
    pairDist >= 180 && pairDist <= 320,
    `Gallery pair spacing (${pairDist.toFixed(1)}px) should be cohesive [180..320px], not wide 440-549px chasm`
  );
  assert(
    Math.abs(pairMid - 600) <= 60,
    `Gallery pair midpoint (${pairMid.toFixed(1)}) should be centered near wall midpoint (600)`
  );

  const seamPad = Math.max(36, w * 0.032);
  const minLeftGap = Math.min(frame1.bounds.minX, frame2.bounds.minX) - frame1.rect.wallGeom.planeMinX;
  const minRightGap = frame1.rect.wallGeom.planeMaxX - Math.max(frame1.bounds.maxX, frame2.bounds.maxX);
  assert(minLeftGap >= seamPad, `Left corner gap ${minLeftGap.toFixed(1)} must be >= ${seamPad.toFixed(1)}`);
  assert(minRightGap >= seamPad, `Right corner gap ${minRightGap.toFixed(1)} must be >= ${seamPad.toFixed(1)}`);
});

test('Pass3-EdgeStopFit: dragging near open wall-plane edge with wallMask/ceilingMask stops cleanly at fit=1 without sudden 0.25 shrink', () => {
  const w = 1200;
  const h = 800;
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, (x) => {
    if (x < 250) {
      const t = x / 250;
      return { ceilY: 80 + t * 80, floorY: 720 - t * 140 };
    }
    if (x <= 950) return { ceilY: 160, floorY: 580 };
    const t = (x - 950) / 250;
    return { ceilY: 160 - t * 80, floorY: 580 + t * 140 };
  });
  const wide = { id: 'picture-wide', mode: 'picture', widthCm: 90, heightCm: 60 };
  const sharedOpts = {
    product: wide,
    scale: 150,
    rotation: 0,
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 580,
    cameraHorizon: 380,
    wallMask,
    ceilingMask
  };

  // Dragging wide picture near the left & right edges of the frontal back wall (x=275, x=925)
  for (const dragX of [275, 925]) {
    const fitted = fitPictureToWall({ x: dragX, y: 340, ...sharedOpts });
    assert.equal(fitted.fit, 1, `Dragging wide pic to x=${dragX} near open wall edge must keep fit=1 (got fit=${fitted.fit})`);
    const frame = getFrameBounds(fitted.x, fitted.y, wide, { ...sharedOpts, scaleValue: 150 * fitted.fit });
    assert.equal(frame.rect.wallGeom.yaw, 0, `Dragged pic at x=${dragX} must remain on frontal back wall`);
    assert(
      frame.bounds.minX >= frame.rect.wallGeom.planeMinX - 0.5 &&
      frame.bounds.maxX <= frame.rect.wallGeom.planeMaxX + 0.5,
      `Frame [${frame.bounds.minX.toFixed(1)}, ${frame.bounds.maxX.toFixed(1)}] must stay inside plane [${frame.rect.wallGeom.planeMinX.toFixed(1)}, ${frame.rect.wallGeom.planeMaxX.toFixed(1)}]`
    );
  }
});

test('Pass3-MaskDrivenPreset: mask-driven presets clear lamp halos in auto-placement while allowing manual drag behind lamps', () => {
  const w = 1200;
  const h = 800;
  const { floorMask, wallMask, ceilingMask } = buildCustomRoomMasks(w, h, (x) => {
    if (x < 220) {
      const t = x / 220;
      return { ceilY: 70 + t * 70, floorY: 700 - t * 120 };
    }
    if (x <= 980) return { ceilY: 140, floorY: 580 };
    const t = (x - 980) / 220;
    return { ceilY: 140 - t * 70, floorY: 580 + t * 120 };
  });

  // Tall floor lamp in the middle of the back wall (x=560..630, y=310..580)
  const occData = new Uint8ClampedArray(w * h * 4);
  for (let y = 310; y < 580; y++) {
    for (let x = 560; x < 630; x++) {
      occData[(y * w + x) * 4 + 3] = 255;
    }
  }

  // Auto-placement on mask-driven preset ('lounge') must avoid the lamp halo
  const autoPos = findClearWallPosition({
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 580,
    cameraHorizon: 380,
    wallMask,
    ceilingMask,
    occlusionMaskData: occData,
    product: { id: 'asanat-tevhid-wide', mode: 'picture', widthCm: 80, heightCm: 60 },
    presetId: 'lounge'
  });
  const autoFrame = getFrameBounds(autoPos.x, autoPos.y, { id: 'asanat-tevhid-wide', mode: 'picture', widthCm: 80, heightCm: 60 }, {
    canvasWidth: w,
    canvasHeight: h,
    floorMask,
    floorHorizon: 580,
    cameraHorizon: 380,
    wallMask,
    ceilingMask
  });
  const overlapsLampHalo =
    autoFrame.bounds.maxX > 552 && autoFrame.bounds.minX < 638 &&
    autoFrame.bounds.maxY > 300;
  assert.equal(overlapsLampHalo, false, `Auto-placed frame (${autoFrame.bounds.minX.toFixed(0)}..${autoFrame.bounds.maxX.toFixed(0)}, bottom ${autoFrame.bounds.maxY.toFixed(0)}) should clear lamp halo`);

  // Manual dragging behind the lamp (x=595, y=360) must NOT be blocked by constrainPosition
  const manualPos = constrainPosition({
    mode: 'picture',
    x: 595,
    y: 360,
    rect: { width: 120, height: 90, x: 595, y: 360 },
    canvasWidth: w,
    canvasHeight: h,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 580,
    cameraHorizon: 380,
    wallMask,
    ceilingMask,
    presetId: 'lounge',
    product: { id: 'asanat-tevhid-wide', mode: 'picture', widthCm: 80, heightCm: 60 }
  });
  assert(Math.abs(manualPos.x - 595) <= 2 && Math.abs(manualPos.y - 360) <= 2, 'Manual drag behind lamp must stay allowed');
});
