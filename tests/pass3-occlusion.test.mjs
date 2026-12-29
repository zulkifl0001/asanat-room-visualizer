import assert from 'node:assert/strict';
import test from 'node:test';
import {
  carveHollowTableUnderside,
  filterSunlitFloorGlare,
  furnitureContactCrop,
  labelsFromResult,
  mergeDetailMasks,
  snapObjectBoundaries
} from '../asanat-room-visualizer-web/floor-mask.mjs';
import { refineLegs } from '../asanat-room-visualizer-web/leg-refinement.mjs';
import { detectRoom } from '../asanat-room-visualizer-web/detection-worker.js';

function makePixels(width, height, r = 120, g = 118, b = 115) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    pixels[i * 4] = r;
    pixels[i * 4 + 1] = g;
    pixels[i * 4 + 2] = b;
    pixels[i * 4 + 3] = 255;
  }
  return pixels;
}

function fillRect(arr, width, x0, y0, x1, y1, val) {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      arr[y * width + x] = val;
    }
  }
}

function fillPixelRect(pixels, width, x0, y0, x1, y1, rgb) {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const p = (y * width + x) * 4;
      pixels[p] = rgb[0];
      pixels[p + 1] = rgb[1];
      pixels[p + 2] = rgb[2];
      pixels[p + 3] = 255;
    }
  }
}

test('Room 05: heals interior sunlit concrete holes in blocked/unlabeled mask and strips detached concrete patches from carpets', () => {
  const w = 160;
  const h = 120;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const blocked = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 140, 138, 134);

  // 1. Unlabeled interior concrete hole (16x16 = 256px, ~1.33% of image < 2.5%) with meanLuma >= 155, meanChroma <= 45
  fillRect(mask, w, 40, 30, 56, 46, 0);
  fillPixelRect(pixels, w, 40, 30, 56, 46, [172, 170, 166]);

  // 2. Blocked interior concrete hole (14x14 = 196px, ~1.02% of image < 2.5%)
  fillRect(mask, w, 90, 30, 104, 44, 0);
  fillRect(blocked, w, 90, 30, 104, 44, 255);
  fillPixelRect(pixels, w, 90, 30, 104, 44, [164, 162, 160]);

  // 3. Window-masked hole must stay protected even if bright
  fillRect(mask, w, 20, 70, 34, 84, 0);
  fillRect(windows, w, 20, 70, 34, 84, 255);
  fillPixelRect(pixels, w, 20, 70, 34, 84, [215, 215, 212]);

  // 4. Dark interior hole must remain unhealed
  fillRect(mask, w, 120, 70, 134, 84, 0);
  fillPixelRect(pixels, w, 120, 70, 134, 84, [55, 48, 42]);

  // 5. Detached sunlit concrete patch falsely tagged in carpets (12x12 = 144px < 1.5% of floor)
  fillRect(carpets, w, 68, 76, 80, 88, 255);
  fillPixelRect(pixels, w, 68, 76, 80, 88, [182, 180, 175]);

  // 6. Real large warm carpet (> 1.5% of floor) must remain in carpets
  fillRect(carpets, w, 10, 92, 60, 114, 255);
  fillPixelRect(pixels, w, 10, 92, 60, 114, [185, 165, 135]);

  filterSunlitFloorGlare({ mask, blocked, objects, windows, carpets }, pixels, w, h);

  assert.equal(mask[38 * w + 48], 255, 'unlabeled concrete hole healed into floor mask');
  assert.equal(mask[37 * w + 97], 255, 'blocked concrete hole healed into floor mask');
  assert.equal(blocked[37 * w + 97], 0, 'healed concrete hole cleared from blocked');
  assert.equal(mask[77 * w + 27], 0, 'window hole must remain protected');
  assert.equal(mask[77 * w + 127], 0, 'dark interior hole must not be healed');
  assert.equal(carpets[82 * w + 74], 0, 'detached sunlit concrete patch stripped from carpets');
  assert.equal(mask[82 * w + 74], 255, 'stripped concrete patch remains valid floor');
  assert.equal(carpets[100 * w + 30], 255, 'real rug stays in carpets');
});

test('filterSunlitFloorGlare preserves light-grey objects (luma ~165) on darker warm wood floor', () => {
  const w = 120;
  const h = 100;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  // Darker warm oak floor [135, 92, 50] (luma ~97, chroma = 85 > 45)
  const pixels = makePixels(w, h, 135, 92, 50);

  // Light-grey furniture object (12x12 = 144px < 2.5%): [168, 165, 160] (luma ~165, chroma = 8 <= 20)
  fillRect(mask, w, 50, 40, 62, 52, 0);
  fillRect(objects, w, 50, 40, 62, 52, 255);
  fillPixelRect(pixels, w, 50, 40, 62, 52, [168, 165, 160]);

  filterSunlitFloorGlare({ mask, objects, windows }, pixels, w, h);

  assert.equal(objects[46 * w + 56], 255, 'light-grey object on darker warm wood floor stays in objects');
  assert.equal(mask[46 * w + 56], 0, 'light-grey object stays excluded from floor mask');
});

test('labelsFromResult and mergeDetailMasks track table labels exclusively in tables mask', () => {
  const w = 40;
  const h = 40;
  const mkSeg = (label, x0, y0, x1, y1) => {
    const data = new Uint8Array(w * h);
    fillRect(data, w, x0, y0, x1, y1, 255);
    return { label, mask: { width: w, height: h, channels: 1, data } };
  };
  const segs = [
    mkSeg('floor', 0, 20, 40, 40),
    mkSeg('coffee table', 4, 22, 14, 34),
    mkSeg('dining table', 16, 22, 24, 34),
    mkSeg('desk', 26, 22, 32, 34),
    mkSeg('sofa', 4, 10, 14, 19),
    mkSeg('bed', 16, 10, 24, 19),
    mkSeg('armchair', 26, 10, 32, 19),
    mkSeg('cabinet', 34, 10, 39, 19)
  ];
  const base = labelsFromResult(segs, w, h);
  assert.equal(base.tables[28 * w + 8], 1, 'coffee table tracked in tables');
  assert.equal(base.tables[28 * w + 20], 1, 'dining table tracked in tables');
  assert.equal(base.tables[28 * w + 29], 1, 'desk tracked in tables');
  assert.equal(base.tables[14 * w + 8], 0, 'sofa excluded from tables');
  assert.equal(base.tables[14 * w + 20], 0, 'bed excluded from tables');
  assert.equal(base.tables[14 * w + 29], 0, 'armchair excluded from tables');
  assert.equal(base.tables[14 * w + 36], 0, 'cabinet excluded from tables');

  const merged = mergeDetailMasks(base, [], w, h);
  assert.equal(merged.tables[28 * w + 8], 255, 'merged tables preserves coffee table');
  assert.equal(merged.tables[14 * w + 8], 0, 'merged tables excludes sofa');
  assert.equal(merged.objects[14 * w + 8], 255, 'sofa remains in objects');
});

test('Room 07: carveHollowTableUnderside reclaims hollow cavity under table while preserving legs, apron, and non-table furniture', () => {
  const w = 160;
  const h = 140;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const tables = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 200, 192, 180);

  // Floor in bottom half
  fillRect(mask, w, 0, 70, w, h, 255);

  // Lower-half walnut coffee table: x=25..95 (70px wide), y=78..126 (48px tall)
  // Upper tabletop + wooden apron (y=78..98)
  fillRect(objects, w, 25, 78, 95, 126, 255);
  fillRect(tables, w, 25, 78, 95, 126, 255);
  fillRect(mask, w, 25, 78, 95, 126, 0);
  fillPixelRect(pixels, w, 25, 78, 95, 98, [72, 48, 30]);
  // Left leg x=25..31, Right leg x=89..95 (y=98..126)
  fillPixelRect(pixels, w, 25, 98, 31, 126, [72, 48, 30]);
  fillPixelRect(pixels, w, 89, 98, 95, 126, [72, 48, 30]);
  // Shaded floor cavity between legs (x=31..89, y=99..126): matches visible floor closely
  fillPixelRect(pixels, w, 31, 99, 89, 126, [182, 174, 162]);

  // Sofa in lower half (NOT in tables): x=110..150, y=80..124, must NOT be carved
  fillRect(objects, w, 110, 80, 150, 124, 255);
  fillRect(mask, w, 110, 80, 150, 124, 0);
  fillPixelRect(pixels, w, 110, 80, 150, 100, [70, 55, 45]);
  fillPixelRect(pixels, w, 110, 100, 115, 124, [70, 55, 45]);
  fillPixelRect(pixels, w, 145, 100, 150, 124, [70, 55, 45]);
  fillPixelRect(pixels, w, 115, 100, 145, 124, [195, 188, 176]);

  carveHollowTableUnderside({ mask, objects, tables, carpets, windows }, pixels, w, h);

  // Tabletop & apron intact
  assert.equal(objects[88 * w + 60], 255, 'tabletop & apron stay in objects');
  assert.equal(mask[88 * w + 60], 0, 'tabletop & apron stay excluded from floor mask');
  // Left & right legs intact
  assert.equal(objects[112 * w + 28], 255, 'left table leg stays intact in objects');
  assert.equal(objects[112 * w + 92], 255, 'right table leg stays intact in objects');
  // Hollow underside cavity reclaimed into mask and cleared from objects
  assert.equal(mask[112 * w + 60], 255, 'hollow under-table cavity reclaimed into floor mask');
  assert.equal(objects[112 * w + 60], 0, 'hollow under-table cavity cleared from objects');
  // Non-table furniture (sofa) untouched
  assert.equal(objects[112 * w + 130], 255, 'non-table furniture is never carved');
  assert.equal(mask[112 * w + 130], 0);
});

test('carveHollowTableUnderside does not carve bright or colored objects tucked under a dark table on medium wood floor', () => {
  const w = 160;
  const h = 140;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const tables = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  // Medium wood floor [140, 110, 80]
  const pixels = makePixels(w, h, 140, 110, 80);
  fillRect(mask, w, 0, 70, w, h, 255);

  // Dark walnut table [50, 35, 25] at x=20..140, y=75..128
  fillRect(objects, w, 20, 75, 140, 128, 255);
  fillRect(tables, w, 20, 75, 140, 128, 255);
  fillRect(mask, w, 20, 75, 140, 128, 0);
  fillPixelRect(pixels, w, 20, 75, 140, 96, [50, 35, 25]);
  fillPixelRect(pixels, w, 20, 96, 26, 128, [50, 35, 25]);
  fillPixelRect(pixels, w, 134, 96, 140, 128, [50, 35, 25]);
  // Floor visible inside cavity on left/right sides, with a bright white basket [245, 245, 245] and blue box [40, 140, 210] tucked underneath
  fillPixelRect(pixels, w, 26, 97, 134, 128, [132, 104, 75]);
  fillPixelRect(pixels, w, 40, 104, 70, 126, [245, 245, 245]);
  fillPixelRect(pixels, w, 85, 104, 115, 126, [40, 140, 210]);

  carveHollowTableUnderside({ mask, objects, tables, carpets, windows }, pixels, w, h);

  // Actual floor cavity reclaimed
  assert.equal(mask[112 * w + 32], 255, 'real under-table wood cavity is reclaimed');
  assert.equal(objects[112 * w + 32], 0);
  // Tucked bright white basket and colored blue box remain protected in objects
  assert.equal(objects[114 * w + 55], 255, 'bright white object under dark table is not carved');
  assert.equal(mask[114 * w + 55], 0);
  assert.equal(objects[114 * w + 100], 255, 'colored blue box under dark table is not carved');
  assert.equal(mask[114 * w + 100], 0);
});

test('Room 08: low-contrast vertical-leg pass preserves pale birch legs on pale oak floor without notches', () => {
  const w = 140;
  const h = 150;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  // Pale oak floor [194, 176, 148] (luma ~178)
  const pixels = makePixels(w, h, 194, 176, 148);
  fillRect(mask, w, 0, 50, w, h, 255);

  // Pale birch leg (8px wide: x=50..58, y=40..120) [212, 198, 172] (luma ~199, step ~21 >= 9, colorDiff=0 <= 36)
  fillPixelRect(pixels, w, 50, 40, 58, 120, [212, 198, 172]);
  // Upper leg segmented in objects (y=40..68), lower tip segmented (y=90..120), leaving a notch (y=68..90)
  fillRect(objects, w, 50, 40, 58, 68, 255);
  fillRect(mask, w, 50, 40, 58, 68, 0);
  fillRect(objects, w, 50, 90, 58, 120, 255);
  fillRect(mask, w, 50, 90, 58, 120, 0);

  // Second pale birch leg (6px wide: x=92..98, y=40..115) segmented only in upper half (y=40..66)
  fillPixelRect(pixels, w, 92, 40, 98, 115, [210, 196, 170]);
  fillRect(objects, w, 92, 40, 98, 66, 255);
  fillRect(mask, w, 92, 40, 98, 66, 0);

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[78 * w + 54], 255, 'notch in pale birch leg is healed in objects');
  assert.equal(mask[78 * w + 54], 0, 'healed pale birch leg clears floor mask');
  assert.equal(objects[95 * w + 95], 255, 'free-standing pale birch leg continues downward cleanly');
  assert.equal(mask[95 * w + 95], 0);
  assert.equal(objects[95 * w + 88], 0, 'adjacent pale oak floor is not pulled into leg');
});

test('Room 06: tightened lateral bleed keeps dark shadow halos off thin dark/chrome spokes', () => {
  const w = 160;
  const h = 160;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 185, 185, 185);
  fillRect(mask, w, 0, 70, w, h, 255);

  // Thin dark/chrome spoke (1px core x=80) with soft dark shadow halo at x=79 and x=81
  for (let y = 50; y < 120; y++) {
    fillPixelRect(pixels, w, 80, y, 81, y + 1, [35, 35, 38]);
    // Shadow halo 20 luma lighter (luma ~55, colorDiff ~57 > 24, localLumaDiff=20 > 10)
    fillPixelRect(pixels, w, 79, y, 80, y + 1, [56, 56, 58]);
    fillPixelRect(pixels, w, 81, y, 82, y + 1, [56, 56, 58]);
    if (y < 70) {
      objects[y * w + 80] = 255;
    }
  }

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[85 * w + 80], 255, 'thin dark/chrome spoke core is recovered');
  assert.equal(objects[85 * w + 79], 0, 'left shadow halo is not pulled into objects');
  assert.equal(objects[85 * w + 81], 0, 'right shadow halo is not pulled into objects');
});

test('detectRoom pipeline integrates carveHollowTableUnderside after refineLegs', async () => {
  const w = 80;
  const h = 80;
  const pixels = makePixels(w, h, 195, 188, 178);
  // Table at x=20..60, y=42..72: dark wood top & legs, floor-colored hollow interior
  fillPixelRect(pixels, w, 20, 42, 60, 52, [65, 45, 30]);
  fillPixelRect(pixels, w, 20, 52, 26, 72, [65, 45, 30]);
  fillPixelRect(pixels, w, 54, 52, 60, 72, [65, 45, 30]);

  class RawImage {
    constructor(data, width, height, channels) {
      Object.assign(this, { data, width, height, channels });
    }
  }

  const detector = async image => {
    const floorData = new Uint8Array(image.width * image.height);
    const tableData = new Uint8Array(image.width * image.height);
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        if (y >= 36) floorData[y * image.width + x] = 255;
        if (x >= 20 && x < 60 && y >= 42 && y < 72) tableData[y * image.width + x] = 255;
      }
    }
    return [
      { label: 'floor', mask: { width: image.width, height: image.height, channels: 1, data: floorData } },
      { label: 'coffee table', mask: { width: image.width, height: image.height, channels: 1, data: tableData } }
    ];
  };

  const result = await detectRoom({ pixels, width: w, height: h }, { detector, RawImage }, () => {});
  assert.equal(result.objects[46 * w + 40], 255, 'tabletop stays in objects');
  assert.equal(result.objects[62 * w + 23], 255, 'table left leg stays in objects');
  assert.equal(result.objects[62 * w + 57], 255, 'table right leg stays in objects');
  assert.equal(result.mask[62 * w + 40], 255, 'hollow under-table cavity reclaimed by detectRoom');
  assert.equal(result.objects[62 * w + 40], 0, 'hollow under-table cavity cleared from objects by detectRoom');
});

test('Room 07: carveHollowTableUnderside reclaims multi-color shadowed Persian rug under warm-wood coffee table', () => {
  const w = 180;
  const h = 150;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const tables = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 175, 165, 150);

  fillRect(mask, w, 0, 70, w, h, 255);
  // Patterned Persian rug (navy, crimson, cream) across x=20..160, y=80..145
  const rugPalette = [[28, 36, 72], [138, 38, 42], [205, 195, 175]];
  for (let y = 80; y < 145; y++) {
    for (let x = 20; x < 160; x++) {
      carpets[y * w + x] = 255;
      const c = rugPalette[((x >> 2) + (y >> 2)) % 3];
      const p = (y * w + x) * 4;
      pixels[p] = c[0];
      pixels[p + 1] = c[1];
      pixels[p + 2] = c[2];
    }
  }

  // Warm-wood coffee table [140, 98, 58] at x=40..140, y=82..132
  fillRect(objects, w, 40, 82, 140, 132, 255);
  fillRect(tables, w, 40, 82, 140, 132, 255);
  fillRect(mask, w, 40, 82, 140, 132, 0);
  fillPixelRect(pixels, w, 40, 82, 140, 102, [140, 98, 58]);
  fillPixelRect(pixels, w, 40, 102, 47, 132, [140, 98, 58]);
  fillPixelRect(pixels, w, 133, 102, 140, 132, [140, 98, 58]);

  // Shadowed (0.68x) multi-color Persian rug inside cavity (x=47..133, y=103..132)
  for (let y = 103; y < 132; y++) {
    for (let x = 47; x < 133; x++) {
      const c = rugPalette[((x >> 2) + (y >> 2)) % 3];
      const p = (y * w + x) * 4;
      pixels[p] = Math.round(c[0] * 0.68);
      pixels[p + 1] = Math.round(c[1] * 0.68);
      pixels[p + 2] = Math.round(c[2] * 0.68);
    }
  }

  carveHollowTableUnderside({ mask, objects, tables, carpets, windows }, pixels, w, h);

  assert.equal(objects[92 * w + 90], 255, 'warm-wood tabletop and apron remain in objects');
  assert.equal(objects[118 * w + 43], 255, 'warm-wood left front leg remains in objects');
  assert.equal(objects[118 * w + 136], 255, 'warm-wood right front leg remains in objects');
  assert.equal(mask[118 * w + 90], 255, 'shadowed Persian rug cavity reclaimed into mask');
  assert.equal(objects[118 * w + 90], 0, 'shadowed Persian rug cavity cleared from objects');
  assert.equal(carpets[118 * w + 90], 255, 'reclaimed Persian rug cavity retains carpet label');
});

test('Room 05: mullion-crossed sunlit concrete notch (p80 >= 175, meanLuma 135..179) heals in mask and carpets', () => {
  const w = 240;
  const h = 180;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  // Neutral concrete floor [142, 140, 136]
  const pixels = makePixels(w, h, 142, 140, 136);

  // ~45x35px concrete keyhole cutout (44x24 = 1056px < 2.5% of 43200) crossed by dark mullion shadow bar
  // 70% sunlit concrete [195, 193, 189] (luma 193), 30% mullion bar [75, 73, 70] -> meanLuma ~157, p80 = 193 >= 175
  fillRect(mask, w, 96, 60, 140, 84, 0);
  fillRect(objects, w, 96, 60, 140, 84, 255);
  fillPixelRect(pixels, w, 96, 60, 140, 84, [195, 193, 189]);
  fillPixelRect(pixels, w, 110, 60, 123, 84, [75, 73, 70]);

  // Detached sunlit mullion patch falsely tagged in carpets (20x16 = 320px < 1.5% of floor)
  fillRect(carpets, w, 40, 110, 60, 126, 255);
  fillPixelRect(pixels, w, 40, 110, 60, 126, [192, 190, 186]);
  fillPixelRect(pixels, w, 47, 110, 53, 126, [78, 76, 74]);

  filterSunlitFloorGlare({ mask, objects, windows, carpets }, pixels, w, h);

  assert.equal(mask[72 * w + 102], 255, 'mullion-crossed sunlit concrete hole healed into floor mask');
  assert.equal(objects[72 * w + 102], 0, 'mullion-crossed concrete hole cleared from objects');
  assert.equal(carpets[118 * w + 44], 0, 'mullion-crossed concrete patch stripped from carpets');
});

test('Room 08: continuous pale-birch leg side-bite smoothing fills 1-5px concave notches', () => {
  const w = 140;
  const h = 140;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  // Pale oak floor [190, 172, 145]
  const pixels = makePixels(w, h, 190, 172, 145);
  fillRect(mask, w, 0, 30, w, h, 255);

  // Continuous 10px pale birch leg (x=60..70, y=35..125) [214, 200, 174]
  fillPixelRect(pixels, w, 60, 35, 70, 125, [214, 200, 174]);
  fillRect(objects, w, 60, 35, 70, 125, 255);
  fillRect(mask, w, 60, 35, 70, 125, 0);

  // Left 3px concave bite at y=70..74 (x=60..63 left in mask instead of objects)
  fillRect(objects, w, 60, 70, 63, 74, 0);
  fillRect(mask, w, 60, 70, 63, 74, 255);
  // Right 4px concave bite at y=92..95 (x=66..70 left in mask instead of objects)
  fillRect(objects, w, 66, 92, 70, 95, 0);
  fillRect(mask, w, 66, 92, 70, 95, 255);

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[72 * w + 61], 255, 'left concave side-bite on pale birch leg smoothed into objects');
  assert.equal(mask[72 * w + 61], 0, 'left concave side-bite cleared from floor mask');
  assert.equal(objects[93 * w + 68], 255, 'right concave side-bite on pale birch leg smoothed into objects');
  assert.equal(mask[93 * w + 68], 0, 'right concave side-bite cleared from floor mask');
  assert.equal(objects[72 * w + 57], 0, 'adjacent pale oak floor outside leg remains excluded from objects');
});

test('Room 06: bright chrome spoke trims floor halo and recovers compact dark caster at lower terminus', () => {
  const w = 180;
  const h = 180;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  // Medium floor [138, 136, 132]
  const pixels = makePixels(w, h, 138, 136, 132);
  fillRect(mask, w, 0, 60, w, h, 255);

  // Bright chrome spoke (1px core at x=90, y=50..92) [225, 226, 228] with floor halo [162, 160, 156] at x=89,91
  for (let y = 50; y < 92; y++) {
    fillPixelRect(pixels, w, 89, y, 90, y + 1, [162, 160, 156]);
    fillPixelRect(pixels, w, 90, y, 91, y + 1, [225, 226, 228]);
    fillPixelRect(pixels, w, 91, y, 92, y + 1, [162, 160, 156]);
    if (y < 70) {
      objects[y * w + 90] = 255;
      mask[y * w + 90] = 0;
    }
  }
  // Compact dark caster wheel at lower terminus (x=88..93, y=92..98) [36, 36, 38]
  fillPixelRect(pixels, w, 88, 92, 93, 98, [36, 36, 38]);

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[80 * w + 90], 255, 'bright chrome spoke core recovered');
  assert.equal(objects[80 * w + 89], 0, 'chrome spoke left floor halo trimmed');
  assert.equal(objects[80 * w + 91], 0, 'chrome spoke right floor halo trimmed');
  assert.equal(objects[95 * w + 90], 255, 'compact dark caster blob recovered at spoke terminus');
  assert.equal(mask[95 * w + 90], 0);
});

test('Room 05/09: peels sunlit bare-concrete protrusion attached to real rug and strips standalone bright neutral concrete false carpets', () => {
  const w = 240;
  const h = 180;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  // Shaded neutral concrete floor [138, 136, 133]
  const pixels = makePixels(w, h, 138, 136, 133);

  // Real warm-beige woven sofa rug (x=20..100, y=70..150): [172, 148, 118] with +/-12 weave texture
  fillRect(carpets, w, 20, 70, 100, 150, 255);
  for (let y = 70; y < 150; y++) {
    for (let x = 20; x < 100; x++) {
      const d = ((x + y) & 1) ? 12 : -12;
      const p = (y * w + x) * 4;
      pixels[p] = 172 + d;
      pixels[p + 1] = 148 + d;
      pixels[p + 2] = 118 + d;
    }
  }
  // Attached sunlit concrete protrusion merged into carpet component (x=100..150, y=75..120): [194, 192, 188]
  fillRect(carpets, w, 100, 75, 150, 120, 255);
  fillPixelRect(pixels, w, 100, 75, 150, 120, [194, 192, 188]);

  // Standalone >1.5% (<12%) sunlit bare-concrete false carpet component (x=175..225, y=40..90 = 2500px, ~5.8% of floor)
  fillRect(carpets, w, 175, 40, 225, 90, 255);
  fillPixelRect(pixels, w, 175, 40, 225, 90, [202, 200, 196]);

  filterSunlitFloorGlare({ mask, objects, windows, carpets }, pixels, w, h);

  assert.equal(carpets[110 * w + 60], 255, 'real warm-beige woven sofa rug stays in carpets');
  assert.equal(carpets[95 * w + 125], 0, 'attached sunlit concrete protrusion peeled from carpets');
  assert.equal(carpets[65 * w + 200], 0, 'standalone bright neutral concrete false carpet stripped');
  assert.equal(mask[95 * w + 125], 255, 'peeled protrusion remains valid floor');
});

test('Room 07: carveHollowTableUnderside detects apron drop row and carves deeper-shadowed cavity under brighter oak apron', () => {
  const w = 180;
  const h = 160;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const tables = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 145, 120, 105);

  fillRect(mask, w, 0, 70, w, h, 255);
  // Exposed rug [123, 93, 83]
  fillRect(carpets, w, 15, 95, 165, 155, 255);
  fillPixelRect(pixels, w, 15, 95, 165, 155, [123, 93, 83]);

  // Oak coffee table: tabletop & apron y=78..106 (width 110: x=35..145), rgb [165, 129, 97]
  fillRect(objects, w, 35, 78, 145, 106, 255);
  fillRect(tables, w, 35, 78, 145, 106, 255);
  fillRect(mask, w, 35, 78, 145, 106, 0);
  fillPixelRect(pixels, w, 35, 78, 145, 106, [165, 129, 97]);

  // Below apron (y=106..140): left leg x=35..43, right leg x=137..145, center already open x=43..95,
  // upper-right ~20% deeper-shadowed cavity stuck in objects (x=95..137, y=106..126) with rgb [118, 81, 57]
  fillRect(objects, w, 35, 106, 43, 140, 255);
  fillRect(tables, w, 35, 106, 43, 140, 255);
  fillRect(mask, w, 35, 106, 43, 140, 0);
  fillPixelRect(pixels, w, 35, 106, 43, 140, [152, 116, 86]);

  fillRect(objects, w, 137, 106, 145, 140, 255);
  fillRect(tables, w, 137, 106, 145, 140, 255);
  fillRect(mask, w, 137, 106, 145, 140, 0);
  fillPixelRect(pixels, w, 137, 106, 145, 140, [152, 116, 86]);

  fillRect(objects, w, 95, 106, 137, 126, 255);
  fillRect(tables, w, 95, 106, 137, 126, 255);
  fillRect(mask, w, 95, 106, 137, 126, 0);
  fillPixelRect(pixels, w, 95, 106, 137, 126, [118, 81, 57]);

  carveHollowTableUnderside({ mask, objects, tables, carpets, windows }, pixels, w, h);

  assert.equal(objects[92 * w + 90], 255, 'oak tabletop and apron remain in objects');
  assert.equal(objects[122 * w + 39], 255, 'left oak leg remains intact');
  assert.equal(objects[122 * w + 141], 255, 'right oak leg remains intact');
  assert.equal(mask[115 * w + 115], 255, 'deeper-shadowed cavity right under apron reclaimed into mask');
  assert.equal(objects[115 * w + 115], 0, 'deeper-shadowed cavity cleared from objects');
});

test('Room 08: tapered slanted pale-birch leg with severe 1px pinch bridges cleanly without grabbing dark rug', () => {
  const w = 160;
  const h = 160;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  // Dark rug background [75, 68, 62]
  const pixels = makePixels(w, h, 75, 68, 62);
  fillRect(mask, w, 0, 30, w, h, 255);
  fillRect(carpets, w, 0, 30, w, h, 255);

  // Slanted tapered pale birch leg [212, 198, 172] from y=40..124, slanting left & tapering 14px -> 10px
  for (let y = 40; y < 124; y++) {
    const t = (y - 40) / 84;
    const xL = Math.round(80 - t * 12);
    const xR = Math.round(94 - t * 16);
    fillPixelRect(pixels, w, xL, y, xR + 1, y + 1, [212, 198, 172]);
    // Clean upper anchor y=40..72, clean lower anchor y=94..124, pinched to 1px at y=72..94
    if (y < 72 || y >= 94) {
      fillRect(objects, w, xL, y, xR + 1, y + 1, 255);
      fillRect(mask, w, xL, y, xR + 1, y + 1, 0);
      fillRect(carpets, w, xL, y, xR + 1, y + 1, 0);
    } else {
      objects[y * w + xL + 1] = 255;
      mask[y * w + xL + 1] = 0;
      carpets[y * w + xL + 1] = 0;
    }
  }

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[83 * w + 75], 255, 'pinched pale-birch leg interior bridged into objects');
  assert.equal(mask[83 * w + 75], 0, 'pinched pale-birch leg cleared from floor mask');
  assert.equal(objects[83 * w + 65], 0, 'dark rug outside tapered leg remains excluded from objects');
});

test('Room 06: angled chrome spoke recovers caster wheel offset within dx [-6,6], dy [0,8]', () => {
  const w = 180;
  const h = 180;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 140, 138, 134);
  fillRect(mask, w, 0, 60, w, h, 255);

  for (let y = 50; y < 90; y++) {
    fillPixelRect(pixels, w, 90, y, 91, y + 1, [225, 226, 228]);
    if (y < 70) {
      objects[y * w + 90] = 255;
      mask[y * w + 90] = 0;
    }
  }
  // Caster offset by dx=+4, dy=+4 from terminus (90, 89) -> centered around x=94..99, y=93..99
  fillPixelRect(pixels, w, 94, 93, 99, 99, [36, 36, 38]);

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[96 * w + 96], 255, 'offset compact dark caster wheel recovered');
  assert.equal(mask[96 * w + 96], 0);
});

test('filterSunlitFloorGlare preserves woven and large flat ivory/light-grey rugs on neutral concrete floor', () => {
  const w = 240;
  const h = 180;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  // Neutral grey concrete floor [138, 136, 133]
  const pixels = makePixels(w, h, 138, 136, 133);

  // 1. Woven ivory/light-grey rug (60x60 = 3600px, ~8.3% of floor < 12%) [200, 198, 194] +/- 14 weave
  fillRect(carpets, w, 20, 40, 80, 100, 255);
  for (let y = 40; y < 100; y++) {
    for (let x = 20; x < 80; x++) {
      const d = ((x + y) & 1) ? 14 : -14;
      const p = (y * w + x) * 4;
      pixels[p] = 200 + d;
      pixels[p + 1] = 198 + d;
      pixels[p + 2] = 194 + d;
    }
  }

  // 2. Large flat ivory/light-grey rug (120x80 = 9600px, ~22.2% of floor >= 15%) [204, 202, 198]
  fillRect(carpets, w, 100, 80, 220, 160, 255);
  fillPixelRect(pixels, w, 100, 80, 220, 160, [204, 202, 198]);

  filterSunlitFloorGlare({ mask, objects, windows, carpets }, pixels, w, h);

  assert.equal(carpets[70 * w + 50], 255, 'woven ivory/light-grey rug preserved in carpets');
  assert.equal(carpets[120 * w + 160], 255, 'large flat ivory/light-grey rug preserved in carpets');
});

test('Room 09: strips bright low-texture sunlit glare false carpets on warm golden oak floor (bareChroma ~70)', () => {
  const w = 240;
  const h = 180;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  // Warm golden oak floor [188, 150, 118] -> bareChroma = 70 (> 42), bareLuma ~156
  const pixels = makePixels(w, h, 188, 150, 118);

  // Patch 1: smooth sunlit oak glare [172, 165, 151] (meanLuma ~165, chroma 21, ~3% of floor)
  fillRect(carpets, w, 140, 20, 180, 52, 255);
  fillPixelRect(pixels, w, 140, 20, 180, 52, [172, 165, 151]);

  // Patch 2: blown-out sunlit floor [216, 215, 211] (meanLuma ~215, chroma 5, ~2% of floor)
  fillRect(carpets, w, 120, 90, 160, 112, 255);
  fillPixelRect(pixels, w, 120, 90, 160, 112, [216, 215, 211]);

  filterSunlitFloorGlare({ mask, objects, windows, carpets }, pixels, w, h);

  assert.equal(carpets[36 * w + 160], 0, 'sunlit glare patch 1 on warm oak stripped from carpets');
  assert.equal(carpets[100 * w + 140], 0, 'blown-out sunlit patch 2 on warm oak stripped from carpets');
});

test('Room 05: narrow-peninsula trim removes residual 6x6 concrete micro-nick while preserving textured sofa rug', () => {
  const w = 180;
  const h = 140;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 138, 136, 133);

  // Textured warm-beige sofa rug (x=20..80, y=50..110)
  fillRect(carpets, w, 20, 50, 80, 110, 255);
  for (let y = 50; y < 110; y++) {
    for (let x = 20; x < 80; x++) {
      const d = ((x + y) & 1) ? 10 : -10;
      const p = (y * w + x) * 4;
      pixels[p] = 172 + d;
      pixels[p + 1] = 148 + d;
      pixels[p + 2] = 118 + d;
    }
  }
  // 6x6 sunlit concrete micro-nick protruding from right edge (x=80..86, y=70..76) [175, 173, 170]
  fillRect(carpets, w, 80, 70, 86, 76, 255);
  fillPixelRect(pixels, w, 80, 70, 86, 76, [175, 173, 170]);

  filterSunlitFloorGlare({ mask, objects, windows, carpets }, pixels, w, h);

  assert.equal(carpets[80 * w + 50], 255, 'textured sofa rug preserved');
  assert.equal(carpets[73 * w + 83], 0, 'residual 6x6 concrete micro-nick trimmed from carpets');
});

test('Room 07-over: pixel-luminance apron detection carves solid table mask right up to apron underside and fills interior speckles', () => {
  const w = 180;
  const h = 160;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const tables = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 145, 120, 105);

  fillRect(mask, w, 0, 70, w, h, 255);
  fillRect(carpets, w, 15, 95, 165, 155, 255);
  fillPixelRect(pixels, w, 15, 95, 165, 155, [123, 93, 83]);

  // Completely solid SegFormer table box x=35..145, y=75..145 (70px tall; bottom 55% would start at y=106,
  // but actual sunlit wooden apron ends at y=97, so y=98..106 is upper 13% under-apron shadow cavity!)
  fillRect(objects, w, 35, 75, 145, 145, 255);
  fillRect(tables, w, 35, 75, 145, 145, 255);
  fillRect(mask, w, 35, 75, 145, 145, 0);
  fillPixelRect(pixels, w, 35, 75, 145, 97, [165, 129, 97]);
  // Front legs x=35..43 and x=137..145
  fillPixelRect(pixels, w, 35, 97, 43, 145, [152, 116, 86]);
  fillPixelRect(pixels, w, 137, 97, 145, 145, [152, 116, 86]);
  // Under-table shadowed rug cavity (y=97..145, x=43..137) with a small dark mottled speckle at x=85..93, y=110..118
  fillPixelRect(pixels, w, 43, 97, 137, 145, [112, 78, 56]);
  fillPixelRect(pixels, w, 85, 110, 93, 118, [45, 32, 24]);

  carveHollowTableUnderside({ mask, objects, tables, carpets, windows }, pixels, w, h);

  assert.equal(objects[88 * w + 90], 255, 'wooden tabletop/apron remains in objects');
  assert.equal(objects[120 * w + 39], 255, 'left front oak leg remains solid');
  assert.equal(objects[120 * w + 141], 255, 'right front oak leg remains solid');
  assert.equal(mask[101 * w + 90], 255, 'high under-apron cavity (y=101, above 55% cutoff) carved via luminance apron detection');
  assert.equal(mask[114 * w + 89], 255, 'small dark mottled speckle inside cavity filled');
  assert.equal(objects[114 * w + 89], 0);
});

test('Room 08: gradual tapering birch leg without 1-row cliff bridges severe pinch and fills slanted 7px bite', () => {
  const w = 160;
  const h = 160;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 75, 68, 62);
  fillRect(mask, w, 0, 30, w, h, 255);
  fillRect(carpets, w, 0, 30, w, h, 255);

  // Leg 1: gradually tapers from 20px (y=40..64) down through 18->16->13->1px pinch (y=65..88) -> 14px (y=89..120)
  for (let y = 40; y < 120; y++) {
    const xL = 30;
    const xR = Math.round(50 - (y - 40) * 0.08);
    fillPixelRect(pixels, w, xL, y, xR + 1, y + 1, [212, 198, 172]);
    let segR = xR;
    if (y >= 64 && y < 74) segR = xR - Math.round((y - 63) * 0.8);
    else if (y >= 74 && y < 86) segR = xL + 1;
    else if (y >= 86 && y < 89) segR = xL + 7;
    fillRect(objects, w, xL, y, segR + 1, y + 1, 255);
    fillRect(mask, w, xL, y, segR + 1, y + 1, 0);
    fillRect(carpets, w, xL, y, segR + 1, y + 1, 0);
  }

  // Leg 2: slanted continuous leg with a 7px side-bite at y=78..85
  for (let y = 40; y < 120; y++) {
    const xL = Math.round(100 - (y - 40) * 0.15);
    const xR = xL + 15;
    fillPixelRect(pixels, w, xL, y, xR + 1, y + 1, [212, 198, 172]);
    const bite = (y >= 78 && y < 85) ? 7 : 0;
    fillRect(objects, w, xL, y, xR - bite + 1, y + 1, 255);
    fillRect(mask, w, xL, y, xR - bite + 1, y + 1, 0);
    fillRect(carpets, w, xL, y, xR - bite + 1, y + 1, 0);
  }

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[80 * w + 40], 255, 'gradual-taper severe pinch bridged cleanly');
  assert.equal(mask[80 * w + 40], 0);
  assert.equal(objects[81 * w + 106], 255, 'slanted 7px side-bite filled cleanly');
  assert.equal(mask[81 * w + 106], 0);
});

test('Room 06: recoverChromeCasters recovers compact dark caster adjacent to horizontal chrome spoke', () => {
  const w = 180;
  const h = 180;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 140, 138, 134);
  fillRect(mask, w, 0, 60, w, h, 255);

  // Nearly horizontal chrome spoke in lower half (y=112..116, x=90..135) already in objects
  fillRect(objects, w, 90, 112, 135, 116, 255);
  fillPixelRect(pixels, w, 90, 112, 135, 116, [220, 222, 224]);
  // Compact dark caster wheel (x=134..142, y=114..122, 64px, aspect=1.0) [35, 35, 38]
  fillPixelRect(pixels, w, 134, 114, 142, 122, [35, 35, 38]);

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[118 * w + 138], 255, 'dark caster wheel next to horizontal chrome spoke recovered');
  assert.equal(mask[118 * w + 138], 0);
});

test('Room 08: Pass A rejects flared wider foot blobs so leg-base boot blobs never form', () => {
  const w = 140;
  const h = 150;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 200, 185, 160);
  fillRect(mask, w, 0, 30, w, h, 255);

  // Upper slender leg: 10px wide (x=66..76, y=40..90), pinched to 5px (x=66..71, y=90..112),
  // then flared wider 17px foot blob at y=112..120 (x=54..71) [205, 190, 165] (within 42 colorDiff!)
  fillPixelRect(pixels, w, 54, 40, 76, 120, [205, 190, 165]);
  fillRect(objects, w, 66, 40, 76, 90, 255);
  fillRect(mask, w, 66, 40, 76, 90, 0);
  fillRect(objects, w, 66, 90, 71, 112, 255);
  fillRect(mask, w, 66, 90, 71, 112, 0);
  fillRect(objects, w, 54, 112, 71, 120, 255);
  fillRect(mask, w, 54, 112, 71, 120, 0);

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[100 * w + 58], 0, 'flared wider foot blob must not create diagonal leg-base boot blob');
  assert.equal(mask[100 * w + 58], 255);
});

test('Room 05: Pass 1 concrete peel preserves smooth bright warm-beige sofa rug (chroma 26..34)', () => {
  const w = 220;
  const h = 160;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  // Neutral concrete floor [138, 136, 133]
  const pixels = makePixels(w, h, 138, 136, 133);

  // Smooth warm-beige sofa rug [195, 182, 165] (chroma = 30 in 26..34, luma ~183)
  fillRect(carpets, w, 20, 60, 100, 140, 255);
  fillPixelRect(pixels, w, 20, 60, 100, 140, [195, 182, 165]);

  // Attached neutral grey concrete glare protrusion [190, 188, 185] (chroma = 5 <= 22)
  fillRect(carpets, w, 100, 65, 145, 105, 255);
  fillPixelRect(pixels, w, 100, 65, 145, 105, [190, 188, 185]);

  filterSunlitFloorGlare({ mask, objects, windows, carpets }, pixels, w, h);

  assert.equal(carpets[100 * w + 60], 255, 'warm-beige sofa rug (chroma 30) stays 100% in carpets');
  assert.equal(carpets[85 * w + 122], 0, 'neutral grey concrete glare protrusion (chroma 5) peeled');
});

test('Room 09: floorMatchRatio >= 0.75 strips sunlit bare-floor false carpets even when bordering wall/corner', () => {
  const w = 240;
  const h = 180;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  // Warm golden oak floor [188, 150, 118]
  const pixels = makePixels(w, h, 188, 150, 118);

  // Wall exclusion on top (y=0..40) and right (x=190..240) so >55% of patch perimeter touches non-floor
  fillRect(mask, w, 0, 0, w, 40, 0);
  fillRect(mask, w, 190, 0, w, h, 0);

  // Sunlit patch touching top & right walls (x=155..190, y=40..95): [172, 165, 151] (luma 165, chroma 21)
  fillRect(carpets, w, 155, 40, 190, 95, 255);
  fillPixelRect(pixels, w, 155, 40, 190, 95, [172, 165, 151]);

  filterSunlitFloorGlare({ mask, objects, windows, carpets }, pixels, w, h);

  assert.equal(carpets[65 * w + 172], 0, 'wall-adjacent sunlit false carpet stripped via floorMatchRatio >= 0.75');
});

test('Room 07-over (upperLuma - 12) and Room 06 (luma >= 125 chrome + luma <= 95 caster) threshold nudges', () => {
  // 1. Room 07-over: upperLuma ~133, speckle luma ~119 (<= 133 - 12 = 121, > 133 - 18 = 115)
  const w = 180;
  const h = 160;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const tables = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 145, 120, 105);
  fillRect(mask, w, 0, 70, w, h, 255);
  fillRect(carpets, w, 15, 95, 165, 155, 255);
  fillPixelRect(pixels, w, 15, 95, 165, 155, [123, 93, 83]);

  fillRect(objects, w, 35, 75, 145, 145, 255);
  fillRect(tables, w, 35, 75, 145, 145, 255);
  fillRect(mask, w, 35, 75, 145, 145, 0);
  fillPixelRect(pixels, w, 35, 75, 145, 97, [165, 129, 97]);
  fillPixelRect(pixels, w, 35, 97, 43, 145, [152, 116, 86]);
  fillPixelRect(pixels, w, 137, 97, 145, 145, [152, 116, 86]);
  fillPixelRect(pixels, w, 43, 97, 137, 145, [112, 78, 56]);
  // Mildly shaded interior speckle [134, 115, 105] (luma ~118.4, <= 133.1 - 12 = 121.1)
  fillPixelRect(pixels, w, 122, 102, 132, 110, [134, 115, 105]);

  carveHollowTableUnderside({ mask, objects, tables, carpets, windows }, pixels, w, h);
  assert.equal(mask[106 * w + 127], 255, 'upper-right mild-shadow speckle reclaimed with upperLuma - 12');

  // 2. Room 06: muted chrome (luma 130 >= 125) + dark-grey caster (luma 88 <= 95)
  const cw = 160;
  const ch = 160;
  const cmask = new Uint8ClampedArray(cw * ch);
  const cobjs = new Uint8ClampedArray(cw * ch);
  const ccarp = new Uint8ClampedArray(cw * ch);
  const cwin = new Uint8ClampedArray(cw * ch);
  const cpix = makePixels(cw, ch, 165, 162, 158);
  fillRect(cmask, cw, 0, 50, cw, ch, 255);
  fillRect(cobjs, cw, 70, 100, 115, 104, 255);
  fillRect(cmask, cw, 70, 100, 115, 104, 0);
  fillPixelRect(cpix, cw, 70, 100, 115, 104, [130, 131, 132]);
  fillPixelRect(cpix, cw, 114, 102, 122, 110, [88, 88, 90]);

  refineLegs({ mask: cmask, objects: cobjs, carpets: ccarp, windows: cwin }, cpix, cw, ch);
  assert.equal(cobjs[106 * cw + 118], 255, 'medium-dark caster (luma 88) recovered next to muted chrome (luma 130)');
});

test('P1: mergeDetailMasks strips coarse base.objects skirts inside sharp zoomed detail crops while preserving missed narrow legs', () => {
  const w = 640;
  const h = 480;
  const size = w * h;
  const base = {
    floor: new Uint8Array(size).fill(1),
    carpets: new Uint8Array(size),
    windows: new Uint8Array(size),
    objects: new Uint8Array(size),
    observed: new Uint8Array(size).fill(1),
  };
  // Coarse base sofa with a 10px coarse skirt (x=100..220, y=200..310) + missed narrow leg at x=420..424, y=260..340
  fillRect(base.objects, w, 100, 200, 220, 310, 1);
  fillRect(base.floor, w, 100, 200, 220, 310, 0);
  fillRect(base.objects, w, 420, 260, 424, 340, 1);
  fillRect(base.floor, w, 420, 260, 424, 340, 0);

  const crop = { x: 0, y: 120, w: 640, h: 360 };
  const cropLabels = {
    floor: new Uint8Array(crop.w * crop.h).fill(1),
    carpets: new Uint8Array(crop.w * crop.h),
    windows: new Uint8Array(crop.w * crop.h),
    objects: new Uint8Array(crop.w * crop.h),
    observed: new Uint8Array(crop.w * crop.h).fill(1),
  };
  // Crisp crop sofa stops at y=300 (leaving y=300..310 coarse skirt as floor!) and misses narrow leg at x=420..424
  fillRect(cropLabels.objects, crop.w, 100, 200 - crop.y, 220, 300 - crop.y, 1);
  fillRect(cropLabels.floor, crop.w, 100, 200 - crop.y, 220, 300 - crop.y, 0);

  const merged = mergeDetailMasks(base, [{ crop, labels: cropLabels }], w, h);

  assert.equal(merged.objects[290 * w + 160], 255, 'crisp crop furniture preserved');
  assert.equal(merged.objects[305 * w + 160], 0, 'coarse 5px base.objects skirt stripped within 14px of crop furniture');
  assert.equal(merged.mask[305 * w + 160], 255, 'stripped skirt reclaimed as floor');
  assert.equal(merged.objects[300 * w + 422], 255, 'narrow leg >14px from crop objects stays preserved from base');
});

test('P1b: trimSlenderLegFootFlares trims convex floor-matching foot flares while keeping clean leg shaft intact', () => {
  const w = 140;
  const h = 160;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 200, 185, 160);
  fillRect(mask, w, 0, 30, w, h, 255);

  // Clean 8px upper leg shaft (x=66..74, y=40..90) in birch [160, 130, 95]
  fillPixelRect(pixels, w, 66, 40, 74, 104, [160, 130, 95]);
  fillRect(objects, w, 66, 40, 74, 90, 255);
  fillRect(mask, w, 66, 40, 74, 90, 0);

  // Flared boot blob in bottom 14px (y=90..104, x=56..84, width=28 > 8*1.25+2=12) where outer pixels match bare floor [200,185,160]
  fillRect(objects, w, 56, 90, 84, 104, 255);
  fillRect(mask, w, 56, 90, 84, 104, 0);

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[70 * w + 70], 255, 'upper leg shaft preserved');
  assert.equal(objects[96 * w + 70], 255, 'true core of leg at floor contact preserved');
  assert.equal(objects[96 * w + 58], 0, 'left terminal floor-matching foot flare trimmed');
  assert.equal(mask[96 * w + 58], 255);
  assert.equal(objects[96 * w + 81], 0, 'right terminal floor-matching foot flare trimmed');
  assert.equal(mask[96 * w + 81], 255);

  // Solid dark caster/foot [40, 40, 40] (width=18 > 8*1.25+2=12) at base of second leg must NOT be hollowed out
  fillPixelRect(pixels, w, 106, 40, 114, 90, [160, 130, 95]);
  fillRect(objects, w, 106, 40, 114, 90, 255);
  fillRect(mask, w, 106, 40, 114, 90, 0);
  fillPixelRect(pixels, w, 101, 90, 119, 104, [40, 40, 40]);
  fillRect(objects, w, 101, 90, 119, 104, 255);
  fillRect(mask, w, 101, 90, 119, 104, 0);

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[96 * w + 104], 255, 'solid dark foot/caster interior not hollowed out');
  assert.equal(objects[96 * w + 115], 255, 'solid dark foot/caster right side stays solid');
});

test('P3: filterSunlitFloorGlare exempts furniture-anchored beige sofa rug (>=2.5% floor, objPerimRatio>=0.12, meanLuma<205)', () => {
  const w = 240;
  const h = 180;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 145, 142, 138);

  // Sofa object across top & left of rug (x=20..120, y=40..70)
  fillRect(objects, w, 20, 40, 120, 70, 255);
  fillRect(mask, w, 20, 40, 120, 70, 0);

  // Furniture-anchored smooth light beige sofa rug (x=20..110, y=70..120 = 4500px > 2.5% of floor, objPerimRatio ~ 90/280 = 0.32 >= 0.12)
  // Color [172, 166, 158] (chroma=14, meanLuma=167 < 205)
  fillRect(carpets, w, 20, 70, 110, 120, 255);
  fillPixelRect(pixels, w, 20, 70, 110, 120, [172, 166, 158]);

  filterSunlitFloorGlare({ mask, objects, windows, carpets }, pixels, w, h);

  assert.equal(carpets[95 * w + 65], 255, 'furniture-anchored sofa rug exempted and preserved');
});

test('P4: carveHollowTableUnderside climbs upward from deep-shadow cavity right up to wooden apron underside', () => {
  const w = 180;
  const h = 160;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const tables = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 145, 120, 105);
  fillRect(mask, w, 0, 70, w, h, 255);
  fillRect(carpets, w, 15, 95, 165, 155, 255);
  fillPixelRect(pixels, w, 15, 95, 165, 155, [123, 93, 83]);

  // Solid table mask x=35..145, y=70..145 (boxH=75, minClimbY = 70 + floor(75*0.28) = 91)
  fillRect(objects, w, 35, 70, 145, 145, 255);
  fillRect(tables, w, 35, 70, 145, 145, 255);
  fillRect(mask, w, 35, 70, 145, 145, 0);
  // Warm oak tabletop & apron y=70..94 [165, 129, 97] (upperLuma ~133)
  fillPixelRect(pixels, w, 35, 70, 145, 94, [165, 129, 97]);
  // Front legs x=35..43 and x=137..145
  fillPixelRect(pixels, w, 35, 94, 43, 145, [152, 116, 86]);
  fillPixelRect(pixels, w, 137, 94, 145, 145, [152, 116, 86]);
  // Very dark shadow strip y=94..108 [32, 24, 18] (0.22x rug shadow, luma ~25 <= 133 - 18) above lighter rug cavity y=108..145
  fillPixelRect(pixels, w, 43, 94, 137, 108, [32, 24, 18]);
  fillPixelRect(pixels, w, 43, 108, 137, 145, [110, 78, 58]);

  carveHollowTableUnderside({ mask, objects, tables, carpets, windows }, pixels, w, h);

  assert.equal(objects[85 * w + 90], 255, 'wooden apron above y=94 preserved');
  assert.equal(mask[97 * w + 90], 255, 'upward climb reclaims dark shadow strip right up to apron underside');
  assert.equal(objects[97 * w + 90], 0);
  assert.equal(objects[120 * w + 39], 255, 'left oak leg preserved');
  assert.equal(objects[120 * w + 141], 255, 'right oak leg preserved');
});

test('P6: recoverChromeCasters recovers 8..15px small dark wheel (luma <= 110 with >=35 floor contrast) near chrome', () => {
  const w = 160;
  const h = 160;
  const mask = new Uint8ClampedArray(w * h);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 165, 162, 158);
  fillRect(mask, w, 0, 50, w, h, 255);

  // Darker chrome spoke (luma 100 >= 95)
  fillRect(objects, w, 65, 102, 110, 106, 255);
  fillRect(mask, w, 65, 102, 110, 106, 0);
  fillPixelRect(pixels, w, 65, 102, 110, 106, [100, 102, 104]);

  // Small 3x4 = 12px (>= 8) caster wheel offset by dx=+5, dy=+4 with luma 104 (floorLuma 162 - 104 = 58 >= 35)
  fillPixelRect(pixels, w, 114, 106, 117, 110, [104, 104, 106]);

  refineLegs({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[108 * w + 115], 255, 'small offset caster wheel (12px, luma 104) recovered');
  assert.equal(mask[108 * w + 115], 0);
});

test('P7: furnitureContactCrop, snapObjectBoundaries, and detectRoom contact sub-crop integrate cleanly', async () => {
  // 1. Small 80x60 frame must return null from furnitureContactCrop and skip snapObjectBoundaries
  assert.equal(furnitureContactCrop({ floor: new Uint8Array(4800), objects: new Uint8Array(4800) }, 80, 60), null);

  // 2. 800x600 frame with foreground furniture in [240..440, 300..500] produces a tight padded contact crop
  const w = 800;
  const h = 600;
  const base = {
    floor: new Uint8Array(w * h).fill(1),
    objects: new Uint8Array(w * h),
    windows: new Uint8Array(w * h),
  };
  fillRect(base.objects, w, 240, 300, 440, 500, 1);
  fillRect(base.floor, w, 240, 300, 440, 500, 0);
  const crop = furnitureContactCrop(base, w, h);
  assert.ok(crop, 'furnitureContactCrop returns crop for 800x600 foreground furniture');
  assert.ok(crop.w <= w * 0.65 && crop.w >= 180 && crop.h >= 120, 'crop dimensions respect tight contact bounds');
  assert.ok(crop.x <= 240 && crop.x + crop.w >= 440, 'crop covers furniture horizontal extent');

  // 3. snapObjectBoundaries cleans 2px stair-stepped floor/object border when dSep >= 24
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const pixels = makePixels(w, h, 200, 192, 180);
  // True dark object at x=300..360, y=320..420, but coarse mask extends 2px right to x=362
  fillPixelRect(pixels, w, 300, 320, 360, 420, [55, 42, 32]);
  fillRect(objects, w, 300, 320, 362, 420, 255);
  fillRect(mask, w, 300, 320, 362, 420, 0);

  snapObjectBoundaries({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(objects[370 * w + 358], 255, 'true object interior remains in objects');
  assert.equal(objects[370 * w + 361], 0, '2px coarse stair-stepped floor border snapped out of objects');
  assert.equal(mask[370 * w + 361], 255, '2px coarse border snapped back to floor');
});

test('PC6-1: carveHollowTableUnderside reclaims deep-shadow Persian rug blotch inside inter-leg cavity below apronBottomY', () => {
  const w = 220;
  const h = 220;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const tables = new Uint8ClampedArray(w * h);
  // Surrounding warm cream carpet [172, 160, 145] (luma ~162)
  const pixels = makePixels(w, h, 172, 160, 145);
  fillRect(carpets, w, 15, 95, 205, 210, 255);

  // Oak coffee table [60..170, 90..190], upper tabletop & apron [176, 136, 94] (luma ~143)
  fillRect(objects, w, 60, 90, 170, 190, 255);
  fillRect(tables, w, 60, 90, 170, 190, 1);
  fillRect(mask, w, 60, 90, 170, 190, 0);
  fillRect(carpets, w, 60, 90, 170, 190, 0);
  fillPixelRect(pixels, w, 60, 90, 170, 126, [176, 136, 94]);

  // Distinct left and right oak front legs (gap = 154 - 74 = 80 >= 0.35 * 110 = 38.5)
  fillPixelRect(pixels, w, 60, 126, 74, 190, [176, 136, 94]);
  fillPixelRect(pixels, w, 154, 126, 170, 190, [176, 136, 94]);

  // Lower inter-leg cavity [74..154, 152..190] has neutral shadowed rug [118, 110, 100] -> carved into cavGroup (>= 60 px)
  fillPixelRect(pixels, w, 74, 152, 154, 190, [118, 110, 100]);

  // Upper inter-leg deep-shadow Persian rug blotch [78..150, 130..152] with reddish-brown pigment [92, 54, 42]
  // (luma ~64 <= upperLuma - 16, <= adjLuma + 20, rgbDist >= 22 to upperMedian, distinct from bright oak legs)
  fillPixelRect(pixels, w, 78, 130, 150, 152, [92, 54, 42]);

  carveHollowTableUnderside({ mask, objects, carpets, windows, tables }, pixels, w, h);

  assert.equal(mask[140 * w + 115], 255, 'deep-shadow Persian rug blotch inside inter-leg cavity reclaimed into floor mask');
  assert.equal(objects[140 * w + 115], 0, 'deep-shadow Persian rug blotch cleared from objects');
  assert.equal(objects[118 * w + 115], 255, 'wooden apron above apronBottomY stays solid in objects');
  assert.equal(objects[160 * w + 67], 255, 'left oak leg stays solid in objects');
  assert.equal(objects[160 * w + 162], 255, 'right oak leg stays solid in objects');
});

test('PC6-2: filterSunlitFloorGlare Pass 1 widened trim (maxStalk=14, luma>=148, chroma<=24) strips concrete stalk while preserving sofa rug', () => {
  const w = 220;
  const h = 200;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  // Bare neutral concrete floor [146, 143, 140] (luma ~143.5)
  const pixels = makePixels(w, h, 146, 143, 140);

  // Sofa object at top-left [10..115, 20..70]
  fillRect(objects, w, 10, 20, 115, 70, 255);
  fillRect(mask, w, 10, 20, 115, 70, 0);
  fillPixelRect(pixels, w, 10, 20, 115, 70, [65, 62, 58]);

  // Real warm-beige sofa rug [10..115, 70..135] (>= 2.5% of floor, objPerimRatio >= 0.12, chroma=26 > 24, luma=178 < 205)
  fillRect(carpets, w, 10, 70, 115, 135, 255);
  fillPixelRect(pixels, w, 10, 70, 115, 135, [192, 178, 166]);

  // 13px-tall concrete stalk protruding right [115..165, 92..105] (height=13 <= maxStalk=14, luma=152 >= 148, chroma=8 <= 24)
  fillRect(carpets, w, 115, 92, 165, 105, 255);
  fillPixelRect(pixels, w, 115, 92, 165, 105, [156, 152, 148]);

  filterSunlitFloorGlare({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(carpets[98 * w + 145], 0, '13px neutral concrete stalk (luma 152, chroma 8) trimmed by widened Pass 1');
  assert.equal(carpets[100 * w + 60], 255, 'furniture-anchored warm-beige sofa rug (objPerimRatio >= 0.12) preserved');
  assert.equal(mask[98 * w + 145], 255, 'trimmed stalk pixel remains floor');
});

test('PC6-3: filterSunlitFloorGlare Pass 2 strips tiny smooth bare-floor carpet noise (<1.5% floor, objPerimRatio<0.05, rgbDist<=28)', () => {
  const w = 200;
  const h = 200;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  // Warm golden wood floor [130, 102, 74] (luma ~108, chroma=56)
  const pixels = makePixels(w, h, 130, 102, 74);

  // Tiny detached smooth bare-floor noise patch [80..95, 80..95] (225px < 1.5% of 40000 = 600, objPerimRatio=0, luma ~101 < 155, rgbDist ~12 <= 28)
  fillRect(carpets, w, 80, 80, 95, 95, 255);
  fillPixelRect(pixels, w, 80, 80, 95, 95, [122, 95, 68]);

  // Nearby sofa [120..180, 120..145] with small furniture-anchored swatch [120..135, 145..160] (objPerimRatio >= 0.05) should remain
  fillRect(objects, w, 120, 120, 180, 145, 255);
  fillRect(mask, w, 120, 120, 180, 145, 0);
  fillPixelRect(pixels, w, 120, 120, 180, 145, [55, 50, 45]);
  fillRect(carpets, w, 120, 145, 135, 160, 255);
  fillPixelRect(pixels, w, 120, 145, 135, 160, [122, 95, 68]);

  filterSunlitFloorGlare({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(carpets[87 * w + 87], 0, 'tiny smooth detached bare-floor noise stripped from carpets');
  assert.equal(carpets[152 * w + 127], 255, 'furniture-adjacent carpet patch (objPerimRatio >= 0.05) preserved');
});

test('PC7-1: carveHollowTableUnderside geometrically reclaims patterned warm Persian rug cavity while preserving front & tucked back legs', () => {
  const w = 240;
  const h = 220;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  const tables = new Uint8ClampedArray(w * h);
  // Surrounding Persian rug occupies majority of floor around table (carpets > bare)
  const pixels = makePixels(w, h, 162, 148, 134);
  fillRect(carpets, w, 10, 90, 230, 215, 255);

  // Warm oak coffee table [50..190, 88..190] (boxW=140, boxH=102)
  fillRect(objects, w, 50, 88, 190, 190, 255);
  fillRect(tables, w, 50, 88, 190, 190, 1);
  fillRect(mask, w, 50, 88, 190, 190, 0);
  fillRect(carpets, w, 50, 88, 190, 190, 0);
  // Tabletop & wooden apron y=88..122 [176, 136, 94] (upperLuma ~143)
  fillPixelRect(pixels, w, 50, 88, 190, 122, [176, 136, 94]);

  // Left & right oak front legs [50..62, 122..190] and [178..190, 122..190]
  fillPixelRect(pixels, w, 50, 122, 62, 190, [176, 136, 94]);
  fillPixelRect(pixels, w, 178, 122, 190, 190, [176, 136, 94]);

  // Lower inter-leg cavity [64..176, 152..190] -> neutral shadowed rug [116, 108, 98] (carves into cavGroup >= 60px)
  fillPixelRect(pixels, w, 64, 152, 176, 190, [116, 108, 98]);
  // Upper inter-leg patterned warm salmon/ivory Persian rug motifs [64..176, 122..152]
  // Note: salmon [172, 124, 92] has rgbDist < 22 to upperMedian [176, 136, 94]!
  fillPixelRect(pixels, w, 64, 122, 176, 152, [172, 124, 92]);
  fillPixelRect(pixels, w, 92, 126, 148, 148, [168, 156, 142]); // ivory motif

  // Thin vertical tucked back legs anchored to apronBottomY+1 inside edgeBand (x=68..73 and x=167..172)
  fillPixelRect(pixels, w, 68, 122, 73, 180, [174, 135, 93]);
  fillPixelRect(pixels, w, 167, 122, 172, 180, [174, 135, 93]);

  carveHollowTableUnderside({ mask, objects, carpets, windows, tables }, pixels, w, h);

  assert.equal(mask[135 * w + 120], 255, 'ivory Persian motif inside inter-leg cavity reclaimed');
  assert.equal(mask[135 * w + 82], 255, 'warm salmon Persian motif (close rgbDist to oak) reclaimed geometrically');
  assert.equal(carpets[135 * w + 82], 255, 'reclaimed cavity restored into carpets mask');
  assert.equal(objects[135 * w + 82], 0, 'reclaimed cavity cleared from objects');
  assert.equal(objects[110 * w + 120], 255, 'wooden apron above apronBottomY stays solid');
  assert.equal(objects[160 * w + 56], 255, 'left front leg stays solid');
  assert.equal(objects[160 * w + 184], 255, 'right front leg stays solid');
  assert.equal(objects[150 * w + 70], 255, 'tucked left back leg column preserved');
  assert.equal(objects[150 * w + 169], 255, 'tucked right back leg column preserved');
});

test('PC7-2: filterSunlitFloorGlare heals high-gradient concrete speck and detached carpet dot while preserving casters and sofa rug', () => {
  const w = 720;
  const h = 540;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  // Concrete floor [142, 140, 138] (luma ~140)
  const pixels = makePixels(w, h, 142, 140, 138);

  // 1. 12x14px mullion-crossed concrete speck falsely in objects [300..312, 200..214] (168px < 0.002*388800=777, meanLuma >= 95, chroma <= 35)
  fillRect(objects, w, 300, 200, 312, 214, 255);
  fillRect(mask, w, 300, 200, 312, 214, 0);
  fillPixelRect(pixels, w, 300, 200, 312, 214, [152, 150, 146]);
  // Dark mullion shadow stripe through part of speck (meanLuma stays >= 115 >= surroundLuma-28 = 112)
  fillPixelRect(pixels, w, 300, 206, 312, 209, [96, 94, 92]);

  // 2. Small black caster wheel in objects [420..432, 300..312] (luma ~45 < 95 -> MUST preserve)
  fillRect(objects, w, 420, 300, 432, 312, 255);
  fillRect(mask, w, 420, 300, 432, 312, 0);
  fillPixelRect(pixels, w, 420, 300, 432, 312, [45, 44, 43]);

  // 3. High-gradient detached carpet dot [500..514, 220..234] (< 0.55% image area, objPerimRatio=0, matchRatio=1)
  fillRect(carpets, w, 500, 220, 514, 234, 255);
  for (let y = 220; y < 234; y++) {
    for (let x = 500; x < 514; x++) {
      const p = (y * w + x) * 4;
      const v = ((x + y) & 1) ? 148 : 98; // high gradient checkerboard
      pixels[p] = v; pixels[p + 1] = v - 2; pixels[p + 2] = v - 4;
    }
  }

  // 4. Real >= 2.5% floor sofa rug anchored to sofa [40..160, 340..420]
  fillRect(objects, w, 40, 320, 160, 340, 255);
  fillRect(mask, w, 40, 320, 160, 340, 0);
  fillPixelRect(pixels, w, 40, 320, 160, 340, [65, 62, 58]);
  fillRect(carpets, w, 40, 340, 160, 435, 255);
  fillPixelRect(pixels, w, 40, 340, 160, 435, [190, 178, 166]);

  filterSunlitFloorGlare({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(mask[204 * w + 306], 255, '12x14 concrete speck healed into floor mask');
  assert.equal(objects[204 * w + 306], 0, '12x14 concrete speck cleared from objects');
  assert.equal(objects[306 * w + 426], 255, 'dark caster wheel (luma < 95) preserved in objects');
  assert.equal(carpets[226 * w + 506], 0, 'high-gradient detached carpet dot (< 0.55%) stripped');
  assert.equal(carpets[385 * w + 100], 255, 'real furniture-anchored sofa rug preserved');
});

test('PC7-3: filterSunlitFloorGlare Pass 2 strips 0.35% bed-adjacent bare-floor carpet speckle on >= 640px frame', () => {
  const w = 700;
  const h = 500;
  const mask = new Uint8ClampedArray(w * h).fill(255);
  const objects = new Uint8ClampedArray(w * h);
  const carpets = new Uint8ClampedArray(w * h);
  const windows = new Uint8ClampedArray(w * h);
  // Warm wood floor [138, 110, 80]
  const pixels = makePixels(w, h, 138, 110, 80);

  // Bed frame object [100..260, 100..220]
  fillRect(objects, w, 100, 100, 260, 220, 255);
  fillRect(mask, w, 100, 100, 260, 220, 0);
  fillPixelRect(pixels, w, 100, 100, 260, 220, [70, 58, 48]);

  // 0.35% image area (35 * 35 = 1225px < 0.55% = 1925px) bed-adjacent bare-floor carpet speckle [260..295, 160..195]
  fillRect(carpets, w, 260, 160, 295, 195, 255);
  fillPixelRect(pixels, w, 260, 160, 295, 195, [126, 99, 71]); // rgbDist ~19 <= 32, smooth

  // Real >= 2.5% floor woven living rug [380..540, 260..360] (16,000px > 0.55% & > 2.5% floor)
  fillRect(carpets, w, 380, 260, 540, 360, 255);
  for (let y = 260; y < 360; y++) {
    for (let x = 380; x < 540; x++) {
      const p = (y * w + x) * 4;
      const alt = ((x + y) & 1);
      pixels[p] = alt ? 196 : 178;
      pixels[p + 1] = alt ? 186 : 168;
      pixels[p + 2] = alt ? 172 : 154;
    }
  }

  filterSunlitFloorGlare({ mask, objects, carpets, windows }, pixels, w, h);

  assert.equal(carpets[175 * w + 275], 0, '0.35% bed-adjacent bare-floor carpet speckle stripped at >=640px');
  assert.equal(carpets[310 * w + 460], 255, 'real large living rug (>= 2.5% floor) preserved');
});
