import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  wallGeometryAt,
  computeProductDimensions,
  calculateProductQuad,
  calculatePictureFrameGeometry,
  isPointInProduct,
  insidePolygon
} from '../asanat-room-visualizer-web/wall-geometry.mjs';
import {
  findClearWallPosition,
  constrainPosition,
  fitPictureToWall
} from '../asanat-room-visualizer-web/placement-controller.mjs';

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

function assertSinglePlaneContainment({ x, y, fit = 1, product, scale = 100, presetId = null, isSampleRoom = false, floorMask = null, floorHorizon = null, canvasWidth = 1200, canvasHeight = 800, seamBands = [] }) {
  const wall = wallGeometryAt(x, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId);
  assert.ok(typeof wall.wallId === 'string' && wall.wallId.length > 0, `wallGeometryAt must expose wallId at x=${x}`);
  assert.ok(Number.isFinite(wall.planeMinX) && Number.isFinite(wall.planeMaxX) && wall.planeMinX < wall.planeMaxX, `wallGeometryAt must expose valid [planeMinX, planeMaxX] at x=${x}`);

  const rect = computeProductDimensions({
    mode: 'picture',
    product,
    scaleValue: scale * fit,
    x,
    y,
    canvasWidth,
    canvasHeight,
    isSampleRoom,
    floorMask,
    floorHorizon,
    presetId
  });
  const fg = calculatePictureFrameGeometry({
    product,
    rect,
    scale: scale * fit,
    rotation: 0,
    x,
    y,
    canvasWidth,
    canvasHeight,
    isSampleRoom,
    floorMask,
    floorHorizon,
    presetId,
    depthCm: 2.2
  });

  for (const pt of [...fg.frontQuad, ...fg.backQuad]) {
    assert(
      pt.x >= wall.planeMinX - 0.5 && pt.x <= wall.planeMaxX + 0.5,
      `${presetId || 'custom'} (${wall.wallId}) frame corner x=${pt.x.toFixed(1)} straddled outside plane [${wall.planeMinX.toFixed(1)}, ${wall.planeMaxX.toFixed(1)}]`
    );
    for (const [seamMin, seamMax] of seamBands) {
      assert(
        pt.x <= seamMin + 0.5 || pt.x >= seamMax - 0.5,
        `${presetId || 'custom'} frame corner x=${pt.x.toFixed(1)} intruded into corner seam [${seamMin}, ${seamMax}]`
      );
    }
  }
  return { wall, fg };
}

// ==========================================
// R1. Selection, Quad & Corner-Offset Contracts
// ==========================================

test('R1: isPointInProduct enforces quad hit-testing, empty-space deselection, and mode-specific edge tolerance', () => {
  const quad = [
    { x: 150, y: 150 },
    { x: 250, y: 150 },
    { x: 250, y: 250 },
    { x: 150, y: 250 }
  ];

  assert.equal(isPointInProduct({ x: 50, y: 50 }, quad, 'picture', 1200, 1200), false, 'Empty space must not hit picture');
  assert.equal(isPointInProduct({ x: 180, y: 190 }, quad, 'picture', 1200, 1200), true, 'Interior point must hit picture');
  assert.equal(isPointInProduct({ x: 148, y: 200 }, quad, 'picture', 1200, 1200), true, 'Near-edge picture touch within 3px must hit');
  assert.equal(isPointInProduct({ x: 148, y: 200 }, quad, 'rug', 1200, 1200), false, 'Rug mode must require strict polygon interior');
  assert.equal(isPointInProduct({ x: 140, y: 200 }, quad, 'picture', 1200, 1200), false, 'Distant exterior point must not hit picture');
});

test('R1: cornerOffsets propagate deterministically through calculateProductQuad and calculatePictureFrameGeometry', () => {
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  const rect = computeProductDimensions({
    mode: 'picture',
    product: portrait,
    scaleValue: 100,
    x: 500,
    y: 300,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: true,
    presetId: 'living'
  });
  const baseQuad = calculateProductQuad({
    mode: 'picture',
    product: portrait,
    rect,
    x: 500,
    y: 300,
    canvasWidth: 1200,
    canvasHeight: 800,
    presetId: 'living'
  });
  const cornerOffsets = [{ x: 4, y: -3 }, { x: -2, y: 5 }, { x: 0, y: 0 }, { x: 3, y: 2 }];
  const offsetQuad = calculateProductQuad({
    mode: 'picture',
    product: portrait,
    rect,
    cornerOffsets,
    x: 500,
    y: 300,
    canvasWidth: 1200,
    canvasHeight: 800,
    presetId: 'living'
  });
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs((offsetQuad[i].x - baseQuad[i].x) - cornerOffsets[i].x) < 1e-6);
    assert.ok(Math.abs((offsetQuad[i].y - baseQuad[i].y) - cornerOffsets[i].y) < 1e-6);
  }

  const baseFrame = calculatePictureFrameGeometry({
    product: portrait,
    rect,
    x: 500,
    y: 300,
    canvasWidth: 1200,
    canvasHeight: 800,
    presetId: 'living'
  });
  const offsetFrame = calculatePictureFrameGeometry({
    product: portrait,
    rect,
    cornerOffsets,
    x: 500,
    y: 300,
    canvasWidth: 1200,
    canvasHeight: 800,
    presetId: 'living'
  });
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs((offsetFrame.frontQuad[i].x - baseFrame.frontQuad[i].x) - cornerOffsets[i].x) < 1e-6);
    assert.ok(Math.abs((offsetFrame.backQuad[i].y - baseFrame.backQuad[i].y) - cornerOffsets[i].y) < 1e-6);
  }
});

// ==========================================
// R2. Discrete Wall Planes, Within-Plane Smoothness & Zero Corner Straddling
// ==========================================

test('R2: Living room uses discrete wall planes (+58°, 0°, -56°) with smooth within-plane scale and zero intermediate yaws', () => {
  const width = 1200, height = 800;
  const planes = [
    { wallId: 'living-chimney', minX: 0, maxX: 148, yaw: 58 },
    { wallId: 'living-left', minX: 164, maxX: 226, yaw: 58 },
    { wallId: 'living-back', minX: 236, maxX: 852, yaw: 0 },
    { wallId: 'living-right', minX: 864, maxX: 1200, yaw: -56 }
  ];

  // Zero intermediate blended yaws anywhere in [0..1200]
  for (let x = 0; x <= width; x += 2) {
    const g = wallGeometryAt(x, width, height, true, null, null, 'living');
    assert.ok(Number.isFinite(g.scale) && g.scale > 0, `Invalid scale at x=${x}`);
    assert.ok(
      g.yaw === 58 || g.yaw === 0 || g.yaw === -56,
      `Living room x=${x} produced impossible intermediate blended yaw=${g.yaw}°`
    );
  }

  // Smooth scale and exact bounds within each discrete plane
  for (const plane of planes) {
    let prev = wallGeometryAt(plane.minX + 1, width, height, true, null, null, 'living');
    assert.equal(prev.wallId, plane.wallId);
    assert.equal(prev.yaw, plane.yaw);
    assert.ok(Math.abs(prev.planeMinX - plane.minX) <= 1 && Math.abs(prev.planeMaxX - plane.maxX) <= 1);
    for (let x = plane.minX + 3; x <= plane.maxX - 1; x += 2) {
      const curr = wallGeometryAt(x, width, height, true, null, null, 'living');
      assert.equal(curr.wallId, plane.wallId, `x=${x} unexpectedly changed wallId`);
      assert.equal(curr.yaw, plane.yaw, `x=${x} yaw drifted within plane ${plane.wallId}`);
      assert(Math.abs(curr.scale - prev.scale) < 0.05, `Scale jump inside ${plane.wallId} at x=${x}: ${Math.abs(curr.scale - prev.scale)}`);
      prev = curr;
    }
  }

  // Seam snap midpoints
  assert.equal(wallGeometryAt(156, width, height, true, null, null, 'living').wallId, 'living-chimney');
  assert.equal(wallGeometryAt(157, width, height, true, null, null, 'living').wallId, 'living-left');
  assert.equal(wallGeometryAt(231, width, height, true, null, null, 'living').wallId, 'living-left');
  assert.equal(wallGeometryAt(232, width, height, true, null, null, 'living').wallId, 'living-back');
  assert.equal(wallGeometryAt(858, width, height, true, null, null, 'living').wallId, 'living-back');
  assert.equal(wallGeometryAt(859, width, height, true, null, null, 'living').wallId, 'living-right');
});

test('R2: Dragging across room corners in living, dining, entryway, and custom rooms snaps onto ONE plane without corner straddling', () => {
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  const livingFloor = buildLivingFloorMask(1200, 800);
  const customFloor = buildTwoWallFloorMask(1200, 800, 420);

  const dragSuites = [
    {
      presetId: 'living',
      isSampleRoom: true,
      floorMask: livingFloor,
      floorHorizon: 490,
      windowZones: LIVING_ZONES,
      seamBands: [[148, 164], [226, 236], [852, 864]],
      sweepXs: [60, 110, 145, 152, 160, 195, 224, 231, 240, 290, 340, 830, 855, 861, 875, 1175],
      y: 290
    },
    {
      presetId: 'entryway',
      isSampleRoom: false,
      floorMask: null,
      floorHorizon: 392,
      windowZones: ENTRYWAY_ZONES,
      seamBands: [[424, 438], [722, 734]],
      sweepXs: [120, 260, 380, 428, 434, 580, 725, 731, 960, 1080],
      y: 280
    },
    {
      presetId: 'dining',
      isSampleRoom: false,
      floorMask: null,
      floorHorizon: 400,
      windowZones: DINING_ZONES,
      seamBands: [[762, 964]],
      sweepXs: [350, 520, 740, 820, 880, 1020, 1120],
      y: 250
    },
    {
      presetId: null,
      isSampleRoom: false,
      floorMask: customFloor,
      floorHorizon: 510,
      windowZones: [],
      seamBands: [[410, 430]],
      sweepXs: [160, 260, 380, 412, 420, 428, 520, 750],
      y: 280
    }
  ];

  for (const suite of dragSuites) {
    let prevPos = null;
    for (const dragX of suite.sweepXs) {
      const fitted = fitPictureToWall({
        x: dragX,
        y: suite.y,
        product: portrait,
        scale: 100,
        rotation: 0,
        canvasWidth: 1200,
        canvasHeight: 800,
        isSampleRoom: suite.isSampleRoom,
        floorMask: suite.floorMask,
        floorHorizon: suite.floorHorizon,
        windowZones: suite.windowZones,
        previous: prevPos,
        presetId: suite.presetId
      });
      assertSinglePlaneContainment({
        x: fitted.x,
        y: fitted.y,
        fit: fitted.fit,
        product: portrait,
        scale: 100,
        presetId: suite.presetId,
        isSampleRoom: suite.isSampleRoom,
        floorMask: suite.floorMask,
        floorHorizon: suite.floorHorizon,
        seamBands: suite.seamBands
      });

      const rawRect = computeProductDimensions({
        mode: 'picture',
        product: portrait,
        scaleValue: 100,
        x: dragX,
        y: suite.y,
        canvasWidth: 1200,
        canvasHeight: 800,
        isSampleRoom: suite.isSampleRoom,
        floorMask: suite.floorMask,
        floorHorizon: suite.floorHorizon,
        presetId: suite.presetId
      });
      const constrained = constrainPosition({
        mode: 'picture',
        x: dragX,
        y: suite.y,
        rect: rawRect,
        product: portrait,
        canvasWidth: 1200,
        canvasHeight: 800,
        isSampleRoom: suite.isSampleRoom,
        floorMask: suite.floorMask,
        floorHorizon: suite.floorHorizon,
        windowZones: suite.windowZones,
        previous: prevPos,
        presetId: suite.presetId
      });
      assertSinglePlaneContainment({
        x: constrained.x,
        y: constrained.y,
        fit: 1,
        product: portrait,
        scale: 100,
        presetId: suite.presetId,
        isSampleRoom: suite.isSampleRoom,
        floorMask: suite.floorMask,
        floorHorizon: suite.floorHorizon,
        seamBands: suite.seamBands
      });

      prevPos = { x: fitted.x, y: fitted.y };
    }
  }
});

test('R2: Side walls are larger with perspective tilt, back wall is smaller and straight', () => {
  const width = 1200, height = 800;
  const nearLeftWall = wallGeometryAt(100, width, height, true);
  const backWall = wallGeometryAt(550, width, height, true);
  const nearRightWall = wallGeometryAt(1180, width, height, true);

  assert(nearLeftWall.scale > backWall.scale * 1.5, 'Near left wall picture must be significantly larger than back wall picture');
  assert.equal(nearLeftWall.yaw, 58, 'Near left wall picture must have +58° perspective yaw tilt');
  assert(backWall.scale <= 0.52, 'Distant back wall picture must be smaller');
  assert.equal(backWall.yaw, 0, 'Back wall picture must face straight toward camera (0° yaw)');
  assert(nearRightWall.scale > backWall.scale * 1.5, 'Near right wall picture must be significantly larger than back wall picture');
  assert.equal(nearRightWall.yaw, -56, 'Near right wall picture must have -56° perspective yaw tilt');
});

test('R2: Aspect ratios for portrait (50x70), wide (90x50), and square (60x60) strictly preserved', () => {
  for (const item of picProducts) {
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

      const leftH = Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
      const rightH = Math.hypot(quad[2].x - quad[1].x, quad[2].y - quad[1].y);
      const centerH = (leftH + rightH) / 2;
      const topW = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
      const bottomW = Math.hypot(quad[2].x - quad[3].x, quad[2].y - quad[3].y);
      const unprojectedW = ((topW + bottomW) / 2) / Math.cos(yaw * Math.PI / 180);

      const error = Math.abs(unprojectedW / centerH - expectedAspect) / expectedAspect;
      assert(error < 0.05, `Product ${item.id} at yaw ${yaw}° aspect error ${error.toFixed(4)} exceeds 5%`);
    }
  }
});

// ==========================================
// R3 & R4. Canonical Zone Avoidance & Multi-Picture Placement
// ==========================================

test('R3: Initial placement and constrainPosition clear all canonical LIVING_ZONES including windows and corner seams', () => {
  const livingFloor = buildLivingFloorMask(1200, 800);
  const portrait = picProducts.find(p => p.id === 'picture-portrait');
  const pos = findClearWallPosition({
    canvasWidth: 1200,
    canvasHeight: 800,
    product: portrait,
    windowZones: LIVING_ZONES,
    isSampleRoom: true,
    floorMask: livingFloor,
    floorHorizon: 490,
    presetId: 'living'
  });

  const { fg } = assertSinglePlaneContainment({
    x: pos.x,
    y: pos.y,
    product: portrait,
    presetId: 'living',
    isSampleRoom: true,
    floorMask: livingFloor,
    floorHorizon: 490,
    seamBands: [[148, 164], [226, 236], [852, 864]]
  });
  for (let zi = 0; zi < LIVING_ZONES.length; zi++) {
    const poly = LIVING_ZONES[zi].map(([x, y]) => ({ x, y }));
    assert.equal(frameOverlapsPolygon(fg, poly), false, `Initial living placement overlapped zone #${zi}`);
  }

  const rect = computeProductDimensions({
    mode: 'picture',
    product: portrait,
    scaleValue: 100,
    x: 570,
    y: 380,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: true,
    floorMask: livingFloor,
    floorHorizon: 490,
    presetId: 'living'
  });
  const constrained = constrainPosition({
    mode: 'picture',
    x: 570,
    y: 380,
    rect,
    product: portrait,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: true,
    floorMask: livingFloor,
    floorHorizon: 490,
    windowZones: LIVING_ZONES,
    presetId: 'living'
  });
  const pushedFrame = assertSinglePlaneContainment({
    x: constrained.x,
    y: constrained.y,
    product: portrait,
    presetId: 'living',
    isSampleRoom: true,
    floorMask: livingFloor,
    floorHorizon: 490,
    seamBands: [[148, 164], [226, 236], [852, 864]]
  }).fg;
  for (let zi = 0; zi < LIVING_ZONES.length; zi++) {
    const poly = LIVING_ZONES[zi].map(([x, y]) => ({ x, y }));
    assert.equal(frameOverlapsPolygon(pushedFrame, poly), false, `Pushed placement overlapped LIVING_ZONES[${zi}]`);
  }
});

test('R4: Multi-picture placement spaces out 3 pictures in living room without stacking, overlap, or seam straddling', () => {
  const livingFloor = buildLivingFloorMask(1200, 800);
  const placed = [];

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
      existingPictures: placed
    });
    const { fg } = assertSinglePlaneContainment({
      x: pos.x,
      y: pos.y,
      product,
      presetId: 'living',
      isSampleRoom: true,
      floorMask: livingFloor,
      floorHorizon: 490,
      seamBands: [[148, 164], [226, 236], [852, 864]]
    });
    placed.push({ x: pos.x, y: pos.y, product, fg });
  }

  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const dist = Math.hypot(placed[i].x - placed[j].x, placed[i].y - placed[j].y);
      assert(dist >= 180, `Living pictures ${i + 1} and ${j + 1} must be >= 180px apart (got ${dist.toFixed(1)}px)`);
      assert.equal(frameOverlapsPolygon(placed[i].fg, placed[j].fg.frontQuad), false, `Pictures ${i + 1} and ${j + 1} frontQuads overlap`);
    }
  }
});

// ==========================================
// R5. Rug Regression Invariance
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
    y: 700,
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
    y: 420,
    canvasWidth: 1200,
    canvasHeight: 800,
    floorHorizon: horizon
  });

  assert(nearRect.width > farRect.width * 1.5, 'Rug width must shrink significantly as it approaches the horizon');
  assert(nearRect.height > farRect.height * 2.0, 'Rug height foreshortening must shrink faster than width');
});

// ==========================================
// M4. Entryway, Dining & Multi-Wall Mask Discrete Plane + Canonical Exclusion Tests
// ==========================================

test('M4: Entryway and dining presets use discrete wall planes with smooth within-plane scale and zero intermediate yaws', () => {
  const width = 1200, height = 800;

  // Entryway: +68°, 0°, -68°
  const entrywayPlanes = [
    { wallId: 'entryway-left', minX: 0, maxX: 424, yaw: 68 },
    { wallId: 'entryway-back', minX: 438, maxX: 722, yaw: 0 },
    { wallId: 'entryway-right', minX: 734, maxX: 1200, yaw: -68 }
  ];
  for (let x = 0; x <= width; x += 2) {
    const g = wallGeometryAt(x, width, height, false, null, null, 'entryway');
    assert.ok(g.yaw === 68 || g.yaw === 0 || g.yaw === -68, `Entryway x=${x} produced impossible intermediate yaw=${g.yaw}°`);
  }
  for (const plane of entrywayPlanes) {
    let prev = wallGeometryAt(plane.minX + 1, width, height, false, null, null, 'entryway');
    assert.equal(prev.wallId, plane.wallId);
    assert.equal(prev.yaw, plane.yaw);
    for (let x = plane.minX + 3; x <= plane.maxX - 1; x += 2) {
      const curr = wallGeometryAt(x, width, height, false, null, null, 'entryway');
      assert.equal(curr.wallId, plane.wallId);
      assert.equal(curr.yaw, plane.yaw);
      assert(Math.abs(curr.scale - prev.scale) < 0.05, `Entryway ${plane.wallId} scale jump at x=${x}`);
      prev = curr;
    }
  }
  assert.equal(wallGeometryAt(431, width, height, false, null, null, 'entryway').wallId, 'entryway-left');
  assert.equal(wallGeometryAt(432, width, height, false, null, null, 'entryway').wallId, 'entryway-back');
  assert.equal(wallGeometryAt(728, width, height, false, null, null, 'entryway').wallId, 'entryway-back');
  assert.equal(wallGeometryAt(729, width, height, false, null, null, 'entryway').wallId, 'entryway-right');

  // Dining: dining-center [312..762] & dining-right [964..1185], both 0°
  for (let x = 314; x <= 760; x += 8) {
    const g = wallGeometryAt(x, width, height, false, null, null, 'dining');
    assert.equal(g.wallId, 'dining-center');
    assert.equal(g.yaw, 0);
  }
  for (let x = 966; x <= 1183; x += 8) {
    const g = wallGeometryAt(x, width, height, false, null, null, 'dining');
    assert.equal(g.wallId, 'dining-right');
    assert.equal(g.yaw, 0);
  }
  assert.equal(wallGeometryAt(863, width, height, false, null, null, 'dining').wallId, 'dining-center');
  assert.equal(wallGeometryAt(864, width, height, false, null, null, 'dining').wallId, 'dining-right');
});

test('M4: Multi-wall floorMask segments into discrete planes across corners with within-plane scale smoothness', () => {
  const width = 1200, height = 800, floorHorizon = 510;
  const floorMask = buildTwoWallFloorMask(width, height, 420);
  const leftYaws = new Set();
  const backYaws = new Set();

  let prevLeft = wallGeometryAt(20, width, height, false, floorMask, floorHorizon, null);
  for (let x = 20; x <= 395; x += 2) {
    const g = wallGeometryAt(x, width, height, false, floorMask, floorHorizon, null);
    assert(g.yaw > 15, `Angled left custom wall at x=${x} must have positive yaw > 15°, got ${g.yaw}`);
    leftYaws.add(Math.round(g.yaw * 100) / 100);
    assert(Math.abs(g.scale - prevLeft.scale) < 0.05, `Custom left plane scale jump at x=${x}`);
    prevLeft = g;
  }
  assert.equal(leftYaws.size, 1, `Left angled plane must hold one discrete yaw, got ${[...leftYaws]}`);

  let prevBack = wallGeometryAt(445, width, height, false, floorMask, floorHorizon, null);
  for (let x = 445; x <= width - 20; x += 2) {
    const g = wallGeometryAt(x, width, height, false, floorMask, floorHorizon, null);
    assert.equal(g.yaw, 0, `Flat back custom wall at x=${x} must snap to 0° yaw, got ${g.yaw}`);
    backYaws.add(g.yaw);
    assert(Math.abs(g.scale - prevBack.scale) < 0.05, `Custom back plane scale jump at x=${x}`);
    prevBack = g;
  }
  assert.equal(backYaws.size, 1);

  // Near-corner points must snap strictly to either left plane yaw or 0° (never an intermediate blended yaw)
  const allowedYaw = [...leftYaws][0];
  for (let x = 396; x <= 444; x += 2) {
    const g = wallGeometryAt(x, width, height, false, floorMask, floorHorizon, null);
    assert.ok(
      Math.abs(g.yaw - allowedYaw) < 0.01 || g.yaw === 0,
      `Corner probe x=${x} produced blended intermediate yaw=${g.yaw}° (expected ${allowedYaw}° or 0°)`
    );
  }
});

test('M4: Canonical dining and entryway exclusion zones avoid doorways/molding/switches in findClearWallPosition and constrainPosition', () => {
  const portrait = picProducts.find(p => p.id === 'picture-portrait');

  const diningPos = findClearWallPosition({
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 400,
    windowZones: DINING_ZONES,
    product: portrait,
    presetId: 'dining'
  });
  const diningFrame = assertSinglePlaneContainment({
    x: diningPos.x,
    y: diningPos.y,
    product: portrait,
    presetId: 'dining',
    floorHorizon: 400,
    seamBands: [[762, 964]]
  }).fg;
  for (let zi = 0; zi < DINING_ZONES.length; zi++) {
    assert.equal(frameOverlapsPolygon(diningFrame, DINING_ZONES[zi].map(([x, y]) => ({ x, y }))), false, `Dining clear placement overlapped DINING_ZONES[${zi}]`);
  }

  const entrywayPos = findClearWallPosition({
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 392,
    windowZones: ENTRYWAY_ZONES,
    product: portrait,
    presetId: 'entryway'
  });
  const entrywayFrame = assertSinglePlaneContainment({
    x: entrywayPos.x,
    y: entrywayPos.y,
    product: portrait,
    presetId: 'entryway',
    floorHorizon: 392,
    seamBands: [[424, 438], [722, 734]]
  }).fg;
  for (let zi = 0; zi < ENTRYWAY_ZONES.length; zi++) {
    assert.equal(frameOverlapsPolygon(entrywayFrame, ENTRYWAY_ZONES[zi].map(([x, y]) => ({ x, y }))), false, `Entryway clear placement overlapped ENTRYWAY_ZONES[${zi}]`);
  }

  const pushedEntryway = constrainPosition({
    mode: 'picture',
    x: 460,
    y: 300,
    rect: computeProductDimensions({
      mode: 'picture',
      product: portrait,
      scaleValue: 100,
      x: 460,
      y: 300,
      canvasWidth: 1200,
      canvasHeight: 800,
      isSampleRoom: false,
      presetId: 'entryway'
    }),
    product: portrait,
    canvasWidth: 1200,
    canvasHeight: 800,
    isSampleRoom: false,
    floorHorizon: 392,
    windowZones: ENTRYWAY_ZONES,
    presetId: 'entryway'
  });
  const pushedEntrywayFg = assertSinglePlaneContainment({
    x: pushedEntryway.x,
    y: pushedEntryway.y,
    product: portrait,
    presetId: 'entryway',
    floorHorizon: 392,
    seamBands: [[424, 438], [722, 734]]
  }).fg;
  for (let zi = 0; zi < ENTRYWAY_ZONES.length; zi++) {
    assert.equal(frameOverlapsPolygon(pushedEntrywayFg, ENTRYWAY_ZONES[zi].map(([x, y]) => ({ x, y }))), false, `Pushed entryway overlapped ENTRYWAY_ZONES[${zi}]`);
  }

  const pushedDining = constrainPosition({
    mode: 'picture',
    x: 850,
    y: 260,
    rect: computeProductDimensions({
      mode: 'picture',
      product: portrait,
      scaleValue: 100,
      x: 850,
      y: 260,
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
    presetId: 'dining'
  });
  const pushedDiningFg = assertSinglePlaneContainment({
    x: pushedDining.x,
    y: pushedDining.y,
    product: portrait,
    presetId: 'dining',
    floorHorizon: 400,
    seamBands: [[762, 964]]
  }).fg;
  for (let zi = 0; zi < DINING_ZONES.length; zi++) {
    assert.equal(frameOverlapsPolygon(pushedDiningFg, DINING_ZONES[zi].map(([x, y]) => ({ x, y }))), false, `Pushed dining overlapped DINING_ZONES[${zi}]`);
  }
});
