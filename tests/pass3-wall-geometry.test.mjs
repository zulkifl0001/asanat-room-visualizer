import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  wallGeometryAt,
  getWallPlanes,
  computeProductDimensions,
  calculateProductQuad,
  calculatePictureFrameGeometry
} from '../asanat-room-visualizer-web/wall-geometry.mjs';
import { estimateCamera } from '../asanat-room-visualizer-web/scene-camera.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'asanat-room-visualizer-web/data/catalog.json'), 'utf8')
);
const portrait = catalog.products.find(p => p.id === 'picture-portrait');
const pictureWide = catalog.products.find(p => p.id === 'picture-wide');

function vanishingFromQuad(q) {
  const mTop = (q[1].y - q[0].y) / (q[1].x - q[0].x);
  const mBot = (q[2].y - q[3].y) / (q[2].x - q[3].x);
  const vx = (q[3].y - q[0].y + mTop * q[0].x - mBot * q[3].x) / (mTop - mBot);
  const vy = q[0].y + mTop * (vx - q[0].x);
  return { vx, vy };
}

function buildCornerMaskPair({ width, height, camH, cornerX, cornerY, fTrue, leftYawDeg, rightYawDeg, withArch = false }) {
  const cx = width * 0.5;
  const xvL = cx + fTrue / Math.tan(leftYawDeg * Math.PI / 180);
  const xvR = cx - fTrue / Math.tan(rightYawDeg * Math.PI / 180);
  const mFloorL = (cornerY - camH) / (cornerX - xvL);
  const mFloorR = (cornerY - camH) / (cornerX - xvR);

  const floorMask = new Uint8ClampedArray(width * height);
  const wallMask = withArch ? new Uint8ClampedArray(width * height) : null;
  const ceilingMask = withArch ? new Uint8ClampedArray(width * height) : null;

  const ceilHeight = Math.min((cornerY - camH) * 0.65, camH * 0.45);
  const ceilCornerY = Math.max(10, Math.round(camH - ceilHeight));
  const mCeilL = (ceilCornerY - camH) / (cornerX - xvL);
  const mCeilR = (ceilCornerY - camH) / (cornerX - xvR);

  for (let x = 0; x < width; x++) {
    const floorY = Math.max(0, Math.min(height - 1, Math.round(
      x <= cornerX ? camH + mFloorL * (x - xvL) : camH + mFloorR * (x - xvR)
    )));
    for (let y = floorY; y < height; y++) floorMask[y * width + x] = 255;

    if (withArch) {
      const ceilY = Math.max(0, Math.min(floorY - 10, Math.round(
        x <= cornerX ? camH + mCeilL * (x - xvL) : camH + mCeilR * (x - xvR)
      )));
      for (let y = 0; y < ceilY; y++) ceilingMask[y * width + x] = 255;
      for (let y = ceilY; y < floorY; y++) wallMask[y * width + x] = 255;
    }
  }

  return { floorMask, wallMask, ceilingMask, xvL, xvR };
}

test('Pass3-Focal1: 2-point wide-angle interior corner estimates focal length, avoids over-skew, clamps bounds, and keeps presets at 1.05', () => {
  const width = 1200;
  const height = 800;
  const camH = 260;
  const fTrue = width * 0.72; // 864px wide-angle interior lens (Room 09-like)
  const leftYawTrue = 38;
  const rightYawTrue = 52;

  const { floorMask, wallMask, ceilingMask, xvL, xvR } = buildCornerMaskPair({
    width,
    height,
    camH,
    cornerX: 640,
    cornerY: 460,
    fTrue,
    leftYawDeg: leftYawTrue,
    rightYawDeg: rightYawTrue,
    withArch: true
  });

  const planes = getWallPlanes({
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 460,
    cameraHorizon: camH,
    wallMask,
    ceilingMask
  });
  assert(planes.length >= 2, `Expected >= 2 planes for wide-angle corner, got ${planes.length}`);

  const leftGeom = wallGeometryAt(220, width, height, false, floorMask, 460, null, camH, null, wallMask, ceilingMask);
  const rightGeom = wallGeometryAt(980, width, height, false, floorMask, 460, null, camH, null, wallMask, ceilingMask);

  assert(
    Math.abs(leftGeom.focalLength - fTrue) < 40,
    `Estimated focalLength=${leftGeom.focalLength.toFixed(1)} must recover wide-angle fTrue=${fTrue}`
  );
  assert.equal(leftGeom.focalLength, rightGeom.focalLength, 'Both corner planes must share the estimated scene focalLength');
  assert(
    Math.abs(leftGeom.yaw - leftYawTrue) < 2.5,
    `Left wall yaw=${leftGeom.yaw.toFixed(2)}° must match true ${leftYawTrue}° (not over-skewed narrow-lens yaw)`
  );
  assert(
    Math.abs(rightGeom.yaw + rightYawTrue) < 2.5,
    `Right wall yaw=${rightGeom.yaw.toFixed(2)}° must match true -${rightYawTrue}°`
  );

  // Projecting pictures through calculateProductQuad & calculatePictureFrameGeometry must converge to exact (xvL, camH) and (xvR, camH)
  for (const [px, expectedVx] of [[220, xvL], [980, xvR]]) {
    const rect = computeProductDimensions({
      mode: 'picture',
      product: portrait,
      scaleValue: 100,
      x: px,
      y: 340,
      canvasWidth: width,
      canvasHeight: height,
      isSampleRoom: false,
      floorMask,
      floorHorizon: 460,
      cameraHorizon: camH,
      presetId: null,
      wallMask,
      ceilingMask
    });
    const quad = calculateProductQuad({
      mode: 'picture',
      product: portrait,
      rect,
      x: px,
      y: 340,
      canvasWidth: width,
      canvasHeight: height,
      isSampleRoom: false,
      floorMask,
      floorHorizon: 460,
      cameraHorizon: camH,
      presetId: null
    });
    const fg = calculatePictureFrameGeometry({
      product: portrait,
      rect,
      x: px,
      y: 340,
      canvasWidth: width,
      canvasHeight: height,
      isSampleRoom: false,
      floorMask,
      floorHorizon: 460,
      cameraHorizon: camH,
      presetId: null
    });
    const qVp = vanishingFromQuad(quad);
    const fVp = vanishingFromQuad(fg.frontQuad);
    assert(Math.abs(qVp.vx - expectedVx) < 12, `Quad vanishing x=${qVp.vx.toFixed(1)} must track ${expectedVx.toFixed(1)}`);
    assert(Math.abs(fVp.vx - expectedVx) < 12, `Frame vanishing x=${fVp.vx.toFixed(1)} must track ${expectedVx.toFixed(1)}`);
    assert(Math.abs(fVp.vy - camH) < 4, `Frame vanishing y=${fVp.vy.toFixed(1)} must track camH=${camH}`);
  }

  // Clamp check: ultra-wide and telephoto 2-wall corners clamp strictly to [width * 0.65, width * 1.15]
  const ultraWide = buildCornerMaskPair({
    width, height, camH: 300, cornerX: 600, cornerY: 500, fTrue: 400, leftYawDeg: 45, rightYawDeg: 45
  });
  const ultraGeom = wallGeometryAt(200, width, height, false, ultraWide.floorMask, 500, null, 300);
  assert(
    Math.abs(ultraGeom.focalLength - width * 0.65) < 1e-6,
    `Ultra-wide corner focalLength=${ultraGeom.focalLength} must clamp at width*0.65=${width * 0.65}`
  );

  const teleCorner = buildCornerMaskPair({
    width, height, camH: 300, cornerX: 600, cornerY: 500, fTrue: 2200, leftYawDeg: 45, rightYawDeg: 45
  });
  const teleGeom = wallGeometryAt(200, width, height, false, teleCorner.floorMask, 500, null, 300);
  assert(
    Math.abs(teleGeom.focalLength - width * 1.15) < 1e-6,
    `Telephoto corner focalLength=${teleGeom.focalLength} must clamp at width*1.15=${width * 1.15}`
  );

  // Single angled arch-masked wall (left angled, right flat) must NOT trigger 2-point corner estimation
  const singleFloor = new Uint8ClampedArray(width * height);
  const singleWall = new Uint8ClampedArray(width * height);
  const singleCeil = new Uint8ClampedArray(width * height);
  for (let x = 0; x < width; x++) {
    const ceilY = x < 420 ? Math.round(40 + (160 * x) / 420) : 200;
    const floorY = x < 420 ? Math.round(740 - (220 * x) / 420) : 520;
    for (let y = 0; y < ceilY; y++) singleCeil[y * width + x] = 255;
    for (let y = ceilY; y < floorY; y++) singleWall[y * width + x] = 255;
    for (let y = floorY; y < height; y++) singleFloor[y * width + x] = 255;
  }
  const singleArchGeom = wallGeometryAt(200, width, height, false, singleFloor, 520, null, 360, null, singleWall, singleCeil);
  assert(
    Math.abs(singleArchGeom.focalLength - Math.max(width, height) * 1.05) < 1e-6,
    `Single angled arch-masked wall must fall back to 1.05*max(W,H)=${Math.max(width, height) * 1.05}, got ${singleArchGeom.focalLength}`
  );

  // 3-wall room with flat back wall between parallel side walls must NOT mis-trigger 2-point clamping to 0.65*width
  const threeFloor = new Uint8ClampedArray(width * height);
  const threeWall = new Uint8ClampedArray(width * height);
  const threeCeil = new Uint8ClampedArray(width * height);
  for (let x = 0; x < width; x++) {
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
    for (let y = 0; y < ceilY; y++) threeCeil[y * width + x] = 255;
    for (let y = ceilY; y < floorY; y++) threeWall[y * width + x] = 255;
    for (let y = floorY; y < height; y++) threeFloor[y * width + x] = 255;
  }
  const threeLeftGeom = wallGeometryAt(180, width, height, false, threeFloor, 540, null, 360, null, threeWall, threeCeil);
  assert(
    Math.abs(threeLeftGeom.focalLength - Math.max(width, height) * 1.05) < 1e-6,
    `3-wall room with flat back wall must use 1.05*max(W,H)=${Math.max(width, height) * 1.05} instead of 0.65*W clamping, got ${threeLeftGeom.focalLength}`
  );

  // Preset rooms keep exact 1.05 * max(W, H) focal length
  const livingRect = computeProductDimensions({
    mode: 'picture',
    product: portrait,
    scaleValue: 100,
    x: 80,
    y: 280,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: true,
    presetId: 'living'
  });
  const livingQuad = calculateProductQuad({
    mode: 'picture',
    product: portrait,
    rect: livingRect,
    x: 80,
    y: 280,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: true,
    presetId: 'living'
  });
  const livingVp = vanishingFromQuad(livingQuad);
  const expectedLivingVx = width / 2 + (Math.max(width, height) * 1.05) / Math.tan(58 * Math.PI / 180);
  assert(Math.abs(livingVp.vx - expectedLivingVx) < 1.0, 'Preset living room must retain 1.05 focal length');
});

test('Pass3-Horizon1: Custom plane horizonRatio decreases monotonically as floor rises and aligns stacked picture horizons', () => {
  const width = 1200;
  const height = 800;
  const floorStartRows = [540, 440, 320, 200]; // Progressively higher camera pitch
  const ratios = [];

  for (const floorStart of floorStartRows) {
    const floorMask = new Uint8ClampedArray(width * height);
    for (let x = 0; x < width; x++) {
      const slopeY = x < 480 ? Math.round(floorStart + 140 * (1 - x / 480)) : floorStart;
      for (let y = slopeY; y < height; y++) floorMask[y * width + x] = 255;
    }
    const planes = getWallPlanes({
      canvasWidth: width,
      canvasHeight: height,
      isSampleRoom: false,
      floorMask,
      floorHorizon: floorStart
    });
    assert(planes.length >= 1);
    for (const p of planes) {
      assert(Number.isFinite(p.horizonRatio), 'Every custom plane must expose finite horizonRatio');
      assert(Number.isFinite(p.focalLength), 'Every custom plane must expose finite focalLength');
    }
    ratios.push(planes[0].horizonRatio);
  }

  for (let i = 1; i < ratios.length; i++) {
    assert(
      ratios[i] <= ratios[i - 1],
      `horizonRatio must decrease monotonically as floor rises: [${ratios.map(r => r.toFixed(4)).join(', ')}]`
    );
  }
  assert(ratios[ratios.length - 1] < ratios[0] - 0.25, 'High-angle floor must lower horizonRatio substantially');

  // Verify stacked frames on an angled custom wall share exact horizonRatio vanishing Y
  const { floorMask, wallMask, ceilingMask } = buildCornerMaskPair({
    width, height, camH: 280, cornerX: 620, cornerY: 500, fTrue: 900, leftYawDeg: 40, rightYawDeg: 50, withArch: true
  });
  const wallG = wallGeometryAt(220, width, height, false, floorMask, 500, null, null, null, wallMask, ceilingMask);
  assert(Number.isFinite(wallG.horizonRatio));
  const vyList = [];
  for (const py of [240, 380]) {
    const rect = computeProductDimensions({
      mode: 'picture',
      product: portrait,
      scaleValue: 100,
      x: 220,
      y: py,
      canvasWidth: width,
      canvasHeight: height,
      isSampleRoom: false,
      floorMask,
      floorHorizon: 500,
      wallMask,
      ceilingMask
    });
    const fg = calculatePictureFrameGeometry({
      product: portrait,
      rect,
      x: 220,
      y: py,
      canvasWidth: width,
      canvasHeight: height,
      isSampleRoom: false,
      floorMask,
      floorHorizon: 500
    });
    vyList.push(vanishingFromQuad(fg.frontQuad).vy);
  }
  assert(
    Math.abs(vyList[0] - vyList[1]) < 1.0,
    `Stacked frames on same custom wall must converge to identical horizon vy (${vyList[0].toFixed(2)} vs ${vyList[1].toFixed(2)})`
  );
  assert(
    Math.abs(vyList[0] - height * wallG.horizonRatio) < 1.0,
    `Converged horizon vy=${vyList[0].toFixed(2)} must equal height * horizonRatio=${(height * wallG.horizonRatio).toFixed(2)}`
  );

  // Arch-derived ceiling/floor intersection yInt must take precedence over a stale heuristic cameraHorizon
  const yIntTrue = 240;
  const heuristicCamH = 400;
  const archCorner = buildCornerMaskPair({
    width, height, camH: yIntTrue, cornerX: 620, cornerY: 480, fTrue: 900, leftYawDeg: 40, rightYawDeg: 50, withArch: true
  });
  const betweenY = 320; // Top edge (~257) sits strictly between yIntTrue (240) and heuristicCamH (400)
  const archRect = computeProductDimensions({
    mode: 'picture',
    product: portrait,
    scaleValue: 100,
    x: 220,
    y: betweenY,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask: archCorner.floorMask,
    floorHorizon: 480,
    cameraHorizon: heuristicCamH,
    wallMask: archCorner.wallMask,
    ceilingMask: archCorner.ceilingMask
  });
  assert.equal(archRect.wallGeom.horizonFromArch, true, 'Ceiling-floor intersection must mark horizonFromArch=true');
  const archFg = calculatePictureFrameGeometry({
    product: portrait,
    rect: archRect,
    x: 220,
    y: betweenY,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask: archCorner.floorMask,
    floorHorizon: 480,
    cameraHorizon: heuristicCamH
  });
  const archVp = vanishingFromQuad(archFg.frontQuad);
  assert(
    Math.abs(archVp.vy - yIntTrue) < 4.0,
    `Arch-masked frame must converge to yInt=${yIntTrue}, not heuristic cameraHorizon=${heuristicCamH} (got vy=${archVp.vy.toFixed(2)})`
  );
  // Top edge slopes UP toward yIntTrue (240 < betweenY - hh), so top-right y < top-left y for left receding wall
  assert(
    archFg.frontQuad[1].y < archFg.frontQuad[0].y,
    `Top edge must slope upward toward yInt=${yIntTrue} without flipping toward ${heuristicCamH}`
  );

  // High-angle room (yInt=160 above picture top edge, vs 0.40*height=320 heuristic): top edge slopes cleanly toward true horizon
  const highYInt = 160;
  const highCorner = buildCornerMaskPair({
    width, height, camH: highYInt, cornerX: 620, cornerY: 460, fTrue: 900, leftYawDeg: 40, rightYawDeg: 50, withArch: true
  });
  const highRect = computeProductDimensions({
    mode: 'picture',
    product: portrait,
    scaleValue: 100,
    x: 220,
    y: 280,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask: highCorner.floorMask,
    floorHorizon: 460,
    cameraHorizon: 320,
    wallMask: highCorner.wallMask,
    ceilingMask: highCorner.ceilingMask
  });
  const highFg = calculatePictureFrameGeometry({
    product: portrait,
    rect: highRect,
    x: 220,
    y: 280,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask: highCorner.floorMask,
    floorHorizon: 460,
    cameraHorizon: 320
  });
  const highVp = vanishingFromQuad(highFg.frontQuad);
  assert(
    Math.abs(highVp.vy - highYInt) < 4.0,
    `High-angle room frame must converge to high yInt=${highYInt}, got vy=${highVp.vy.toFixed(2)}`
  );
  assert(
    highFg.frontQuad[1].y < highFg.frontQuad[0].y,
    'High-angle frame top edge must slope cleanly upward toward true high-angle horizon'
  );
});

test('Pass3-ConsensusHorizon1: Occluded 2-wall corner computes single consensus archCamH weighted by unoccluded baseboard validity', () => {
  const width = 1200;
  const height = 800;
  const trueCamH = 380; // 0.475 * height
  const { floorMask, wallMask, ceilingMask } = buildCornerMaskPair({
    width,
    height,
    camH: trueCamH,
    cornerX: 460,
    cornerY: 540,
    fTrue: 900,
    leftYawDeg: 55,
    rightYawDeg: 35,
    withArch: true
  });

  // Simulate heavy furniture occlusion on right wall (custom-plane-1) with a lower distorted floor boundary
  const objectMask = new Uint8ClampedArray(width * height);
  for (let x = 520; x < 1100; x++) {
    for (let y = 440; y < 620; y++) {
      objectMask[y * width + x] = 255;
      floorMask[y * width + x] = 0;
    }
    for (let y = 620; y < height; y++) {
      floorMask[y * width + x] = 255;
    }
  }

  const planes = getWallPlanes({
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 300,
    objectMask,
    wallMask,
    ceilingMask
  });
  assert(planes.length >= 2, `Expected >= 2 planes, got ${planes.length}`);
  const hDiff = Math.abs(planes[0].horizonRatio - planes[1].horizonRatio);
  assert(
    hDiff <= 0.02,
    `Occluded and unoccluded planes must unify to consensus archCamH within ±0.02 (${planes[0].horizonRatio.toFixed(4)} vs ${planes[1].horizonRatio.toFixed(4)})`
  );
  assert(
    Math.abs(planes[1].horizonRatio - trueCamH / height) < 0.04,
    `Consensus horizonRatio=${planes[1].horizonRatio.toFixed(4)} must follow unoccluded plane (~${(trueCamH / height).toFixed(4)})`
  );

  // picture-wide placed on occluded custom-plane-1 below consensus horizon must slope its top edge upward cleanly
  const wideRect = computeProductDimensions({
    mode: 'picture',
    product: pictureWide,
    scaleValue: 100,
    x: 820,
    y: 440,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 300,
    objectMask,
    wallMask,
    ceilingMask
  });
  const wideFg = calculatePictureFrameGeometry({
    product: pictureWide,
    rect: wideRect,
    x: 820,
    y: 440,
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 540,
    cameraHorizon: 300
  });
  assert(
    wideFg.frontQuad[0].y < wideFg.frontQuad[1].y,
    'Right-wall picture-wide top edge must slope cleanly toward consensus horizon without flipping'
  );
});

function buildSyntheticFloorScene({ width, height, vanishingOffsetX, withArch = true, symmetricCorner = false }) {
  const data = new Uint8ClampedArray(width * height * 4).fill(115);
  const floorMask = new Uint8Array(width * height);
  const wallMask = withArch ? new Uint8Array(width * height) : null;
  const ceilingMask = withArch ? new Uint8Array(width * height) : null;
  const startY = Math.round(height * 0.55);

  if (withArch && symmetricCorner) {
    // Symmetric 45°/45° corner (no dominant frontal 0° wall and no asymmetric back wall)
    const cx = width * 0.5;
    const cornerY = startY;
    for (let x = 0; x < width; x++) {
      const floorY = Math.round(cornerY + Math.abs(x - cx) * 0.35);
      const ceilY = Math.round(Math.max(10, height * 0.22 - Math.abs(x - cx) * 0.28));
      for (let y = 0; y < ceilY; y++) ceilingMask[y * width + x] = 255;
      for (let y = ceilY; y < floorY; y++) wallMask[y * width + x] = 255;
      for (let y = floorY; y < height; y++) floorMask[y * width + x] = 255;
    }
  } else {
    floorMask.fill(255, startY * width);
    if (withArch) {
      wallMask.fill(255, 0, startY * width);
      ceilingMask.fill(255, 0, Math.round(height * 0.18) * width);
    }
  }

  const roomPixels = { width, height, data };
  const { horizon } = estimateCamera({ roomPixels, floorMask, wallMask, ceilingMask });
  const vx = width / 2 + vanishingOffsetX;
  for (let y = startY + 12; y < height; y++) {
    for (const floorX of [width * 0.20, width * 0.45, width * 0.70]) {
      const x = Math.round(vx + (floorX - vx) * (y - horizon) / (height - horizon));
      for (let offset = -2; offset <= 2; offset++) {
        if (x + offset < 0 || x + offset >= width) continue;
        const index = (y * width + x + offset) * 4;
        data.fill(235, index, index + 3);
      }
    }
  }
  return { roomPixels, floorMask, wallMask, ceilingMask };
}

test('Pass3-Deadzone1: estimateCamera snaps weak frontal floor skew (<9°) to 0 when hasArchMasks is true while preserving >=9° diagonal floors', () => {
  const width = 400;
  const height = 300;

  // Weak noisy frontal skew (~ -5° to -7.5°): snaps to 0 with arch masks, stays non-zero without arch masks
  const withoutArchScene = buildSyntheticFloorScene({ width, height, vanishingOffsetX: -45, withArch: false });
  const withoutArch = estimateCamera({
    roomPixels: withoutArchScene.roomPixels,
    floorMask: withoutArchScene.floorMask
  });
  assert(
    Math.abs(withoutArch.direction) > 2 && Math.abs(withoutArch.direction) < 9,
    `Baseline direction without arch masks expected in (2°, 9°), got ${withoutArch.direction.toFixed(2)}°`
  );

  const withArchScene = buildSyntheticFloorScene({ width, height, vanishingOffsetX: -45, withArch: true });
  const withArch = estimateCamera(withArchScene);
  assert.equal(withArch.direction, 0, `Weak frontal floor skew (<9°) with arch masks must snap to 0, got ${withArch.direction}`);

  // Genuine diagonal floor (>= 9°) on a non-frontal room: preserved even with arch masks
  const diagonal = buildSyntheticFloorScene({ width, height, vanishingOffsetX: 110, withArch: true, symmetricCorner: true });
  const diagResult = estimateCamera(diagonal);
  assert(
    diagResult.direction >= 9,
    `Genuine diagonal floor (>=9°) with arch masks must be preserved, got ${diagResult.direction.toFixed(2)}°`
  );
});

test('Pass3-Fusion1: estimateCamera rejects cast sunbeams, snaps frontal 0° rooms to 0°, and fuses oblique back-wall orientation (Rooms 01, 04, 09, 10)', () => {
  const width = 400;
  const height = 300;

  // 1. Room 01 scenario: frontal 0° wall + strong cast sunlit window patch diagonal across floor -> snaps to 0°
  const sunData = new Uint8ClampedArray(width * height * 4);
  const sunFloor = new Uint8Array(width * height).fill(255, 165 * width);
  const sunWall = new Uint8Array(width * height).fill(255, 0, 165 * width);
  const sunCeil = new Uint8Array(width * height).fill(255, 0, 60 * width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Diagonal bright sunbeam band (lum=240) across dark floor (lum=85)
      const beamCenter = 120 + (y - 165) * 1.1;
      const inBeam = y >= 165 && Math.abs(x - beamCenter) < 45;
      const v = inBeam ? 240 : 85;
      const idx = (y * width + x) * 4;
      sunData[idx] = v; sunData[idx + 1] = v; sunData[idx + 2] = v; sunData[idx + 3] = 255;
    }
  }
  const sunCam = estimateCamera({
    roomPixels: { width, height, data: sunData },
    floorMask: sunFloor,
    wallMask: sunWall,
    ceilingMask: sunCeil
  });
  assert.equal(sunCam.direction, 0, `Room 01 frontal room with sunbeam must return direction=0, got ${sunCam.direction}`);

  // 2. Room 09 scenario: dominant back wall on left (+20.5°, span 72%) + disagreeing positive floor edges -> fuses to negative (~ -20.5°)
  const r9 = buildCornerMaskPair({
    width, height, camH: 110, cornerX: 290, cornerY: 185, fTrue: 320, leftYawDeg: 20.5, rightYawDeg: 69.5, withArch: true
  });
  const r9Data = new Uint8ClampedArray(width * height * 4).fill(115);
  // Draw disagreeing rightward-converging floor lines (positive Hough)
  for (let y = 195; y < height; y++) {
    for (const fx of [90, 180, 270]) {
      const x = Math.round(310 + (fx - 310) * (y - 110) / (height - 110));
      for (let o = -2; o <= 2; o++) {
        if (x + o >= 0 && x + o < width) r9Data.fill(235, (y * width + x + o) * 4, (y * width + x + o) * 4 + 3);
      }
    }
  }
  const r9Cam = estimateCamera({
    roomPixels: { width, height, data: r9Data },
    floorMask: r9.floorMask,
    wallMask: r9.wallMask,
    ceilingMask: r9.ceilingMask
  });
  assert(
    r9Cam.direction <= -15 && r9Cam.direction >= -25,
    `Room 09 oblique back wall (+20.5°) must override disagreeing Hough to ~ -20°, got ${r9Cam.direction.toFixed(2)}°`
  );

  // 3. Room 04 / Room 10 scenario: dominant back wall on right (-34.8°, span 72%) with no Hough lines -> clamps to +28°
  const r10 = buildCornerMaskPair({
    width, height, camH: 110, cornerX: 110, cornerY: 185, fTrue: 320, leftYawDeg: 55.2, rightYawDeg: 34.8, withArch: true
  });
  const r10Data = new Uint8ClampedArray(width * height * 4).fill(115);
  const r10Cam = estimateCamera({
    roomPixels: { width, height, data: r10Data },
    floorMask: r10.floorMask,
    wallMask: r10.wallMask,
    ceilingMask: r10.ceilingMask
  });
  assert(
    r10Cam.direction >= 24 && r10Cam.direction <= 28,
    `Room 10 oblique back wall (-34.8°) without Hough must yield +24..+28°, got ${r10Cam.direction.toFixed(2)}°`
  );
});

test('Pass3-Sliver1: Room 02-like outer-edge 0° ceiling-exit sliver (<16% width) merges into adjacent steep wall (>=60°)', () => {
  const width = 1560;
  const height = 1040;
  const floorMask = new Uint8ClampedArray(width * height);
  const wallMask = new Uint8ClampedArray(width * height);
  const ceilingMask = new Uint8ClampedArray(width * height);

  // Corridor: left steep (0..692), back door (692..872), right steep (872..1350),
  // and far-right foreground ceiling exit (1350..1560, 13.5% < 16%) where ceiling is completely clipped off top
  for (let x = 0; x < width; x++) {
    let ceilY, floorY;
    if (x < 692) {
      const t = x / 692;
      ceilY = Math.round(12 + t * 348);
      floorY = Math.round(height - 1 - t * (height - 1 - 650));
    } else if (x <= 872) {
      ceilY = 360;
      floorY = 650;
    } else if (x <= 1350) {
      const t = (x - 872) / (1350 - 872);
      ceilY = Math.round(360 - t * 348);
      floorY = Math.round(650 + t * (height - 1 - 650));
    } else {
      // Foreground ceiling exited top of frame: wall extends to y=0, floor exited bottom
      ceilY = 0;
      floorY = height - 1;
    }
    for (let y = 0; y < ceilY; y++) ceilingMask[y * width + x] = 255;
    for (let y = ceilY; y < floorY; y++) wallMask[y * width + x] = 255;
    for (let y = floorY; y < height; y++) floorMask[y * width + x] = 255;
  }

  const planes = getWallPlanes({
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask,
    floorHorizon: 650,
    cameraHorizon: 486,
    wallMask,
    ceilingMask
  });
  const lastPlane = planes[planes.length - 1];
  assert.equal(planes.length, 3, `Outer sliver must merge into right steep wall leaving 3 planes, got ${planes.length}`);
  assert(lastPlane.yaw <= -60, `Merged right wall must retain steep negative yaw <= -60°, got ${lastPlane.yaw.toFixed(2)}°`);
  assert.equal(lastPlane.snapMaxX, width, `Merged right wall must extend to right edge x=${width}`);
});

test('Pass3-Room09Wall1: Room 09 right wall without ceiling falls back to baseboard + 2-point fEst (~-50°, not -84°)', () => {
  const width = 1560;
  const height = 1040;
  const camH = 260;
  const cornerX = 1000;
  const cornerY = 500;
  const fTrue = 1200;
  const leftYawTrue = 35;
  const rightYawTrue = 55;
  const cx = width * 0.5;
  const xvL = cx + fTrue / Math.tan(leftYawTrue * Math.PI / 180);
  const xvR = cx - fTrue / Math.tan(rightYawTrue * Math.PI / 180);
  const mFloorL = (cornerY - camH) / (cornerX - xvL);
  const mFloorR = (cornerY - camH) / (cornerX - xvR);
  const ceilCornerY = 120;
  const mCeilL = (ceilCornerY - camH) / (cornerX - xvL);

  // 1. Arch-masked Room 09: left wall (0..1000) has ceiling, right wall (1000..1560) has ceiling clipped out at y=0
  //    except for a tiny 40px stub near the corner that would otherwise extrapolate steeply to -84°
  const floorMask = new Uint8ClampedArray(width * height);
  const wallMask = new Uint8ClampedArray(width * height);
  const ceilingMask = new Uint8ClampedArray(width * height);
  for (let x = 0; x < width; x++) {
    const floorY = Math.max(0, Math.min(height - 1, Math.round(
      x <= cornerX ? camH + mFloorL * (x - xvL) : camH + mFloorR * (x - xvR)
    )));
    let ceilY = 0;
    if (x <= cornerX) {
      ceilY = Math.max(0, Math.round(camH + mCeilL * (x - xvL)));
    } else if (x <= cornerX + 40) {
      // Steep noisy ceiling stub right past corner (would extrapolate to ~ -84° if trusted!)
      ceilY = Math.max(0, Math.round(ceilCornerY - (x - cornerX) * 2.9));
    }
    for (let y = 0; y < ceilY; y++) ceilingMask[y * width + x] = 255;
    for (let y = ceilY; y < floorY; y++) wallMask[y * width + x] = 255;
    for (let y = floorY; y < height; y++) floorMask[y * width + x] = 255;
  }

  const archRight = wallGeometryAt(1250, width, height, false, floorMask, 500, null, camH, null, wallMask, ceilingMask);
  assert(
    archRight.yaw >= -65 && archRight.yaw <= -40,
    `Room 09 right wall without ceiling must recover realistic ~-55° from baseboard (not -84°), got ${archRight.yaw.toFixed(2)}°`
  );
  assert(
    Math.abs(archRight.focalLength - fTrue) < 120,
    `Room 09 2-point fEst=${archRight.focalLength.toFixed(1)} must track wide/interior focal ~${fTrue}`
  );

  // 2. Baseboard-only 2-point room (ceilingMask=null) also triggers 2-point focal estimation cleanly
  const baseLeft = wallGeometryAt(400, width, height, false, floorMask, 500, null, camH);
  const baseRight = wallGeometryAt(1250, width, height, false, floorMask, 500, null, camH);
  assert(
    Math.abs(baseLeft.yaw - leftYawTrue) < 2.5,
    `Baseboard-only left wall yaw=${baseLeft.yaw.toFixed(2)}° must match ${leftYawTrue}°`
  );
  assert(
    Math.abs(baseRight.yaw + rightYawTrue) < 2.5,
    `Baseboard-only right wall yaw=${baseRight.yaw.toFixed(2)}° must match -${rightYawTrue}°`
  );
  assert(
    Math.abs(baseRight.focalLength - fTrue) < 60,
    `Baseboard-only 2-point focalLength=${baseRight.focalLength.toFixed(1)} must match ${fTrue}`
  );
});

test('Pass3-Room09SignGuard1: Far-right foreground corner turn cannot flip custom-plane-1 positive or regress Room 09 floorDirection', () => {
  const width = 780;
  const height = 520;
  const camH = 130;
  const cornerX = 500;
  const cornerY = 250;
  const fTrue = width * 0.65; // 507
  const cx = width * 0.5;
  const xvL = cx + fTrue / Math.tan(20 * Math.PI / 180);
  const xvR = cx - fTrue / Math.tan(70 * Math.PI / 180);
  const mFloorL = (cornerY - camH) / (cornerX - xvL);
  const mFloorR = (cornerY - camH) / (cornerX - xvR);
  const ceilCornerY = 72;
  const mCeilL = (ceilCornerY - camH) / (cornerX - xvL);

  const floorMask = new Uint8ClampedArray(width * height);
  const wallMask = new Uint8ClampedArray(width * height);
  const ceilingMask = new Uint8ClampedArray(width * height);
  const data = new Uint8ClampedArray(width * height * 4).fill(120);

  const turnX = 705; // Far-right foreground pillar/corner turn in outer 10% of frame
  const turnFloorY = Math.round(camH + mFloorR * (turnX - xvR));
  for (let x = 0; x < width; x++) {
    let floorY;
    if (x <= cornerX) {
      floorY = Math.round(camH + mFloorL * (x - xvL));
    } else if (x <= turnX) {
      floorY = Math.round(camH + mFloorR * (x - xvR));
    } else {
      // Sharp upward foreground corner turn that reverses full-segment OLS slope if unguarded
      floorY = Math.round(turnFloorY - (x - turnX) * 2.0);
    }
    floorY = Math.max(20, Math.min(height - 1, floorY));

    let ceilY = 0;
    if (x <= cornerX) {
      ceilY = Math.max(0, Math.round(camH + mCeilL * (x - xvL)));
    } else if (x <= cornerX + 20) {
      ceilY = Math.max(0, Math.round(ceilCornerY - (x - cornerX) * 2.4));
    }
    for (let y = 0; y < ceilY; y++) ceilingMask[y * width + x] = 255;
    for (let y = ceilY; y < floorY; y++) wallMask[y * width + x] = 255;
    for (let y = floorY; y < height; y++) floorMask[y * width + x] = 255;
  }

  // Draw oak plank lines converging to ~ -14° (parallel to left/back wall +20°)
  const { horizon } = estimateCamera({ roomPixels: { width, height, data }, floorMask, wallMask, ceilingMask });
  const plankVx = cx - 210;
  for (let y = cornerY + 20; y < height; y++) {
    for (const fx of [140, 340, 540]) {
      const x = Math.round(plankVx + (fx - plankVx) * (y - horizon) / (height - horizon));
      for (let o = -2; o <= 2; o++) {
        if (x + o >= 0 && x + o < width) data.fill(210, (y * width + x + o) * 4, (y * width + x + o) * 4 + 3);
      }
    }
  }

  const planes = getWallPlanes({
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask,
    floorHorizon: cornerY,
    cameraHorizon: camH,
    wallMask,
    ceilingMask
  });
  assert(planes.length >= 2, `Expected >= 2 planes, got ${planes.length}`);
  assert(
    planes[0].yaw >= 15 && planes[0].yaw <= 25,
    `custom-plane-0.yaw must stay in [15°, 25°], got ${planes[0].yaw.toFixed(2)}°`
  );
  assert(
    planes[1].yaw < -35,
    `custom-plane-1.yaw must remain negative (< -35°), got ${planes[1].yaw.toFixed(2)}°`
  );

  const cam = estimateCamera({ roomPixels: { width, height, data }, floorMask, wallMask, ceilingMask });
  assert(
    cam.direction >= -20 && cam.direction <= -12,
    `Room 09 floorDirection must stay in [-20°, -12°], got ${cam.direction.toFixed(2)}°`
  );
});

test('Pass3-ArchHorizon1: estimateCamera adopts archHorizon above and below 0.50*H and applies 0.80 archPrior blend for wide oblique walls', () => {
  const width = 600;
  const height = 400;

  // 1. Room 08 scenario: low camera horizon (0.57 * height = 228 > 0.50 * height = 200)
  const lowCamH = 228;
  const lowScene = buildCornerMaskPair({
    width, height, camH: lowCamH, cornerX: 300, cornerY: 276, fTrue: 480, leftYawDeg: 55, rightYawDeg: 35, withArch: true
  });
  const lowData = new Uint8ClampedArray(width * height * 4).fill(115);
  const lowCam = estimateCamera({
    roomPixels: { width, height, data: lowData },
    floorMask: lowScene.floorMask,
    wallMask: lowScene.wallMask,
    ceilingMask: lowScene.ceilingMask
  });
  assert(
    lowCam.horizon > height * 0.50 && Math.abs(lowCam.horizon - lowCamH) < 6,
    `Room 08 archHorizon=${lowCam.horizon.toFixed(1)} must exceed 0.50*H (${height * 0.50}) and match ${lowCamH}`
  );

  // 2. Room 01 scenario: high ceiling/low-horizon intersection (0.28 * height = 112) vs heuristic ~0.41 * height (164)
  const highCamH = 112;
  const highScene = buildCornerMaskPair({
    width, height, camH: highCamH, cornerX: 300, cornerY: 236, fTrue: 480, leftYawDeg: 55, rightYawDeg: 35, withArch: true
  });
  const highData = new Uint8ClampedArray(width * height * 4).fill(115);
  const highCam = estimateCamera({
    roomPixels: { width, height, data: highData },
    floorMask: highScene.floorMask,
    wallMask: highScene.wallMask,
    ceilingMask: highScene.ceilingMask
  });
  assert(
    Math.abs(highCam.horizon - highCamH) < 6,
    `Room 01 archHorizon=${highCam.horizon.toFixed(1)} must match ${highCamH} instead of heuristic floorTop-0.17`
  );

  // 3. Room 04 wide oblique back wall (right wall -23.5°, span 65% >= 45%) with agreeing ~+10° Hough -> 0.80 blend locks >= +19°
  const r4 = buildCornerMaskPair({
    width, height, camH: 150, cornerX: 210, cornerY: 250, fTrue: 480, leftYawDeg: 66.5, rightYawDeg: 23.5, withArch: true
  });
  const r4Data = new Uint8ClampedArray(width * height * 4).fill(115);
  const cx = width * 0.5;
  const vx = cx + 95; // ~ +10° agreeing Hough direction
  for (let y = 260; y < height; y++) {
    for (const fx of [130, 290, 450]) {
      const x = Math.round(vx + (fx - vx) * (y - 150) / (height - 150));
      for (let o = -2; o <= 2; o++) {
        if (x + o >= 0 && x + o < width) r4Data.fill(235, (y * width + x + o) * 4, (y * width + x + o) * 4 + 3);
      }
    }
  }
  const r4Cam = estimateCamera({
    roomPixels: { width, height, data: r4Data },
    floorMask: r4.floorMask,
    wallMask: r4.wallMask,
    ceilingMask: r4.ceilingMask
  });
  assert(
    r4Cam.direction >= 19 && r4Cam.direction <= 25,
    `Wide oblique Room 04 with 0.80 archPrior blend must lock to [19°, 25°], got ${r4Cam.direction.toFixed(2)}°`
  );
});

test('Pass3-SliverCeilGuard1: Small <4.5% ceiling slivers preserve 2-plane L-corner segmentation while suppressing horizonFromArch and highAngle guard blocks bogus overrides', () => {
  const width = 1000;
  const height = 700;

  // 1. Tiny top-edge ceiling sliver (~3.2% < 4.5% at >= 640px) on a 2-plane L-corner room:
  //    must preserve clean 2-plane L-corner segmentation (left positive yaw, right negative yaw) while suppressing horizonFromArch
  const sliverFloor = new Uint8ClampedArray(width * height);
  const sliverWall = new Uint8ClampedArray(width * height);
  const sliverCeil = new Uint8ClampedArray(width * height);
  const cornerX = 640;
  const cornerY = 360;
  const fTrue = width * 0.65; // 650
  const camHTrue = 175;
  const cx = width * 0.5;
  const xvL = cx + fTrue / Math.tan(20 * Math.PI / 180);
  const xvR = cx - fTrue / Math.tan(65 * Math.PI / 180);
  const mFloorL = (cornerY - camHTrue) / (cornerX - xvL);
  const mFloorR = (cornerY - camHTrue) / (cornerX - xvR);
  for (let x = 0; x < width; x++) {
    const floorY = Math.max(20, Math.min(height - 1, Math.round(
      x <= cornerX ? camHTrue + mFloorL * (x - xvL) : camHTrue + mFloorR * (x - xvR)
    )));
    // ~3.3% top-edge ceiling sliver on left wall (y=24..46) with corner exit stub (640..670 -> 0)
    let ceilY = 0;
    if (x <= cornerX) ceilY = Math.round(24 + (x / cornerX) * 22);
    else if (x <= cornerX + 30) ceilY = Math.max(0, Math.round(46 - ((x - cornerX) / 30) * 46));
    for (let y = 0; y < ceilY; y++) sliverCeil[y * width + x] = 255;
    for (let y = ceilY; y < floorY; y++) sliverWall[y * width + x] = 255;
    for (let y = floorY; y < height; y++) sliverFloor[y * width + x] = 255;
  }
  const sliverPlanes = getWallPlanes({
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask: sliverFloor,
    floorHorizon: cornerY,
    wallMask: sliverWall,
    ceilingMask: sliverCeil
  });
  assert.equal(
    sliverPlanes.length,
    2,
    `2-plane L-corner with <4.5% ceiling sliver must preserve 2 planes (no fragmentation), got ${sliverPlanes.length}`
  );
  assert(
    sliverPlanes[0].yaw > 10,
    `Left L-corner plane must retain positive yaw (>10°), got ${sliverPlanes[0].yaw.toFixed(2)}°`
  );
  assert(
    sliverPlanes[1].yaw < -30,
    `Right L-corner plane must retain negative yaw (<-30°), got ${sliverPlanes[1].yaw.toFixed(2)}°`
  );
  assert(
    !sliverPlanes[0].horizonFromArch && !sliverPlanes[1].horizonFromArch,
    'Ceiling mask with <4.5% area at >=640px must suppress horizonFromArch'
  );
  assert(
    sliverPlanes[0].horizonRatio < 0.35,
    `High-angle room suppressing 3.2% ceiling sliver horizon must stay high-angle (<0.35), got ${sliverPlanes[0].horizonRatio.toFixed(4)}`
  );

  // 2. highAngle >= 0.15 guard in estimateCamera: >=4.5% ceiling sloping down toward floor (yInt ~ 0.30*H)
  //    must NOT pull estimateCamera's high-angle horizon (~0.06*H) down past horizon + 0.10*H
  const haFloor = new Uint8ClampedArray(width * height);
  const haWall = new Uint8ClampedArray(width * height);
  const haCeil = new Uint8ClampedArray(width * height);
  const haData = new Uint8ClampedArray(width * height * 4).fill(115);
  for (let x = 0; x < width; x++) {
    // High-angle floor top ~ 0.34*H (floorY 290 -> 220) -> highAngle = (0.52 - 0.34)/0.38 = 0.47 >= 0.15
    const floorY = Math.round(290 - (x / width) * 70);
    // >=4.5% ceiling sloping down-right (30 -> 190, ~15.7% area), intersecting floorY around y~211 (0.30*H)
    const ceilY = Math.round(30 + (x / width) * 160);
    for (let y = 0; y < ceilY; y++) haCeil[y * width + x] = 255;
    for (let y = ceilY; y < floorY; y++) haWall[y * width + x] = 255;
    for (let y = floorY; y < height; y++) haFloor[y * width + x] = 255;
  }
  const haPlanes = getWallPlanes({
    canvasWidth: width,
    canvasHeight: height,
    isSampleRoom: false,
    floorMask: haFloor,
    floorHorizon: 20,
    cameraHorizon: 20,
    wallMask: haWall,
    ceilingMask: haCeil
  });
  assert.equal(haPlanes[0].horizonFromArch, true, 'Test setup must produce horizonFromArch=true');
  assert(
    haPlanes[0].horizonRatio > 0.25,
    `Test setup must produce bogus low archHorizon (>0.25*H), got ${haPlanes[0].horizonRatio.toFixed(3)}`
  );

  const haCam = estimateCamera({
    roomPixels: { width, height, data: haData },
    floorMask: haFloor,
    wallMask: haWall,
    ceilingMask: haCeil
  });
  assert(
    haCam.horizon < height * 0.10,
    `estimateCamera highAngle guard must reject bogus low archHorizon (${(haPlanes[0].horizonRatio * height).toFixed(1)}), got horizon=${haCam.horizon.toFixed(1)}`
  );
});
