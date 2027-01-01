// A script of the old kind, which also a browser runs that cannot run Puffin. It has to say so by itself.
/* eslint-disable */
(function () {
  var isNew =
    window.CSS && CSS.supports && CSS.supports('selector(:has(a))') && CSS.supports('container-type: inline-size') &&
    window.HTMLDialogElement && window.AbortSignal && AbortSignal.timeout && window.structuredClone && [].toSorted;
  if (isNew) return;
  window.puffinTooOld = true;
  document.body.innerHTML = '';
  document.body.style.cssText = 'margin:0;padding:24px;font:17px/1.5 system-ui,sans-serif';
  var title = document.createElement('h1');
  title.textContent = 'This browser is too old for Puffin';
  var text = document.createElement('p');
  text.textContent = 'Update it, or use another one.';
  document.body.appendChild(title);
  document.body.appendChild(text);
})();
