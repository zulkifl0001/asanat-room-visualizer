// Same-origin API routes to the laptop GPU detector.
export async function availableQualityDetector() {
  try {
    const response = await fetch('/api/floor-health', {signal: AbortSignal.timeout(10000)});
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return false;
    const data = await response.json();
    return data.model === 'OneFormer' || data.model === 'SAM2+DepthAnythingV2';
  } catch { return false; }
}

export async function detectQuality(imageData) {
  const canvas = document.createElement('canvas');
  canvas.width = imageData.width; canvas.height = imageData.height;
  canvas.getContext('2d').putImageData(imageData, 0, 0);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not prepare the room photo.');
  const response = await fetch('/api/floor-mask', {
    method: 'POST', headers: {'Content-Type': 'image/png'}, body: blob,
    signal: AbortSignal.timeout(120000)
  });
  if (!response.ok) throw new Error('The high-quality detector is unavailable. Try again shortly.');
  const data = new Uint8ClampedArray(await response.arrayBuffer());
  const size = imageData.width * imageData.height;
  if (data.length !== size * 4) throw new Error('The detector returned an invalid floor mask.');
  const mask = data.slice(0, size), walls = data.slice(size, size*2), carpets = data.slice(size*2, size*3), objects = data.slice(size*3);
  if (!mask.some(Boolean)) throw new Error('No clear floor found. Try another photo or set the room boundary.');
  return {mask, walls, carpets, objects};
}
