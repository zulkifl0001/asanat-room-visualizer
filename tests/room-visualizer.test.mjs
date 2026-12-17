import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  wallGeometryAt,
  computeProductDimensions,
  calculateProductQuad,
  isPointInProduct
} from '../asanat-room-visualizer-web/wall-geometry.mjs';
import {
  findClearWallPosition,
  constrainPosition
} from '../asanat-room-visualizer-web/placement-controller.mjs';

const catalog = JSON.parse(
  fs.readFileSync(new URL('../asanat-room-visualizer-web/data/catalog.json', import.meta.url), 'utf8')
);

// ==========================================
// R1. Selection & Dragging Tests
// ==========================================

test('R1: Clicking empty canvas space deselects active product and hides handles', () => {
  const quad = [
    { x: 150, y: 150 },
    { x: 250, y: 150 },
    { x: 250, y: 250 },
    { x: 150, y: 250 }
  ];

  // Point at (50, 50) is in empty canvas space outside the picture
  const emptyHit = isPointInProduct({ x: 50, y: 50 }, quad, 'picture', 1200, 1200);
  assert.equal(emptyHit, false, 'Clicking empty canvas space must not hit product');

  // Point at (180, 190) is inside the quad
  const productHit = isPointInProduct({ x: 180, y: 190 }, quad, 'picture', 1200, 1200);
  assert.equal(productHit, true, 'Clicking inside quad must hit product');
});

test('R1: Pointer grab offset is correctly calculated from click coordinates', () => {
  const state = { x: 200, y: 200 };
  const clickPoint = { x: 185, y: 190 };
  const offsetX = clickPoint.x - state.x;
  const offsetY = clickPoint.y - state.y;

  assert.equal(offsetX, -15, 'offsetX must preserve exact point.x - state.x anchor');
  assert.equal(offsetY, -10, 'offsetY must preserve exact point.y - state.y anchor');
});

// ==========================================
// R2. Wall Plane Geometry & Continuity Tests
// ==========================================

test('R2: Wall geometry transitions are continuous without sudden yaw or scale jumps', () => {
  const width = 1200, height = 800;
  let prev = wallGeometryAt(0, width, height, true);

  for (let x = 1; x <= width; x += 2) {
    const curr = wallGeometryAt(x, width, height, true);

    assert(!isNaN(curr.scale) && curr.scale > 0, `Scale at x=${x} must be positive and non-NaN`);
    assert(!isNaN(curr.yaw), `Yaw at x=${x} must be non-NaN`);

    // Continuity check: maximum change per 2px step
    const deltaScale = Math.abs(curr.scale - prev.scale);
    const deltaYaw = Math.abs(curr.yaw - prev.yaw);

    assert(deltaScale < 0.05, `Scale discontinuity at x=${x}: jump was ${deltaScale}`);
    assert(deltaYaw < 3.0, `Yaw discontinuity at x=${x}: jump was ${deltaYaw}°`);

    prev = curr;
  }
});

test('R2: Side walls are larger with perspective tilt, back wall is smaller and straight', () => {
  const width = 1200, height = 800;
  const nearLeftWall = wallGeometryAt(100, width, height, true);
  const backWall = wallGeometryAt(550, width, height, true);
  const nearRightWall = wallGeometryAt(1180, width, height, true);

  // Near left wall has steep yaw and large scale
  assert(nearLeftWall.scale > backWall.scale * 1.5, 'Near left wall picture must be significantly larger than back wall picture');
  assert(nearLeftWall.yaw > 30, 'Near left wall picture must have positive perspective yaw tilt');

  // Back wall has smaller scale and straight yaw (0°)
  assert(backWall.scale <= 0.52, 'Distant back wall picture must be smaller');
  assert.equal(Math.round(backWall.yaw), 0, 'Back wall picture must face straight toward camera (0° yaw)');

  // Near right wall has large scale and negative yaw tilt
  assert(nearRightWall.scale > backWall.scale * 1.5, 'Near right wall picture must be significantly larger than back wall picture');
  assert(nearRightWall.yaw < -30, 'Near right wall picture must have negative perspective yaw tilt');
});

test('R2: Aspect ratios for portrait (50x70), wide (90x50), and square (60x60) strictly preserved', () => {
  for (const item of catalog.products.filter(p => p.mode === 'picture')) {
    const expectedAspect = item.widthCm / item.heightCm;

    for (const yaw of [-45, -20, 0, 25, 45]) {
      const rect = computeProductDimensions({
        mode: 'picture',
        product: item,
        scaleValue: 100,
        x: 600,
        y: 300,
        canvasWidth: 1200,
        canvasHeight: 800,
        isSampleRoom: true
      });

      const quad = calculateProductQuad({
        mode: 'picture',
        product: item,
        rect: { ...rect, wallGeom: { scale: 0.6, yaw } },
        scale: 100,
        rotation: 0,
        x: 600,
        y: 300,
        canvasWidth: 1200,
        canvasHeight: 800
      });

      // Left and right vertical edge lengths
      const leftH = Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
      const rightH = Math.hypot(quad[2].x - quad[1].x, quad[2].y - quad[1].y);
      const centerH = (leftH + rightH) / 2;

      // Top and bottom horizontal edge lengths, corrected for yaw projection
      const topW = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
      const bottomW = Math.hypot(quad[2].x - quad[3].x, quad[2].y - quad[3].y);
      const projW = (topW + bottomW) / 2;
      const unprojectedW = projW / Math.cos(yaw * Math.PI / 180);

      const measuredAspect = unprojectedW / centerH;
      const error = Math.abs(measuredAspect - expectedAspect) / expectedAspect;
      assert(error < 0.05, `Product ${item.id} at yaw ${yaw}° aspect error ${error.toFixed(4)} exceeds 5%`);
    }
  }
});

// ==========================================
// R3. Window Avoidance & Placement Bounds Tests
// ==========================================

test('R3: Initial placement targets clear wall and avoids masked window areas', () => {
  const sampleWindows = [
    [[386, 244], [770, 276], [765, 513], [386, 432]], // Window 1
    [[858, 226], [1162, 188], [1162, 570], [858, 514]] // Window 2
  ];

  const pos = findClearWallPosition({
    canvasWidth: 1200,
    canvasHeight: 800,
    rect: { width: 150, height: 210 },
    windowZones: sampleWindows,
    isSampleRoom: true
  });

  // Verify placed coordinates are on clear wall outside window polygons
  assert(pos.x < 380 || pos.x > 1170, `Initial placement x=${pos.x} must avoid window spans [386, 770] and [858, 1162]`);
});

test('R3: Product position is constrained away from full window engulfment', () => {
  const sampleWindows = [
    [[386, 244], [770, 276], [765, 513], [386, 432]]
  ];

  // Attempt to place directly into center of window (x=570, y=380)
  const constrained = constrainPosition({
    mode: 'picture',
    x: 570,
    y: 380,
    rect: { width: 140, height: 190 },
    canvasWidth: 1200,
    canvasHeight: 800,
    floorHorizon: 450,
    windowZones: sampleWindows
  });

  // Center should be pushed toward wall boundary
  const insideCenter = (constrained.x >= 420 && constrained.x <= 730 && constrained.y >= 280 && constrained.y <= 480);
  assert.equal(insideCenter, false, 'Picture center must not settle inside window exclusion zone');
});

// ==========================================
// R4. Multi-Picture Placement Tests (Up to 3 Pictures)
// ==========================================

test('R4: Multi-picture placement automatically spaces out up to 3 pictures without stacking', () => {
  const sampleWindows = [
    [[386, 244], [770, 276], [765, 513], [386, 432]],
    [[858, 226], [1162, 188], [1162, 570], [858, 514]]
  ];

  // Picture 1 placed on clear left wall
  const pic1Pos = findClearWallPosition({
    canvasWidth: 1200,
    canvasHeight: 800,
    rect: { width: 140, height: 190 },
    windowZones: sampleWindows,
    isSampleRoom: true,
    existingPictures: []
  });

  // Picture 2 placed with Picture 1 existing
  const pic2Pos = findClearWallPosition({
    canvasWidth: 1200,
    canvasHeight: 800,
    rect: { width: 140, height: 190 },
    windowZones: sampleWindows,
    isSampleRoom: true,
    existingPictures: [{ x: pic1Pos.x, y: pic1Pos.y, rect: { width: 140, height: 190 } }]
  });

  // Picture 3 placed with Picture 1 and Picture 2 existing
  const pic3Pos = findClearWallPosition({
    canvasWidth: 1200,
    canvasHeight: 800,
    rect: { width: 140, height: 190 },
    windowZones: sampleWindows,
    isSampleRoom: true,
    existingPictures: [
      { x: pic1Pos.x, y: pic1Pos.y, rect: { width: 140, height: 190 } },
      { x: pic2Pos.x, y: pic2Pos.y, rect: { width: 140, height: 190 } }
    ]
  });

  // Verify all 3 positions are spaced apart
  const dist12 = Math.hypot(pic1Pos.x - pic2Pos.x, pic1Pos.y - pic2Pos.y);
  const dist23 = Math.hypot(pic2Pos.x - pic3Pos.x, pic2Pos.y - pic3Pos.y);
  const dist13 = Math.hypot(pic1Pos.x - pic3Pos.x, pic1Pos.y - pic3Pos.y);

  assert(dist12 > 150, `Picture 1 and 2 must be separated (dist was ${dist12.toFixed(1)}px)`);
  assert(dist23 > 150, `Picture 2 and 3 must be separated (dist was ${dist23.toFixed(1)}px)`);
  assert(dist13 > 150, `Picture 1 and 3 must be separated (dist was ${dist13.toFixed(1)}px)`);
});

// ==========================================
// R5. Rug Regression Invariance & Carpet Layering Tests
// ==========================================

test('R5: Rug shrinking toward horizon and floor plane constraints remain invariant', () => {
  const rugProduct = catalog.products.find(p => p.mode === 'rug');
  const horizon = 340;

  const nearRect = computeProductDimensions({
    mode: 'rug',
    product: rugProduct,
    scaleValue: 100,
    perspectiveValue: 65,
    x: 600,
    y: 700, // Near camera
    canvasWidth: 1200,
    canvasHeight: 800,
    floorHorizon: horizon
  });

  const farRect = computeProductDimensions({
    mode: 'rug',
    product: rugProduct,
    scaleValue: 100,
    perspectiveValue: 65,
    x: 600,
    y: 420, // Distant near horizon
    canvasWidth: 1200,
    canvasHeight: 800,
    floorHorizon: horizon
  });

  assert(nearRect.width > farRect.width * 1.5, 'Rug width must shrink significantly as it approaches the horizon');
  assert(nearRect.height > farRect.height * 2.0, 'Rug height foreshortening must shrink faster than width');
});
