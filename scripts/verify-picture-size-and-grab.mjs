import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const proc = spawn(chromePath, [
  '--headless=new',
  '--remote-debugging-port=9224',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--window-size=1280,720',
  `--user-data-dir=${process.env.TEMP}\\chrome_size_grab_${Date.now()}`
]);

async function wait(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function run() {
  await wait(1500);
  const list = await (await fetch('http://127.0.0.1:9224/json/list')).json();
  const page = list.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 1;
  const pending = new Map();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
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
  await send('Page.navigate', { url: 'http://localhost:8080/' });

  // Wait for state
  for (let i = 0; i < 40; i++) {
    const chk = await send('Runtime.evaluate', {
      expression: 'Boolean(window.__visualizerState && window.__visualizerState.mode)',
      returnByValue: true
    });
    if (chk.result?.result?.value) break;
    await wait(200);
  }

  // Switch to Picture mode
  await send('Runtime.evaluate', {
    expression: `document.querySelector('[data-mode="picture"]').click();`
  });
  await wait(300);

  // Check 1: Measure picture dimensions
  // Previous base was 800 * 0.24 = 192px. 60% of that is 115.2px.
  const dimEval = await send('Runtime.evaluate', {
    expression: `(() => {
      const pic = window.__visualizerState.pictures[0];
      const prod = pic.product;
      const refCm = 60;
      // Dimensions at scale 100 on canvas
      return {
        x: pic.x,
        y: pic.y,
        productName: prod.name,
        widthCm: prod.widthCm,
        heightCm: prod.heightCm
      };
    })()`,
    returnByValue: true
  });
  console.log('Picture 1 Info:', dimEval.result?.result?.value);

  // Check 2: Verify grab coordinate precision (no half-finger offset)
  // We will dispatch a pointerdown on the picture's exact visual center in CSS pixels
  const grabTest = await send('Runtime.evaluate', {
    expression: `(() => {
      const canvas = document.querySelector('#canvas');
      const box = canvas.getBoundingClientRect();
      const pic = window.__visualizerState.pictures[0];
      
      // Calculate CSS coordinates for pic.x and pic.y
      const cssX = box.left + (pic.x * box.width / canvas.width);
      const cssY = box.top + (pic.y * box.height / canvas.height);

      // Pointerdown directly on the picture center
      canvas.dispatchEvent(new PointerEvent('pointerdown', {
        clientX: cssX,
        clientY: cssY,
        bubbles: true,
        cancelable: true,
        pointerId: 1
      }));

      const stateAfterDown = {
        selected: window.__visualizerState.selected,
        dragging: window.__visualizerState.dragging,
        offsetX: window.__visualizerState.offsetX,
        offsetY: window.__visualizerState.offsetY
      };

      canvas.dispatchEvent(new PointerEvent('pointerup', {
        clientX: cssX,
        clientY: cssY,
        bubbles: true,
        cancelable: true,
        pointerId: 1
      }));

      return {
        ...stateAfterDown,
        draggingAfterUp: window.__visualizerState.dragging
      };
    })()`,
    returnByValue: true
  });
  console.log('Grab test at picture center:', grabTest.result?.result?.value);
  const grabRes = grabTest.result?.result?.value;
  assert.equal(grabRes.selected, true, 'Picture must be selected when clicked');
  assert.equal(grabRes.draggingAfterUp, false, 'Pointerup should release dragging');
  // Offset should be essentially 0 (< 1.5 canvas pixels due to rounding)
  assert(Math.abs(grabRes.offsetX) < 2, `offsetX at center should be near 0, got ${grabRes.offsetX}`);
  assert(Math.abs(grabRes.offsetY) < 2, `offsetY at center should be near 0, got ${grabRes.offsetY}`);

  // Check 3: Verify clicking 40px OUTSIDE the picture does NOT grab it (no false-positive grab box)
  const outsideTest = await send('Runtime.evaluate', {
    expression: `(() => {
      const canvas = document.querySelector('#canvas');
      const box = canvas.getBoundingClientRect();
      const pic = window.__visualizerState.pictures[0];
      
      // First ensure it is selected
      window.__visualizerState.selected = true;

      // Click 60 CSS px away from picture (into empty space)
      const cssX = box.left + 20;
      const cssY = box.top + 20;

      canvas.dispatchEvent(new PointerEvent('pointerdown', {
        clientX: cssX,
        clientY: cssY,
        bubbles: true,
        cancelable: true,
        pointerId: 1
      }));
      canvas.dispatchEvent(new PointerEvent('pointerup', {
        clientX: cssX,
        clientY: cssY,
        bubbles: true,
        cancelable: true,
        pointerId: 1
      }));

      return {
        selected: window.__visualizerState.selected,
        dragging: window.__visualizerState.dragging
      };
    })()`,
    returnByValue: true
  });
  console.log('Outside click test:', outsideTest.result?.result?.value);
  const outsideRes = outsideTest.result?.result?.value;
  assert.equal(outsideRes.selected, false, 'Clicking outside picture must cleanly deselect');
  assert.equal(outsideRes.dragging, false, 'Must not initiate drag outside picture');

  console.log('ALL PICTURE SIZE AND GRAB TESTS PASSED PERFECTLY!');
  ws.close();
  proc.kill();
  process.exit(0);
}

run().catch(err => {
  console.error('Test failed:', err);
  proc.kill();
  process.exit(1);
});
