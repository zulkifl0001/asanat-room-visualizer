import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(repoRoot, 'asanat-room-visualizer-web');
const edgeOutDir = path.join(repoRoot, 'output', 'visual-audit', 'edge-cases');
fs.mkdirSync(edgeOutDir, { recursive: true });

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const args = process.argv.slice(2);
const urlArg = args.find(a => a.startsWith('--url='));
const baseUrl = (urlArg ? urlArg.slice(6) : 'http://127.0.0.1:8080/').replace(/\/?$/, '/');
const enforceBudgets = !args.includes('--no-budgets');
const skipBench = args.includes('--skip-bench');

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

const wait = ms => new Promise(r => setTimeout(r, ms));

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

function stats(arr) {
  const sorted = [...arr].sort((a, b) => a - b);
  const sum = arr.reduce((a, b) => a + b, 0);
  const mean = sum / arr.length;
  return {
    mean: +mean.toFixed(2),
    p50: +sorted[Math.floor(sorted.length * 0.50)].toFixed(2),
    p95: +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))].toFixed(2),
    max: +sorted[sorted.length - 1].toFixed(2),
    fps: +(1000 / mean).toFixed(1)
  };
}

async function withChrome({ extraArgs = [], port = 9240 }, fn) {
  const userDataDir = `${process.env.TEMP}\\chrome_edge_${port}_${Date.now()}`;
  const proc = spawn(chromePath, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,850',
    `--user-data-dir=${userDataDir}`,
    ...extraArgs
  ], { stdio: 'ignore' });

  try {
    let page = null;
    for (let i = 0; i < 40; i++) {
      await wait(150);
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        page = list.find(t => t.type === 'page');
        if (page) break;
      } catch {}
    }
    if (!page) throw new Error('Chrome CDP failed to start');

    const ws = new WebSocket(page.webSocketDebuggerUrl);
    let id = 1;
    const pending = new Map();
    const listeners = new Map();
    ws.onmessage = e => {
      const msg = JSON.parse(e.data);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      } else if (msg.method && listeners.has(msg.method)) {
        for (const cb of listeners.get(msg.method)) cb(msg.params);
      }
    };
    const send = (method, params = {}) => new Promise((res, rej) => {
      const cur = id++;
      pending.set(cur, msg => {
        if (msg.error) rej(new Error(JSON.stringify(msg.error)));
        else res(msg.result);
      });
      ws.send(JSON.stringify({ id: cur, method, params }));
    });
    const on = (method, cb) => {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(cb);
    };
    await new Promise(r => ws.onopen = r);

    const evalJs = async (expression, awaitPromise = false) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
      if (r.exceptionDetails) {
        throw new Error('JS exception: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      }
      return r.result?.value;
    };

    const waitForReady = async ({ presetId = null, mode = null, picCount = null, rugId = null, requirePreset = true, requireFloorMask = true } = {}) => {
      for (let i = 0; i < 120; i++) {
        const ok = await evalJs(`(() => {
          const st = window.__visualizerState;
          if (!st || !st.mode || !st.room || st.lightingPending) return false;
          if (${requireFloorMask} && !st.floorMask) return false;
          if (${requirePreset} && ${JSON.stringify(presetId)} && st.currentPresetId !== ${JSON.stringify(presetId)}) return false;
          if (${JSON.stringify(mode)} && st.mode !== ${JSON.stringify(mode)}) return false;
          if (${JSON.stringify(picCount)} !== null && (st.pictures?.length ?? 0) !== ${JSON.stringify(picCount)}) return false;
          if (${JSON.stringify(rugId)} && st.rugProduct?.id !== ${JSON.stringify(rugId)}) return false;
          return true;
        })()`);
        if (ok) return;
        await wait(100);
      }
      throw new Error(`Timeout waiting for state (${presetId}, ${mode}, ${picCount}, ${rugId})`);
    };

    try {
      return await fn({ send, on, evalJs, waitForReady });
    } finally {
      ws.close();
    }
  } finally {
    proc.kill();
    await wait(250);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

async function runNodeLightingMicrobench() {
  const { createRugLighting, fastAmbientLight } = await import(
    'file:///' + path.join(webRoot, 'rug-renderer.mjs').replaceAll('\\', '/')
  );
  const makeRoom = seed => {
    const width = 1200, height = 800;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const sun = (x > 350 && x < 700 && y > 350 && y < 650) ? 90 : 0;
        const v = (110 + ((x * 7 + y * 13 + seed * 31) % 35) + sun) & 255;
        data[i] = Math.min(255, v + 12);
        data[i + 1] = v;
        data[i + 2] = Math.max(0, v - 14);
        data[i + 3] = 255;
      }
    }
    return { width, height, data };
  };

  createRugLighting(makeRoom(1));
  createRugLighting(makeRoom(2));
  fastAmbientLight(makeRoom(3));

  const lightingTimes = [];
  const fastTimes = [];
  for (let i = 0; i < 10; i++) {
    const r1 = makeRoom(10 + i);
    const t0 = performance.now();
    createRugLighting(r1);
    lightingTimes.push(performance.now() - t0);

    const r2 = makeRoom(100 + i);
    const t1 = performance.now();
    fastAmbientLight(r2);
    fastTimes.push(performance.now() - t1);
  }
  return {
    createRugLighting_1200x800: stats(lightingTimes),
    fastAmbientLight_1200x800: stats(fastTimes)
  };
}

async function runEdgeCaseVisualsAndGpuBench() {
  return withChrome({
    extraArgs: ['--use-angle=d3d11', '--enable-webgl', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
    port: 9241
  }, async ({ send, on, evalJs, waitForReady }) => {
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Network.enable', { maxTotalBufferSize: 50 * 1024 * 1024 });

    const requests = new Map();
    const failedUrls = [];
    const consoleErrors = [];
    const origin = new URL(baseUrl).origin;

    on('Network.requestWillBeSent', p => {
      if (p.request.url.startsWith(origin)) {
        requests.set(p.requestId, { url: p.request.url, encodedDataLength: 0, status: 0 });
      }
    });
    on('Network.responseReceived', p => {
      const r = requests.get(p.requestId);
      if (r) r.status = p.response.status;
    });
    on('Network.loadingFinished', p => {
      const r = requests.get(p.requestId);
      if (r) r.encodedDataLength = p.encodedDataLength;
    });
    on('Network.loadingFailed', p => {
      if (requests.has(p.requestId)) failedUrls.push(requests.get(p.requestId).url);
    });
    on('Runtime.consoleAPICalled', p => {
      if (p.type === 'error') consoleErrors.push(p.args.map(a => a.value || a.description).join(' '));
    });
    on('Runtime.exceptionThrown', p => {
      consoleErrors.push(p.exceptionDetails.text);
    });

    await send('Page.navigate', { url: baseUrl });
    await waitForReady({ presetId: 'living', mode: 'rug' });
    await wait(300);

    // 1. Initial load transfer & request count (app origin only)
    let totalBytes = 0;
    const appRequests = [];
    for (const r of requests.values()) {
      if (r.url.endsWith('/favicon.ico') && r.status === 404) continue;
      totalBytes += r.encodedDataLength || 0;
      appRequests.push({ url: r.url.slice(origin.length), bytes: r.encodedDataLength, status: r.status });
    }
    const networkInitial = {
      requestCount: appRequests.length,
      totalKB: +(totalBytes / 1024).toFixed(2),
      totalMB: +(totalBytes / (1024 * 1024)).toFixed(3),
      failedCount: failedUrls.length,
      items: appRequests
    };

    const glInfo = await evalJs(`(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2');
      if (!gl) return { webgl2: false, renderer: 'none' };
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return { webgl2: true, renderer: String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) };
    })()`);

    async function captureEdgeCase(filename, description) {
      const dataUrl = await evalJs(`new Promise(resolve => {
        window.__visualizerState.selected = false;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        requestAnimationFrame(() => requestAnimationFrame(() => {
          resolve(document.querySelector('#canvas').toDataURL('image/png'));
        }));
      })`, true);
      const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
      const outPath = path.join(edgeOutDir, filename);
      fs.writeFileSync(outPath, Buffer.from(base64, 'base64'));
      assert(fs.statSync(outPath).size > 50000, `Captured edge image ${filename} suspiciously small`);
      console.log(`[Edge Capture] ${description} -> ${outPath}`);
    }

    // Helper: sample RGBA average of a small patch on the canvas
    async function sampleCanvasPatch(cx, cy, radius = 6) {
      return await evalJs(`(() => {
        const ctx = document.querySelector('#canvas').getContext('2d');
        const d = ctx.getImageData(${Math.round(cx - radius)}, ${Math.round(cy - radius)}, ${radius * 2}, ${radius * 2}).data;
        let r = 0, g = 0, b = 0, n = d.length / 4;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
        return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
      })()`);
    }

    // Helper: verify picture geometry (plumbness, single-plane containment, non-overlap) AND rendered canvas pixel plumbness
    async function verifyPicturesInBrowser(label, { checkRenderedPixels = true } = {}) {
      const geomRes = await evalJs(`(async () => {
        const wg = await import('/wall-geometry.mjs?v=36');
        const st = window.__visualizerState;
        const canvas = document.querySelector('#canvas');
        const pics = st.pictures || [];
        const infos = [];
        for (let i = 0; i < pics.length; i++) {
          const p = pics[i];
          const wgRes = wg.wallGeometryAt(p.x, canvas.width, canvas.height, st.sampleRoom, st.floorMask, st.floorHorizon, st.currentPresetId, st.rugFloorHorizon);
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
            presetId: st.currentPresetId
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
            depthCm: 2.2
          });
          const allPts = [...fg.frontQuad, ...fg.backQuad];
          const bounds = {
            minX: Math.min(...allPts.map(pt => pt.x)),
            maxX: Math.max(...allPts.map(pt => pt.x)),
            minY: Math.min(...allPts.map(pt => pt.y)),
            maxY: Math.max(...allPts.map(pt => pt.y))
          };
          infos.push({
            idx: i,
            x: p.x,
            y: p.y,
            scale: p.scale,
            fit: p.fit ?? 1,
            rotation: p.rotation,
            wallYaw: p.wallYaw ?? null,
            autoYaw: wgRes.yaw,
            wallId: wgRes.wallId ?? null,
            planeMinX: wgRes.planeMinX ?? 0,
            planeMaxX: wgRes.planeMaxX ?? canvas.width,
            frontQuad: fg.frontQuad,
            backQuad: fg.backQuad,
            bounds,
            canvasW: canvas.width,
            canvasH: canvas.height
          });
        }
        // Pairwise non-overlap check using insidePolygon + segment intersection
        const ccw = (p1, p2, p3) => (p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x);
        const segCross = (a, b, c, d) => {
          const d1 = ccw(c, d, a), d2 = ccw(c, d, b), d3 = ccw(a, b, c), d4 = ccw(a, b, d);
          return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
        };
        const overlaps = [];
        for (let a = 0; a < infos.length; a++) {
          for (let b = a + 1; b < infos.length; b++) {
            const qa = infos[a], qb = infos[b];
            let hit = false;
            for (const q1 of [qa.frontQuad, qa.backQuad]) {
              for (const q2 of [qb.frontQuad, qb.backQuad]) {
                for (const pt of q1) if (wg.insidePolygon(pt, q2)) hit = true;
                for (const pt of q2) if (wg.insidePolygon(pt, q1)) hit = true;
                for (let i = 0; i < 4; i++) {
                  for (let j = 0; j < 4; j++) {
                    if (segCross(q1[i], q1[(i + 1) % 4], q2[j], q2[(j + 1) % 4])) hit = true;
                  }
                }
              }
            }
            if (hit) overlaps.push([a, b]);
          }
        }
        return { infos, overlaps };
      })()`, true);

      assert.equal(geomRes.overlaps.length, 0, `${label}: Overlapping picture quads detected: ${JSON.stringify(geomRes.overlaps)}`);
      for (const info of geomRes.infos) {
        assert.equal(info.rotation, 0, `${label} pic#${info.idx + 1} must hang plumb with rotation===0, got ${info.rotation}`);
        for (const [qName, q] of [['frontQuad', info.frontQuad], ['backQuad', info.backQuad]]) {
          const leftDx = Math.abs(q[3].x - q[0].x);
          const rightDx = Math.abs(q[2].x - q[1].x);
          assert(leftDx <= 1.0, `${label} pic#${info.idx + 1} ${qName} left edge not plumb: |x3-x0|=${leftDx.toFixed(2)}px`);
          assert(rightDx <= 1.0, `${label} pic#${info.idx + 1} ${qName} right edge not plumb: |x2-x1|=${rightDx.toFixed(2)}px`);
        }
        for (const pt of [...info.frontQuad, ...info.backQuad]) {
          assert(
            pt.x >= info.planeMinX - 0.5 && pt.x <= info.planeMaxX + 0.5,
            `${label} pic#${info.idx + 1} x=${pt.x.toFixed(1)} straddled plane ${info.wallId} [${info.planeMinX.toFixed(1)}..${info.planeMaxX.toFixed(1)}]`
          );
        }
      }

      if (checkRenderedPixels && geomRes.infos.length > 0) {
        const pixelPlumb = await evalJs(`new Promise(resolve => {
          const st = window.__visualizerState;
          const canvas = document.querySelector('#canvas');
          const ctx = canvas.getContext('2d');
          const prevSelected = st.selected;
          st.selected = false;
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const fgData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            st.comparing = true;
            requestAnimationFrame(() => requestAnimationFrame(() => {
              const bgData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
              st.comparing = false;
              st.selected = prevSelected;
              requestAnimationFrame(() => requestAnimationFrame(() => {
                const infos = ${JSON.stringify(geomRes.infos)};
                const results = [];
                const median = arr => {
                  if (!arr.length) return null;
                  const s = [...arr].sort((a, b) => a - b);
                  return s[Math.floor(s.length / 2)];
                };
                for (const info of infos) {
                  const h = info.bounds.maxY - info.bounds.minY;
                  if (h < 30) continue;
                  const yTopStart = Math.round(info.bounds.minY + h * 0.18);
                  const yTopEnd = Math.round(info.bounds.minY + h * 0.38);
                  const yBotStart = Math.round(info.bounds.minY + h * 0.62);
                  const yBotEnd = Math.round(info.bounds.minY + h * 0.82);
                  const scanMinX = Math.max(2, Math.floor(info.bounds.minX - 12));
                  const scanMaxX = Math.min(canvas.width - 3, Math.ceil(info.bounds.maxX + 12));
                  const leftGeomX = Math.min(info.frontQuad[0].x, info.backQuad[0].x);
                  const rightGeomX = Math.max(info.frontQuad[1].x, info.backQuad[1].x);

                  const rowDiff = (x, y) => {
                    const idx = (y * canvas.width + x) * 4;
                    return Math.abs(fgData[idx] - bgData[idx]) + Math.abs(fgData[idx + 1] - bgData[idx + 1]) + Math.abs(fgData[idx + 2] - bgData[idx + 2]);
                  };
                  const findEdges = (y0, y1) => {
                    const ls = [], rs = [];
                    for (let y = y0; y <= y1; y++) {
                      let bestL = null, bestLScore = 24;
                      for (let x = Math.max(2, Math.floor(leftGeomX - 10)); x <= Math.min(canvas.width - 3, Math.ceil(leftGeomX + 10)); x++) {
                        const sc = rowDiff(x + 1, y) - rowDiff(x - 1, y);
                        if (sc > bestLScore) { bestLScore = sc; bestL = x; }
                      }
                      if (bestL !== null) ls.push(bestL);
                      let bestR = null, bestRScore = 24;
                      for (let x = Math.max(2, Math.floor(rightGeomX - 10)); x <= Math.min(canvas.width - 3, Math.ceil(rightGeomX + 10)); x++) {
                        const sc = rowDiff(x - 1, y) - rowDiff(x + 1, y);
                        if (sc > bestRScore) { bestRScore = sc; bestR = x; }
                      }
                      if (bestR !== null) rs.push(bestR);
                    }
                    return { left: median(ls), right: median(rs) };
                  };
                  const top = findEdges(yTopStart, yTopEnd);
                  const bot = findEdges(yBotStart, yBotEnd);
                  results.push({
                    idx: info.idx,
                    leftDelta: (top.left !== null && bot.left !== null) ? Math.abs(top.left - bot.left) : 0,
                    rightDelta: (top.right !== null && bot.right !== null) ? Math.abs(top.right - bot.right) : 0,
                    top,
                    bot
                  });
                }
                resolve(results);
              }));
            }));
          }));
        })`, true);

        for (const pr of pixelPlumb) {
          assert(pr.leftDelta <= 2.5, `${label} pic#${pr.idx + 1} rendered left frame edge not plumb: delta=${pr.leftDelta}px (${JSON.stringify(pr)})`);
          assert(pr.rightDelta <= 2.5, `${label} pic#${pr.idx + 1} rendered right frame edge not plumb: delta=${pr.rightDelta}px (${JSON.stringify(pr)})`);
        }
      }

      return geomRes.infos;
    }

    // ------------------------------------------------------------------
    // Edge Case 1 & 2: Living room rug overlapping existingCarpet (under vs over) + Export handle suppression
    // ------------------------------------------------------------------
    await evalJs(`(() => {
      const st = window.__visualizerState;
      const canvas = document.querySelector('#canvas');
      st.x = Math.round(canvas.width * 0.56);
      st.y = Math.round(canvas.height * 0.76);
      st.scale = 135;
      st.placementTouched = true;
      document.querySelector('#scale').value = 135;
      document.querySelector('#scale').dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-carpet-layer="under"]').click();
    })()`);
    await wait(250);
    await captureEdgeCase('01-living-rug-overlap-under.png', 'Living Room: Rug overlapping existing carpet (UNDER)');

    // Real-browser export handle suppression check (catches M8 if rotation handle leaks during export)
    const exportHandleCheck = await evalJs(`(async () => {
      const wg = await import('/wall-geometry.mjs?v=36');
      const st = window.__visualizerState;
      const canvas = document.querySelector('#canvas');
      const ctx = canvas.getContext('2d');
      st.selected = true;
      st.editMode = 'move';
      const rect = wg.computeProductDimensions({
        mode: 'rug',
        product: st.rugProduct,
        scaleValue: st.scale * st.roomScale,
        perspectiveValue: st.perspective,
        x: st.x,
        y: st.y,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        floorHorizon: st.rugFloorHorizon
      });
      const quad = wg.calculateRugProjection({
        product: st.rugProduct,
        rect,
        scale: st.scale,
        rotation: st.rotation,
        perspective: st.perspective,
        x: st.x,
        y: st.y,
        cornerOffsets: st.cornerOffsets,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        floorDirection: st.floorDirection,
        floorHorizon: st.rugFloorHorizon
      }).quad;
      const top = { x: (quad[0].x + quad[1].x) / 2, y: (quad[0].y + quad[1].y) / 2 };
      const dx = top.x - st.x, dy = top.y - st.y;
      const len = Math.max(1, Math.hypot(dx, dy));
      const hx = Math.round(top.x + dx / len * 42);
      const hy = Math.round(top.y + dy / len * 42);
      const rx = Math.max(0, hx - 20), ry = Math.max(0, hy - 20);
      const rw = Math.min(canvas.width - rx, 40), rh = Math.min(canvas.height - ry, 40);

      // Re-render with selected=true to measure handle pixels
      document.querySelector('#scale').dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const withHandle = ctx.getImageData(rx, ry, rw, rh).data;

      // Capture exported dataUrl via #downloadButton click
      let exportedUrl = '';
      const origToDataURL = canvas.toDataURL;
      const origAnchorClick = HTMLAnchorElement.prototype.click;
      canvas.toDataURL = function(...a) { exportedUrl = origToDataURL.apply(this, a); return exportedUrl; };
      HTMLAnchorElement.prototype.click = function() {};
      try {
        document.querySelector('#downloadButton').click();
      } finally {
        canvas.toDataURL = origToDataURL;
        HTMLAnchorElement.prototype.click = origAnchorClick;
      }

      // Compare against deselected clean render
      st.selected = false;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const cleanPatch = ctx.getImageData(rx, ry, rw, rh).data;

      const expImg = new Image();
      await new Promise((res, rej) => { expImg.onload = res; expImg.onerror = rej; expImg.src = exportedUrl; });
      const tmp = document.createElement('canvas');
      tmp.width = canvas.width; tmp.height = canvas.height;
      const tctx = tmp.getContext('2d');
      tctx.drawImage(expImg, 0, 0);
      const exportPatch = tctx.getImageData(rx, ry, rw, rh).data;

      let handleVsCleanDiff = 0;
      let exportVsCleanDiff = 0;
      for (let i = 0; i < cleanPatch.length; i += 4) {
        const d1 = Math.abs(withHandle[i] - cleanPatch[i]) + Math.abs(withHandle[i + 1] - cleanPatch[i + 1]) + Math.abs(withHandle[i + 2] - cleanPatch[i + 2]);
        if (d1 > handleVsCleanDiff) handleVsCleanDiff = d1;
        const d2 = Math.abs(exportPatch[i] - cleanPatch[i]) + Math.abs(exportPatch[i + 1] - cleanPatch[i + 1]) + Math.abs(exportPatch[i + 2] - cleanPatch[i + 2]);
        if (d2 > exportVsCleanDiff) exportVsCleanDiff = d2;
      }
      return { handleVsCleanDiff, exportVsCleanDiff, exportingAfter: st.exporting };
    })()`, true);
    assert(exportHandleCheck.handleVsCleanDiff > 100, `Expected visible rotation handle when selected=true (diff=${exportHandleCheck.handleVsCleanDiff})`);
    assert.equal(exportHandleCheck.exportVsCleanDiff, 0, `Exported PNG must contain zero handle pixels (diff=${exportHandleCheck.exportVsCleanDiff})`);
    assert.equal(exportHandleCheck.exportingAfter, false, 'state.exporting must reset to false after export');
    const underCarpetSample = await evalJs(`(() => {
      const canvas = document.querySelector('#canvas');
      const ctx = canvas.getContext('2d');
      const cx = Math.round(canvas.width * 0.48);
      const cy = Math.round(canvas.height * 0.73);
      const d = ctx.getImageData(cx - 8, cy - 8, 16, 16).data;
      let r = 0, g = 0, b = 0, n = d.length / 4;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
    })()`);
    const underSofaSample = await sampleCanvasPatch(340, 500);

    await evalJs(`document.querySelector('[data-carpet-layer="over"]').click()`);
    await wait(250);
    await captureEdgeCase('02-living-rug-overlap-over.png', 'Living Room: Rug overlapping existing carpet (OVER)');
    const overCarpetSample = await evalJs(`(() => {
      const canvas = document.querySelector('#canvas');
      const ctx = canvas.getContext('2d');
      const cx = Math.round(canvas.width * 0.48);
      const cy = Math.round(canvas.height * 0.73);
      const d = ctx.getImageData(cx - 8, cy - 8, 16, 16).data;
      let r = 0, g = 0, b = 0, n = d.length / 4;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
    })()`);
    const overSofaSample = await sampleCanvasPatch(340, 500);

    const carpetDelta = Math.abs(overCarpetSample[0] - underCarpetSample[0]) +
      Math.abs(overCarpetSample[1] - underCarpetSample[1]) +
      Math.abs(overCarpetSample[2] - underCarpetSample[2]);
    assert(carpetDelta > 30, `Living under vs over overlapping existingCarpet must differ visibly (delta=${carpetDelta})`);
    assert.deepEqual(underSofaSample, overSofaSample, 'Sofa occlusion must remain identical in under and over modes');

    // ------------------------------------------------------------------
    // Edge Case 3 & 4: Rug Blue (Indigo) + Rug Neutral (Ivory) alpha/halo check
    // ------------------------------------------------------------------
    await evalJs(`document.querySelector('[data-id="rug-blue"]').click()`);
    await waitForReady({ presetId: 'living', mode: 'rug', rugId: 'rug-blue' });
    await wait(250);
    const indigoAlphaCheck = await evalJs(`(async () => {
      const rr = await import('/rug-renderer.mjs?v=36');
      const st = window.__visualizerState;
      const img = st.rugImage;
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const cx = c.getContext('2d');
      cx.drawImage(img, 0, 0);
      const d = cx.getImageData(0, 0, c.width, c.height).data;
      const corners = [
        d[3],
        d[(c.width - 1) * 4 + 3],
        d[((c.height - 1) * c.width) * 4 + 3],
        d[(c.height * c.width - 1) * 4 + 3]
      ];

      // Real WebGL2 drawRug check with blackLift > 0 on (1) rug-blue AND (2) transparent-corner image
      const glCanvas = document.createElement('canvas');
      glCanvas.width = 300; glCanvas.height = 240;
      const glCtx = glCanvas.getContext('2d');
      const roomPixels = { width: 300, height: 240, data: new Uint8ClampedArray(300 * 240 * 4).fill(140) };
      const light = {
        width: 1,
        height: 1,
        data: new Uint8Array([128, 0, 128, 255]),
        ambientTint: [1, 1, 1],
        grainAmount: 0,
        blackLift: 0.09,
        contrastScale: 0.91,
        lightDir: [0, 1]
      };
      const quad = [{ x: 40, y: 40 }, { x: 260, y: 40 }, { x: 260, y: 200 }, { x: 40, y: 200 }];

      rr.drawRug(glCtx, { image: img, quad, roomPixels, light, opacity: 1, shadow: 0, softEdge: true });
      const indigoRender = glCtx.getImageData(0, 0, 300, 240).data;
      const indigoCenterAlpha = indigoRender[(120 * 300 + 150) * 4 + 3];
      const indigoOuterCorner = [indigoRender[0], indigoRender[1], indigoRender[2], indigoRender[3]];

      // Synthetic 64x64 image anchored at (0,0) and (63,63) so visibleRugBounds doesn't crop transparent top-right & bottom-left corners
      const borderImg = document.createElement('canvas');
      borderImg.width = 64; borderImg.height = 64;
      const bCtx = borderImg.getContext('2d');
      bCtx.fillStyle = 'rgba(180, 50, 50, 1)';
      bCtx.fillRect(16, 16, 32, 32);
      bCtx.fillStyle = 'rgba(10, 10, 10, 1)';
      bCtx.fillRect(0, 0, 1, 1);
      bCtx.fillRect(63, 63, 1, 1);
      // Fill target with opaque black so premultiplied-alpha RGB halo (rgb > 0 when alpha === 0) shows up additively
      glCtx.fillStyle = '#000000';
      glCtx.fillRect(0, 0, 300, 240);
      rr.drawRug(glCtx, { image: borderImg, quad, roomPixels, light, opacity: 1, shadow: 0, softEdge: true });
      const borderRender = glCtx.getImageData(0, 0, 300, 240).data;
      const samplePx = (px, py) => {
        const idx = (py * 300 + px) * 4;
        return [borderRender[idx], borderRender[idx + 1], borderRender[idx + 2], borderRender[idx + 3]];
      };
      return {
        w: c.width,
        h: c.height,
        cornerAlphas: corners,
        indigoCenterAlpha,
        indigoOuterCorner,
        insideTransparentCorners: [
          samplePx(235, 50),
          samplePx(55, 190)
        ],
        insideOpaqueCenter: samplePx(150, 120)
      };
    })()`, true);
    assert(indigoAlphaCheck.cornerAlphas.every(a => a < 20), `rug-indigo corners must be transparent (got ${indigoAlphaCheck.cornerAlphas})`);
    assert(indigoAlphaCheck.indigoCenterAlpha > 200, `WebGL2 rug-indigo center must be opaque (got ${indigoAlphaCheck.indigoCenterAlpha})`);
    assert.deepEqual(indigoAlphaCheck.indigoOuterCorner, [0, 0, 0, 0], `WebGL2 rug-indigo outer corner must be [0,0,0,0], got ${indigoAlphaCheck.indigoOuterCorner}`);
    for (const px of indigoAlphaCheck.insideTransparentCorners) {
      assert.deepEqual(px, [0, 0, 0, 255], `WebGL2 transparent corner inside quad must have zero halo [0,0,0,255] over black, got ${px}`);
    }
    assert(indigoAlphaCheck.insideOpaqueCenter[3] > 200, 'WebGL2 synthetic rug center must be opaque');
    await captureEdgeCase('03-living-rug-blue-indigo.png', 'Living Room: Indigo Medallion rug (clean fringe alpha)');

    await evalJs(`document.querySelector('[data-id="rug-neutral"]').click()`);
    await waitForReady({ presetId: 'living', mode: 'rug', rugId: 'rug-neutral' });
    await wait(250);
    await captureEdgeCase('04-living-rug-ivory-neutral.png', 'Living Room: Anatolian Ivory rug');

    // Restore rug-red before picture/benchmark steps
    await evalJs(`document.querySelector('[data-id="rug-red"]').click()`);
    await waitForReady({ presetId: 'living', mode: 'rug', rugId: 'rug-red' });

    // ------------------------------------------------------------------
    // Edge Case 5: Living 3-picture extreme scale=200 (plumb rotation=0), wallAngle override/auto, corner drag, & fit recovery
    // ------------------------------------------------------------------
    await evalJs(`document.querySelector('[data-mode="picture"]').click()`);
    await waitForReady({ presetId: 'living', mode: 'picture', picCount: 1 });
    await evalJs(`document.querySelector('#addPictureButton').click()`);
    await waitForReady({ presetId: 'living', mode: 'picture', picCount: 2 });
    await evalJs(`document.querySelector('#addPictureButton').click()`);
    await waitForReady({ presetId: 'living', mode: 'picture', picCount: 3 });

    const fitLifecycle = await evalJs(`(() => {
      const st = window.__visualizerState;
      const rotWrap = document.querySelector('#rotationWrap');
      const rotWrapHidden = rotWrap ? (rotWrap.hidden || getComputedStyle(rotWrap).display === 'none') : false;

      const results = [];
      for (let i = 0; i < st.pictures.length; i++) {
        st.activePictureIndex = i;
        document.querySelector('#scale').value = 200;
        document.querySelector('#scale').dispatchEvent(new Event('input', { bubbles: true }));
        // Dispatch #rotation=35 input to prove picture mode enforces plumb rotation=0
        document.querySelector('#rotation').value = 35;
        document.querySelector('#rotation').dispatchEvent(new Event('input', { bubbles: true }));
        results.push({ idx: i, x: st.pictures[i].x, y: st.pictures[i].y, fit200: st.pictures[i].fit ?? 1, rot: st.pictures[i].rotation });
      }

      // Test #wallAngle manual override & #wallAngleAutoBtn reset on picture 0
      st.activePictureIndex = 0;
      const origX = st.pictures[0].x;
      document.querySelector('#wallAngle').value = 25;
      document.querySelector('#wallAngle').dispatchEvent(new Event('input', { bubbles: true }));
      const manualYaw = st.pictures[0].wallYaw;
      document.querySelector('#wallAngleAutoBtn').click();
      const autoYawAfterBtn = st.pictures[0].wallYaw;

      // Probe drag toward sloping ceiling soffit on active picture, then scale back down to 100 and check fit recovery
      const active = st.pictures[0];
      const fitAt200 = active.fit ?? 1;
      const canvas = document.querySelector('#canvas');
      const box = canvas.getBoundingClientRect();
      const sx = box.left + (active.x * box.width / canvas.width);
      const sy = box.top + (active.y * box.height / canvas.height);
      canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: sx, clientY: sy, bubbles: true, cancelable: true, pointerId: 1 }));
      canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: sx + 120, clientY: box.top + 80, bubbles: true, cancelable: true, pointerId: 1 }));
      const draggedY = active.y;
      canvas.dispatchEvent(new PointerEvent('pointerup', { clientX: sx + 120, clientY: box.top + 80, bubbles: true, cancelable: true, pointerId: 1 }));
      st.activePictureIndex = 0;
      const clampedCssX = box.left + (active.x * box.width / canvas.width);
      const clampedCssY = box.top + (active.y * box.height / canvas.height);
      canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: clampedCssX, clientY: clampedCssY, bubbles: true, cancelable: true, pointerId: 1 }));
      canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: sx, clientY: sy, bubbles: true, cancelable: true, pointerId: 1 }));
      canvas.dispatchEvent(new PointerEvent('pointerup', { clientX: sx, clientY: sy, bubbles: true, cancelable: true, pointerId: 1 }));
      document.querySelector('#scale').value = 100;
      document.querySelector('#scale').dispatchEvent(new Event('input', { bubbles: true }));
      const fitAt100 = active.fit ?? 1;
      const posAfterRecover = { x: active.x, y: active.y };
      // Restore scale=200 (rotation remains locked at 0)
      document.querySelector('#scale').value = 200;
      document.querySelector('#scale').dispatchEvent(new Event('input', { bubbles: true }));
      return { results, rotWrapHidden, origX, manualYaw, autoYawAfterBtn, draggedY, fitAt200, fitAt100, posAfterRecover };
    })()`);
    console.log('[Edge Case 5 Fit Lifecycle]', JSON.stringify(fitLifecycle));
    assert.equal(fitLifecycle.rotWrapHidden, true, '#rotationWrap must be hidden in picture mode');
    assert.equal(fitLifecycle.manualYaw, 25, `#wallAngle override must set wallYaw=25, got ${fitLifecycle.manualYaw}`);
    assert.equal(fitLifecycle.autoYawAfterBtn, null, '#wallAngleAutoBtn must reset wallYaw to null');
    assert(fitLifecycle.results.every(r => r.rot === 0), `All pictures must lock rotation=0, got ${JSON.stringify(fitLifecycle.results)}`);
    assert(fitLifecycle.draggedY > 120, `Soffit drag probe must clamp picture below ceiling soffit, got y=${fitLifecycle.draggedY}`);
    assert.equal(fitLifecycle.fitAt100, 1, `fit must recover to 1 at scale=100, got ${fitLifecycle.fitAt100}`);
    await wait(250);
    await verifyPicturesInBrowser('05-living');
    await captureEdgeCase('05-living-3pic-extreme-scale-rot.png', 'Living Room: 3 Plumb Pictures at extreme scale=200');

    // ------------------------------------------------------------------
    // Edge Case 6: Dining extreme scale=200 plumb pictures + scaled/rotated rug + chair occlusion
    // ------------------------------------------------------------------
    await evalJs(`document.querySelector('[data-room-preset="dining"]').click()`);
    await waitForReady({ presetId: 'dining', mode: 'picture', picCount: 3 });
    await evalJs(`(() => {
      const st = window.__visualizerState;
      st.scale = 145;
      st.rotation = 35;
      st.placementTouched = true;
      for (let i = 0; i < st.pictures.length; i++) {
        st.activePictureIndex = i;
        document.querySelector('#scale').value = 200;
        document.querySelector('#scale').dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    await wait(250);
    await verifyPicturesInBrowser('06-dining');
    const diningChairOcc = await evalJs(`(() => {
      const st = window.__visualizerState;
      const canvas = document.querySelector('#canvas');
      const cx = Math.round(canvas.width * (1080 / 1200));
      const cy = Math.round(canvas.height * (660 / 800));
      const occVal = st.objectMask ? st.objectMask[cy * canvas.width + cx] : 0;
      return { occVal, rugScale: st.scale, rugRot: st.rotation };
    })()`);
    assert(diningChairOcc.occVal > 128, `Dining foreground chair mask must occlude at (1080,660), got ${diningChairOcc.occVal}`);
    assert.equal(diningChairOcc.rugRot, 35, 'Dining rug rotation must remain unlocked (35°)');
    await captureEdgeCase('06-dining-extreme-pic-and-rug.png', 'Dining Room: Plumb extreme pictures (200%) + rug (145%/35°)');

    // ------------------------------------------------------------------
    // Edge Case 7 & 8: Entryway extreme plumb pictures + rug overlapping doormat (under vs over)
    // ------------------------------------------------------------------
    await evalJs(`document.querySelector('[data-room-preset="entryway"]').click()`);
    await waitForReady({ presetId: 'entryway', mode: 'picture', picCount: 3 });
    await evalJs(`(() => {
      const st = window.__visualizerState;
      const canvas = document.querySelector('#canvas');
      st.y = Math.round(canvas.height * 0.80);
      st.scale = 120;
      st.placementTouched = true;
      for (let i = 0; i < st.pictures.length; i++) {
        st.activePictureIndex = i;
        document.querySelector('#scale').value = 200;
        document.querySelector('#scale').dispatchEvent(new Event('input', { bubbles: true }));
      }
      document.querySelector('[data-carpet-layer="under"]').click();
    })()`);
    await wait(250);
    await verifyPicturesInBrowser('07-entryway');
    await captureEdgeCase('07-entryway-extreme-pic-and-rug-under.png', 'Entryway: Plumb extreme pictures + rug overlapping doormat (UNDER)');
    const doormatCenter = await evalJs(`(() => {
      const st = window.__visualizerState;
      const canvas = document.querySelector('#canvas');
      const m = st.carpetMask;
      let sx = 0, sy = 0, n = 0;
      if (m) {
        for (let y = 0; y < canvas.height; y++) {
          for (let x = 0; x < canvas.width; x++) {
            if (m[y * canvas.width + x] > 128) { sx += x; sy += y; n++; }
          }
        }
      }
      return n > 0 ? { cx: Math.round(sx / n), cy: Math.round(sy / n) } : { cx: Math.round(canvas.width * 0.50), cy: Math.round(canvas.height * 0.815) };
    })()`);
    const entryUnderPatch = await sampleCanvasPatch(doormatCenter.cx, doormatCenter.cy, 8);

    await evalJs(`document.querySelector('[data-carpet-layer="over"]').click()`);
    await wait(250);
    await captureEdgeCase('08-entryway-rug-over-doormat.png', 'Entryway: Rug overlapping doormat (OVER)');
    const entryOverPatch = await sampleCanvasPatch(doormatCenter.cx, doormatCenter.cy, 8);
    const entryCarpetDelta = Math.abs(entryOverPatch[0] - entryUnderPatch[0]) +
      Math.abs(entryOverPatch[1] - entryUnderPatch[1]) +
      Math.abs(entryOverPatch[2] - entryUnderPatch[2]);
    assert(entryCarpetDelta > 30, `Entryway under vs over doormat must differ visibly (delta=${entryCarpetDelta})`);

    // Verify all 6 catalog SKUs load cleanly with zero network errors
    await evalJs(`document.querySelector('[data-room-preset="living"]').click()`);
    await waitForReady({ presetId: 'living', mode: 'picture' });
    for (const pid of ['picture-portrait', 'picture-wide', 'picture-square']) {
      await evalJs(`document.querySelector('[data-id="${pid}"]').click()`);
      await wait(150);
    }
    await evalJs(`document.querySelector('[data-mode="rug"]').click()`);
    await waitForReady({ presetId: 'living', mode: 'rug' });
    for (const rid of ['rug-red', 'rug-blue', 'rug-neutral']) {
      await evalJs(`document.querySelector('[data-id="${rid}"]').click()`);
      await waitForReady({ presetId: 'living', mode: 'rug', rugId: rid });
    }
    await evalJs(`document.querySelector('[data-id="rug-red"]').click()`);
    await waitForReady({ presetId: 'living', mode: 'rug', rugId: 'rug-red' });

    let gpuRugDrag = null;
    let gpuPic1Drag = null;
    let gpuPic3Drag = null;
    let presetSwitches = null;

    if (!skipBench) {
      // ------------------------------------------------------------------
      // Benchmarks (RTX 4060 GPU): 60-rAF Drag + texImage2D + Preset Switching
      // ------------------------------------------------------------------
      await evalJs(`(() => {
        window.__texImage2DCount = 0;
        const origTex = WebGL2RenderingContext.prototype.texImage2D;
        WebGL2RenderingContext.prototype.texImage2D = function(...a) {
          window.__texImage2DCount++;
          return origTex.apply(this, a);
        };
      })()`);

      async function benchDrag60(targetType) {
        return await evalJs(`new Promise(resolve => {
          const canvas = document.querySelector('#canvas');
          const box = canvas.getBoundingClientRect();
          const st = window.__visualizerState;
          const isRug = ${JSON.stringify(targetType)} === 'rug';
          const cx = isRug ? st.x : st.pictures[st.activePictureIndex].x;
          const cy = isRug ? st.y : st.pictures[st.activePictureIndex].y;
          const sx = box.left + (cx * box.width / canvas.width);
          const sy = box.top + (cy * box.height / canvas.height);

          canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: sx, clientY: sy, bubbles: true, cancelable: true, pointerId: 1 }));
          const deltas = [];
          let frame = 0, lastT = performance.now();
          function step() {
            const now = performance.now();
            if (frame > 0) deltas.push(now - lastT);
            lastT = now;
            if (frame === 0) window.__texImage2DCount = 0;
            if (frame === 10) window.__tex10 = window.__texImage2DCount;
            if (frame >= 60) {
              canvas.dispatchEvent(new PointerEvent('pointerup', { clientX: sx, clientY: sy, bubbles: true, cancelable: true, pointerId: 1 }));
              resolve({ deltas, texImage2D10: window.__tex10 ?? window.__texImage2DCount });
              return;
            }
            const dx = Math.sin(frame * 0.25) * 30;
            const dy = Math.cos(frame * 0.25) * 15;
            canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: sx + dx, clientY: sy + dy, bubbles: true, cancelable: true, pointerId: 1 }));
            frame++;
            requestAnimationFrame(step);
          }
          requestAnimationFrame(step);
        })`, true);
      }

      // Reset living room cleanly before benchmarking drag
      await evalJs(`document.querySelector('[data-room-preset="living"]').click()`);
      await waitForReady({ presetId: 'living', mode: 'rug' });
      await wait(200);
      gpuRugDrag = await benchDrag60('rug');

      await evalJs(`document.querySelector('[data-mode="picture"]').click()`);
      await waitForReady({ presetId: 'living', mode: 'picture', picCount: 1 });
      await wait(200);
      gpuPic1Drag = await benchDrag60('picture');

      await evalJs(`document.querySelector('#addPictureButton').click()`);
      await waitForReady({ presetId: 'living', mode: 'picture', picCount: 2 });
      await evalJs(`document.querySelector('#addPictureButton').click()`);
      await waitForReady({ presetId: 'living', mode: 'picture', picCount: 3 });
      await wait(200);
      gpuPic3Drag = await benchDrag60('picture');

      // Preset switching latency on fresh page load (cold dining & entryway, then warm)
      await send('Page.navigate', { url: baseUrl });
      await waitForReady({ presetId: 'living', mode: 'rug' });
      await wait(200);

      async function measureSwitch(targetPreset) {
        return await evalJs(`new Promise(resolve => {
          const btn = document.querySelector('[data-room-preset="${targetPreset}"]');
          const t0 = performance.now();
          let maxRafGap = 0, lastRaf = t0, maskedMs = null;
          btn.click();
          const syncBlockMs = performance.now() - t0;
          function poll() {
            const now = performance.now();
            maxRafGap = Math.max(maxRafGap, now - lastRaf);
            lastRaf = now;
            const st = window.__visualizerState;
            if (st.currentPresetId === '${targetPreset}' && st.floorMask) {
              if (maskedMs === null) maskedMs = now - t0;
              if (!st.lightingPending) {
                resolve({
                  syncBlockMs: +syncBlockMs.toFixed(2),
                  maxRafGapMs: +maxRafGap.toFixed(1),
                  maskedReadyMs: +maskedMs.toFixed(1),
                  fullLightingMs: +(now - t0).toFixed(1)
                });
                return;
              }
            }
            requestAnimationFrame(poll);
          }
          requestAnimationFrame(poll);
        })`, true);
      }

      presetSwitches = {
        coldLivingToDining: await measureSwitch('dining'),
        coldDiningToEntryway: await measureSwitch('entryway'),
        warmEntrywayToLiving: await measureSwitch('living'),
        warmLivingToDining: await measureSwitch('dining'),
        warmDiningToEntryway: await measureSwitch('entryway')
      };
    }

    // ------------------------------------------------------------------
    // Edge Case 9: Custom / Unseen Synthetic Perspective Room Upload (with deterministic floorMask + estimateCamera)
    // ------------------------------------------------------------------
    await send('Page.navigate', { url: baseUrl });
    await waitForReady({ presetId: 'living', mode: 'rug' });
    await wait(150);
    await evalJs(`(() => {
      const st = window.__visualizerState;
      if (st.detector) { st.detector.terminate(); st.detector = null; }
      window.__OrigWorker = window.Worker;
      window.Worker = function(url, opts) {
        const u = String(url);
        if (!u.includes('detection-worker')) {
          return new window.__OrigWorker(url, opts);
        }
        const listeners = new Map();
        return {
          addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
          },
          removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
          },
          terminate() {},
          postMessage(payload) {
            const { id, width: w, height: h } = payload;
            const poly = [[0, 745], [420, 510], [1200, 510], [1200, 800], [0, 800]].map(([px, py]) => [px * w / 1200, py * h / 800]);
            const mask = new Uint8Array(w * h);
            for (let y = Math.floor(508 * h / 800); y < h; y++) {
              for (let x = 0; x < w; x++) {
                let inside = false;
                for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
                  const ax = poly[i][0], ay = poly[i][1], bx = poly[j][0], by = poly[j][1];
                  if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
                }
                if (inside) mask[y * w + x] = 255;
              }
            }
            const empty = new Uint8Array(w * h);
            setTimeout(() => {
              const evt = { data: { id, type: 'complete', mask, objects: empty, carpets: empty, windows: empty } };
              for (const fn of (listeners.get('message') || [])) fn(evt);
            }, 15);
          }
        };
      };
    })()`);

    await evalJs(`new Promise(resolve => {
      const c = document.createElement('canvas');
      c.width = 1200; c.height = 800;
      const cx = c.getContext('2d');
      // Ceiling & walls with off-center vanishing point (760, 320)
      cx.fillStyle = '#e7dfd4';
      cx.fillRect(0, 0, 1200, 800);
      cx.fillStyle = '#d3c7b8';
      cx.beginPath(); cx.moveTo(0, 52); cx.lineTo(420, 200); cx.lineTo(420, 510); cx.lineTo(0, 745); cx.closePath(); cx.fill();
      // Corner crease line at x=420
      cx.strokeStyle = 'rgba(100, 88, 75, 0.35)';
      cx.lineWidth = 2;
      cx.beginPath(); cx.moveTo(420, 200); cx.lineTo(420, 510); cx.stroke();
      // Floor plane
      cx.fillStyle = '#9a7856';
      cx.beginPath(); cx.moveTo(0, 745); cx.lineTo(420, 510); cx.lineTo(1200, 510); cx.lineTo(1200, 800); cx.lineTo(0, 800); cx.closePath(); cx.fill();
      // Floor plank perspective lines converging to (760, 320)
      cx.strokeStyle = 'rgba(70, 48, 28, 0.45)';
      cx.lineWidth = 2;
      for (const fx of [100, 300, 500, 700, 900, 1100]) {
        cx.beginPath();
        cx.moveTo(760 + (fx - 760) * 0.40, 510);
        cx.lineTo(fx, 800);
        cx.stroke();
      }
      // Sunlight patch on floor
      cx.fillStyle = 'rgba(255, 245, 215, 0.45)';
      cx.beginPath(); cx.moveTo(520, 560); cx.lineTo(860, 560); cx.lineTo(980, 740); cx.lineTo(460, 740); cx.closePath(); cx.fill();

      c.toBlob(blob => {
        const file = new File([blob], 'unseen-synthetic-room.png', { type: 'image/png' });
        const dt = new DataTransfer();
        dt.items.add(file);
        const input = document.querySelector('#photoInput');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        resolve(true);
      }, 'image/png');
    })`, true);

    await waitForReady({ requirePreset: false, requireFloorMask: true, mode: 'rug' });
    await evalJs(`document.querySelector('[data-mode="picture"]').click()`);
    await waitForReady({ requirePreset: false, requireFloorMask: true, mode: 'picture', picCount: 1 });
    await evalJs(`document.querySelector('#addPictureButton').click()`);
    await waitForReady({ requirePreset: false, requireFloorMask: true, mode: 'picture', picCount: 2 });

    // Place Picture 0 cleanly on angled left wall (x=200) and Picture 1 cleanly on flat back wall (x=760) via real pointer drag
    await evalJs(`(() => {
      const st = window.__visualizerState;
      const canvas = document.querySelector('#canvas');
      const box = canvas.getBoundingClientRect();
      const dragPicTo = (idx, targetNormX, targetNormY) => {
        st.activePictureIndex = idx;
        const p = st.pictures[idx];
        const sx = box.left + (p.x * box.width / canvas.width);
        const sy = box.top + (p.y * box.height / canvas.height);
        const tx = box.left + (targetNormX * box.width);
        const ty = box.top + (targetNormY * box.height);
        canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: sx, clientY: sy, bubbles: true, cancelable: true, pointerId: 1 }));
        canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: tx, clientY: ty, bubbles: true, cancelable: true, pointerId: 1 }));
        canvas.dispatchEvent(new PointerEvent('pointerup', { clientX: tx, clientY: ty, bubbles: true, cancelable: true, pointerId: 1 }));
      };
      dragPicTo(0, 200 / 1200, 360 / 800);
      dragPicTo(1, 760 / 1200, 310 / 800);
      if (window.__OrigWorker) { window.Worker = window.__OrigWorker; delete window.__OrigWorker; }
    })()`);
    await wait(250);

    const customPicInfos = await verifyPicturesInBrowser('09-custom-unseen-room');
    assert.equal(customPicInfos.length, 2, '09-custom-unseen-room must have 2 pictures');
    const cornerX = customPicInfos[0].canvasW * (420 / 1200);
    const leftPic = customPicInfos[0].x < cornerX ? customPicInfos[0] : customPicInfos[1];
    const backPic = customPicInfos[0].x < cornerX ? customPicInfos[1] : customPicInfos[0];
    assert(leftPic.autoYaw >= 75, `09 left-wall picture must have steep projective yaw >= 75°, got yaw=${leftPic.autoYaw}`);
    assert.equal(Math.round(backPic.autoYaw), 0, `09 back-wall picture must snap to flat back wall (yaw === 0°), got yaw=${backPic.autoYaw}`);

    // Verify left-wall picture edges converge to the room's exact vanishing point (760, 320)
    const lq = leftPic.frontQuad;
    const hLeft = Math.hypot(lq[3].x - lq[0].x, lq[3].y - lq[0].y);
    const hRight = Math.hypot(lq[2].x - lq[1].x, lq[2].y - lq[1].y);
    const wScreen = Math.abs(lq[1].x - lq[0].x);
    assert(hLeft > hRight, `09 left-wall picture must taper toward corner (hLeft=${hLeft.toFixed(1)} > hRight=${hRight.toFixed(1)})`);
    assert(wScreen / hLeft < 0.35, `09 left-wall picture must be foreshortened (w/h=${(wScreen / hLeft).toFixed(3)} < 0.35)`);
    const mTop = (lq[1].y - lq[0].y) / (lq[1].x - lq[0].x);
    const mBot = (lq[2].y - lq[3].y) / (lq[2].x - lq[3].x);
    const vx = (lq[3].y - lq[0].y + mTop * lq[0].x - mBot * lq[3].x) / (mTop - mBot);
    const vy = lq[0].y + mTop * (vx - lq[0].x);
    const expectedVx = 760 * (leftPic.canvasW / 1200);
    const expectedVy = 320 * (leftPic.canvasH / 800);
    assert(Math.abs(vx - expectedVx) < 12, `09 left-wall vanishing point vx=${vx.toFixed(2)} must align near ${expectedVx}`);
    assert(Math.abs(vy - expectedVy) < 12, `09 left-wall vanishing point vy=${vy.toFixed(2)} must align near ${expectedVy}`);

    for (const pt of [...leftPic.frontQuad, ...leftPic.backQuad]) {
      assert(pt.x < cornerX, `09 left-wall picture corner x=${pt.x.toFixed(1)} must not cross corner x=${cornerX}`);
    }
    for (const pt of [...backPic.frontQuad, ...backPic.backQuad]) {
      assert(pt.x > cornerX, `09 back-wall picture corner x=${pt.x.toFixed(1)} must not cross corner x=${cornerX}`);
    }

    await captureEdgeCase('09-custom-unseen-room.png', 'Unseen Custom Uploaded Room: Rug + Angled Left & Flat Back Pictures');

    assert.equal(failedUrls.length, 0, `Failed network requests: ${failedUrls.join(', ')}`);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);

    return {
      glInfo,
      networkInitial,
      gpuRugDrag: gpuRugDrag ? { ...stats(gpuRugDrag.deltas), texImage2D10: gpuRugDrag.texImage2D10 } : null,
      gpuPic1Drag: gpuPic1Drag ? { ...stats(gpuPic1Drag.deltas), texImage2D10: gpuPic1Drag.texImage2D10 } : null,
      gpuPic3Drag: gpuPic3Drag ? { ...stats(gpuPic3Drag.deltas), texImage2D10: gpuPic3Drag.texImage2D10 } : null,
      presetSwitches
    };
  });
}

async function runUnthrottledGpuBench() {
  return withChrome({
    extraArgs: [
      '--use-angle=d3d11',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--force_high_performance_gpu',
      '--disable-frame-rate-limit',
      '--disable-gpu-vsync'
    ],
    port: 9243
  }, async ({ send, evalJs, waitForReady }) => {
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: baseUrl });
    await waitForReady({ presetId: 'living', mode: 'rug' });
    await wait(200);

    await evalJs(`(() => {
      window.__texImage2DCount = 0;
      const origTex = WebGL2RenderingContext.prototype.texImage2D;
      WebGL2RenderingContext.prototype.texImage2D = function(...a) {
        window.__texImage2DCount++;
        return origTex.apply(this, a);
      };
    })()`);

    async function benchDrag60(targetType) {
      return await evalJs(`new Promise(resolve => {
        const canvas = document.querySelector('#canvas');
        const box = canvas.getBoundingClientRect();
        const st = window.__visualizerState;
        const isRug = ${JSON.stringify(targetType)} === 'rug';
        const cx = isRug ? st.x : st.pictures[st.activePictureIndex].x;
        const cy = isRug ? st.y : st.pictures[st.activePictureIndex].y;
        const sx = box.left + (cx * box.width / canvas.width);
        const sy = box.top + (cy * box.height / canvas.height);

        canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: sx, clientY: sy, bubbles: true, cancelable: true, pointerId: 1 }));
        const deltas = [];
        let frame = 0, lastT = performance.now();
        function step() {
          const now = performance.now();
          if (frame > 0) deltas.push(now - lastT);
          lastT = now;
          if (frame === 0) window.__texImage2DCount = 0;
          if (frame === 10) window.__tex10 = window.__texImage2DCount;
          if (frame >= 60) {
            canvas.dispatchEvent(new PointerEvent('pointerup', { clientX: sx, clientY: sy, bubbles: true, cancelable: true, pointerId: 1 }));
            resolve({ deltas, texImage2D10: window.__tex10 ?? window.__texImage2DCount });
            return;
          }
          const dx = Math.sin(frame * 0.25) * 30;
          const dy = Math.cos(frame * 0.25) * 15;
          canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: sx + dx, clientY: sy + dy, bubbles: true, cancelable: true, pointerId: 1 }));
          frame++;
          requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      })`, true);
    }

    const rugDrag = await benchDrag60('rug');
    await evalJs(`document.querySelector('[data-mode="picture"]').click()`);
    await waitForReady({ presetId: 'living', mode: 'picture', picCount: 1 });
    await wait(200);
    const pic1Drag = await benchDrag60('picture');
    await evalJs(`document.querySelector('#addPictureButton').click()`);
    await waitForReady({ presetId: 'living', mode: 'picture', picCount: 2 });
    await evalJs(`document.querySelector('#addPictureButton').click()`);
    await waitForReady({ presetId: 'living', mode: 'picture', picCount: 3 });
    await wait(200);
    const pic3Drag = await benchDrag60('picture');

    return {
      unthrottledRugDrag: { ...stats(rugDrag.deltas), texImage2D10: rugDrag.texImage2D10 },
      unthrottledPic1Drag: { ...stats(pic1Drag.deltas), texImage2D10: pic1Drag.texImage2D10 },
      unthrottledPic3Drag: { ...stats(pic3Drag.deltas), texImage2D10: pic3Drag.texImage2D10 }
    };
  });
}

async function runCpuFallbackBench() {
  return withChrome({ extraArgs: ['--disable-gpu'], port: 9242 }, async ({ send, evalJs, waitForReady }) => {
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: baseUrl });
    await waitForReady({ presetId: 'living', mode: 'rug' });
    await wait(200);

    const glInfo = await evalJs(`(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2');
      const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
      return { renderer: String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER) || 'none') };
    })()`);

    await evalJs(`(() => {
      window.__texImage2DCount = 0;
      window.__putImageDataCount = 0;
      const origTex = WebGL2RenderingContext.prototype.texImage2D;
      WebGL2RenderingContext.prototype.texImage2D = function(...a) {
        window.__texImage2DCount++;
        return origTex.apply(this, a);
      };
      const origPut = CanvasRenderingContext2D.prototype.putImageData;
      CanvasRenderingContext2D.prototype.putImageData = function(...a) {
        window.__putImageDataCount++;
        return origPut.apply(this, a);
      };
    })()`);

    async function benchDrag60(targetType) {
      return await evalJs(`new Promise(resolve => {
        const canvas = document.querySelector('#canvas');
        const box = canvas.getBoundingClientRect();
        const st = window.__visualizerState;
        const isRug = ${JSON.stringify(targetType)} === 'rug';
        const cx = isRug ? st.x : st.pictures[st.activePictureIndex].x;
        const cy = isRug ? st.y : st.pictures[st.activePictureIndex].y;
        const sx = box.left + (cx * box.width / canvas.width);
        const sy = box.top + (cy * box.height / canvas.height);

        canvas.dispatchEvent(new PointerEvent('pointerdown', { clientX: sx, clientY: sy, bubbles: true, cancelable: true, pointerId: 1 }));
        const deltas = [];
        let frame = 0, lastT = performance.now();
        function step() {
          const now = performance.now();
          if (frame > 0) deltas.push(now - lastT);
          lastT = now;
          if (frame === 0) { window.__texImage2DCount = 0; window.__putImageDataCount = 0; }
          if (frame === 10) { window.__tex10 = window.__texImage2DCount; window.__put10 = window.__putImageDataCount; }
          if (frame >= 60) {
            canvas.dispatchEvent(new PointerEvent('pointerup', { clientX: sx, clientY: sy, bubbles: true, cancelable: true, pointerId: 1 }));
            resolve({
              deltas,
              texImage2D10: window.__tex10 ?? window.__texImage2DCount,
              putImageData10: window.__put10 ?? window.__putImageDataCount
            });
            return;
          }
          const dx = Math.sin(frame * 0.25) * 30;
          const dy = Math.cos(frame * 0.25) * 15;
          canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: sx + dx, clientY: sy + dy, bubbles: true, cancelable: true, pointerId: 1 }));
          frame++;
          requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      })`, true);
    }

    const cpuRugDrag = await benchDrag60('rug');

    await evalJs(`document.querySelector('[data-mode="picture"]').click()`);
    await waitForReady({ presetId: 'living', mode: 'picture', picCount: 1 });
    await wait(200);
    const cpuPic1Drag = await benchDrag60('picture');

    await evalJs(`document.querySelector('#addPictureButton').click()`);
    await waitForReady({ presetId: 'living', mode: 'picture', picCount: 2 });
    await evalJs(`document.querySelector('#addPictureButton').click()`);
    await waitForReady({ presetId: 'living', mode: 'picture', picCount: 3 });
    await wait(200);
    const cpuPic3Drag = await benchDrag60('picture');

    return {
      glInfo,
      cpuRugDrag: { ...stats(cpuRugDrag.deltas), texImage2D10: cpuRugDrag.texImage2D10, putImageData10: cpuRugDrag.putImageData10 },
      cpuPic1Drag: { ...stats(cpuPic1Drag.deltas), texImage2D10: cpuPic1Drag.texImage2D10, putImageData10: cpuPic1Drag.putImageData10 },
      cpuPic3Drag: { ...stats(cpuPic3Drag.deltas), texImage2D10: cpuPic3Drag.texImage2D10, putImageData10: cpuPic3Drag.putImageData10 }
    };
  });
}

let ownedServer = null;
if (!(await isServerListening(baseUrl))) {
  const port = Number(new URL(baseUrl).port || 8080);
  ownedServer = await startLocalServer(port);
}

try {
  const nodeBench = skipBench ? null : await runNodeLightingMicrobench();
  const gpu = await runEdgeCaseVisualsAndGpuBench();
  const gpuUnthrottled = skipBench ? null : await runUnthrottledGpuBench();
  const cpu = skipBench ? null : await runCpuFallbackBench();

  const expectedEdgePngs = [
    '01-living-rug-overlap-under.png',
    '02-living-rug-overlap-over.png',
    '03-living-rug-blue-indigo.png',
    '04-living-rug-ivory-neutral.png',
    '05-living-3pic-extreme-scale-rot.png',
    '06-dining-extreme-pic-and-rug.png',
    '07-entryway-extreme-pic-and-rug-under.png',
    '08-entryway-rug-over-doormat.png',
    '09-custom-unseen-room.png'
  ];
  for (const fname of expectedEdgePngs) {
    const fpath = path.join(edgeOutDir, fname);
    assert(fs.existsSync(fpath), `Missing required edge-case PNG: ${fpath}`);
    assert(fs.statSync(fpath).size > 50000, `Edge-case PNG ${fname} suspiciously small`);
  }

  const report = { nodeBench, gpu, gpuUnthrottled, cpu, verifiedPngs: expectedEdgePngs.map(f => path.join(edgeOutDir, f)) };
  console.log('\n=== Edge Cases & Benchmark Summary ===');
  console.log(JSON.stringify(report, null, 2));

  if (enforceBudgets && !skipBench) {
    assert(gpu.networkInitial.totalKB <= 880.00, `Initial load ${gpu.networkInitial.totalKB} KB exceeds 880.00 KB budget`);
    assert(gpu.networkInitial.requestCount <= 14, `Initial requests ${gpu.networkInitial.requestCount} exceeds 14 budget`);
    assert.equal(gpu.networkInitial.failedCount, 0, 'Initial load must have 0 failed requests');
    assert.equal(gpu.gpuRugDrag.texImage2D10, 0, 'GPU Rug Drag must have 0 texImage2D uploads');
    assert.equal(gpu.gpuPic1Drag.texImage2D10, 0, 'GPU 1-Picture Drag must have 0 texImage2D uploads');
    assert.equal(gpu.gpuPic3Drag.texImage2D10, 0, 'GPU 3-Picture Drag must have 0 texImage2D uploads');
    assert(gpu.gpuRugDrag.mean <= 6.96, `VSync GPU Rug Drag ${gpu.gpuRugDrag.mean}ms exceeds 6.96ms budget`);
    assert(gpu.gpuPic1Drag.mean <= 6.96, `VSync GPU 1-Pic Drag ${gpu.gpuPic1Drag.mean}ms exceeds 6.96ms budget`);
    assert(gpu.gpuPic3Drag.mean <= 6.96, `VSync GPU 3-Pic Drag ${gpu.gpuPic3Drag.mean}ms exceeds 6.96ms budget`);
    assert.equal(gpuUnthrottled.unthrottledRugDrag.texImage2D10, 0, 'Unthrottled GPU Rug Drag must have 0 texImage2D uploads');
    assert.equal(gpuUnthrottled.unthrottledPic1Drag.texImage2D10, 0, 'Unthrottled GPU 1-Pic Drag must have 0 texImage2D uploads');
    assert.equal(gpuUnthrottled.unthrottledPic3Drag.texImage2D10, 0, 'Unthrottled GPU 3-Pic Drag must have 0 texImage2D uploads');
    assert(gpuUnthrottled.unthrottledRugDrag.mean <= 2.03, `Unthrottled GPU Rug Drag ${gpuUnthrottled.unthrottledRugDrag.mean}ms exceeds 2.03ms budget`);
    assert(gpuUnthrottled.unthrottledPic1Drag.mean <= 2.03, `Unthrottled GPU 1-Pic Drag ${gpuUnthrottled.unthrottledPic1Drag.mean}ms exceeds 2.03ms budget`);
    assert(gpuUnthrottled.unthrottledPic3Drag.mean <= 2.03, `Unthrottled GPU 3-Pic Drag ${gpuUnthrottled.unthrottledPic3Drag.mean}ms exceeds 2.03ms budget`);
    assert(cpu.cpuPic3Drag.mean <= 17.13, `CPU 3-Pic Drag ${cpu.cpuPic3Drag.mean}ms exceeds 17.13ms budget`);
    assert(nodeBench.createRugLighting_1200x800.mean <= 65.64, `createRugLighting ${nodeBench.createRugLighting_1200x800.mean}ms exceeds 65.64ms budget`);
  }
} finally {
  if (ownedServer) ownedServer.close();
}
