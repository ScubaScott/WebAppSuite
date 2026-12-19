// Plate sheet v0.1: a themed modal sheet shared by the modules.
// PlateSheet.open(title, build) calls build(body, close) to fill the sheet; close(result) removes it and resolves the
// returned promise. Escape or a tap outside the sheet closes it with undefined.
(function (root) {
  'use strict';

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function open(title, build) {
    return new Promise(function (resolve) {
      var dialog = el('dialog', 'log-sheet');
      var body = el('div', 'log-sheet__body');
      body.appendChild(el('h2', 'log-sheet__title', title));
      dialog.appendChild(body);
      var done = false;
      function close(result) {
        if (done) return;
        done = true;
        if (dialog.open) dialog.close();
        dialog.remove();
        resolve(result);
      }
      dialog.addEventListener('cancel', function (e) { e.preventDefault(); close(undefined); });
      dialog.addEventListener('click', function (e) { if (e.target === dialog) close(undefined); });
      build(body, close);
      document.body.appendChild(dialog);
      if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
    });
  }

  root.PlateSheet = { open: open };
})(window);
