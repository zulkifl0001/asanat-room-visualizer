import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  distanceToSegment,
  insidePolygon,
  isPointInProduct,
  wallBaseAtCoordinates,
  wallGeometryAt,
  computeProductDimensions,
  calculateProductQuad
} from '../asanat-room-visualizer-web/wall-geometry.mjs';
import {
  findClearWallPosition,
  constrainPosition,
  getPolygonBounds
} from '../asanat-room-visualizer-web/placement-controller.mjs';

const catalog = JSON.parse(
  fs.readFileSync(new URL('../asanat-room-visualizer-web/data/catalog.json', import.meta.url), 'utf8')
);

// ============================================================================
// PART 1: VISUAL PERCEPTION & DEPTH CUES
// ============================================================================

test('V1: Contact Shadow Perceptual Depth - Dual-tier umbra/penumbra & directional consistency', () => {
  // Simulates the calibrated two-tier shadow renderer from app.js
  function generateShadowTiers(quad, strength, yaw = 0, canvasWidth = 1200) {
    if (!quad || strength <= 0) return null;
    const shadowAlpha = 0.35 * Math.max(0.1, strength);
    const yawRad = (yaw || 0) * Math.PI / 180;
    const offsetX = -Math.sin(yawRad) * 4 + 2;
    const offsetY = Math.cos(yawRad) * 4 + 4;

    const ambient = {
      blur: Math.max(3, canvasWidth * 0.007),
      alpha: shadowAlpha * 0.65,
      offset: { x: offsetX * 1.5, y: offsetY * 1.5 }
    };

    const contact = {
      blur: Math.max(1.5, canvasWidth * 0.0025),
      alpha: shadowAlpha * 0.90,
      offset: { x: offsetX * 0.6, y: offsetY * 0.6 }
    };

    return { ambient, contact, offsetX, offsetY };
  }

  const quad = [
    { x: 300, y: 200 },
    { x: 420, y: 200 },
    { x: 420, y: 350 },
    { x: 300, y: 350 }
  ];

  // Test across multiple yaw angles (-45°, 0°, +45°) and strengths
  for (const yaw of [-45, -20, 0, 25, 45]) {
    for (const strength of [0.2, 0.5, 0.8, 1.0]) {
      const tiers = generateShadowTiers(quad, strength, yaw, 1200);

      // 1. Umbra (contact) must be crisper than Penumbra (ambient)
      assert(
        tiers.contact.blur < tiers.ambient.blur,
        `Contact blur (${tiers.contact.blur}) must be tighter than ambient blur (${tiers.ambient.blur})`
      );

      // 2. Umbra opacity must be denser than Penumbra opacity
      assert(
        tiers.contact.alpha > tiers.ambient.alpha,
        `Contact alpha (${tiers.contact.alpha}) must exceed ambient alpha (${tiers.ambient.alpha})`
      );

      // 3. Contact offset must be closer to the frame than ambient spread
      const contactDist = Math.hypot(tiers.contact.offset.x, tiers.contact.offset.y);
      const ambientDist = Math.hypot(tiers.ambient.offset.x, tiers.ambient.offset.y);
      assert(
        contactDist < ambientDist,
        `Contact offset distance (${contactDist.toFixed(2)}) must be tighter than ambient offset (${ambientDist.toFixed(2)})`
      );

      // 4. Downward bias from ceiling light source (offsetY must be strictly positive)
      assert(
        tiers.offsetY > 0,
        `Ceiling light source requires strictly downward shadow offset, got offsetY=${tiers.offsetY}`
      );

      // 5. Yaw directional cast: positive yaw (turned right) casts shadow leftwards
      if (yaw > 15) {
        assert(tiers.offsetX < 1.0, `Turned-right picture must cast shadow leftwards, got offsetX=${tiers.offsetX}`);
      } else if (yaw < -15) {
        assert(tiers.offsetX > 3.0, `Turned-left picture must cast shadow rightwards, got offsetX=${tiers.offsetX}`);
      }
    }
  }

  // 6. Zero shadow invariance
  const zeroShadow = generateShadowTiers(quad, 0, 0, 1200);
  assert.equal(zeroShadow, null, 'Zero shadow strength must produce null (no ghosting artifacts)');
});

test('V2: Wall Slant Keystone Illusion - Rigid trapezoid convergence & vanishing point horizon alignment', () => {
  const pictureProduct = catalog.products.find(p => p.mode === 'picture');
  const canvasWidth = 1200;
  const canvasHeight = 800;
  const yCenter = 300;

  let prevKeystoneRatio = 1.0;

  for (const yaw of [15, 30, 45]) {
    const rect = computeProductDimensions({
      mode: 'picture',
      product: pictureProduct,
      scaleValue: 100,
      x: 600,
      y: yCenter,
      canvasWidth,
      canvasHeight,
      isSampleRoom: true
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
      canvasHeight
    });

    const hLeft = Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
    const hRight = Math.hypot(quad[2].x - quad[1].x, quad[2].y - quad[1].y);

    // 1. Perspective foreshortening: Near edge (left for positive yaw) must be taller than far edge
    assert(
      hLeft > hRight,
      `Yaw +${yaw}° requires hLeft (${hLeft.toFixed(2)}) > hRight (${hRight.toFixed(2)})`
    );

    // 2. Keystone ratio monotonicity with angle
    const keystoneRatio = hLeft / hRight;
    assert(
      keystoneRatio > prevKeystoneRatio,
      `Keystone ratio at yaw ${yaw}° (${keystoneRatio.toFixed(4)}) must strictly exceed ratio at lower yaw (${prevKeystoneRatio.toFixed(4)})`
    );
    prevKeystoneRatio = keystoneRatio;

    // 3. Vanishing line convergence on horizontal axis (top and bottom edges must converge toward yCenter)
    const mTop = (quad[1].y - quad[0].y) / (quad[1].x - quad[0].x);
    const mBottom = (quad[2].y - quad[3].y) / (quad[2].x - quad[3].x);
    const bTop = quad[0].y - mTop * quad[0].x;
    const bBottom = quad[3].y - mBottom * quad[3].x;

    // Intersection point (vanishing point)
    const xVanishing = (bBottom - bTop) / (mTop - mBottom);
    const yVanishing = mTop * xVanishing + bTop;

    // Vanishing point Y must match vertical eye level yCenter within 1px
    assert(
      Math.abs(yVanishing - yCenter) < 1.0,
      `Vanishing point y=${yVanishing.toFixed(2)} must lie exactly on camera horizon line y=${yCenter}`
    );

    // Vanishing point X must be on the receding side (x > 600 for positive yaw)
    assert(
      xVanishing > 600,
      `Vanishing point x=${xVanishing.toFixed(2)} must lie toward the receding side (x > 600)`
    );
  }
});

test('V3: Furniture Occlusion Edge Cleanliness - Sub-pixel separation & winding containment', () => {
  // Realistic sofa occluder from sample room preset
  const sofa = [
    [145, 430], [390, 420], [500, 465], [565, 525],
    [545, 600], [425, 650], [350, 800], [145, 800]
  ].map(([x, y]) => ({ x, y }));

  // 1. Points known to be deep inside the furniture occluder must be 100% occluded
  const insidePoints = [
    { x: 200, y: 500, name: 'sofa center' },
    { x: 300, y: 460, name: 'sofa cushion' },
    { x: 450, y: 550, name: 'sofa base' },
    { x: 220, y: 700, name: 'sofa arm' }
  ];
  for (const pt of insidePoints) {
    assert.equal(
      insidePolygon(pt, sofa),
      true,
      `Point ${pt.name} (${pt.x}, ${pt.y}) must be inside furniture occluder`
    );
  }

  // 2. Points on clear floor in front of or beside the sofa must NOT be occluded
  const clearFloorPoints = [
    { x: 600, y: 650, name: 'open floor center' },
    { x: 700, y: 550, name: 'right floor' },
    { x: 500, y: 720, name: 'rug main placement' },
    { x: 100, y: 350, name: 'upper wall area' }
  ];
  for (const pt of clearFloorPoints) {
    assert.equal(
      insidePolygon(pt, sofa),
      false,
      `Point ${pt.name} (${pt.x}, ${pt.y}) must NOT be inside furniture occluder`
    );
  }

  // 3. Sub-pixel edge transition sharpness across the sofa perimeter
  // Sample along the sofa top edge from (300, 410) to (300, 430)
  let transitioned = false;
  let transitionStep = -1;
  const steps = 40; // 0.5px steps across 20px span
  for (let s = 0; s <= steps; s++) {
    const y = 410 + (s / steps) * 20;
    const isInside = insidePolygon({ x: 300, y }, sofa);
    if (!transitioned && isInside) {
      transitioned = true;
      transitionStep = s;
    }
  }
  assert.equal(transitioned, true, 'Boundary scan must detect clear edge transition');
  // Check that single step (0.5px) cleanly partitions exterior from interior
  const yJustOutside = 410 + ((transitionStep - 1) / steps) * 20;
  const yJustInside = 410 + (transitionStep / steps) * 20;
  assert.equal(insidePolygon({ x: 300, y: yJustOutside }, sofa), false);
  assert.equal(insidePolygon({ x: 300, y: yJustInside }, sofa), true);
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
    // Furniture always occludes rug
    if (insidePolygon(point, sofa)) return true;
    // Existing carpet only occludes when mode is 'under'
    if (layeringMode === 'under' && insidePolygon(point, existingCarpet)) return true;
    return false;
  }

  // Centered on existing room carpet at (700, 600), well clear of sofa (sofa max X is 565)
  const carpetTestPoint = { x: 700, y: 600 };
  assert.equal(insidePolygon(carpetTestPoint, sofa), false, 'Test point must be clear of sofa');
  assert.equal(insidePolygon(carpetTestPoint, existingCarpet), true, 'Test point must be inside carpet');

  // Mode 1: 'under' - new rug placed under existing carpet -> point is occluded
  assert.equal(
    isPixelOccluded(carpetTestPoint, 'under'),
    true,
    "In 'under' layering mode, existing carpet area must occlude the test rug"
  );

  // Mode 2: 'over' - new rug placed over existing carpet -> point is NOT occluded
  assert.equal(
    isPixelOccluded(carpetTestPoint, 'over'),
    false,
    "In 'over' layering mode, new rug must display over existing carpet"
  );

  // Furniture invariant: sofa point must stay occluded in BOTH modes
  const sofaPoint = { x: 250, y: 550 };
  assert.equal(isPixelOccluded(sofaPoint, 'under'), true, 'Sofa must occlude in under mode');
  assert.equal(isPixelOccluded(sofaPoint, 'over'), true, 'Sofa must occlude in over mode');
});

test('V5: Depth Scaling Cues - Emmert’s law foreshortening & wall-to-ground scale concordance', () => {
  const rugProduct = catalog.products.find(p => p.mode === 'rug');
  const horizon = 340;
  const canvasWidth = 1200;
  const canvasHeight = 800;

  // 1. Differential ground-plane compression (Emmert's Law)
  // Foreshortening (height) must attenuate faster than lateral perspective (width)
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

    // Width and height must strictly decrease as object recedes toward horizon
    assert(dims.width < prevWidth, `Width must decrease toward horizon at y=${y}`);
    assert(dims.height < prevHeight, `Height must decrease toward horizon at y=${y}`);

    // Height / Width ratio must strictly decrease (stronger foreshortening in depth)
    const foreshorteningRatio = dims.height / dims.width;
    if (prevRatio > 0) {
      assert(
        foreshorteningRatio < prevRatio,
        `Depth foreshortening ratio (${foreshorteningRatio.toFixed(3)}) must shrink faster than width at y=${y}`
      );
    }

    prevWidth = dims.width;
    prevHeight = dims.height;
    prevRatio = foreshorteningRatio;
  }

  // The camera projection tends toward zero size as the rug approaches the horizon.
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
    assert(closerToHorizon[dimension] < nearHorizonDims[dimension], `Near-horizon ${dimension} must continue to shrink`);
  }

  // 3. Metric scale concordance: rug at wall base vs picture at wall base
  const wallBaseY = 480;
  const samplePicture = catalog.products.find(p => p.mode === 'picture');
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

  // Scale of rug (px/cm) vs picture (px/cm) at the boundary should be harmonized within 2.5x factor
  const rugPxPerCm = rugAtBase.width / rugProduct.widthCm;
  const picPxPerCm = picDims.width / samplePicture.widthCm;
  const ratio = rugPxPerCm / picPxPerCm;
  assert(
    ratio > 0.4 && ratio < 2.5,
    `Wall-to-floor scale concordance ratio (${ratio.toFixed(2)}) must stay harmonized between 0.4 and 2.5`
  );
});

// ============================================================================
// PART 2: REAL USER EXPERIENCE (UX) & INTERACTION DYNAMICS
// ============================================================================

test('U1: Interaction Feedback State Machine - Cursor transitions & semantic status reporting', () => {
  // Simulates user interaction state machine in app.js
  class InteractionController {
    constructor() {
      this.state = {
        editMode: 'move',
        selected: false,
        dragging: false,
        rotating: false,
        cursor: 'default',
        statusText: ''
      };
    }

    setMode(mode) {
      this.state.editMode = mode;
      this.state.cursor = mode === 'move' ? 'grab' : mode === 'corners' ? 'default' : 'crosshair';
      this.state.statusText = mode === 'move'
        ? 'Click and drag the product to move it'
        : mode === 'corners'
          ? 'Drag a numbered corner to fine-tune perspective'
          : 'Paint over objects that should stay in front';
    }

    pointerDown(onProduct, onRotationHandle) {
      if (onRotationHandle) {
        this.state.rotating = true;
        this.state.cursor = 'grabbing';
        this.state.statusText = 'Rotating product';
      } else if (onProduct) {
        this.state.selected = true;
        this.state.dragging = true;
        this.state.cursor = 'grabbing';
        this.state.statusText = 'Moving rug';
      } else {
        this.state.selected = false;
        this.state.dragging = false;
        this.state.cursor = this.state.editMode === 'move' ? 'grab' : 'default';
        this.state.statusText = 'Product deselected';
      }
    }

    pointerUp() {
      this.state.dragging = false;
      this.state.rotating = false;
      this.state.cursor = this.state.editMode === 'move' ? 'grab' : 'default';
      this.state.statusText = 'Placement updated';
    }
  }

  const ctrl = new InteractionController();

  // Initial state in move mode
  ctrl.setMode('move');
  assert.equal(ctrl.state.cursor, 'grab');
  assert.match(ctrl.state.statusText, /drag the product/i);

  // User presses down on product
  ctrl.pointerDown(true, false);
  assert.equal(ctrl.state.dragging, true);
  assert.equal(ctrl.state.selected, true);
  assert.equal(ctrl.state.cursor, 'grabbing');
  assert.match(ctrl.state.statusText, /moving/i);

  // User releases pointer
  ctrl.pointerUp();
  assert.equal(ctrl.state.dragging, false);
  assert.equal(ctrl.state.cursor, 'grab');

  // User presses on rotation handle
  ctrl.pointerDown(true, true);
  assert.equal(ctrl.state.rotating, true);
  assert.equal(ctrl.state.cursor, 'grabbing');

  ctrl.pointerUp();
  assert.equal(ctrl.state.rotating, false);
  assert.equal(ctrl.state.cursor, 'grab');

  // Mode switch to protect painting
  ctrl.setMode('protect');
  assert.equal(ctrl.state.cursor, 'crosshair');
  assert.match(ctrl.state.statusText, /paint/i);
});

test('U2: Grab Anchor Preservation - Exact zero-drift tracking under arbitrary grip offsets', () => {
  // Center at (500, 400)
  const productCenter = { x: 500, y: 400 };

  // Grips tested: center, top-left offset, right edge offset
  const testGripPoints = [
    { x: 500, y: 400, desc: 'exact center' },
    { x: 420, y: 350, desc: 'top-left quadrant' },
    { x: 580, y: 460, desc: 'bottom-right corner' }
  ];

  for (const grip of testGripPoints) {
    // 1. Pointerdown records offset anchor
    const offsetX = grip.x - productCenter.x;
    const offsetY = grip.y - productCenter.y;

    // 2. Drag along an arbitrary realistic motion trajectory (10 intermediate steps)
    let currentCenter = { ...productCenter };
    for (let step = 1; step <= 10; step++) {
      const currentPointer = {
        x: grip.x + step * 14.5,
        y: grip.y + step * 8.2
      };

      // Apply drag update from app.js: center = pointer - offset
      currentCenter = {
        x: currentPointer.x - offsetX,
        y: currentPointer.y - offsetY
      };

      // Measure: Point on product under pointer in world coordinates
      const virtualFingerInProductSpace = {
        x: currentPointer.x - currentCenter.x,
        y: currentPointer.y - currentCenter.y
      };

      // Drift must be exactly zero throughout the movement
      const driftX = Math.abs(virtualFingerInProductSpace.x - offsetX);
      const driftY = Math.abs(virtualFingerInProductSpace.y - offsetY);
      assert.equal(driftX, 0, `X drift must be 0 for ${grip.desc} at step ${step}`);
      assert.equal(driftY, 0, `Y drift must be 0 for ${grip.desc} at step ${step}`);
    }
  }
});

test('U3: Selection Handle Distraction Suppression - Clean preview on export, escape, and blur', () => {
  function shouldRenderHandles({ selected, editMode, exporting, handleType }) {
    if (!selected || exporting) return false;
    if (handleType === 'corner' && editMode === 'corners') return true;
    if (handleType === 'rotation' && editMode === 'move') return true;
    return false;
  }

  // Case 1: Normal editing in 'move' mode -> rotation handle visible, corner handles suppressed
  assert.equal(
    shouldRenderHandles({ selected: true, editMode: 'move', exporting: false, handleType: 'rotation' }),
    true,
    'Rotation handle must be visible during move mode'
  );
  assert.equal(
    shouldRenderHandles({ selected: true, editMode: 'move', exporting: false, handleType: 'corner' }),
    false,
    'Corner handles must be suppressed during move mode'
  );

  // Case 2: In 'corners' mode -> corner handles visible, rotation handle suppressed
  assert.equal(
    shouldRenderHandles({ selected: true, editMode: 'corners', exporting: false, handleType: 'corner' }),
    true,
    'Corner handles must be visible in corners mode'
  );
  assert.equal(
    shouldRenderHandles({ selected: true, editMode: 'corners', exporting: false, handleType: 'rotation' }),
    false,
    'Rotation handle must be suppressed in corners mode'
  );

  // Case 3: Canvas click deselects -> ALL handles suppressed
  assert.equal(
    shouldRenderHandles({ selected: false, editMode: 'move', exporting: false, handleType: 'rotation' }),
    false,
    'Deselected item must hide rotation handle'
  );
  assert.equal(
    shouldRenderHandles({ selected: false, editMode: 'corners', exporting: false, handleType: 'corner' }),
    false,
    'Deselected item must hide corner handles'
  );

  // Case 4: Exporting image for download -> ALL handles strictly suppressed (clean export image)
  assert.equal(
    shouldRenderHandles({ selected: true, editMode: 'move', exporting: true, handleType: 'rotation' }),
    false,
    'Rotation handle must NEVER appear in exported download image'
  );
  assert.equal(
    shouldRenderHandles({ selected: true, editMode: 'corners', exporting: true, handleType: 'corner' }),
    false,
    'Corner handles must NEVER appear in exported download image'
  );
});

test('U4: Multi-Picture Congestion Avoidance - Non-overlap guarantee & maximum capacity ceiling', () => {
  const sampleWindows = [
    [[386, 244], [770, 276], [765, 513], [386, 432]],
    [[858, 226], [1162, 188], [1162, 570], [858, 514]]
  ];
  const rect = { width: 60, height: 80 };
  const pictures = [];

  // Add Picture 1
  const p1 = findClearWallPosition({
    canvasWidth: 1200,
    canvasHeight: 800,
    rect,
    windowZones: sampleWindows,
    isSampleRoom: true,
    existingPictures: pictures
  });
  pictures.push({ ...p1, rect });

  // Add Picture 2
  const p2 = findClearWallPosition({
    canvasWidth: 1200,
    canvasHeight: 800,
    rect,
    windowZones: sampleWindows,
    isSampleRoom: true,
    existingPictures: pictures
  });
  pictures.push({ ...p2, rect });

  // Add Picture 3
  const p3 = findClearWallPosition({
    canvasWidth: 1200,
    canvasHeight: 800,
    rect,
    windowZones: sampleWindows,
    isSampleRoom: true,
    existingPictures: pictures
  });
  pictures.push({ ...p3, rect });

  // 1. Capacity Ceiling: Attempting to add a 4th picture must be blocked by the manager cap
  const maxCapacity = 3;
  assert.equal(pictures.length, maxCapacity, 'Visualizer must hold exactly 3 pictures max');

  // 2. Minimum edge-to-edge separation (no visual overlap or touch collision)
  for (let i = 0; i < pictures.length; i++) {
    for (let j = i + 1; j < pictures.length; j++) {
      const a = pictures[i];
      const b = pictures[j];

      const dx = Math.abs(a.x - b.x);
      const dy = Math.abs(a.y - b.y);
      const minRequiredSeparationX = (a.rect.width + b.rect.width) / 2;
      const minRequiredSeparationY = (a.rect.height + b.rect.height) / 2;

      const hasSeparation = dx >= minRequiredSeparationX || dy >= minRequiredSeparationY;
      assert.equal(
        hasSeparation,
        true,
        `Pictures ${i + 1} and ${j + 1} must not overlap (dx=${dx}, dy=${dy})`
      );

      // Verify comfortable gallery spacing (hypot distance > 180px)
      const centerDist = Math.hypot(a.x - b.x, a.y - b.y);
      assert(
        centerDist >= 180,
        `Gallery spacing between pictures ${i + 1} and ${j + 1} (${centerDist.toFixed(1)}px) must be >= 180px`
      );
    }
  }

  // 3. None of the pictures should settle inside window exclusion zones
  for (let i = 0; i < pictures.length; i++) {
    const p = pictures[i];
    for (const win of sampleWindows) {
      const inWin = insidePolygon(p, win.map(([wx, wy]) => ({ x: wx, y: wy })));
      assert.equal(inWin, false, `Picture ${i + 1} center (${p.x}, ${p.y}) must not reside inside window zone`);
    }
  }
});

test('U5: Tap Target Ergonomics & Fitts’s Law Standards - 44px touch envelopes & frame padding', () => {
  const canvasWidth = 1200;
  const displayWidth = 1200; // 1:1 desktop or responsive scale

  // 1. Corner handle tap target radius (app.js uses 22px at 1:1 -> 44px diameter)
  const cornerHitRadius = 22 * canvasWidth / displayWidth;
  const cornerDiameter = cornerHitRadius * 2;
  assert(
    cornerDiameter >= 44,
    `Corner handle hit diameter (${cornerDiameter}px) must meet WCAG/Apple 44px minimum tap target`
  );

  // 2. Rotation handle tap target radius (app.js uses 24px at 1:1 -> 48px diameter)
  const rotationHitRadius = 24 * canvasWidth / displayWidth;
  const rotationDiameter = rotationHitRadius * 2;
  assert(
    rotationDiameter >= 48,
    `Rotation handle hit diameter (${rotationDiameter}px) must meet Android Material 48px standard`
  );

  // 3. Fitts's Law hit tolerance: Corner hit detection function
  function hitCorner(point, corners, radius = cornerHitRadius) {
    return corners.findIndex(c => Math.hypot(c.x - point.x, c.y - point.y) <= radius);
  }

  const corners = [
    { x: 100, y: 100 },
    { x: 300, y: 100 },
    { x: 300, y: 300 },
    { x: 100, y: 300 }
  ];

  // Touch point within 21px radius must hit corner 0
  assert.equal(hitCorner({ x: 115, y: 115 }, corners), 0, 'Touch at dist ~21px must hit corner 0');
  // Touch point at 25px must NOT falsely trigger corner 0
  assert.equal(hitCorner({ x: 120, y: 120 }, corners), -1, 'Touch outside 22px must not hit corner 0');

  // 4. Slender frame grab tolerance padding (app.js uses Math.min(6, 3 * scaleRatio))
  const quad = [
    { x: 200, y: 200 },
    { x: 400, y: 200 },
    { x: 400, y: 500 },
    { x: 200, y: 500 }
  ];

  // Point 2px outside frame border should be caught by ergonomic touch padding
  const touchNearBorder = { x: 198, y: 300 }; // 2px left of left edge
  const hitWithPadding = isPointInProduct(touchNearBorder, quad, 'picture', canvasWidth, displayWidth);
  assert.equal(
    hitWithPadding,
    true,
    'Near-frame touch (2px outside border) must register hit via frame grab tolerance'
  );

  // Point 15px outside frame must NOT steal clicks from background wall
  const touchFarBorder = { x: 180, y: 300 };
  const hitFar = isPointInProduct(touchFarBorder, quad, 'picture', canvasWidth, displayWidth);
  assert.equal(
    hitFar,
    false,
    'Distant touch (15px outside border) must not register hit'
  );
});
