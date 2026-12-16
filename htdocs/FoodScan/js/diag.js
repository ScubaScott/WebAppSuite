// FoodScan connection checks page (diag.html).
// Runs the six Phase 0 checks, shows pass/fail, HTTP status, time and the first 500 characters of each
// response, then turns the pass/fail pattern into a decision about where Open Food Facts calls go.
// Checks 1-3 call api/diag.php (server side); checks 4-6 run in this browser.
// All text from servers is inserted with textContent, never innerHTML.

const APP_VERSION = '0.1';

(function () {
  'use strict';

  const SNIPPET_LEN = 500;                            // characters of response body shown per check
  const OFF_CODE = '3017620422003';                   // test product for Open Food Facts
  const RELOAD_FLAG = 'foodscanChallengeReload';      // sessionStorage guard: reload once per session

  // Browser-side Open Food Facts test URL (same product and v3.5 endpoint the PHP check uses)
  const OFF_BROWSER_URL = 'https://world.openfoodfacts.org/api/v3.5/product/' + OFF_CODE +
    '?fields=code,product_name,brands,quantity,serving_size,nutrition';

  const els = {
    checks: document.getElementById('checks'),
    runBtn: document.getElementById('runBtn'),
    verdict: document.getElementById('verdict'),
    verdictTitle: document.getElementById('verdictTitle'),
    verdictList: document.getElementById('verdictList'),
    reportCard: document.getElementById('reportCard'),
    report: document.getElementById('report'),
    copyBtn: document.getElementById('copyBtn'),
    version: document.getElementById('appVersion')
  };
  els.version.textContent = 'v' + APP_VERSION;

  // Thrown when the hosting security-check page comes back where JSON was expected
  class ChallengeError extends Error {}

  // ---- Helpers ----------------------------------------------------------------------------

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** Returns the first SNIPPET_LEN characters of a string. */
  function snippet(text) {
    return String(text || '').slice(0, SNIPPET_LEN);
  }

  /** Fetches JSON from this site's api/ folder; detects the hosting challenge page. */
  async function fetchApi(path) {
    const res = await fetch(path, { cache: 'no-store' });
    const type = (res.headers.get('content-type') || '').toLowerCase();
    const text = await res.text();
    if (!type.includes('json')) {
      if (text.includes('aes.js')) throw new ChallengeError('challenge');
      throw new Error('Server returned ' + (type || 'an unknown type') + ' instead of JSON: ' + snippet(text).slice(0, 120));
    }
    sessionStorage.removeItem(RELOAD_FLAG);          // JSON arrived, so the challenge cookie is valid again
    return JSON.parse(text);
  }

  /** Runs one server-side check through api/diag.php and returns its result object. */
  async function serverCheck(name) {
    const start = performance.now();
    const data = await fetchApi('api/diag.php?check=' + encodeURIComponent(name));
    if (typeof data.ms !== 'number') data.ms = Math.round(performance.now() - start);
    return data;
  }

  // ---- The six checks ---------------------------------------------------------------------

  const CHECKS = [
    { id: 'env', title: '1. PHP, cURL and writable cache/', run: () => serverCheck('env') },
    { id: 'off', title: '2. PHP to Open Food Facts', run: () => serverCheck('off') },
    { id: 'usda', title: '3. PHP to USDA FoodData Central', run: () => serverCheck('usda') },
    { id: 'offBrowser', title: '4. Browser directly to Open Food Facts (CORS)', run: checkOffFromBrowser },
    { id: 'secure', title: '5. Secure context and camera API', run: checkSecureContext },
    { id: 'wasm', title: '6. .wasm file MIME type', run: checkWasm }
  ];

  /** Check 4: calls Open Food Facts straight from the browser. A CORS block shows as a failed fetch. */
  async function checkOffFromBrowser() {
    const start = performance.now();
    try {
      const res = await fetch(OFF_BROWSER_URL, { headers: { Accept: 'application/json' } });
      const body = await res.text();
      const ms = Math.round(performance.now() - start);
      let json = null;
      try { json = JSON.parse(body); } catch (e) { /* summary below reports non-JSON */ }
      const found = !!(json && json.product && String(json.status || '').indexOf('success') === 0);
      const set = found && json.product.nutrition && json.product.nutrition.aggregated_set;
      const hasNutrition = !!(set && set.nutrients);
      let summary;
      if (res.status === 429 || res.status === 503) summary = 'Rate limited or unavailable (HTTP ' + res.status + ')';
      else if (!res.ok) summary = 'HTTP ' + res.status;
      else if (!json) summary = 'Response was not JSON';
      else if (!found) summary = 'Reachable, but the test product was not found';
      else if (!hasNutrition) summary = 'Found "' + (json.product.product_name || '?') + '", but unexpected structure (no nutrition.aggregated_set)';
      else summary = 'Found "' + (json.product.product_name || '?') + '", nutrition per ' + set.per + ', ' + Object.keys(set.nutrients).length + ' nutrients';
      return { ok: res.ok && found && hasNutrition, http: res.status, ms: ms, summary: summary, snippet: snippet(body) };
    } catch (err) {
      return {
        ok: false, http: 0, ms: Math.round(performance.now() - start),
        summary: 'Request blocked or failed (CORS, offline or network error)', snippet: String(err && err.message || err)
      };
    }
  }

  /** Check 5: HTTPS (or localhost) plus the getUserMedia camera API. No camera prompt is shown. */
  async function checkSecureContext() {
    const secure = window.isSecureContext === true;
    const gum = !!(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
    const parts = [
      'isSecureContext: ' + secure,
      'getUserMedia: ' + gum,
      'protocol: ' + location.protocol,
      'WebAssembly: ' + (typeof WebAssembly === 'object')
    ];
    return {
      ok: secure && gum, http: null, ms: 0,
      summary: secure ? (gum ? 'Secure context, camera API available' : 'Secure, but the camera API is missing') : 'Not a secure context: enable SSL (HTTPS)',
      snippet: parts.join('\n')
    };
  }

  /** Check 6: the vendored wasm file must be served as application/wasm and compile. */
  async function checkWasm() {
    const start = performance.now();
    try {
      const res = await fetch('vendor/zxing_reader.wasm', { cache: 'no-store' });
      const type = res.headers.get('content-type') || '(none)';
      const ms = () => Math.round(performance.now() - start);
      if (!res.ok) return { ok: false, http: res.status, ms: ms(), summary: 'HTTP ' + res.status, snippet: 'content-type: ' + type };
      const isWasmType = type.toLowerCase().indexOf('application/wasm') === 0;
      if (!isWasmType) {
        const text = await res.text();
        const challenge = text.includes('aes.js');
        return {
          ok: false, http: res.status, ms: ms(),
          summary: challenge ? 'Hosting security page returned instead of the file' : 'Wrong MIME type: ' + type + ' (check .htaccess AddType)',
          snippet: 'content-type: ' + type + '\n' + snippet(text)
        };
      }
      // compileStreaming also verifies the file is valid WebAssembly, not only correctly labelled
      let compiled = 'not tested (compileStreaming unavailable)';
      if (WebAssembly.compileStreaming) {
        await WebAssembly.compileStreaming(res);
        compiled = 'compiled OK';
      }
      return { ok: true, http: res.status, ms: ms(), summary: 'application/wasm, ' + compiled, snippet: 'content-type: ' + type + '\n' + compiled };
    } catch (err) {
      return { ok: false, http: 0, ms: Math.round(performance.now() - start), summary: 'Failed: ' + String(err && err.message || err), snippet: '' };
    }
  }

  // ---- Rendering --------------------------------------------------------------------------

  const cards = {};   // check id -> { badge, meta, summary, pre }

  /** Builds one card per check in the pending state. */
  function buildCards() {
    CHECKS.forEach(function (check) {
      const card = el('section', 'card check');
      const head = el('div', 'check__head');
      head.appendChild(el('h2', 'check__title', check.title));
      const badge = el('span', 'badge', 'Waiting');
      head.appendChild(badge);
      const meta = el('p', 'check__meta', '');
      const summary = el('p', 'check__summary', '');
      const more = el('details', 'check__more');
      more.appendChild(el('summary', null, 'Response (first ' + SNIPPET_LEN + ' characters)'));
      const pre = el('pre', 'snippet', '');
      more.appendChild(pre);
      card.append(head, meta, summary, more);
      els.checks.appendChild(card);
      cards[check.id] = { badge: badge, meta: meta, summary: summary, pre: pre, more: more };
    });
  }

  /** Shows a check as running. */
  function markRunning(id) {
    const c = cards[id];
    c.badge.className = 'badge badge--run';
    c.badge.textContent = 'Running';
    c.meta.textContent = '';
    c.summary.textContent = '';
    c.pre.textContent = '';
  }

  /** Shows a finished check result. */
  function markDone(id, r) {
    const c = cards[id];
    c.badge.className = 'badge ' + (r.ok ? 'badge--pass' : 'badge--fail');
    c.badge.textContent = r.ok ? 'Pass' : 'Fail';
    const bits = [];
    if (r.http) bits.push('HTTP ' + r.http);
    if (r.ms) bits.push(r.ms + ' ms');
    c.meta.textContent = bits.join(' · ');
    c.summary.textContent = r.summary || '';
    c.pre.textContent = r.snippet || '(empty)';
  }

  // ---- Decision ---------------------------------------------------------------------------

  /** Applies the spec decision table to the check results and returns { kind, title, lines }. */
  function decide(results) {
    const offPhp = results.off && results.off.ok;
    const offBrowser = results.offBrowser && results.offBrowser.ok;
    const usda = results.usda && results.usda.ok;
    const lines = [];
    let kind;
    let title;

    if (!usda) {
      kind = 'stop';
      title = 'Stop and report: USDA from PHP failed';
      lines.push('Do not move the USDA key into browser code.');
    } else if (offPhp) {
      kind = 'go';
      title = 'Use the PHP proxy for Open Food Facts';
      lines.push('Check 2 passed, so both sources can be queried in parallel from PHP.');
    } else if (offBrowser) {
      kind = 'alt';
      title = 'Call Open Food Facts from the browser';
      lines.push('Check 2 failed but check 4 passed. Keep USDA in PHP.');
    } else {
      kind = 'stop';
      title = 'Stop and report: Open Food Facts failed from PHP and the browser';
      lines.push('Do not add a third-party CORS proxy.');
    }

    if (!(results.env && results.env.ok)) lines.push('Check 1 failed: PHP needs cURL and a writable cache/ folder.');
    if (!(results.secure && results.secure.ok)) lines.push('Check 5 failed: camera scanning needs HTTPS and getUserMedia.');
    if (!(results.wasm && results.wasm.ok)) lines.push('Check 6 failed: the barcode decoder needs the .wasm MIME type served correctly.');
    return { kind: kind, title: title, lines: lines };
  }

  /** Shows the decision card. */
  function showVerdict(v) {
    els.verdict.hidden = false;
    els.verdict.className = 'card verdict verdict--' + v.kind;
    els.verdictTitle.textContent = v.title;
    els.verdictList.textContent = '';
    v.lines.forEach(function (line) { els.verdictList.appendChild(el('li', null, line)); });
  }

  /** Builds a plain-text report the owner can paste back. */
  function buildReport(results, verdict) {
    const out = ['FoodScan checks v' + APP_VERSION, new Date().toISOString(), 'Page: ' + location.origin + location.pathname, ''];
    CHECKS.forEach(function (check) {
      const r = results[check.id];
      out.push(check.title + ': ' + (r.ok ? 'PASS' : 'FAIL') +
        (r.http ? ' (HTTP ' + r.http + (r.ms ? ', ' + r.ms + ' ms' : '') + ')' : (r.ms ? ' (' + r.ms + ' ms)' : '')));
      out.push('  ' + r.summary);
    });
    out.push('', 'Decision: ' + verdict.title);
    verdict.lines.forEach(function (line) { out.push('  - ' + line); });
    out.push('', 'Browser: ' + navigator.userAgent);
    return out.join('\n');
  }

  // ---- Run all ----------------------------------------------------------------------------

  /** Runs every check in order and shows the decision. */
  async function runAll() {
    els.runBtn.disabled = true;
    els.verdict.hidden = true;
    els.reportCard.hidden = true;
    const results = {};

    for (const check of CHECKS) {
      markRunning(check.id);
      try {
        results[check.id] = await check.run();
      } catch (err) {
        if (err instanceof ChallengeError) {
          // Expired hosting cookie: reload once, then ask the visitor to reload
          if (!sessionStorage.getItem(RELOAD_FLAG)) {
            sessionStorage.setItem(RELOAD_FLAG, '1');
            location.reload();
            return;
          }
          results[check.id] = { ok: false, http: 0, ms: 0, summary: 'Hosting security check, please reload', snippet: '' };
        } else {
          results[check.id] = { ok: false, http: 0, ms: 0, summary: 'Failed: ' + String(err && err.message || err), snippet: '' };
        }
      }
      markDone(check.id, results[check.id]);
    }

    const verdict = decide(results);
    showVerdict(verdict);
    els.report.value = buildReport(results, verdict);
    els.reportCard.hidden = false;
    els.runBtn.disabled = false;
    els.runBtn.textContent = 'Run again';
  }

  /** Copies the report; when the clipboard API is unavailable the text is selected for manual copy. */
  async function copyReport() {
    try {
      await navigator.clipboard.writeText(els.report.value);
      els.copyBtn.textContent = 'Copied';
    } catch (err) {
      els.report.focus();
      els.report.select();
      els.copyBtn.textContent = 'Selected: press copy';
    }
    setTimeout(function () { els.copyBtn.textContent = 'Copy report'; }, 2000);
  }

  buildCards();
  els.runBtn.addEventListener('click', runAll);
  els.copyBtn.addEventListener('click', copyReport);

  // After the one-time challenge reload, continue the run the visitor started
  if (sessionStorage.getItem(RELOAD_FLAG)) runAll();
})();
