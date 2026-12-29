import { spawn } from 'node:child_process';

const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const chromeProcess = spawn(chromePath, [
  '--headless=new',
  '--remote-debugging-port=9222',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  `--user-data-dir=${process.env.TEMP}\\chrome_cdp_${Date.now()}`
]);

async function wait(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function run() {
  await wait(1500);
  const targetsRes = await fetch('http://127.0.0.1:9222/json/list');
  const targets = await targetsRes.json();
  const pageTarget = targets.find(t => t.type === 'page') || targets[0];
  const wsUrl = pageTarget.webSocketDebuggerUrl;

  const ws = new WebSocket(wsUrl);
  let msgId = 1;
  const pending = new Map();
  const consoleErrors = [];

  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      if (msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map(a => a.value || a.description).join(' '));
      }
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(msg.params.exceptionDetails.text + ' ' + (msg.params.exceptionDetails.exception?.description || ''));
    }
  };

  const send = (method, params = {}) => new Promise((resolve) => {
    const id = msgId++;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

  await new Promise(r => ws.onopen = r);

  // Enable runtime and console monitoring
  await send('Runtime.enable');
  await send('Page.enable');

  // Navigate to visualizer
  await send('Page.navigate', { url: 'http://localhost:8080/' });
  
  // Wait for visualizer state to be fully initialized
  let ready = false;
  for (let i = 0; i < 50; i++) {
    const check = await send('Runtime.evaluate', {
      expression: 'Boolean(window.__visualizerState && window.__visualizerState.mode)',
      returnByValue: true
    });
    if (check.result?.result?.value) {
      ready = true;
      break;
    }
    await wait(200);
  }
  if (!ready) {
    throw new Error('Timed out waiting for visualizerState to initialize');
  }

  // 1. Verify initial Rug state
  const testEval = await send('Runtime.evaluate', {
    expression: 'JSON.stringify({ type: typeof window.__visualizerState, href: window.location.href, keys: window.__visualizerState ? Object.keys(window.__visualizerState) : null })',
    returnByValue: true
  });
  console.log('testEval:', testEval.result?.result?.value);
  const evalInitial = await send('Runtime.evaluate', {
    expression: 'JSON.stringify({ mode: window.__visualizerState?.mode, selected: window.__visualizerState?.selected, rugProduct: window.__visualizerState?.rugProduct?.id, layering: window.__visualizerState?.rugCarpetLayering })',
    returnByValue: true
  });
  console.log('evalInitial raw:', JSON.stringify(evalInitial));
  console.log('consoleErrors so far:', consoleErrors);
  console.log('Initial State:', evalInitial.result?.result?.value);
  const initial = JSON.parse(evalInitial.result?.result?.value || '{}');
  if (initial.mode !== 'rug' || initial.layering !== 'under') {
    throw new Error('Initial state invalid (expected default layering=under): ' + JSON.stringify(initial));
  }

  // 2. Test Rug Layering Toggle (Over existing carpet)
  await send('Runtime.evaluate', {
    expression: `document.querySelector('[data-carpet-layer="over"]').click();`
  });
  await wait(200);

  const evalLayerOver = await send('Runtime.evaluate', {
    expression: 'window.__visualizerState?.rugCarpetLayering',
    returnByValue: true
  });
  console.log('Carpet Layering toggled to over:', evalLayerOver.result?.result?.value);
  if (evalLayerOver.result?.result?.value !== 'over') {
    throw new Error('Rug layering toggle to over failed');
  }

  // Toggle back to under
  await send('Runtime.evaluate', {
    expression: `document.querySelector('[data-carpet-layer="under"]').click();`
  });
  await wait(200);

  // 3. Switch to Wall Picture Mode
  await send('Runtime.evaluate', {
    expression: `document.querySelector('[data-mode="picture"]').click();`
  });
  await wait(500);

  const evalPic1 = await send('Runtime.evaluate', {
    expression: 'JSON.stringify({ mode: window.__visualizerState?.mode, picCount: window.__visualizerState?.pictures?.length, activeIdx: window.__visualizerState?.activePictureIndex, pic1X: window.__visualizerState?.pictures[0]?.x })',
    returnByValue: true
  });
  console.log('Wall Picture Mode with Picture 1:', evalPic1.result?.result?.value);
  const pic1State = JSON.parse(evalPic1.result?.result?.value || '{}');
  if (pic1State.picCount !== 1) {
    throw new Error('Expected 1 picture initially');
  }

  // 4. Test Multi-Picture: Add Picture 2
  await send('Runtime.evaluate', {
    expression: `document.querySelector('#addPictureButton').click();`
  });
  await wait(400);

  const evalPic2 = await send('Runtime.evaluate', {
    expression: 'JSON.stringify({ picCount: window.__visualizerState?.pictures?.length, activeIdx: window.__visualizerState?.activePictureIndex, p1X: window.__visualizerState?.pictures[0]?.x, p2X: window.__visualizerState?.pictures[1]?.x })',
    returnByValue: true
  });
  console.log('After adding Picture 2:', evalPic2.result?.result?.value);
  const pic2State = JSON.parse(evalPic2.result?.result?.value || '{}');
  if (pic2State.picCount !== 2 || pic2State.activeIdx !== 1) {
    throw new Error('Expected 2 pictures with Picture 2 active');
  }
  if (Math.abs(pic2State.p1X - pic2State.p2X) < 100) {
    throw new Error('Picture 1 and Picture 2 should not be placed on top of each other');
  }

  // 5. Add Picture 3 (maximum 3 pictures)
  await send('Runtime.evaluate', {
    expression: `document.querySelector('#addPictureButton').click();`
  });
  await wait(400);

  const evalPic3 = await send('Runtime.evaluate', {
    expression: 'JSON.stringify({ picCount: window.__visualizerState?.pictures?.length, activeIdx: window.__visualizerState?.activePictureIndex, p3X: window.__visualizerState?.pictures[2]?.x })',
    returnByValue: true
  });
  console.log('After adding Picture 3:', evalPic3.result?.result?.value);
  const pic3State = JSON.parse(evalPic3.result?.result?.value || '{}');
  if (pic3State.picCount !== 3 || pic3State.activeIdx !== 2) {
    throw new Error('Expected 3 pictures with Picture 3 active');
  }

  // Verify +Add button is now hidden when reaching max 3
  const evalAddHidden = await send('Runtime.evaluate', {
    expression: `document.querySelector('#addPictureButton').style.display`,
    returnByValue: true
  });
  if (evalAddHidden.result?.result?.value !== 'none') {
    throw new Error('Add button should be hidden when 3 pictures are placed');
  }

  // 6. Test Switching Active Picture Slot via Tab Buttons
  await send('Runtime.evaluate', {
    expression: `document.querySelector('.picture-slot[data-slot="0"]').click();`
  });
  await wait(200);

  const evalActiveSwitched = await send('Runtime.evaluate', {
    expression: 'window.__visualizerState?.activePictureIndex',
    returnByValue: true
  });
  console.log('Active picture switched to 0:', evalActiveSwitched.result?.result?.value);
  if (evalActiveSwitched.result?.result?.value !== 0) {
    throw new Error('Failed to switch active picture back to 0');
  }

  // 7. Test Empty Space Deselection in Multi-Picture
  await send('Runtime.evaluate', {
    expression: `
      const canvas = document.querySelector('#canvas');
      const rect = canvas.getBoundingClientRect();
      canvas.dispatchEvent(new PointerEvent('pointerdown', {
        clientX: rect.left + 20,
        clientY: rect.top + 20,
        bubbles: true,
        cancelable: true,
        pointerId: 1
      }));
      canvas.dispatchEvent(new PointerEvent('pointerup', {
        clientX: rect.left + 20,
        clientY: rect.top + 20,
        bubbles: true,
        cancelable: true,
        pointerId: 1
      }));
    `
  });
  await wait(200);

  const evalDeselected = await send('Runtime.evaluate', {
    expression: 'window.__visualizerState?.selected',
    returnByValue: true
  });
  console.log('Empty space deselection (should be false):', evalDeselected.result?.result?.value);
  if (evalDeselected.result?.result?.value !== false) {
    throw new Error('Empty space click did not deselect active picture');
  }

  // 8. Test Canvas Click on Picture 2 to Reselect and Drag
  const dragDiag = await send('Runtime.evaluate', {
    expression: `
      (() => {
        const canvas = document.querySelector('#canvas');
        const rect = canvas.getBoundingClientRect();
        const st = window.__visualizerState;
        const pic2 = st.pictures[1];
        const initialX = pic2.x;
        const initialY = pic2.y;
        
        const startCssX = rect.left + (initialX * rect.width / canvas.width);
        const startCssY = rect.top + (initialY * rect.height / canvas.height);
        
        // Pointer down on Picture 2
        canvas.dispatchEvent(new PointerEvent('pointerdown', {
          clientX: startCssX,
          clientY: startCssY,
          bubbles: true,
          cancelable: true,
          pointerId: 1
        }));
        
        // Move pointer by 40px CSS horizontally
        const moveCssX = startCssX + 40;
        const moveCssY = startCssY + 15;
        canvas.dispatchEvent(new PointerEvent('pointermove', {
          clientX: moveCssX,
          clientY: moveCssY,
          bubbles: true,
          cancelable: true,
          pointerId: 1
        }));
        
        const movedX = pic2.x;
        const movedY = pic2.y;
        
        canvas.dispatchEvent(new PointerEvent('pointerup', {
          clientX: moveCssX,
          clientY: moveCssY,
          bubbles: true,
          cancelable: true,
          pointerId: 1
        }));
        
        return { activeIdx: st.activePictureIndex, initialX, initialY, movedX, movedY, changed: movedX !== initialX };
      })()
    `,
    returnByValue: true
  });
  console.log('Picture 2 selection and drag result:', dragDiag.result?.result?.value);
  const dragResult = dragDiag.result?.result?.value;
  if (dragResult.activeIdx !== 1) {
    throw new Error('Clicking Picture 2 did not make Picture 2 the active picture');
  }
  if (!dragResult.changed) {
    throw new Error('Dragging Picture 2 did not update its coordinates');
  }

  // 9. Test Remove Picture
  await send('Runtime.evaluate', {
    expression: `document.querySelector('#removePictureButton').click();`
  });
  await wait(200);

  const evalAfterRemove = await send('Runtime.evaluate', {
    expression: 'window.__visualizerState?.pictures?.length',
    returnByValue: true
  });
  console.log('Picture count after removal:', evalAfterRemove.result?.result?.value);
  if (evalAfterRemove.result?.result?.value !== 2) {
    throw new Error('Expected 2 pictures after removing active picture');
  }

  // 10. Check for any console errors
  console.log('Browser Console Errors:', consoleErrors);
  if (consoleErrors.length > 0) {
    throw new Error('Console errors encountered: ' + consoleErrors.join('; '));
  }

  console.log('All end-to-end browser verification checks PASSED successfully!');
  ws.close();
  chromeProcess.kill();
  process.exit(0);
}

run().catch(err => {
  console.error('Browser verification failed:', err);
  chromeProcess.kill();
  process.exit(1);
});
