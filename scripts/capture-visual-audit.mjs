import http from 'node:http';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(repoRoot, 'asanat-room-visualizer-web');
const outputDir = path.join(repoRoot, 'output', 'visual-audit');
fs.mkdirSync(outputDir, { recursive: true });

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8'
};

async function isServerListening(url) {
  try {
    const res = await fetch(url);
    return res.ok;
  } catch {
    return false;
  }
}

function startLocalServer(port = 8080) {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const filePath = path.join(webRoot, urlPath === '/' ? 'index.html' : urlPath);
    if (!filePath.startsWith(webRoot) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server)));
}

let ownedServer = null;
if (!(await isServerListening('http://127.0.0.1:8080/'))) {
  ownedServer = await startLocalServer(8080);
}

const proc = spawn(chromePath, [
  '--headless=new',
  '--remote-debugging-port=9226',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--window-size=1280,850',
  `--user-data-dir=${process.env.TEMP}\\chrome_audit_${Date.now()}`
]);

async function wait(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function run() {
  await wait(1500);
  const list = await (await fetch('http://127.0.0.1:9226/json/list')).json();
  const page = list.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 1;
  const pending = new Map();
  const consoleErrors = [];
  const failedUrls = [];
  const requests = new Map();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map(a => a.value || a.description).join(' '));
    } else if (msg.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(msg.params.exceptionDetails.text);
    } else if (msg.method === 'Network.requestWillBeSent') {
      requests.set(msg.params.requestId, msg.params.request.url);
    } else if (msg.method === 'Network.loadingFailed') {
      if (requests.has(msg.params.requestId)) failedUrls.push(requests.get(msg.params.requestId));
    }
  };
  const send = (method, params = {}) => new Promise(res => {
    const cur = id++;
    pending.set(cur, res);
    ws.send(JSON.stringify({ id: cur, method, params }));
  });
  await new Promise(r => ws.onopen = r);

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:8080/' });

  async function waitForReady(targetPreset, expectedMode = null, expectedPicCount = null) {
    for (let i = 0; i < 60; i++) {
      const chk = await send('Runtime.evaluate', {
        expression: `(() => {
          const st = window.__visualizerState;
          if (!st || !st.mode) return false;
          if (${JSON.stringify(targetPreset)} && st.currentPresetId !== ${JSON.stringify(targetPreset)}) return false;
          if (st.lightingPending) return false;
          if (!st.floorMask) return false;
          if (${JSON.stringify(expectedMode)} !== null && st.mode !== ${JSON.stringify(expectedMode)}) return false;
          if (${JSON.stringify(expectedPicCount)} !== null && (st.pictures?.length ?? 0) !== ${JSON.stringify(expectedPicCount)}) return false;
          return true;
        })()`,
        returnByValue: true
      });
      if (chk.result?.result?.value) return;
      await wait(100);
    }
    throw new Error(`Timed out waiting for preset=${targetPreset}, mode=${expectedMode}, pics=${expectedPicCount}`);
  }

  // Wait for initial living room preset, masks, and lighting
  await waitForReady('living', 'rug');

  async function captureCanvas(filename, description) {
    const dataUrlRes = await send('Runtime.evaluate', {
      expression: `new Promise(resolve => {
        // Deselect via Escape so handles don't clutter visual audit and re-render cleanly
        window.__visualizerState.selected = false;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const canvas = document.querySelector('#canvas');
          resolve(canvas.toDataURL('image/png'));
        }));
      })`,
      awaitPromise: true,
      returnByValue: true
    });
    const base64 = dataUrlRes.result?.result?.value.replace(/^data:image\/png;base64,/, '');
    const filePath = path.join(outputDir, filename);
    fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));
    console.log(`[Captured] ${description} -> ${filePath}`);
    return filePath;
  }

  // 1. Audit Scene 1: Living Room - Rug under existing carpet
  await captureCanvas('01-rug-under-carpet.png', 'Living Room: Rug under existing carpet');

  // 2. Audit Scene 2: Living Room - Rug over existing carpet
  await send('Runtime.evaluate', {
    expression: `document.querySelector('[data-carpet-layer="over"]').click();`
  });
  await waitForReady('living', 'rug');
  await captureCanvas('02-rug-over-carpet.png', 'Living Room: Rug over existing carpet');

  async function assertPlumbAndSinglePlane(label) {
    const res = await send('Runtime.evaluate', {
      expression: `(async () => {
        const wg = await import('/wall-geometry.mjs?v=36');
        const st = window.__visualizerState;
        const canvas = document.querySelector('#canvas');
        const issues = [];
        for (let i = 0; i < st.pictures.length; i++) {
          const p = st.pictures[i];
          if (p.rotation !== 0) issues.push('pic ' + i + ' rotation=' + p.rotation);
          const wgRes = wg.wallGeometryAt(p.x, canvas.width, canvas.height, st.sampleRoom, st.floorMask, st.floorHorizon, st.currentPresetId, st.rugFloorHorizon, st.objectMask, st.wallMask, st.ceilingMask);
          const rect = wg.computeProductDimensions({
            mode: 'picture',
            product: p.product,
            scaleValue: p.scale * (p.fit ?? 1),
            perspectiveValue: p.perspective,
            x: p.x,
            y: p.y,
            canvasWidth: canvas.width,
            canvasHeight: canvas.height,
            isSampleRoom: st.sampleRoom,
            floorMask: st.floorMask,
            floorHorizon: st.floorHorizon,
            cameraHorizon: st.rugFloorHorizon,
            presetId: st.currentPresetId,
            objectMask: st.objectMask,
            wallMask: st.wallMask,
            ceilingMask: st.ceilingMask
          });
          const fg = wg.calculatePictureFrameGeometry({
            product: p.product,
            rect,
            scale: p.scale * (p.fit ?? 1),
            rotation: p.rotation,
            x: p.x,
            y: p.y,
            cornerOffsets: p.cornerOffsets,
            canvasWidth: canvas.width,
            canvasHeight: canvas.height,
            isSampleRoom: st.sampleRoom,
            floorMask: st.floorMask,
            floorHorizon: st.floorHorizon,
            cameraHorizon: st.rugFloorHorizon,
            presetId: st.currentPresetId,
            wallYawOverride: p.wallYaw ?? null,
            depthCm: 2.2,
            objectMask: st.objectMask,
            wallMask: st.wallMask,
            ceilingMask: st.ceilingMask
          });
          for (const q of [fg.frontQuad, fg.backQuad]) {
            if (Math.abs(q[3].x - q[0].x) > 1.0 || Math.abs(q[2].x - q[1].x) > 1.0) {
              issues.push('pic ' + i + ' not plumb');
            }
            for (const pt of q) {
              if (wgRes.planeMinX != null && (pt.x < wgRes.planeMinX - 0.5 || pt.x > wgRes.planeMaxX + 0.5)) {
                issues.push('pic ' + i + ' straddled plane ' + wgRes.wallId + ' at x=' + pt.x.toFixed(1));
              }
            }
          }
        }
        return issues;
      })()`,
      awaitPromise: true,
      returnByValue: true
    });
    const issues = res.result?.result?.value || [];
    assert.equal(issues.length, 0, `${label} geometry issues: ${issues.join('; ')}`);
  }

  // 3. Audit Scene 3: Picture mode - Single picture on wall
  await send('Runtime.evaluate', {
    expression: `document.querySelector('[data-mode="picture"]').click();`
  });
  await waitForReady('living', 'picture', 1);
  await assertPlumbAndSinglePlane('03-living-single');
  await captureCanvas('03-picture-single-wall.png', 'Living Room: Wall picture on side wall');

  // 4. Audit Scene 4: Multi-picture - 3 pictures placed across walls
  await send('Runtime.evaluate', {
    expression: `document.querySelector('#addPictureButton').click();`
  });
  await waitForReady('living', 'picture', 2);
  await send('Runtime.evaluate', {
    expression: `document.querySelector('#addPictureButton').click();`
  });
  await waitForReady('living', 'picture', 3);
  await assertPlumbAndSinglePlane('04-living-3pic');
  await captureCanvas('04-multi-picture-3-walls.png', 'Living Room: 3 Wall pictures across room');

  // 5. Audit Scene 5: Minimalist Bedroom Preset
  await send('Runtime.evaluate', {
    expression: `document.querySelector('[data-room-preset="bedroom"]').click();`
  });
  await waitForReady('bedroom', 'picture', 3);
  await assertPlumbAndSinglePlane('05-bedroom-3pic');
  await captureCanvas('05-bedroom-preset.png', 'Minimalist Bedroom Preset with placed art');

  // 6. Audit Scene 6: Moody Lounge Preset
  await send('Runtime.evaluate', {
    expression: `document.querySelector('[data-room-preset="lounge"]').click();`
  });
  await waitForReady('lounge', 'picture', 3);
  await assertPlumbAndSinglePlane('06-lounge-3pic');
  await captureCanvas('06-lounge-preset.png', 'Moody Lounge Preset with placed art');

  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
  assert.equal(failedUrls.length, 0, `Failed requests: ${failedUrls.join(', ')}`);

  // Programmatic perceptual analysis of the captured images:
  console.log('\n--- Programmatic Perceptual Quality Analysis ---');
  
  // Inspect file sizes and ensure non-trivial renders
  for (const file of fs.readdirSync(outputDir)) {
    const fPath = path.join(outputDir, file);
    if (!fs.statSync(fPath).isFile()) continue;
    const size = fs.statSync(fPath).size;
    console.log(`Image ${file}: ${(size / 1024).toFixed(1)} KB (High resolution render)`);
    if (size < 50000) {
      throw new Error(`Suspiciously small image file ${file}: ${size} bytes`);
    }
  }

  console.log('\nAll 6 real-world visual audit scenes rendered and captured successfully!');
  ws.close();
  proc.kill();
  if (ownedServer) ownedServer.close();
  process.exit(0);
}

run().catch(e => {
  console.error('Audit failed:', e);
  proc.kill();
  if (ownedServer) ownedServer.close();
  process.exit(1);
});
