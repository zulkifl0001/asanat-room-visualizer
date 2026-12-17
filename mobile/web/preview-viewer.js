export function installPreviewViewer({canvas,canOpen}){
  const stage=document.getElementById('stage'),compare=document.querySelector('.compare-row');
  const button=document.createElement('button');
  button.className='expand-preview';button.textContent='⤢ Full screen';button.hidden=true;
  button.setAttribute('aria-label','Open room preview full screen');stage.append(button);
  const dialog=document.createElement('dialog');dialog.className='preview-viewer';
  dialog.setAttribute('aria-label','Full-screen room preview');
  dialog.innerHTML='<div class="viewer-top"><span>Room preview</span><button type="button" class="viewer-close" autofocus aria-label="Close full-screen preview">Done ×</button></div><div class="viewer-image"></div><div class="viewer-controls"><p>Slide to compare your original room and new floor.</p></div>';
  document.body.append(dialog);
  const imageSlot=dialog.querySelector('.viewer-image'),controls=dialog.querySelector('.viewer-controls');
  let canvasMarker,sliderMarker,lastFocus,scrollY;
  function close(){if(dialog.open)dialog.close();}
  function open(){
    if(dialog.open||canvas.hidden||!canOpen())return;
    lastFocus=document.activeElement;scrollY=window.scrollY;
    canvasMarker=document.createComment('preview canvas');sliderMarker=document.createComment('comparison controls');
    canvas.before(canvasMarker);compare.before(sliderMarker);
    imageSlot.append(canvas);controls.prepend(compare);
    document.body.classList.add('viewer-open');dialog.showModal();
  }
  dialog.addEventListener('close',()=>{
    canvasMarker?.replaceWith(canvas);sliderMarker?.replaceWith(compare);
    document.body.classList.remove('viewer-open');window.scrollTo(0,scrollY||0);
    if(lastFocus?.isConnected)lastFocus.focus({preventScroll:true});
  });
  dialog.querySelector('.viewer-close').onclick=close;button.onclick=open;
  canvas.addEventListener('click',open);
  const refresh=()=>{button.hidden=canvas.hidden;};
  new MutationObserver(refresh).observe(canvas,{attributes:true,attributeFilter:['hidden']});refresh();
}
