// Plate Lookup module v0.1: one search box for barcodes and food or menu-item names, plus the camera scanner.
// A barcode (8 to 14 digits) goes to api/lookup.php (Open Food Facts and USDA); any other text goes to
// api/restaurant.php (fatsecret menu items, fuzzy matched). Every result is shown in the standard nutrient view
// (js/nutrient-view.js) with the portion converter. Registers itself with PlateShell as the "Lookup" module.
// Needs js/units.js, nutrients.js, food.js, nutrient-view.js, upc.js, scanner.js, api.js and shell.js.
// All API text is inserted with textContent, because Open Food Facts text is written by the public.

const LOOKUP_VERSION = '0.1';

(function () {
  'use strict';

  var SOURCE_LABELS = { off: 'Open Food Facts', usda: 'USDA' };

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /** Groups ranked restaurant items by restaurant, keeping the best-scoring restaurant first. */
  function groupByBrand(results) {
    var groups = [], index = {};
    results.forEach(function (item) {
      var name = item.brand_name || 'No brand (generic)';
      if (!(name in index)) { index[name] = groups.length; groups.push({ name: name, items: [] }); }
      groups[index[name]].items.push(item);
    });
    return groups;
  }

  /** Builds an "Add to survey" button for the portion survey list; null when the list module is not loaded. */
  function surveyButton(line, label) {
    if (!window.PlateSurveyList) return null;
    var b = el('button', 'btn', PlateSurveyList.has(line) ? 'In survey list' : 'Add to survey');
    b.type = 'button';
    b.disabled = PlateSurveyList.has(line);
    b.addEventListener('click', function () {
      var r = PlateSurveyList.add(line, label);
      b.textContent = r.ok ? 'Added (' + r.count + ' in survey list)' : 'Could not save (browser storage is off)';
      b.disabled = r.ok;
    });
    return b;
  }

  /** Builds the Lookup screen inside its container. */
  function render(container, shell) {
    // ---- Layout ----
    var searchCard = el('section', 'card');
    searchCard.appendChild(el('h2', null, 'Look up a food'));
    var form = el('form');
    form.noValidate = true;
    var label = el('label', 'field-label', 'Barcode, product or menu item');
    label.setAttribute('for', 'lookupInput');
    var row = el('div', 'entry-row');
    var input = el('input', 'text-input text-input--words');
    input.id = 'lookupInput';
    input.type = 'text';
    input.autocomplete = 'off';
    input.autocapitalize = 'off';
    input.spellcheck = false;
    input.placeholder = 'e.g. 019022128593 or mcdonalds quarter pounder';
    input.maxLength = 80;
    var go = el('button', 'btn btn--primary', 'Search');
    go.type = 'submit';
    row.append(input, go);
    var message = el('p', 'form-message', '');
    message.setAttribute('role', 'alert');
    message.hidden = true;
    var choice = el('div', 'format-choice');
    choice.hidden = true;
    form.append(label, row, message, choice);

    var scanBtn = el('button', 'btn btn--scan', 'Scan barcode');
    scanBtn.type = 'button';
    var scanBox = el('div', 'scanner');
    scanBox.hidden = true;
    var finder = el('div', 'viewfinder');
    var video = el('video');
    video.setAttribute('playsinline', '');
    video.muted = true;
    video.autoplay = true;
    finder.append(video, el('div', 'reticle'));
    var scanStatus = el('p', 'muted scan-status');
    scanStatus.setAttribute('aria-live', 'polite');
    var scanRow = el('div', 'btn-row');
    var torchBtn = el('button', 'btn', 'Light on');
    torchBtn.type = 'button';
    torchBtn.hidden = true;
    var stopBtn = el('button', 'btn', 'Cancel');
    stopBtn.type = 'button';
    scanRow.append(torchBtn, stopBtn);
    scanBox.append(finder, scanStatus, scanRow);
    var scanMessage = el('p', 'form-message form-message--error');
    scanMessage.setAttribute('role', 'alert');
    scanMessage.hidden = true;
    searchCard.append(form, scanBtn, scanBox, scanMessage);

    var resultsBox = el('div', 'lookup-results');
    resultsBox.hidden = true;
    var detail = el('div', 'lookup-detail');
    detail.hidden = true;
    var backBtn = el('button', 'btn', '← Results');
    backBtn.type = 'button';
    backBtn.hidden = true;
    var sourceRow = el('div', 'nv-chips lookup-sources');
    sourceRow.setAttribute('role', 'group');
    sourceRow.setAttribute('aria-label', 'Data source');
    sourceRow.hidden = true;
    var viewHost = el('div');
    var actions = el('div', 'btn-row');
    detail.append(backBtn, sourceRow, viewHost, actions);
    container.append(searchCard, resultsBox, detail);

    var view = PlateNutrientView.create(viewHost);
    view.setShowMissing(shell.settings.get('showMissing'));
    shell.settings.onChange(function (key, value) { if (key === 'showMissing') view.setShowMissing(value); });

    // ---- Small helpers ----
    function showMessage(text, kind) {
      message.textContent = text || '';
      message.className = 'form-message' + (kind === 'error' ? ' form-message--error' : (kind === 'info' ? ' form-message--info' : ''));
      message.hidden = !text;
    }
    function showScanMessage(text) {
      scanMessage.textContent = text || '';
      scanMessage.hidden = !text;
    }
    function setBusy(busy) {
      go.disabled = busy;
      go.textContent = busy ? 'Searching…' : 'Search';
    }
    function clearOutput() {
      resultsBox.hidden = true;
      detail.hidden = true;
      choice.hidden = true;
    }

    // ---- Showing one item ----
    var shown = { foods: null, line: null, label: '', from: null };

    /** Shows a Food in the nutrient view; fromResults adds a button back to the list of menu items. */
    function showFood(food, line, fromResults) {
      view.setFood(food);
      actions.textContent = '';
      var sb = surveyButton(line, food.brand ? food.brand + ' ' + food.name : food.name);
      if (sb) actions.appendChild(sb);
      backBtn.hidden = !fromResults;
      detail.hidden = false;
      detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    /** Shows the lookup answer for a barcode: both sources when both found it, one at a time. */
    function showBarcodeResult(data, norm) {
      var foods = PlateFood.fromLookup(data, new Date().toISOString());
      var found = ['off', 'usda'].filter(function (k) { return foods[k]; });
      resultsBox.hidden = true;
      if (!found.length) {
        var why = ['off', 'usda'].map(function (k) {
          var s = data.sources[k];
          return SOURCE_LABELS[k] + ': ' + (s ? (s.message || s.status).toString().replace(/_/g, ' ') : 'no answer');
        });
        showMessage('Not found, or no nutrition data. ' + why.join('. ') + '.', 'error');
        return;
      }
      showMessage('');
      // Prefer the source that gives a serving; otherwise the first that found it
      var first = found.filter(function (k) { return foods[k].servings.length; })[0] || found[0];
      sourceRow.textContent = '';
      sourceRow.hidden = found.length < 2;
      found.forEach(function (k) {
        var b = el('button', 'nv-chip' + (k === first ? ' is-selected' : ''), SOURCE_LABELS[k]);
        b.type = 'button';
        b.addEventListener('click', function () {
          Array.prototype.forEach.call(sourceRow.children, function (c) { c.classList.remove('is-selected'); });
          b.classList.add('is-selected');
          showFood(foods[k], norm.code, false);
        });
        sourceRow.appendChild(b);
      });
      showFood(foods[first], norm.code, false);
      if (found.length > 1) {
        var note = el('p', 'muted small', 'Both sources found this item. Their numbers can differ; pick the one that matches your package.');
        actions.appendChild(note);
      }
    }

    // ---- Barcode lookup ----
    function lookupBarcode(norm) {
      clearOutput();
      setBusy(true);
      showMessage('Looking up ' + norm.code + '…', 'info');
      PlateApi.lookup(norm.code, norm.format, {}).then(function (data) {
        showBarcodeResult(data, norm);
      }).catch(function (err) {
        showMessage(err && err.message ? err.message : 'The lookup failed.', 'error');
      }).then(function () { setBusy(false); });
    }

    /** Lets the user choose between barcode formats when the digits fit more than one. */
    function showChoice(candidates, onPick) {
      choice.textContent = '';
      candidates.forEach(function (c) {
        var b = el('button', 'btn', c.label || c.format);
        b.type = 'button';
        b.addEventListener('click', function () { choice.hidden = true; onPick(c.format); });
        choice.appendChild(b);
      });
      choice.hidden = false;
    }

    function startBarcode(digits, formatHint) {
      var norm = UPC.normalize(digits, formatHint);
      if (norm.ambiguous) {
        showMessage(norm.error, 'info');
        showChoice(norm.candidates, function (format) { startBarcode(digits, format); });
        return;
      }
      if (!norm.ok) { showMessage(norm.error, 'error'); return; }
      lookupBarcode(norm);
    }

    // ---- Menu-item search ----
    /** Builds the grouped list of matching menu items. */
    function showTextResults(data) {
      resultsBox.textContent = '';
      detail.hidden = true;
      resultsBox.appendChild(el('h2', null, data.results.length ? data.results.length + ' match' + (data.results.length === 1 ? '' : 'es') : 'No matches'));
      if (!data.results.length) {
        resultsBox.appendChild(el('p', 'muted', 'Nothing close to "' + data.query + '" came back. Try fewer words, or just the restaurant name.'));
      }
      groupByBrand(data.results).forEach(function (group) {
        var section = el('div', 'brand-group');
        section.appendChild(el('h3', 'brand-group__name', group.name));
        var list = el('ul', 'item-list');
        group.items.forEach(function (item) {
          var li = el('li');
          var btn = el('button', 'item-btn');
          btn.type = 'button';
          btn.appendChild(el('span', 'item-btn__name', item.food_name));
          var bits = [];
          if (item.serving) {
            if (item.serving.description) bits.push(item.serving.description);
            if (item.serving.calories !== null && item.serving.calories !== undefined) bits.push(item.serving.calories + ' kcal');
          } else if (item.description) {
            bits.push(item.description);
          }
          if (!item.exact) bits.push('partial match');
          if (bits.length) btn.appendChild(el('span', 'item-btn__meta', bits.join(' · ')));
          btn.addEventListener('click', function () { openMenuItem(item); });
          li.appendChild(btn);
          list.appendChild(li);
        });
        section.appendChild(list);
        resultsBox.appendChild(section);
      });
      resultsBox.hidden = false;
      resultsBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function openMenuItem(item) {
      showMessage('Loading ' + item.food_name + '…', 'info');
      PlateApi.restaurantFood(item.food_id).then(function (data) {
        showMessage('');
        var food = PlateFood.fromFatsecret(data, new Date().toISOString());
        if (!food) { showMessage('fatsecret returned no servings for this item.', 'error'); return; }
        sourceRow.hidden = true;
        resultsBox.hidden = true;
        showFood(food, 'id ' + item.food_id, true);
      }).catch(function (err) {
        showMessage(err && err.message ? err.message : 'The item could not be loaded.', 'error');
      });
    }

    function searchText(query) {
      clearOutput();
      setBusy(true);
      showMessage('Searching…', 'info');
      PlateApi.restaurantSearch(query, {}).then(function (data) {
        showMessage('');
        showTextResults(data);
      }).catch(function (err) {
        showMessage(err && err.message ? err.message : 'The search failed.', 'error');
      }).then(function () { setBusy(false); });
    }

    backBtn.addEventListener('click', function () {
      detail.hidden = true;
      resultsBox.hidden = false;
      resultsBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // ---- Form ----
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      showMessage('');
      showScanMessage('');
      var text = input.value.trim();
      if (!text) { showMessage('Type a barcode number or a food name.', 'error'); return; }
      var digits = text.replace(/[\s-]+/g, '');
      if (/^\d+$/.test(digits)) startBarcode(digits, '');
      else searchText(text);
    });

    // ---- Camera scanning ----
    var scanner = null;
    function closeScannerUi() {
      scanBox.hidden = true;
      scanBtn.hidden = false;
      torchBtn.hidden = true;
      torchBtn.textContent = 'Light on';
      scanStatus.textContent = '';
    }
    function startScan() {
      if (!scanner) return;
      showScanMessage('');
      showMessage('');
      clearOutput();
      scanBtn.hidden = true;
      scanBox.hidden = false;
      scanBox.scrollIntoView({ block: 'center', behavior: 'smooth' });
      scanner.start().catch(function () { /* the scanner already reported the reason */ });
    }
    function onScanned(r) {
      closeScannerUi();
      input.value = r.raw;
      if (!r.norm.ok) { startBarcode(r.raw, r.format); return; }
      lookupBarcode(r.norm);
    }
    if (window.PlateScanner) {
      scanner = PlateScanner.createScanner(video, {
        onResult: onScanned,
        onStatus: function (text) { scanStatus.textContent = text; },
        onError: function (text) { closeScannerUi(); showScanMessage(text); },
        onStopped: function () { closeScannerUi(); },
        onTorch: function (available) { torchBtn.hidden = !available; }
      });
      var reason = PlateScanner.unsupportedReason();
      if (reason) { scanBtn.disabled = true; showScanMessage(reason); }
    } else {
      scanBtn.disabled = true;
      showScanMessage('The scanner did not load. Reload the page, or type the number.');
    }
    scanBtn.addEventListener('click', startScan);
    stopBtn.addEventListener('click', function () { if (scanner) scanner.stop('cancelled'); closeScannerUi(); });
    torchBtn.addEventListener('click', function () {
      var turnOn = torchBtn.textContent === 'Light on';
      scanner.setTorch(turnOn).then(function (on) { torchBtn.textContent = on ? 'Light off' : 'Light on'; });
    });

  }

  PlateShell.register({ id: 'lookup', label: 'Lookup', render: render });
})();
