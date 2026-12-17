export function components(binary, width, height) {
  const seen = new Uint8Array(binary.length);
  const queue = new Int32Array(binary.length);
  const groups = [];
  for (let start = 0; start < binary.length; start++) {
    if (!binary[start] || seen[start]) continue;
    let head = 0;
    let tail = 1;
    queue[0] = start;
    seen[start] = 1;
    const pixels = [];

    function enqueue(index) {
      if (binary[index] && !seen[index]) {
        seen[index] = 1;
        queue[tail++] = index;
      }
    }

    while (head < tail) {
      const index = queue[head++];
      const x = index % width;
      pixels.push(index);
      if (x > 0) enqueue(index - 1);
      if (x + 1 < width) enqueue(index + 1);
      if (index >= width) enqueue(index - width);
      if (index < (height - 1) * width) enqueue(index + width);
    }
    groups.push(pixels);
  }
  return groups;
}

function hull(points) {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const lower = [];
  const upper = [];
  for (const point of points) {
    while (lower.length > 1 && cross(lower.at(-2), lower.at(-1), point) <= 0) lower.pop();
    lower.push(point);
  }
  for (let i = points.length - 1; i >= 0; i--) {
    const point = points[i];
    while (upper.length > 1 && cross(upper.at(-2), upper.at(-1), point) <= 0) upper.pop();
    upper.push(point);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function fillPolygon(target, polygon, width, height) {
  if (polygon.length < 3) return;
  const minY = Math.max(0, Math.floor(Math.min(...polygon.map(point => point[1]))));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(...polygon.map(point => point[1]))));
  for (let y = minY; y <= maxY; y++) {
    const intersections = [];
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const a = polygon[i];
      const b = polygon[j];
      if ((a[1] > y) !== (b[1] > y)) {
        intersections.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
      }
    }
    intersections.sort((a, b) => a - b);
    for (let i = 0; i + 1 < intersections.length; i += 2) {
      const start = Math.max(0, Math.ceil(intersections[i]));
      const end = Math.min(width, Math.floor(intersections[i + 1]) + 1);
      target.fill(1, y * width + start, y * width + end);
    }
  }
}

function windowProtection(windows, width, height) {
  const blocked = Uint8Array.from(windows, value => Number(Boolean(value)));
  // Fill the interior of each window independently to preserve gaps between windows.
  for (const group of components(windows, width, height)) {
    if (group.length < Math.max(12, width * height * 0.00015)) continue;
    const extrema = new Map();
    for (const index of group) {
      const x = index % width;
      const y = Math.floor(index / width);
      const row = extrema.get(y);
      if (!row) extrema.set(y, [x, x]);
      else {
        row[0] = Math.min(row[0], x);
        row[1] = Math.max(row[1], x);
      }
    }
    const points = [];
    for (const [y, [left, right]] of extrema) points.push([left, y], [right, y]);
    fillPolygon(blocked, hull(points), width, height);
  }
  return blocked;
}

function boxPass(input, output, lineCount, length, lineStride, step, radius, threshold) {
  const clamp = position => Math.max(0, Math.min(length - 1, position));
  for (let line = 0; line < lineCount; line++) {
    const start = line * lineStride;
    let sum = 0;
    for (let offset = -radius; offset <= radius; offset++) {
      sum += input[start + clamp(offset) * step];
    }
    for (let position = 0; position < length; position++) {
      output[start + position * step] = Number(sum >= threshold);
      sum += input[start + clamp(position + radius + 1) * step]
        - input[start + clamp(position - radius) * step];
    }
  }
}

function alphaMask(binary) {
  return Uint8ClampedArray.from(binary, value => value ? 255 : 0);
}

export function refineFloor(floor, protectedPixels, windows, width, height) {
  const blocked = windowProtection(windows, width, height);
  const cleaned = new Uint8Array(floor.length);
  for (let i = 0; i < cleaned.length; i++) {
    if (protectedPixels[i]) blocked[i] = 1;
    cleaned[i] = Number(Boolean(floor[i] && !blocked[i]));
  }

  // Keep isolated patches of visible floor while removing small floating predictions.
  const groups = components(cleaned, width, height);
  const largest = groups.reduce((max, group) => Math.max(max, group.length), 0);
  for (const group of groups) {
    if (group.length < Math.max(8, largest * 0.0015)) {
      for (const index of group) cleaned[index] = 0;
    }
  }

  // Close narrow gaps, then reapply protected pixels so thin furniture stays visible.
  const radius = Math.max(1, Math.round(Math.min(width, height) / 180));
  const scratch = new Uint8Array(cleaned.length);
  const closed = new Uint8Array(cleaned.length);
  const full = radius * 2 + 1;
  boxPass(cleaned, scratch, height, width, width, 1, radius, 1);
  boxPass(scratch, closed, width, height, 1, width, radius, 1);
  boxPass(closed, scratch, height, width, width, 1, radius, full);
  boxPass(scratch, closed, width, height, 1, width, radius, full);
  for (let i = 0; i < closed.length; i++) {
    closed[i] = Number(Boolean((cleaned[i] || closed[i]) && !blocked[i]));
  }
  return {mask: alphaMask(closed), blocked: alphaMask(blocked)};
}

const floorLabels = new Set(['floor', 'flooring']);
const carpetLabels = new Set(['area rug', 'carpet', 'floor mat', 'mat', 'rug']);
const windowLabels = new Set(['window', 'windowpane']);
const structureLabels = new Set(['wall', 'ceiling', 'building', 'house']);
const protectedGroundLabels = new Set(['road', 'sidewalk', 'earth', 'land', 'path', 'step', 'stairs']);

export function labelsFromResult(result, width, height) {
  const size = width * height;
  const floor = new Uint8Array(size);
  const carpets = new Uint8Array(size);
  const windows = new Uint8Array(size);
  const objects = new Uint8Array(size);
  const ground = new Uint8Array(size);
  const observed = new Uint8Array(size);
  for (const {label, mask} of result) {
    const name = label.trim().toLowerCase();
    const carpet = carpetLabels.has(name);
    let target;
    if (carpet || floorLabels.has(name)) target = floor;
    else if (windowLabels.has(name)) target = windows;
    else if (protectedGroundLabels.has(name)) target = ground;
    else if (!structureLabels.has(name)) target = objects;

    const channels = mask.channels || 1;
    const columns = Int32Array.from({length: width}, (_, x) =>
      Math.floor((x + 0.5) * mask.width / width) * channels);
    for (let y = 0; y < height; y++) {
      const sourceRow = Math.floor((y + 0.5) * mask.height / height) * mask.width * channels;
      for (let x = 0; x < width; x++) {
        if (mask.data[sourceRow + columns[x]] <= 127) continue;
        const index = y * width + x;
        observed[index] = 1;
        if (target) target[index] = 1;
        if (carpet) carpets[index] = 1;
      }
    }
  }
  return {floor, carpets, windows, objects, ground, observed};
}

export function buildFloorMask(result, width, height) {
  return mergeDetailMasks(labelsFromResult(result, width, height), [], width, height);
}

export function floorDetailCrop(base, width, height) {
  let support = 0;
  let contacts = 0;
  let firstFloorRow = height;
  for (let y = 0; y < height; y++) {
    let rowSupport = 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!base.floor[i]) continue;
      rowSupport++;
      if ((x > 0 && base.objects[i - 1]) || (x + 1 < width && base.objects[i + 1])
        || (y > 0 && base.objects[i - width]) || (y + 1 < height && base.objects[i + width])) contacts++;
    }
    if (rowSupport >= width * 0.06) firstFloorRow = Math.min(firstFloorRow, y);
    support += rowSupport;
  }
  const enoughFloor = support > width * height * 0.04;
  if (enoughFloor && contacts < Math.max(8, Math.min(width, height) * 0.15)) return null;
  const y = Math.floor(enoughFloor
    ? Math.max(height * 0.08, Math.min(height * 0.36, firstFloorRow - height * 0.25))
    : height * 0.33);
  return y > 0 ? {x: 0, y, w: width, h: height - y} : null;
}

export function mergeDetailMasks(base, views, width, height) {
  const size = width * height;
  const floorScore = new Float32Array(size);
  const objectScore = new Float32Array(size);
  const carpetScore = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    if (base.observed && !base.observed[i]) continue;
    floorScore[i] = base.floor[i] ? 1 : -1;
    objectScore[i] = base.objects[i] || base.windows[i] ? 1 : -1;
    carpetScore[i] = base.carpets?.[i] ? 1 : -1;
  }
  for (const {crop, labels} of views) {
    for (let y = 0; y < crop.h; y++) {
      let yWeight = 1;
      if (crop.y > 0) yWeight = Math.min(yWeight, y / (crop.h * 0.14));
      if (crop.y + crop.h < height) yWeight = Math.min(yWeight, (crop.h - 1 - y) / (crop.h * 0.14));
      for (let x = 0; x < crop.w; x++) {
        const local = y * crop.w + x;
        if (labels.observed && !labels.observed[local]) continue;
        let feather = yWeight;
        if (crop.x > 0) feather = Math.min(feather, x / (crop.w * 0.14));
        if (crop.x + crop.w < width) feather = Math.min(feather, (crop.w - 1 - x) / (crop.w * 0.14));
        const weight = 2.5 * feather;
        const index = (y + crop.y) * width + x + crop.x;
        floorScore[index] += weight * (labels.floor[local] ? 1 : -1);
        objectScore[index] += weight * (labels.objects[local] || labels.windows?.[local] ? 1 : -1);
        if (labels.carpets?.[local]) carpetScore[index] += weight;
      }
    }
  }

  const floor = new Uint8Array(size);
  const protectedPixels = new Uint8Array(size);
  const objects = new Uint8Array(size);
  const windows = windowProtection(base.windows, width, height);
  for (let i = 0; i < size; i++) {
    // Keep full-room furniture and windows even when a crop misses them.
    objects[i] = Number(Boolean(base.objects[i] || windows[i] || objectScore[i] > 0));
    protectedPixels[i] = Number(Boolean(objects[i] || base.ground?.[i]));
    floor[i] = Number(floorScore[i] > 0 || carpetScore[i] > 0);
  }
  const {mask, blocked} = refineFloor(floor, protectedPixels, base.windows, width, height);
  const carpets = new Uint8ClampedArray(size);
  for (let i = 0; i < size; i++) {
    if (mask[i] && carpetScore[i] > 0) carpets[i] = 255;
  }
  return {mask, blocked, objects: alphaMask(objects), windows: alphaMask(windows), carpets};
}

export function refineFurnitureEdges(result, pixels, width, height) {
  const {mask, objects, windows, carpets} = result;
  if (!objects.some(Boolean)) return result;
  const luminance = new Uint8Array(mask.length);
  for (let i = 0; i < luminance.length; i++) {
    const p = i * 4;
    luminance[i] = Math.round(pixels[p] * 0.2126 + pixels[p + 1] * 0.7152 + pixels[p + 2] * 0.0722);
  }

  // Continue a detected furniture edge only along a narrow light or dark ridge.
  // A paired contrast check rejects broad cast shadows and ordinary floor edges.
  const radius = Math.max(2, Math.round(Math.min(width, height) / 420));
  const directions = [1, width, width + 1, width - 1];
  const maxSteps = Math.max(2, Math.min(5, Math.round(Math.min(width, height) / 140)));
  for (let step = 0; step < maxSteps; step++) {
    const additions = [];
    for (let y = radius; y < height - radius; y++) {
      for (let x = radius; x < width - radius; x++) {
        const i = y * width + x;
        if (!mask[i] || windows[i]) continue;
        const value = luminance[i];
        let seed = false;
        for (const direction of directions) {
          for (const j of [i - direction, i + direction]) {
            if (objects[j] && !windows[j] && Math.abs(value - luminance[j]) <= 18) seed = true;
          }
          if (seed) break;
        }
        if (!seed) continue;
        for (const direction of directions) {
          const a = i - direction * radius;
          const b = i + direction * radius;
          if (!mask[a] || !mask[b] || Math.abs(luminance[a] - luminance[b]) > 25) continue;
          if ((value + 24 <= luminance[a] && value + 24 <= luminance[b])
            || (value - 24 >= luminance[a] && value - 24 >= luminance[b])) {
            additions.push(i);
            break;
          }
        }
      }
    }
    if (!additions.length) break;
    for (const index of additions) {
      objects[index] = 255;
      mask[index] = 0;
      carpets[index] = 0;
    }
  }
  return result;
}

export function inferPatternedCarpet(result, pixels, width, height) {
  const {mask, objects, windows, carpets} = result;
  if (carpets.some(Boolean)) return result;
  const tile = Math.max(8, Math.round(Math.min(width, height) / 46));
  const columns = Math.floor(width / tile);
  const rows = Math.floor(height / tile);
  if (columns < 12 || rows < 12) return result;

  const stride = width + 1;
  const energy = new Float32Array(stride * (height + 1));
  const count = new Uint32Array(energy.length);
  const luminance = new Uint8Array(mask.length);
  for (let i = 0; i < luminance.length; i++) {
    const p = i * 4;
    luminance[i] = Math.round(pixels[p] * 0.2126 + pixels[p + 1] * 0.7152 + pixels[p + 2] * 0.0722);
  }
  const offset = Math.max(1, Math.round(Math.min(width, height) / 260));
  const vertical = width * offset;
  for (let y = 0; y < height; y++) {
    let rowEnergy = 0;
    let rowCount = 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (x >= offset && x < width - offset && y >= offset && y < height - offset
        && mask[i] && mask[i - offset] && mask[i + offset] && mask[i - vertical] && mask[i + vertical]) {
        const horizontalChange = Math.abs(2 * luminance[i] - luminance[i - offset] - luminance[i + offset]);
        const verticalChange = Math.abs(2 * luminance[i] - luminance[i - vertical] - luminance[i + vertical]);
        rowEnergy += Math.min(24, horizontalChange, verticalChange);
        rowCount++;
      }
      const cell = (y + 1) * stride + x + 1;
      energy[cell] = energy[cell - stride] + rowEnergy;
      count[cell] = count[cell - stride] + rowCount;
    }
  }

  function total(integral, left, top, right, bottom) {
    return integral[bottom * stride + right] - integral[top * stride + right]
      - integral[bottom * stride + left] + integral[top * stride + left];
  }

  const scores = new Float32Array(columns * rows);
  const brightness = new Float32Array(scores.length);
  const warmth = new Float32Array(scores.length);
  const eligible = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const bounds = [x * tile, y * tile, (x + 1) * tile, (y + 1) * tile];
      const samples = total(count, ...bounds);
      if (samples < tile * tile * 0.32) continue;
      const i = y * columns + x;
      scores[i] = total(energy, ...bounds) / samples;
      eligible.push(scores[i]);
      let sampled = 0;
      for (let yy = bounds[1]; yy < bounds[3]; yy += 2) {
        for (let xx = bounds[0]; xx < bounds[2]; xx += 2) {
          const p = yy * width + xx;
          if (!mask[p]) continue;
          brightness[i] += luminance[p];
          warmth[i] += pixels[p * 4] - pixels[p * 4 + 2];
          sampled++;
        }
      }
      if (sampled) {
        brightness[i] /= sampled;
        warmth[i] /= sampled;
      }
    }
  }
  if (eligible.length < 35) return result;
  eligible.sort((a, b) => a - b);
  const background = eligible[Math.floor(eligible.length * 0.5)];
  const threshold = Math.max(7.1, background * 1.6, background + 3.1);
  const strong = Uint8Array.from(scores, score => Number(score >= threshold));
  const connected = new Uint8Array(strong);
  for (let y = 1; y < rows - 1; y++) {
    for (let x = 1; x < columns - 1; x++) {
      const i = y * columns + x;
      if ((strong[i - 1] && strong[i + 1]) || (strong[i - columns] && strong[i + columns])
        || (strong[i - columns - 1] && strong[i + columns + 1])
        || (strong[i - columns + 1] && strong[i + columns - 1])) connected[i] = 1;
    }
  }

  const selected = new Uint8Array(scores.length);
  const envelope = new Uint8Array(scores.length);
  let selectedTiles = 0;
  for (const group of components(connected, columns, rows)) {
    if (group.length < Math.max(12, scores.length * 0.0055)) continue;
    const surround = new Set();
    let left = columns, right = 0, top = rows, bottom = 0, highTexture = 0;
    for (const i of group) {
      const x = i % columns;
      const y = Math.floor(i / columns);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      highTexture += strong[i];
      for (let yy = Math.max(0, y - 1); yy <= Math.min(rows - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(columns - 1, x + 1); xx++) {
          const neighbor = yy * columns + xx;
          if (!connected[neighbor] && scores[neighbor] > 0 && scores[neighbor] <= threshold - 2.1) surround.add(neighbor);
        }
      }
    }
    if (right - left < 3 || bottom - top < 3 || highTexture < group.length * 0.6
      || surround.size < Math.max(8, Math.sqrt(group.length) * 1.3)) continue;
    for (const i of group) selected[i] = 1;
    const anchors = group.filter(i => strong[i]).map(i => [i % columns, Math.floor(i / columns)]);
    fillPolygon(envelope, hull(anchors), columns, rows);
    selectedTiles += highTexture;
  }
  if (selectedTiles < Math.max(24, scores.length * 0.012, eligible.length * 0.04)) return result;

  // Grow through weaker texture only where it touches the detected pattern. A
  // longer interruption needs evidence on both sides, as around furniture legs.
  const extended = new Uint8Array(selected);
  const supportedGap = new Uint8Array(selected.length);
  const directions = [[1, 0], [0, 1], [1, 1], [1, -1]];
  const weakThreshold = Math.max(4.2, threshold - 2.8, background + 0.35);
  function distanceToRug(x, y, dx, dy) {
    for (let distance = 1; distance <= 4; distance++) {
      const xx = x + dx * distance;
      const yy = y + dy * distance;
      if (xx < 0 || xx >= columns || yy < 0 || yy >= rows) break;
      if (selected[yy * columns + xx]) return distance;
    }
    return Infinity;
  }
  function resemblesRug(x, y, i) {
    let rug = Infinity;
    let floor = Infinity;
    for (let yy = Math.max(0, y - 5); yy <= Math.min(rows - 1, y + 5); yy++) {
      for (let xx = Math.max(0, x - 5); xx <= Math.min(columns - 1, x + 5); xx++) {
        const neighbor = yy * columns + xx;
        if (neighbor === i || !scores[neighbor]) continue;
        const difference = Math.abs(brightness[i] - brightness[neighbor])
          + 1.5 * Math.abs(warmth[i] - warmth[neighbor]) + 2 * Math.hypot(x - xx, y - yy);
        if (selected[neighbor]) rug = Math.min(rug, difference);
        else if (scores[neighbor] <= background) floor = Math.min(floor, difference);
      }
    }
    return rug <= 32 && rug + 2 < floor;
  }
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const i = y * columns + x;
      if (selected[i]) continue;
      let opposing = 0;
      let adjacent = 0;
      let nearest = Infinity;
      for (const [dx, dy] of directions) {
        const before = distanceToRug(x, y, -dx, -dy);
        const after = distanceToRug(x, y, dx, dy);
        if (before + after <= 6) opposing++;
        adjacent += Number(before === 1) + Number(after === 1);
        nearest = Math.min(nearest, before, after);
      }
      if (envelope[i] && nearest <= 3 && (opposing || (x > 0 && x < columns - 1 && y > 0 && y < rows - 1
        && envelope[i - 1] && envelope[i + 1] && envelope[i - columns] && envelope[i + columns]))) {
        extended[i] = 1;
        supportedGap[i] = 2;
        continue;
      }
      if (!opposing && adjacent < 2) continue;
      if (opposing >= 2 || (scores[i] >= weakThreshold && resemblesRug(x, y, i))) {
        extended[i] = 1;
        supportedGap[i] = 1;
      }
    }
  }

  const radius = Math.ceil(tile * 0.55);
  const localThreshold = Math.max(5.5, threshold - 1.45);
  for (let y = 0; y < height; y++) {
    const ty = Math.min(rows - 1, Math.floor(y / tile));
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!mask[i] || windows[i] || objects[i]) continue;
      const tx = Math.min(columns - 1, Math.floor(x / tile));
      const cell = ty * columns + tx;
      if (!extended[cell]) continue;
      if (tx > 0 && tx < columns - 1 && ty > 0 && ty < rows - 1
        && selected[cell - 1] && selected[cell + 1] && selected[cell - columns] && selected[cell + columns]) {
        carpets[i] = 255;
        continue;
      }
      const bounds = [Math.max(0, x - radius), Math.max(0, y - radius),
        Math.min(width, x + radius + 1), Math.min(height, y + radius + 1)];
      const samples = total(count, ...bounds);
      const minimum = supportedGap[cell] === 2 ? 1.5
        : supportedGap[cell] ? Math.max(3.6, background * 0.92) : localThreshold;
      if (samples >= tile * tile * 0.20 && total(energy, ...bounds) >= minimum * samples) carpets[i] = 255;
    }
  }

  // A smooth patch enclosed by the same rug is still carpet. Leave gaps that
  // lead to ordinary floor or a structural boundary open.
  const gaps = Uint8Array.from(mask, (value, i) => Number(Boolean(value && !carpets[i] && !objects[i] && !windows[i])));
  for (const group of components(gaps, width, height)) {
    if (group.length > tile * tile * 20) continue;
    let rugEdges = 0;
    let otherEdges = 0;
    let open = false;
    for (const i of group) {
      const x = i % width;
      if (x === 0 || x === width - 1 || i < width || i >= width * (height - 1)) {
        open = true;
        break;
      }
      for (const j of [i - 1, i + 1, i - width, i + width]) {
        if (gaps[j]) continue;
        if (carpets[j]) rugEdges++;
        else if (objects[j] && !windows[j]) otherEdges++;
        else open = true;
      }
      if (open) break;
    }
    if (!open && rugEdges >= otherEdges * 2) {
      for (const i of group) carpets[i] = 255;
    }
  }
  return result;
}
