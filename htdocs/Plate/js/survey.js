// Plate portion survey v0.1 (card on diag.html).
// For each typed line it fetches the real serving data every source returns, so the unit converter can be
// designed from facts: a barcode goes to api/lookup.php (Open Food Facts and USDA), any other text goes to
// api/restaurant.php (first search result, then its full detail). The result is a plain-text report to copy.
// Nothing is stored, and all text is inserted with textContent.

const SURVEY_VERSION = '0.1';

(function () {
  'use strict';

  const MAX_LINES = 8;                                 // keeps one run inside the per-minute request limits
  const els = {
    input: document.getElementById('surveyInput'),
    runBtn: document.getElementById('surveyRunBtn'),
    status: document.getElementById('surveyStatus'),
    out: document.getElementById('surveyOut'),
    copyBtn: document.getElementById('surveyCopyBtn')
  };
  if (!els.input) return;

  /** True when the line is a barcode (8 to 14 digits). */
  function isCode(line) {
    return /^\d{8,14}$/.test(line);
  }

  /** Formats a value for the report: null and undefined become "none". */
  function show(v) {
    return (v === null || v === undefined || v === '') ? 'none' : String(v);
  }

  /** One report line for an Open Food Facts or USDA source result. */
  function sourceLines(label, src) {
    if (!src) return [label + ': no answer'];
    if (src.status !== 'found' && src.status !== 'found_no_nutrition') return [label + ': ' + src.status];
    const s = src.serving || {};
    const cal = src.nutrients && src.nutrients.calories;
    return [
      label + ': ' + src.status + ' | ' + show(src.name) + (src.brand ? ' (' + src.brand + ')' : ''),
      '  serving text: ' + show(s.text) + ' | amount: ' + show(s.amount) + ' | unit: ' + show(s.unit),
      '  calories per serving: ' + show(cal && cal.per_serving) + ' | per 100: ' + show(cal && cal.per_100) + ' ' + show(cal && cal.unit)
    ];
  }

  /** Report lines for one fatsecret item (every serving it returned). */
  function foodLines(data) {
    const food = data.food || {};
    const lines = ['fatsecret (API ' + show(data.api_version) + '): ' + show(food.food_name) + ' (' + show(food.brand_name) + ') id ' + show(food.food_id)];
    (food.servings || []).forEach(function (sv) {
      lines.push('  serving: ' + show(sv.serving_description) +
        ' | metric: ' + show(sv.metric_serving_amount) + ' ' + show(sv.metric_serving_unit) +
        ' | units: ' + show(sv.number_of_units) + ' ' + show(sv.measurement_description) +
        ' | calories: ' + show(sv.calories));
    });
    if (!(food.servings || []).length) lines.push('  no servings returned');
    return lines;
  }

  /** Surveys one input line and resolves with its report lines. */
  function surveyLine(line) {
    if (isCode(line)) {
      return PlateApi.lookup(line, '', { refresh: false }).then(function (data) {
        return ['== ' + line + ' (barcode) =='].concat(sourceLines('Open Food Facts', data.sources.off), sourceLines('USDA', data.sources.usda));
      });
    }
    return PlateApi.restaurantSearch(line, {}).then(function (data) {
      const first = (data.results || [])[0];
      if (!first) return ['== ' + line + ' (text) ==', 'fatsecret: no results'];
      return PlateApi.restaurantFood(first.food_id).then(function (detail) {
        return ['== ' + line + ' (text, first result) =='].concat(foodLines(detail));
      });
    });
  }

  /** Runs the lines one after another so the per-minute limits are respected. */
  async function run() {
    const lines = els.input.value.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).slice(0, MAX_LINES);
    if (!lines.length) { els.status.textContent = 'Type at least one barcode or menu item.'; return; }
    els.runBtn.disabled = true;
    els.copyBtn.disabled = true;
    els.out.value = '';
    const report = ['Plate portion survey v' + SURVEY_VERSION + ' ' + new Date().toISOString(), ''];
    for (let i = 0; i < lines.length; i++) {
      els.status.textContent = 'Checking ' + (i + 1) + ' of ' + lines.length + ': ' + lines[i];
      try {
        report.push.apply(report, await surveyLine(lines[i]));
      } catch (e) {
        report.push('== ' + lines[i] + ' ==', 'failed: ' + (e && e.message ? e.message : e));
      }
      report.push('');
      els.out.value = report.join('\n');
    }
    els.status.textContent = 'Done. Copy the report and send it back.';
    els.runBtn.disabled = false;
    els.copyBtn.disabled = false;
  }

  /** Copies the report; selects it when the clipboard is unavailable. */
  function copy() {
    els.out.select();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(els.out.value).then(
        function () { els.status.textContent = 'Copied.'; },
        function () { els.status.textContent = 'Select the text and copy it.'; });
    } else {
      els.status.textContent = 'Select the text and copy it.';
    }
  }

  els.runBtn.addEventListener('click', run);
  els.copyBtn.addEventListener('click', copy);
})();
