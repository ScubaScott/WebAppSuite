// Plate restaurant page (restaurant.html) v0.5: fuzzy menu-item search and a full-detail item view.
// Search and detail come from api/restaurant.php through PlateApi (js/api.js). Results are grouped by
// restaurant; opening an item shows every serving with every field fatsecret returned, plus the raw JSON.
// All API text is inserted with textContent, never innerHTML.

const APP_VERSION = '0.5';

(function () {
  'use strict';

  // Nutrition fields in display order: key, label, unit shown after the value (units as documented by fatsecret).
  const NUTRIENT_FIELDS = [
    ['calories', 'Calories', 'kcal'], ['fat', 'Total fat', 'g'], ['saturated_fat', 'Saturated fat', 'g'],
    ['polyunsaturated_fat', 'Polyunsaturated fat', 'g'], ['monounsaturated_fat', 'Monounsaturated fat', 'g'],
    ['trans_fat', 'Trans fat', 'g'], ['cholesterol', 'Cholesterol', 'mg'], ['sodium', 'Sodium', 'mg'],
    ['potassium', 'Potassium', 'mg'], ['carbohydrate', 'Total carbohydrate', 'g'], ['fiber', 'Fiber', 'g'],
    ['sugar', 'Sugars', 'g'], ['added_sugars', 'Added sugars', 'g'], ['protein', 'Protein', 'g'],
    ['vitamin_d', 'Vitamin D', 'mcg'], ['vitamin_a', 'Vitamin A', 'mcg'], ['vitamin_c', 'Vitamin C', 'mg'],
    ['calcium', 'Calcium', 'mg'], ['iron', 'Iron', 'mg']
  ];
  const NUTRIENT_KEYS = NUTRIENT_FIELDS.map(function (f) { return f[0]; });
  // fatsecret's first food.get version reports these as a percentage of the daily value
  const PERCENT_DV_KEYS = ['vitamin_a', 'vitamin_c', 'calcium', 'iron'];

  const els = {
    form: document.getElementById('searchForm'),
    input: document.getElementById('queryInput'),
    submit: document.getElementById('searchBtn'),
    allFoods: document.getElementById('allFoods'),
    message: document.getElementById('searchMessage'),
    examples: document.getElementById('examples'),
    results: document.getElementById('results'),
    detail: document.getElementById('detail'),
    checkBtn: document.getElementById('checkBtn'),
    checkList: document.getElementById('checkList'),
    version: document.getElementById('appVersion')
  };
  els.version.textContent = 'v' + APP_VERSION;

  // ---- Small DOM helpers ---------------------------------------------------------------------

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /** True for an https address, the only kind put in a link. */
  function safeUrl(url) { return typeof url === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(url); }

  /** Shows a message under the search field. */
  function showMessage(text, kind) {
    els.message.textContent = text || '';
    els.message.className = 'form-message' + (kind ? ' form-message--' + kind : '');
    els.message.hidden = !text;
  }

  /** Display text for any field value: strings and numbers as they are, nested data as compact JSON. */
  function valueText(v) {
    if (v === null || v === undefined || v === '') return '';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }

  /** Human label for a raw field key (serving_url => "Serving url"). */
  function keyLabel(key) {
    const text = key.replace(/_/g, ' ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  // ---- Search ----------------------------------------------------------------------------------

  let searchToken = 0;      // newest search wins when answers arrive out of order

  /** Runs a search for the text in the field. */
  function runSearch() {
    const query = els.input.value.trim();
    if (query.length < 2) { showMessage('Type at least two letters, for example "mcdonalds quarter pounder".', 'error'); return; }
    const token = ++searchToken;
    showMessage('Searching…', 'info');
    els.submit.disabled = true;
    els.results.hidden = true;
    els.detail.hidden = true;
    PlateApi.restaurantSearch(query, { allFoods: els.allFoods.checked }).then(function (data) {
      if (token !== searchToken) return;
      showMessage('');
      renderResults(data);
    }).catch(function (err) {
      if (token !== searchToken) return;
      showMessage(err && err.message ? err.message : 'The search failed.', 'error');
    }).then(function () {
      if (token === searchToken) els.submit.disabled = false;
    });
  }

  /** Groups ranked items by restaurant, keeping the best-scoring restaurant first. */
  function groupByBrand(results) {
    const groups = [];
    const index = {};
    results.forEach(function (item) {
      const name = item.brand_name || 'No brand (generic)';
      if (!(name in index)) { index[name] = groups.length; groups.push({ name: name, items: [] }); }
      groups[index[name]].items.push(item);
    });
    return groups;
  }

  /** Builds the results card: grouped item buttons and the "how this search ran" report. */
  function renderResults(data) {
    const box = els.results;
    box.textContent = '';
    box.appendChild(el('h2', null, data.results.length ? data.results.length + ' menu item' + (data.results.length === 1 ? '' : 's') : 'No matches'));

    if (!data.results.length) {
      box.appendChild(el('p', 'muted', 'Nothing close to "' + data.query + '" came back. Try fewer words, or just the restaurant name.'));
    }
    groupByBrand(data.results).forEach(function (group) {
      const section = el('div', 'brand-group');
      section.appendChild(el('h3', 'brand-group__name', group.name));
      const list = el('ul', 'item-list');
      group.items.forEach(function (item) {
        const li = el('li');
        const btn = el('button', 'item-btn');
        btn.type = 'button';
        btn.appendChild(el('span', 'item-btn__name', item.food_name));
        const bits = [];
        if (item.serving) {
          if (item.serving.description) bits.push(item.serving.description);
          if (item.serving.calories !== null && item.serving.calories !== undefined) bits.push(item.serving.calories + ' kcal');
        } else if (item.description) {
          bits.push(item.description);      // older API versions send one text line instead of servings
        }
        if (!item.exact) bits.push('partial match');
        if (bits.length) btn.appendChild(el('span', 'item-btn__meta', bits.join(' · ')));
        btn.addEventListener('click', function () { openItem(item); });
        li.appendChild(btn);
        list.appendChild(li);
      });
      section.appendChild(list);
      box.appendChild(section);
    });

    box.appendChild(searchReport(data));
    box.hidden = false;
  }

  /** Collapsible report of the searches made for this query. */
  function searchReport(data) {
    const details = el('details', 'check__more');
    details.appendChild(el('summary', null, 'How this search ran (' + data.variants.length + ' search' + (data.variants.length === 1 ? '' : 'es') + ', ' + data.elapsed_ms + ' ms)'));
    const list = el('ul', 'report-list');
    data.variants.forEach(function (v) {
      let text = '"' + v.expr + '" (' + v.why + '): ';
      if (v.skipped) text += 'skipped, ' + v.skipped;
      else if (v.error) text += v.error;
      else text += v.returned + ' returned' + (v.total > v.returned ? ' of ' + v.total : '') + ', ' + v.kept + ' matched, ' + v.ms + ' ms (API ' + v.version + ')';
      list.appendChild(el('li', null, text));
    });
    details.appendChild(list);
    return details;
  }

  // ---- Item detail -----------------------------------------------------------------------------

  /** Loads and shows every field of one item. */
  function openItem(item) {
    els.detail.textContent = '';
    const loading = el('div', 'card');
    loading.appendChild(el('p', 'muted', 'Loading ' + item.food_name + '…'));
    els.detail.appendChild(loading);
    els.detail.hidden = false;
    els.detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
    PlateApi.restaurantFood(item.food_id).then(function (data) {
      renderDetail(data);
    }).catch(function (err) {
      els.detail.textContent = '';
      const card = el('div', 'card');
      card.appendChild(el('p', 'form-message form-message--error', err && err.message ? err.message : 'The item could not be loaded.'));
      els.detail.appendChild(card);
    });
  }

  /** Two-column table from [label, text, note] rows. */
  function rowsTable(rows, className) {
    const table = el('table', className || 'nutrient-table');
    const body = el('tbody');
    rows.forEach(function (r) {
      const tr = el('tr');
      tr.appendChild(el('th', 'row-label', r[0]));
      const td = el('td', 'val');
      td.appendChild(el('span', r[3] ? 'num num--missing' : 'num', r[1]));
      if (r[2]) td.appendChild(el('span', 'tag', r[2]));
      tr.appendChild(td);
      body.appendChild(tr);
    });
    table.appendChild(body);
    return table;
  }

  /** One serving: nutrition rows (known fields, "not provided" when absent) and every other field. */
  function servingSection(serving, open, apiVersion) {
    const details = el('details', 'serving');
    details.open = open;
    const description = serving.serving_description || 'Serving';
    // Metric size in the title, unless the description already states it ("100 g")
    const metricText = serving.metric_serving_amount ? (Number(serving.metric_serving_amount) + ' ' + (serving.metric_serving_unit || '')).trim() : '';
    const squash = function (t) { return t.replace(/\s+/g, '').toLowerCase(); };
    const metric = metricText && squash(description) !== squash(metricText) ? ' (' + metricText + ')' : '';
    details.appendChild(el('summary', 'serving__title', description + metric));

    const nutrition = NUTRIENT_FIELDS.map(function (f) {
      const v = serving[f[0]];
      const present = v !== undefined && v !== null && v !== '';
      const unit = (apiVersion === 'v1' && PERCENT_DV_KEYS.indexOf(f[0]) !== -1) ? '% daily value' : f[2];
      return [f[1], present ? valueText(v) + ' ' + unit : 'not provided', f[0], !present];
    });
    details.appendChild(rowsTable(nutrition));

    // Every remaining field exactly as returned (ids, links, metric size, flags and anything new)
    const extra = Object.keys(serving).filter(function (k) { return NUTRIENT_KEYS.indexOf(k) === -1; }).sort();
    if (extra.length) {
      details.appendChild(el('p', 'muted small', 'Other fields'));
      details.appendChild(rowsTable(extra.map(function (k) { return [keyLabel(k), valueText(serving[k]), k]; }), 'other-table'));
    }
    return details;
  }

  /** Copies text to the clipboard; reports success. */
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return false; });
    }
    return Promise.resolve(false);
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

  /** Builds the detail view for one food object. */
  function renderDetail(data) {
    const food = data.food;
    els.detail.textContent = '';

    const head = el('section', 'card');
    head.appendChild(el('p', 'muted brand-line', food.brand_name || (food.food_type ? food.food_type + ' food' : '')));
    head.appendChild(el('h2', 'product__name', food.food_name || 'Item'));
    const fields = Object.keys(food).filter(function (k) { return k !== 'servings'; });
    head.appendChild(rowsTable(fields.map(function (k) { return [keyLabel(k), valueText(food[k]), k]; }), 'other-table'));
    if (safeUrl(food.food_url)) {
      const link = el('a', 'btn', 'View on fatsecret');
      link.href = food.food_url;
      link.rel = 'noopener';
      link.target = '_blank';
      head.appendChild(link);
    }
    // The survey list is a debugging aid: without js/survey-list.js the page simply has no button
    if (window.PlateSurveyList) head.appendChild(surveyButton('id ' + food.food_id, (food.brand_name ? food.brand_name + ' ' : '') + (food.food_name || '')));
    head.appendChild(el('p', 'muted small', food.servings.length + ' serving' + (food.servings.length === 1 ? '' : 's') + ' returned (API ' + (data.api_version || '?') + ', ' + data.elapsed_ms + ' ms).'));
    els.detail.appendChild(head);

    const servings = el('section', 'card');
    servings.appendChild(el('h2', null, 'Servings'));
    if (!food.servings.length) servings.appendChild(el('p', 'muted', 'fatsecret returned no servings for this item.'));
    food.servings.forEach(function (s, i) { servings.appendChild(servingSection(s, i === 0, data.api_version)); });
    els.detail.appendChild(servings);

    const raw = el('section', 'card raw');
    const details = el('details');
    details.appendChild(el('summary', null, 'Raw JSON'));
    const json = JSON.stringify(food, null, 2);
    const copy = el('button', 'btn', 'Copy');
    copy.type = 'button';
    copy.addEventListener('click', function () {
      copyText(json).then(function (ok) {
        copy.textContent = ok ? 'Copied' : 'Copy not available';
        setTimeout(function () { copy.textContent = 'Copy'; }, 1800);
      });
    });
    details.appendChild(copy);
    details.appendChild(el('pre', 'snippet', json));
    raw.appendChild(details);
    els.detail.appendChild(raw);

    els.detail.hidden = false;
    els.detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---- Connection check ------------------------------------------------------------------------

  /** Runs the server-side check and lists each step with a pass/fail badge. */
  function runCheck() {
    els.checkBtn.disabled = true;
    els.checkBtn.textContent = 'Checking…';
    els.checkList.textContent = '';
    PlateApi.restaurantCheck().then(function (data) {
      data.steps.forEach(function (s) {
        const li = el('li', 'check-step');
        const head = el('div', 'check__head');
        head.appendChild(el('span', 'check__title', s.name));
        head.appendChild(el('span', 'badge ' + (s.ok ? 'badge--pass' : 'badge--fail'), s.ok ? 'PASS' : 'FAIL'));
        li.appendChild(head);
        li.appendChild(el('p', 'check__summary', s.summary));
        els.checkList.appendChild(li);
      });
      els.checkList.hidden = false;
    }).catch(function (err) {
      const li = el('li', 'check-step');
      li.appendChild(el('p', 'check__summary', err && err.message ? err.message : 'The check failed.'));
      els.checkList.appendChild(li);
      els.checkList.hidden = false;
    }).then(function () {
      els.checkBtn.disabled = false;
      els.checkBtn.textContent = 'Run check';
    });
  }

  // ---- Wiring ------------------------------------------------------------------------------------

  els.form.addEventListener('submit', function (e) { e.preventDefault(); runSearch(); });
  els.examples.addEventListener('click', function (e) {
    const btn = e.target.closest('button[data-q]');
    if (!btn) return;
    els.input.value = btn.getAttribute('data-q');
    runSearch();
  });
  els.checkBtn.addEventListener('click', runCheck);
})();
