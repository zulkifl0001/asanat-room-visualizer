const panels=['materialPanel','adjustPanel','touchPanel'];
document.querySelectorAll('[data-panel]').forEach(button=>button.addEventListener('click',()=>{
  for(const id of panels)document.getElementById(id).hidden=id!==button.dataset.panel;
  document.querySelectorAll('[data-panel]').forEach(b=>{const active=b===button;b.classList.toggle('selected',active);b.setAttribute('aria-pressed',String(active));});
  document.dispatchEvent(new CustomEvent('studio-panel-change',{detail:button.dataset.panel}));
}));
const canvas=document.getElementById('canvas');
new MutationObserver(()=>document.body.classList.toggle('has-room',!canvas.hidden)).observe(canvas,{attributes:true,attributeFilter:['hidden']});
