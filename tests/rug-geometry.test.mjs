import assert from 'node:assert/strict';
import test from 'node:test';

import { constrainPosition } from '../asanat-room-visualizer-web/placement-controller.mjs';
import { estimateCamera } from '../asanat-room-visualizer-web/scene-camera.mjs';
import { calculateProductQuad, calculateRugProjection, computeProductDimensions, floorCamera, floorPointAt } from '../asanat-room-visualizer-web/wall-geometry.mjs';

const standard = {
  mode: 'rug',
  product: { widthCm: 160, heightCm: 230 },
  canvasWidth: 1200,
  canvasHeight: 800,
  floorHorizon: 320,
  x: 600,
  y: 570
};

function project(options = {}) {
  const settings = { ...standard, ...options };
  return calculateProductQuad({ ...settings, rect: computeProductDimensions(settings) });
}

function intersection(a, b, c, d) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const ex = d.x - c.x;
  const ey = d.y - c.y;
  const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / (dx * ey - dy * ex);
  return { x: a.x + t * dx, y: a.y + t * dy };
}

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} differs from ${expected}`);
}

test('rug translation and scale preserve a camera-relative vanishing point', () => {
  const first = project({ x: 250, y: 500 });
  const second = project({ x: 950, y: 660, scaleValue: 150 });
  for (const [a, b, c, d] of [first, second]) {
    const point = intersection(a, d, b, c);
    close(point.x, 600);
    close(point.y, 320);
  }
});

test('rotated rug keeps its center and both pairs of edges vanish on the floor horizon', () => {
  const [a, b, c, d] = project({ x: 490, y: 650, rotation: 31, floorDirection: 8 });
  const center = intersection(a, c, b, d);
  close(center.x, 490);
  close(center.y, 650);
  close(intersection(a, b, d, c).y, 320);
  close(intersection(a, d, b, c).y, 320);
});

test('perspective changes optical foreshortening while preserving catalog dimensions and rotation', () => {
  for (const perspectiveValue of [25, 65, 100]) {
    const settings = { ...standard, perspectiveValue, rotation: 27 };
    const corners = project(settings).map(point => floorPointAt({ ...settings, ...point }));
    close(Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y), 160);
    close(Math.hypot(corners[2].x - corners[1].x, corners[2].y - corners[1].y), 230);
    close(Math.atan2(corners[1].y - corners[0].y, corners[1].x - corners[0].x), 27 * Math.PI / 180);
  }
  assert.ok(computeProductDimensions({ ...standard, perspectiveValue: 25 }).height <
    computeProductDimensions({ ...standard, perspectiveValue: 100 }).height);
  const small = computeProductDimensions({ ...standard, product: { widthCm: 120, heightCm: 180 } });
  const large = computeProductDimensions({ ...standard, product: { widthCm: 200, heightCm: 300 } });
  assert.ok(large.width > small.width && large.height > small.height);
});

test('a large rug near the camera stays finite and convex', () => {
  const quad = project({ y: 799, scaleValue: 800, rotation: 55, perspectiveValue: 100 });
  const turns = quad.map((a, i) => {
    const b = quad[(i + 1) % 4];
    const c = quad[(i + 2) % 4];
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  });
  assert.ok(quad.every(point => Number.isFinite(point.x) && Number.isFinite(point.y)));
  assert.ok(turns.every(turn => turn > 0));
});

test('height calibration converts the active projection back to catalog centimeters', () => {
  const cameraHeightCm = 145;
  for (const view of [
    { ...standard, perspectiveValue: 35 },
    { ...standard, canvasWidth: 680, canvasHeight: 1000, floorHorizon: -65, x: 340, y: 360, perspectiveValue: 65 }
  ]) {
    const camera = floorCamera(view.canvasWidth, view.canvasHeight, view.floorHorizon, view.perspectiveValue);
    const multiplier = camera.cameraHeight / cameraHeightCm;
    const settings = { ...view, scaleValue: 100 * multiplier };
    const rect = computeProductDimensions(settings);
    const { quad, fit } = calculateRugProjection({ ...settings, rect });
    assert.equal(fit, 1);
    const ground = quad.map(point => floorPointAt({ ...view, ...point }));
    const physicalLength = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) / multiplier;
    close(physicalLength(ground[0], ground[1]), view.product.widthCm);
    close(physicalLength(ground[1], ground[2]), view.product.heightCm);
  }
});

test('projection reports when requested rug size is limited by the camera fit', () => {
  const settings = { ...standard, y: 799, scaleValue: 800, rotation: 55, perspectiveValue: 100 };
  const rect = computeProductDimensions(settings);
  const { quad, fit } = calculateRugProjection({ ...settings, rect });
  assert.ok(fit > 0 && fit < 1);
  assert.deepEqual(quad, calculateProductQuad({ ...settings, rect }));
  const [a, b] = quad.map(point => floorPointAt({ ...settings, ...point }));
  close(Math.hypot(b.x - a.x, b.y - a.y), settings.product.widthCm * 8 * fit);
});

test('placement looks beyond an empty column and retains a visible placement when dragging off the floor', () => {
  const canvasWidth = 120;
  const canvasHeight = 120;
  const floorMask = new Uint8Array(canvasWidth * canvasHeight);
  for (let y = 72; y < canvasHeight; y++) floorMask.fill(255, y * canvasWidth + 6, y * canvasWidth + 47);
  const settings = { canvasWidth, canvasHeight, floorHorizon: 48 };
  const input = {
    mode: 'rug',
    x: 98,
    y: 94,
    floorMask,
    ...settings,
    projectAt: (x, y) => project({ ...settings, x, y })
  };
  const position = constrainPosition(input);
  assert.ok(position.x < 60, `expected placement toward the visible floor, got x=${position.x}`);
  assert.deepEqual(constrainPosition({ ...input, previous: position }), position);
  assert.deepEqual(constrainPosition({ ...input, x: 25, y: 94 }), { x: 25, y: 94 });
});

test('camera estimate puts the horizon offscreen when the floor extends high in the frame', () => {
  const width = 400;
  const height = 300;
  const roomPixels = { width, height };
  const lowFloor = new Uint8Array(width * height).fill(255, 165 * width);
  const lateVisibleFloor = new Uint8Array(width * height).fill(255, 234 * width);
  const overheadFloor = new Uint8Array(width * height).fill(255, 25 * width);
  assert.deepEqual(estimateCamera({ roomPixels }), { horizon: 120, direction: 0 });
  assert.ok(estimateCamera({ roomPixels, floorMask: lowFloor }).horizon > 0);
  assert.equal(estimateCamera({ roomPixels, floorMask: lateVisibleFloor }).horizon, height * 0.40);
  const overhead = estimateCamera({ roomPixels, floorMask: overheadFloor });
  assert.ok(overhead.horizon < -height * 0.25);
  assert.equal(overhead.direction, 0);
});

test('camera orientation uses converging floor edges and ignores edges covered by objects', () => {
  const width = 400;
  const height = 300;
  const data = new Uint8ClampedArray(width * height * 4).fill(115);
  const roomPixels = { width, height, data };
  const floorMask = new Uint8Array(width * height).fill(255, 165 * width);
  const { horizon } = estimateCamera({ roomPixels, floorMask });
  for (let y = 165; y < height; y++) {
    for (const floorX of [70, 150, 230]) {
      const x = Math.round(290 + (floorX - 290) * (y - horizon) / (height - horizon));
      for (let offset = -2; offset <= 2; offset++) {
        const index = (y * width + x + offset) * 4;
        data.fill(235, index, index + 3);
      }
    }
  }
  const { direction } = estimateCamera({ roomPixels, floorMask });
  assert.ok(direction > 9 && direction < 19, `expected rightward floor convergence, got ${direction}`);
  const carpetDirection = estimateCamera({ roomPixels, floorMask, carpets: floorMask }).direction;
  assert.ok(carpetDirection > 0 && carpetDirection < direction / 2, 'lines in the carpet give weaker yaw evidence');
  assert.equal(estimateCamera({ roomPixels, floorMask, objects: floorMask }).direction, 0);
});

test('a narrow portrait crop has a more conservative near-camera floor footprint', () => {
  const canvasHeight = 1000;
  const settings = { canvasHeight, y: 770, floorHorizon: 220, floorDirection: -10 };
  const square = project({ ...settings, canvasWidth: 1000, x: 480 });
  const portrait = project({ ...settings, canvasWidth: 600, x: 288 });
  const maxY = quad => Math.max(...quad.map(point => point.y));
  assert.ok(maxY(portrait) < maxY(square) - 45);
  assert.ok(portrait.every(point => point.x >= 0 && point.x < 600 && point.y >= 0 && point.y < canvasHeight));
});

test('camera orientation wraps gradient bins across the half-turn boundary', () => {
  const width = 300;
  const height = 300;
  const floorMask = new Uint8Array(width * height).fill(255, 160 * width);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data.fill((x < width / 2 ? 220 : 60) - Math.floor(y / 5), i, i + 3);
    }
  }
  const { direction } = estimateCamera({ roomPixels: { width, height, data }, floorMask });
  assert.equal(direction, 0, 'one straight edge supplies no converging line pair');
});

test('automatic placement prefers one visible footprint over fragmented or off-frame coverage', () => {
  const canvasWidth = 120;
  const canvasHeight = 120;
  const floorMask = new Uint8Array(canvasWidth * canvasHeight);
  for (let y = 70; y < canvasHeight; y++) {
    for (let x = 0; x < canvasWidth; x++) {
      if ((x < 55 && Math.floor(x / 5) % 2 === 0) || (x >= 70 && x < 116)) floorMask[y * canvasWidth + x] = 255;
    }
  }
  const position = constrainPosition({
    mode: 'rug', x: 18, y: 94, floorMask, canvasWidth, canvasHeight, floorHorizon: 48,
    rect: { width: 36, height: 30 }, preferCoverage: true
  });
  const overlap = Math.min(116, position.x + 18) - Math.max(70, position.x - 18);
  assert.ok(overlap >= 24, `expected most of the footprint over one continuous floor area, got ${overlap}/36`);
  assert.ok(position.x - 18 >= 0 && position.x + 18 <= canvasWidth);
});
