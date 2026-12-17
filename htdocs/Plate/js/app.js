// Plate scan page (index.html) v0.8: camera scanning, manual barcode entry and the two-source result view.
// A typed code is validated and normalized by UPC (js/upc.js), looked up through PlateApi
// (js/api.js), then shown as a side-by-side nutrient table. All API text is inserted with
// textContent, never innerHTML, because Open Food Facts text is written by the public.

const APP_VERSION = '0.8';

(function () {
  'use strict';

  // Canonical nutrient rows in display order: key from the API, label shown on the page.
  const ROWS = [
    ['calories', 'Calories'], ['fat', 'Total fat'], ['saturated_fat', 'Saturated fat'], ['trans_fat', 'Trans fat'],
    ['cholesterol', 'Cholesterol'], ['sodium', 'Sodium'], ['carbs_total', 'Total carbohydrate'], ['fiber', 'Fiber'],
    ['sugars', 'Total sugars'], ['added_sugars', 'Added sugars'], ['protein', 'Protein'], ['vitamin_d', 'Vitamin D'],
    ['calcium', 'Calcium'], ['iron', 'Iron'], ['potassium', 'Potassium']
  ];
  const SOURCES = [['off', 'Open Food Facts'], ['usda', 'USDA FoodData Central']];
  const DIFF_LIMIT = 0.10;                    // rows differing by more than 10% are highlighted
  const STATUS_TEXT = {
    found: 'Found', found_no_nutrition: 'Found, no nutrition data', not_found: 'Not found',
    rate_limited: 'Rate limited', timeout: 'Timed out', error: 'Failed'
  };
  const UNIT_LABEL = { kj: 'kJ', iu: 'IU' };   // display spelling for units the API returns in lower case

  const els = {
    form: document.getElementById('lookupForm'),
    input: document.getElementById('codeInput'),
    submit: document.getElementById('lookupBtn'),
    message: document.getElementById('formMessage'),
    choice: document.getElementById('formatChoice'),
    result: document.getElementById('result'),
    version: document.getElementById('appVersion'),
    scanBtn: document.getElementById('scanBtn'),
    scanner: document.getElementById('scanner'),
    video: document.getElementById('scanVideo'),
    scanStatus: document.getElementById('scanStatus'),
    scanMessage: document.getElementById('scanMessage'),
    torchBtn: document.getElementById('torchBtn'),
    stopBtn: document.getElementById('stopBtn')
  };
  els.version.textContent = 'v' + APP_VERSION;

  let lastNorm = null;      // last normalized code, reused by the refresh button
  let lastMeta = { method: 'manual', seconds: null };   // how the code was entered; seconds = camera time to decode
  let scanner = null;       // camera scanner (null when scanner.js did not load)
  let basis = 'serving';    // 'serving' or '100'

  // ---- Small DOM and formatting helpers ----------------------------------------------------

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /** Formats a number for display: few decimals, none for whole numbers. */
  function fmt(n) {
    if (n === 0) return '0';
    const abs = Math.abs(n);
    const digits = abs >= 10 ? 1 : abs >= 1 ? 2 : 3;
    return new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }).format(n);
  }

  /** Spells a unit for display. */
  function unitText(unit) { return UNIT_LABEL[unit] || unit || ''; }

  /** True for an https image address, the only kind put in an img element. */
  function safeImage(url) { return typeof url === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(url); }

  // ---- Messages --------------------------------------------------------------------------------

  /** Shows a message under the entry field; kind 'error' announces it to screen readers. */
  function showMessage(text, kind) {
    els.message.textContent = text || '';
    els.message.className = 'form-message' + (kind ? ' form-message--' + kind : '');
    els.message.hidden = !text;
  }

  /** Shows the UPC-E / EAN-8 choice for an ambiguous 8-digit code. */
  function showChoice(candidates, onPick) {
    els.choice.textContent = '';
    els.choice.appendChild(el('p', 'muted', 'Which kind of barcode is this?'));
    const row = el('div', 'btn-row');
    candidates.forEach(function (c) {
      const btn = el('button', 'btn', c.label);
      btn.type = 'button';
      btn.addEventListener('click', function () { els.choice.hidden = true; onPick(c.format); });
      row.appendChild(btn);
    });
    els.choice.appendChild(row);
    els.choice.hidden = false;
  }

  // ---- Lookup flow -----------------------------------------------------------------------------

  /** Validates the typed code and starts the lookup, asking about 8-digit ambiguity when needed. */
  function startLookup(formatHint, refresh) {
    if (scanner && scanner.isRunning()) scanner.stop('manual');
    els.choice.hidden = true;
    showMessage('');
    showScanMessage('');
    const norm = UPC.normalize(els.input.value, formatHint);
    if (norm.ambiguous) {
      showMessage(norm.error, 'info');
      showChoice(norm.candidates, function (format) { startLookup(format, refresh); });
      return;
    }
    if (!norm.ok) { showMessage(norm.error, 'error'); return; }
    runLookup(norm, refresh, { method: 'manual', seconds: null });
  }

  /** Sends a normalized code to the server and renders the answer. */
  function runLookup(norm, refresh, meta) {
    lastNorm = norm;
    if (meta) lastMeta = meta;
    els.submit.disabled = true;
    els.submit.textContent = 'Looking up…';
    els.result.hidden = true;
    showMessage('Looking up ' + norm.code + '…', 'info');
    PlateApi.lookup(norm.code, norm.format, { refresh: !!refresh }).then(function (data) {
      showMessage('');
      render(data);
    }).catch(function (err) {
      showMessage(err && err.message ? err.message : 'The lookup failed.', 'error');
    }).then(function () {
      els.submit.disabled = false;
      els.submit.textContent = 'Look up';
    });
  }

  // ---- Result rendering --------------------------------------------------------------------------

  /** Picks the value shown for the chosen basis, or null. */
  function pick(entry) {
    if (!entry) return null;
    const v = basis === 'serving' ? entry.per_serving : entry.per_100;
    return (v === null || v === undefined) ? null : v;
  }

  /** True when two numbers differ by more than DIFF_LIMIT relative to the larger one. */
  function differs(a, b) {
    if (a === null || b === null) return false;
    if (a === 0 && b === 0) return false;
    return Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b)) > DIFF_LIMIT;
  }

  /** Builds one nutrient table cell. */
  function valueCell(source, entry) {
    const td = el('td', 'val');
    if (!source || (source.status !== 'found')) {
      td.appendChild(el('span', 'muted', source && source.status === 'found_no_nutrition' ? 'no nutrition' : '—'));
      return td;
    }
    const v = pick(entry);
    if (v === null) {
      td.appendChild(el('span', 'muted', 'not provided'));
      return td;
    }
    td.appendChild(el('span', 'num', (entry.modifier ? entry.modifier + ' ' : '') + fmt(v) + ' ' + unitText(entry.unit)));
    const tags = [];
    if (entry.computed) tags.push('computed');
    if (entry.origin === 'estimate') tags.push('estimate');
    // USDA per-serving values are always scaled from per-100 data, so only other sources are tagged
    if (basis === 'serving' && entry.serving_basis === 'scaled' && entry.origin !== 'usda') tags.push('scaled');
    if (entry.note) tags.push('check fiber');
    if (tags.length) td.appendChild(el('span', 'tag', tags.join(', ')));
    return td;
  }

  /** The main nutrient comparison table. */
  function buildTable(data) {
    const table = el('table', 'nutrient-table');
    const head = el('tr');
    head.appendChild(el('th', null, 'Nutrient'));
    SOURCES.forEach(function (s) { head.appendChild(el('th', null, s[0] === 'off' ? 'Open Food Facts' : 'USDA')); });
    table.appendChild(el('thead')).appendChild(head);
    const body = el('tbody');
    ROWS.forEach(function (row) {
      const key = row[0];
      const off = data.sources.off;
      const usda = data.sources.usda;
      const offEntry = off && off.nutrients ? off.nutrients[key] : null;
      const usdaEntry = usda && usda.nutrients ? usda.nutrients[key] : null;
      const tr = el('tr');
      if (differs(pick(offEntry), pick(usdaEntry))) tr.className = 'differs';
      tr.appendChild(el('th', 'row-label', row[1]));
      tr.appendChild(valueCell(off, offEntry));
      tr.appendChild(valueCell(usda, usdaEntry));
      body.appendChild(tr);
    });
    table.appendChild(body);
    return table;
  }

  /** Lists every other nutrient one source returned. */
  function buildOther(source) {
    const list = source && source.other_nutrients;
    if (!list || !list.length) return el('p', 'muted', 'Nothing else returned.');
    const table = el('table', 'other-table');
    list.forEach(function (n) {
      const v = basis === 'serving' ? n.per_serving : n.per_100;
      const tr = el('tr');
      tr.appendChild(el('th', 'row-label', n.name));
      const td = el('td', 'val');
      if (v === null || v === undefined) td.appendChild(el('span', 'muted', basis === 'serving' && n.per_100 !== null ? 'no serving size' : 'not provided'));
      else td.textContent = (n.modifier || '') + fmt(v) + ' ' + unitText(n.unit) + (n.origin === 'estimate' ? ' (estimate)' : '');
      tr.appendChild(td);
      table.appendChild(tr);
    });
    return table;
  }

  /** Copies text to the clipboard; reports success. */
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return false; });
    }
    return Promise.resolve(false);
  }

  /** Collapsible raw JSON for one source with a Copy button. */
  function buildRaw(source, label) {
    const details = el('details', 'raw');
    details.appendChild(el('summary', null, 'Raw JSON: ' + label));
    const pre = el('pre', 'snippet', JSON.stringify(source.raw === undefined ? source : source.raw, null, 2));
    const btn = el('button', 'btn', 'Copy');
    btn.type = 'button';
    btn.addEventListener('click', function () {
      copyText(pre.textContent).then(function (ok) {
        btn.textContent = ok ? 'Copied' : 'Copy not available';
        setTimeout(function () { btn.textContent = 'Copy'; }, 1800);
      });
    });
    details.append(btn, pre);
    return details;
  }

  /** The status block for one source: badge, message, timing, serving, warnings. */
  function buildSourceCard(key, label, source) {
    const card = el('section', 'card source');
    const head = el('div', 'check__head');
    head.appendChild(el('h3', 'check__title', label));
    const status = source.status;
    const badge = el('span', 'badge ' + (status === 'found' ? 'badge--pass' : (status === 'not_found' || status === 'found_no_nutrition') ? '' : 'badge--fail'), STATUS_TEXT[status] || status);
    head.appendChild(badge);
    card.appendChild(head);

    const meta = [];
    if (source.http) meta.push('HTTP ' + source.http);
    if (!source.cached && source.ms !== undefined) meta.push(source.ms + ' ms');
    if (source.cached) meta.push('from cache');
    if (source.name) meta.push(source.name + (source.brand ? ' · ' + source.brand : ''));
    card.appendChild(el('p', 'check__meta', meta.join(' · ')));
    if (source.message) card.appendChild(el('p', 'check__summary', source.message));
    if (source.serving && source.serving.text) card.appendChild(el('p', 'check__summary', 'Serving: ' + source.serving.text));
    if (source.warnings && source.warnings.length) {
      const ul = el('ul', 'warnings');
      source.warnings.forEach(function (w) { ul.appendChild(el('li', null, w)); });
      card.appendChild(ul);
    }
    return card;
  }

  /** Renders the whole result for one lookup response. */
  function render(data) {
    els.result.textContent = '';
    const off = data.sources.off;
    const usda = data.sources.usda;
    const first = [off, usda].find(function (s) { return s && s.name; }) || {};
    const imageSource = [off, usda].find(function (s) { return s && safeImage(s.image); });

    // Product header
    const header = el('section', 'card product');
    if (imageSource) {
      const img = el('img', 'product__img');
      img.src = imageSource.image;
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      header.appendChild(img);
    }
    const info = el('div', 'product__info');
    const anyFound = [off, usda].some(function (s) { return s && (s.status === 'found' || s.status === 'found_no_nutrition'); });
    info.appendChild(el('h2', 'product__name', first.name || (anyFound ? 'Unnamed product' : 'No product found')));
    if (first.brand) info.appendChild(el('p', 'muted', first.brand));
    info.appendChild(el('p', 'muted', 'Code ' + data.code + (lastMeta.method === 'scan' ? ' · scanned in ' + lastMeta.seconds.toFixed(1) + ' s' : '') + (data.cached ? ' · cached' : '') + ' · ' + data.elapsed_ms + ' ms'));
    header.appendChild(info);
    els.result.appendChild(header);

    // Source status cards
    SOURCES.forEach(function (s) {
      if (data.sources[s[0]]) els.result.appendChild(buildSourceCard(s[0], s[1], data.sources[s[0]]));
    });

    // Basis switch and nutrient table
    const hasAny = [off, usda].some(function (s) { return s && s.status === 'found'; });
    const tableCard = el('section', 'card');
    if (hasAny) {
      tableCard.appendChild(el('h3', 'check__title', 'Nutrition'));
      const seg = el('div', 'segmented');
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', 'Nutrition basis');
      [['serving', 'Per serving'], ['100', 'Per 100 g / ml']].forEach(function (opt) {
        const b = el('button', 'seg-btn' + (basis === opt[0] ? ' seg-btn--on' : ''), opt[1]);
        b.type = 'button';
        b.setAttribute('aria-pressed', basis === opt[0] ? 'true' : 'false');
        b.addEventListener('click', function () { basis = opt[0]; render(data); });
        seg.appendChild(b);
      });
      tableCard.appendChild(seg);
      tableCard.appendChild(buildTable(data));
      tableCard.appendChild(el('p', 'muted legend', 'Highlighted rows differ by more than 10% between sources. "not provided" means the source did not return that value; it does not mean zero.'));
      els.result.appendChild(tableCard);

      // Everything else each source returned
      const other = el('section', 'card');
      other.appendChild(el('h3', 'check__title', 'Other nutrients'));
      SOURCES.forEach(function (s) {
        const src = data.sources[s[0]];
        if (!src || src.status !== 'found') return;
        const d = el('details', 'other');
        d.appendChild(el('summary', null, s[1] + ' (' + (src.other_nutrients ? src.other_nutrients.length : 0) + ')'));
        d.appendChild(buildOther(src));
        other.appendChild(d);
      });
      els.result.appendChild(other);
    }

    // Raw JSON per source
    const raw = el('section', 'card');
    raw.appendChild(el('h3', 'check__title', 'Raw responses'));
    SOURCES.forEach(function (s) {
      const src = data.sources[s[0]];
      if (src) raw.appendChild(buildRaw(src, s[1]));
    });
    els.result.appendChild(raw);

    // Actions
    const actions = el('div', 'btn-row');
    const next = el('button', 'btn btn--primary', scanner && !els.scanBtn.disabled ? 'Scan next' : 'Look up another');
    next.type = 'button';
    next.addEventListener('click', function () {
      els.result.hidden = true;
      els.input.value = '';
      showMessage('');
      window.scrollTo(0, 0);
      if (scanner && !els.scanBtn.disabled) startScan(); else els.input.focus();
    });
    const fresh = el('button', 'btn', 'Refresh (skip cache)');
    fresh.type = 'button';
    fresh.addEventListener('click', function () { if (lastNorm) runLookup(lastNorm, true); });
    actions.append(next, fresh);
    // The survey list is a debugging aid: without js/survey-list.js the page simply has no button
    if (lastNorm && window.PlateSurveyList) actions.appendChild(surveyButton(lastNorm.code, first.name || ''));
    els.result.appendChild(actions);

    els.result.hidden = false;
  }

  /** Builds an "Add to survey" button for a survey line; it shows the list size once the line is saved. */
  function surveyButton(line, label) {
    const b = el('button', 'btn', PlateSurveyList.has(line) ? 'In survey list' : 'Add to survey');
    b.type = 'button';
    b.disabled = PlateSurveyList.has(line);
    b.addEventListener('click', function () {
      const r = PlateSurveyList.add(line, label);
      b.textContent = r.ok ? 'Added (' + r.count + ' in survey list)' : 'Could not save (browser storage is off)';
      b.disabled = r.ok;
    });
    return b;
  }

  // ---- Camera scanning -------------------------------------------------------------------------

  /** Shows or clears a message in the scanner card (camera problems and fixes). */
  function showScanMessage(text) {
    els.scanMessage.textContent = text || '';
    els.scanMessage.hidden = !text;
  }

  /** Hides the viewfinder and shows the Scan button again. */
  function closeScannerUi() {
    els.scanner.hidden = true;
    els.scanBtn.hidden = false;
    els.torchBtn.hidden = true;
    els.torchBtn.textContent = 'Light on';
    els.scanStatus.textContent = '';
  }

  /** Opens the viewfinder and starts the camera (called from a button tap). */
  function startScan() {
    if (!scanner) return;
    showScanMessage('');
    showMessage('');
    els.choice.hidden = true;
    els.result.hidden = true;
    els.scanBtn.hidden = true;
    els.scanner.hidden = false;
    els.scanner.scrollIntoView({ block: 'center', behavior: 'smooth' });
    scanner.start().catch(function () { /* the scanner already reported the reason */ });
  }

  /** A code was read twice in a row with a valid check digit: look it up. */
  function onScanned(r) {
    closeScannerUi();
    els.input.value = r.raw;
    if (!r.norm.ok) { startLookup(r.format, false); return; }
    runLookup(r.norm, false, { method: 'scan', seconds: r.seconds });
  }

  if (window.PlateScanner) {
    scanner = PlateScanner.createScanner(els.video, {
      onResult: onScanned,
      onStatus: function (text) { els.scanStatus.textContent = text; },
      onError: function (text) { closeScannerUi(); showScanMessage(text); },
      onStopped: function () { closeScannerUi(); },
      onTorch: function (available) { els.torchBtn.hidden = !available; }
    });
    const reason = PlateScanner.unsupportedReason();
    if (reason) { els.scanBtn.disabled = true; showScanMessage(reason); }
  } else {
    els.scanBtn.disabled = true;
    showScanMessage('The scanner did not load. Reload the page, or type the number.');
  }

  els.scanBtn.addEventListener('click', startScan);
  els.stopBtn.addEventListener('click', function () { if (scanner) scanner.stop('cancelled'); closeScannerUi(); });
  els.torchBtn.addEventListener('click', function () {
    const turnOn = els.torchBtn.textContent === 'Light on';
    scanner.setTorch(turnOn).then(function (on) { els.torchBtn.textContent = on ? 'Light off' : 'Light on'; });
  });

  // ---- Wiring --------------------------------------------------------------------------------------

  els.form.addEventListener('submit', function (e) {
    e.preventDefault();
    startLookup('', false);
  });

  // index.html?code=... runs a lookup straight away (handy for testing and bookmarks)
  const preset = new URLSearchParams(location.search).get('code');
  if (preset) {
    els.input.value = preset;
    startLookup('', false);
  }
})();
