// Restricted command bridge: all UI belongs to React Native; this view only draws.
export function installNativeBridge(api) {
  if (!window.ReactNativeWebView || !new URLSearchParams(location.search).has('native')) return;
  document.documentElement.classList.add('native-renderer');
  const post = data => window.ReactNativeWebView.postMessage(JSON.stringify(data));
  let last = '';
  const report = () => {
    const state = JSON.stringify(api.state());
    if (state !== last) { last = state; post({type:'state', ...JSON.parse(state)}); }
  };
  window.addEventListener('floor-native-photo', async ({detail}) => {
    if(!detail || !detail.src) return;
    try { await api.command({command: 'image', id: {type: detail.target, image: detail.src}}); } catch(e) { api.error(e.message); }
    report();
  });
  window.addEventListener('floor-command', async ({detail}) => {
    if (!detail || typeof detail.command !== 'string') return;
    try { await api.command(detail); } catch (e) { api.error(e.message); }
    report();
  });
  api.canvas.addEventListener('click', () => { if (api.state().hasRoom && !api.state().mode) post({type:'expand'}); });
  setInterval(report, 180);
  report();
}

