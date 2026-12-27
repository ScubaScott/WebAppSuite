// Recipes core v1.8: pure functions, no DOM, no storage and no network.
// Recipe and tag records, cleaning what the editor hands over, search, tag filtering, sorting and spotting amounts
// written inside directions. Every record carries id, created_at, updated_at and deleted.
(function (root) {
  'use strict';

  var CORE_VERSION = '1.8';
  var Nutrition = root.RecipeNutrition || (typeof require === 'function' ? require('./nutrition-core.js') : null);
  var TITLE_MAX = 200;
  var TEXT_MAX = 5000;
  var LINES_MAX = 200;
  var RECORD_MAX = 100000;                     // characters in one saved recipe, well inside the server's limit
  var PHOTOS_MAX = 6;
  var EPOCH = '1970-01-01T00:00:00.000Z';      // updated_at of starter records, so an edited copy always wins

  // Starter tag groups and tags. Their ids are fixed so two devices start with the same records.
  var STARTERS = [
    ['meal', 'Meal', ['Breakfast', 'Lunch', 'Dinner', 'Snack']],
    ['course', 'Course', ['Appetizer', 'Main', 'Side', 'Dessert', 'Drink']],
    ['type', 'Type', ['Baking', 'Casserole', 'Grill', 'Salad', 'Slow cooker', 'Soup']],
    ['cuisine', 'Cuisine', ['American', 'Asian', 'Italian', 'Mexican']],
    ['diet', 'Diet', ['Gluten free', 'Low carb', 'Vegan', 'Vegetarian']],
    ['family', 'Family', []]
  ];

  function starterTags() {
    var groups = [], tags = [];
    STARTERS.forEach(function (g, i) {
      groups.push({ id: 'group-' + g[0], created_at: EPOCH, updated_at: EPOCH, deleted: false, name: g[1], multiple: true, sort: i });
      g[2].forEach(function (name) {
        tags.push({ id: 'tag-' + g[0] + '-' + name.toLowerCase().replace(/[^a-z]+/g, '-'), created_at: EPOCH, updated_at: EPOCH,
          deleted: false, group_id: 'group-' + g[0], name: name });
      });
    });
    return { groups: groups, tags: tags };
  }

  function text(value, max) { return String(value === undefined || value === null ? '' : value).trim().slice(0, max || TEXT_MAX); }

  function count(value, max) {
    var n = typeof value === 'number' ? value : parseFloat(value);
    return isFinite(n) && n > 0 && n <= max ? n : null;
  }

  /** A link that is safe to open (http or https), or ''. A bare "site.com/page" gets https. */
  function safeUrl(value) {
    var url = text(value, 2000);
    if (!url) return '';
    if (!/^[a-z][a-z0-9+.\-]*:/i.test(url)) url = 'https://' + url;
    return /^https?:\/\/[^\s\/]+\.[^\s]+$/i.test(url) ? url : '';
  }

  function emptyRecipe() {
    return { title: '', description: '', servings: { amount: null, label: 'servings' }, prep_min: null, cook_min: null, total_min: null,
      ingredients: [], steps: [], notes: '', source: { name: '', url: '' }, tag_ids: [], photo_ids: [], rating: 0, favorite: false,
      nutrition_text: '', made: [] };
  }

  /** The "made it" history: [{ date: 'YYYY-MM-DD', note }], newest first. */
  function cleanMade(list) {
    return (Array.isArray(list) ? list : []).filter(function (m) { return m && /^\d{4}-\d{2}-\d{2}$/.test(m.date); })
      .map(function (m) { return { date: m.date, note: text(m.note, 300) }; })
      .sort(function (a, b) { return b.date.localeCompare(a.date); }).slice(0, 100);
  }

  /** Times written in a direction ("bake 20-25 minutes"), for timers. A range starts at its lower end. */
  function durations(step) {
    var NUMBER = '(\\d+\\s+\\d/\\d|\\d+/\\d|\\d+(?:\\.\\d+)?\\s*[½¼¾]?|[½¼¾])';
    var UNIT = '(hours?|hrs?|minutes?|mins?|seconds?|secs?)';
    var re = new RegExp(NUMBER + '(?:\\s*(?:-|–|to)\\s*' + NUMBER + ')?[\\s-]*' + UNIT + '\\b(?:\\s*(?:and\\s+)?(\\d+)\\s*(?:minutes?|mins?)\\b)?', 'gi');
    var number = function (t) {
      var parts = { '½': 0.5, '¼': 0.25, '¾': 0.75 };
      var mixed = /^(?:(\d+)\s+)?(\d)\/(\d)$/.exec(t);
      if (mixed) return (+mixed[1] || 0) + mixed[2] / mixed[3];
      var glyph = /[½¼¾]/.exec(t);
      return (parseFloat(t) || 0) + (glyph ? parts[glyph[0]] : 0);
    };
    var out = [], m;
    while ((m = re.exec(String(step))) !== null) {
      var per = /^h/i.test(m[3]) ? 3600 : /^m/i.test(m[3]) ? 60 : 1;
      var seconds = Math.round(number(m[1]) * per + (per === 3600 && m[4] ? m[4] * 60 : 0));
      if (seconds < 1 || seconds > 86400) continue;
      var h = Math.floor(seconds / 3600), min = Math.floor(seconds / 60) % 60, s = seconds % 60;
      out.push({ seconds: seconds, text: [h ? h + ' hr' : '', min ? min + ' min' : '', s ? s + ' sec' : ''].filter(Boolean).join(' ') });
    }
    return out;
  }

  var MEAL_ORDER = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Appetizer', 'Main', 'Side', 'Dessert', 'Drink'];

  /** The heading a recipe falls under in a cookbook: its Meal tag, else its Course tag, else ''. tags: all tag records. */
  function mealOf(recipe, tags) {
    var rank = function (name) { var i = MEAL_ORDER.indexOf(name); return i < 0 ? MEAL_ORDER.length : i; };
    var groups = ['group-meal', 'group-course'];
    for (var g = 0; g < groups.length; g++) {
      var names = tags.filter(function (t) { return !t.deleted && t.group_id === groups[g] && recipe.tag_ids.indexOf(t.id) >= 0; })
        .map(function (t) { return t.name; }).sort(function (a, b) { return rank(a) - rank(b) || a.localeCompare(b); });
      if (names.length) return names[0];
    }
    return '';
  }

  /**
   * Recipes under the tags of one tag group: [{ title, items }], tags A to Z, each keeping the order of the list.
   * A recipe with several of the tags is under each of them; those with none come last, under an empty title.
   */
  function groupByTag(recipes, tags, groupId) {
    var out = tags.filter(function (t) { return !t.deleted && t.group_id === groupId; })
      .sort(function (a, b) { return a.name.localeCompare(b.name); })
      .map(function (t) { return { title: t.name, items: recipes.filter(function (r) { return r.tag_ids.indexOf(t.id) >= 0; }) }; });
    var placed = {};
    out.forEach(function (section) { section.items.forEach(function (r) { placed[r.id] = true; }); });
    out.push({ title: '', items: recipes.filter(function (r) { return !placed[r.id]; }) });
    return out.filter(function (section) { return section.items.length; });
  }

  /** A cookbook's own sections, cleaned; null when it is arranged automatically. */
  function cleanSections(list) {
    if (!Array.isArray(list) || !list.length) return null;
    return list.filter(function (s) { return s && ID.test(s.id); }).slice(0, 100).map(function (s) {
      return { id: s.id, title: text(s.title, 100), text: text(s.text), photo_id: ID.test(s.photo_id) ? s.photo_id : '',
        recipe_ids: (Array.isArray(s.recipe_ids) ? s.recipe_ids : []).filter(function (id) { return ID.test(id); }).slice(0, 1000) };
    });
  }

  /**
   * Where things start on a cover page, in percent of the page (sizes of text in percent of its width). ratio: the
   * picture's height divided by its width. The title sits near the top of the picture, overlapping it.
   */
  function coverLayout(ratio) {
    var shape = 15 / 19.6;                                  // the page's width over its height
    var w = Math.round(Math.min(86, 76 / (ratio * shape)));
    var top = 48 - w * ratio * shape / 2;
    return { photo: { x: 50, y: 48, w: w }, title: { x: 50, y: Math.round(Math.max(8, top + 7)), size: 10 },
      text: { x: 50, y: 93, w: 80, size: 3.4 } };
  }

  /** A cookbook's cover page, cleaned; null when it has none. */
  function cleanCover(c) {
    if (!c || typeof c !== 'object') return null;
    var base = coverLayout(0.75), at = c.at || {};
    var num = function (v, fallback, lo, hi) { return typeof v === 'number' && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback; };
    var part = function (name) {
      var from = at[name] || {}, out = {};
      Object.keys(base[name]).forEach(function (key) {
        out[key] = num(from[key], base[name][key], key === 'size' ? 1 : 0, key === 'size' ? 25 : 100);
      });
      return out;
    };
    return { title: text(c.title, 100), text: text(c.text, 600), photo_id: ID.test(c.photo_id) ? c.photo_id : '',
      color: ['white', 'black', 'red', 'green'].indexOf(c.color) >= 0 ? c.color : 'white',
      at: { photo: part('photo'), title: part('title'), text: part('text') } };
  }

  /**
   * The picture a cookbook has in the app: its cover page's, else the one chosen for it, else that of the first of its
   * recipes that has one. recipes: its recipes in order. Returns a photo id, or ''.
   */
  function bookIcon(book, recipes) {
    var own = (book.cover && book.cover.photo_id) || book.icon_photo_id;
    if (own) return own;
    var first = (recipes || []).filter(function (r) { return r.photo_ids && r.photo_ids.length; })[0];
    return first ? first.photo_ids[0] : '';
  }

  /** The pictures a cookbook itself holds: its cover's, its sections' and its chosen one. */
  function bookPhotos(book) {
    var list = (book.sections || []).map(function (s) { return s.photo_id; });
    if (book.cover) list.push(book.cover.photo_id);
    list.push(book.icon_photo_id);
    return list.filter(Boolean);
  }

  /**
   * A cookbook as it reads: [{ id, title, text, photo_id, items }]. items: the recipes in it, each { id, title, meal }.
   * A cookbook with its own sections keeps their order, and recipes in none of them come last. Otherwise the recipes
   * are grouped by meal (or course) and sorted by title.
   */
  function sectionsFor(sections, items) {
    var byTitle = function (a, b) { return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }); };
    var section = function (id, title, list, from) {
      return { id: id, title: title, text: from ? from.text : '', photo_id: from ? from.photo_id : '', items: list };
    };
    if (sections && sections.length) {
      var byId = {}, placed = {};
      items.forEach(function (i) { byId[i.id] = i; });
      var out = sections.map(function (s) {
        return section(s.id, s.title, s.recipe_ids.filter(function (id) { return byId[id] && !placed[id]; })
          .map(function (id) { placed[id] = true; return byId[id]; }), s);
      });
      var rest = items.filter(function (i) { return !placed[i.id]; }).sort(byTitle);
      if (rest.length) out.push(section('', 'More recipes', rest));
      return out;
    }
    var groups = {};
    items.forEach(function (i) { (groups[i.meal || ''] = groups[i.meal || ''] || []).push(i); });
    var rank = function (name) { var i = MEAL_ORDER.indexOf(name); return !name ? 1000 : i < 0 ? 999 : i; };
    var names = Object.keys(groups).sort(function (a, b) { return rank(a) - rank(b) || a.localeCompare(b); });
    return names.map(function (name) {
      // A single unnamed group needs no heading
      return section('', name || (names.length > 1 ? 'Other' : ''), groups[name].sort(byTitle));
    });
  }

  /**
   * The record to save. opts: { id, now, createdAt }. Blank ingredient lines and steps are dropped.
   * Returns { ok: true, record } or { ok: false, error }.
   */
  function buildRecipe(fields, opts) {
    var servings = fields.servings || {}, source = fields.source || {};
    var rec = {
      id: opts.id, created_at: opts.createdAt || opts.now, updated_at: opts.now, deleted: false,
      title: text(fields.title, TITLE_MAX), description: text(fields.description),
      servings: { amount: count(servings.amount, 1000), label: text(servings.label, 40) || 'servings' },
      prep_min: count(fields.prep_min, 100000), cook_min: count(fields.cook_min, 100000), total_min: count(fields.total_min, 100000),
      ingredients: (fields.ingredients || []).filter(function (i) { return text(i.item) || typeof i.amount === 'number'; })
        .map(function (i) {
          var heading = i.type === 'heading';
          var line = {
            id: i.id, type: heading ? 'heading' : 'item',
            amount: !heading && typeof i.amount === 'number' ? i.amount : null,
            amount_max: !heading && typeof i.amount_max === 'number' ? i.amount_max : null,
            unit: heading ? '' : text(i.unit, 30), item: text(i.item, 300), note: heading ? '' : text(i.note, 300),
            scalable: i.scalable !== false, original: text(i.original, 600)
          };
          var food = heading ? null : Nutrition.cleanFood(i.food, line.item);
          if (food) line.food = food;
          return line;
        }),
      steps: (fields.steps || []).map(function (s) { return text(s); }).filter(Boolean),
      notes: text(fields.notes), source: { name: text(source.name, 200), url: safeUrl(source.url) },
      tag_ids: (fields.tag_ids || []).slice(), photo_ids: (fields.photo_ids || []).slice(0, PHOTOS_MAX),
      rating: Math.max(0, Math.min(5, Math.round(fields.rating || 0))), favorite: !!fields.favorite,
      nutrition_text: text(fields.nutrition_text), made: cleanMade(fields.made)
    };
    if (!rec.title) return { ok: false, error: 'Give the recipe a title.' };
    if (text(source.url) && !rec.source.url) return { ok: false, error: 'The source link must be a web address (http or https).' };
    if (rec.ingredients.length > LINES_MAX || rec.steps.length > LINES_MAX) return { ok: false, error: 'No more than ' + LINES_MAX + ' ingredients or steps.' };
    if (JSON.stringify(rec).length > RECORD_MAX) return { ok: false, error: 'This recipe is too long to save. Shorten the directions or notes.' };
    return { ok: true, record: rec };
  }

  /** Total time: what was entered, or prep plus cook. */
  function totalMinutes(recipe) {
    return recipe.total_min || ((recipe.prep_min || 0) + (recipe.cook_min || 0)) || null;
  }

  /** "1 hr 20 min" */
  function minutesText(min) {
    if (!min) return '';
    var h = Math.floor(min / 60), m = Math.round(min % 60);
    return (h ? h + ' hr' : '') + (h && m ? ' ' : '') + (m ? m + ' min' : '');
  }

  /**
   * Recipes that match. query: { search, tagIds, favorite, sort: 'title'|'newest'|'updated'|'rating' }; tags: all tag records.
   * Every search word must appear somewhere. Chosen tags of one group widen the match; different groups narrow it.
   */
  function find(recipes, tags, query) {
    var byId = {};
    tags.forEach(function (t) { if (!t.deleted) byId[t.id] = t; });
    var wanted = {};
    (query.tagIds || []).forEach(function (id) {
      if (byId[id]) (wanted[byId[id].group_id] = wanted[byId[id].group_id] || []).push(id);
    });
    var words = String(query.search || '').toLowerCase().split(/\s+/).filter(Boolean);
    var out = recipes.filter(function (r) {
      if (r.deleted || (query.favorite && !r.favorite)) return false;
      var tagged = Object.keys(wanted).every(function (group) {
        return wanted[group].some(function (id) { return r.tag_ids.indexOf(id) >= 0; });
      });
      if (!tagged) return false;
      var hay = [r.title, r.description, r.notes, r.source.name]
        .concat(r.ingredients.map(function (i) { return i.item; }))
        .concat(r.tag_ids.map(function (id) { return byId[id] ? byId[id].name : ''; }))
        .join(' ').toLowerCase();
      return words.every(function (w) { return hay.indexOf(w) >= 0; });
    });
    var byTitle = function (a, b) { return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }); };
    var lastMade = function (r) { return r.made && r.made.length ? r.made[0].date : ''; };
    var order = {
      title: byTitle,
      newest: function (a, b) { return b.created_at.localeCompare(a.created_at); },
      updated: function (a, b) { return b.updated_at.localeCompare(a.updated_at); },
      rating: function (a, b) { return (b.rating - a.rating) || byTitle(a, b); },
      made: function (a, b) { return lastMade(b).localeCompare(lastMade(a)) || byTitle(a, b); }
    };
    return out.sort(order[query.sort] || byTitle);
  }

  /** True when a direction names a measured amount ("add 2 cups"), which scaling does not change. */
  function mentionsAmount(step) {
    return /(\d|[½⅓⅔¼¾⅛])\s*-?\s*(cups?|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?|lbs?|pounds?|g|grams?|kg|ml|liters?|litres?|quarts?|pints?|cans?|cloves?|sticks?|eggs?)\b/i.test(step);
  }

  var ID = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|settings|(tag|group)-[a-z\-]{1,50})$/i;
  var STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

  /** A record read from a backup file, cleaned field by field; null when it cannot be used. */
  function cleanRecord(store, r) {
    if (!r || typeof r !== 'object' || !ID.test(r.id) || !STAMP.test(r.updated_at)) return null;
    var base = { id: r.id, created_at: STAMP.test(r.created_at) ? r.created_at : r.updated_at, updated_at: r.updated_at, deleted: !!r.deleted };
    if (store === 'settings') return r.id === 'settings' ? Object.assign(base, { sort: text(r.sort, 20) || 'title', group_by: ID.test(r.group_by) ? r.group_by : '', units: r.units === 'us' || r.units === 'metric' ? r.units : '' }) : null;
    if (store === 'cookbooks') return Object.assign(base, { name: text(r.name, 80), description: text(r.description),
      recipe_ids: (Array.isArray(r.recipe_ids) ? r.recipe_ids : []).filter(function (id) { return ID.test(id); }).slice(0, 1000),
      sections: cleanSections(r.sections), cover: cleanCover(r.cover), icon_photo_id: ID.test(r.icon_photo_id) ? r.icon_photo_id : '' });
    if (store === 'tag_groups') return Object.assign(base, { name: text(r.name, 40), multiple: r.multiple !== false, sort: Number(r.sort) || 0 });
    if (store === 'tags') return ID.test(r.group_id) ? Object.assign(base, { name: text(r.name, 40), group_id: r.group_id }) : null;
    if (r.purged || r.deleted) return null;                  // a backup only brings recipes back
    try {
      var ids = function (list) { return (Array.isArray(list) ? list : []).filter(function (id) { return ID.test(id); }); };
      var built = buildRecipe(Object.assign({}, r, { tag_ids: ids(r.tag_ids), photo_ids: ids(r.photo_ids) }),
        { id: r.id, now: r.updated_at, createdAt: base.created_at });
      return built.ok ? built.record : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * The records a restore should write: those missing here, newer than the copy here, or deleted here.
   * A record brought back over a deletion is stamped now, so the restore also wins on other devices.
   */
  function restorePlan(store, current, incoming, now) {
    var mine = {};
    current.forEach(function (r) { mine[r.id] = r; });
    var out = [];
    (Array.isArray(incoming) ? incoming : []).forEach(function (raw) {
      var rec = cleanRecord(store, raw);
      if (!rec) return;
      var have = mine[rec.id];
      if (have && have.deleted && !rec.deleted) out.push(Object.assign(rec, { updated_at: now }));
      else if (!have || rec.updated_at > have.updated_at) out.push(rec);
    });
    return out;
  }

  /** A recipe written out for a text message or email, at a scale. scaler: RecipeScaler. */
  function asText(recipe, factor, scaler, units) {
    var out = [recipe.title];
    if (recipe.servings.amount) out.push('Makes ' + Number((recipe.servings.amount * factor).toFixed(2)) + ' ' + recipe.servings.label);
    if (recipe.description) out.push('', recipe.description);
    if (recipe.ingredients.length) out.push('', 'Ingredients');
    recipe.ingredients.forEach(function (line) {
      if (line.type === 'heading') { out.push(line.item + ':'); return; }
      var s = scaler.scale(line, factor, units);
      out.push('- ' + [s.quantity, s.unit, line.item].filter(Boolean).join(' ') + (line.note ? ', ' + line.note : ''));
    });
    if (recipe.steps.length) out.push('', 'Directions');
    recipe.steps.forEach(function (step, i) { out.push((i + 1) + '. ' + step); });
    if (recipe.notes) out.push('', 'Notes', recipe.notes);
    if (recipe.source.url || recipe.source.name) out.push('', 'From ' + (recipe.source.url || recipe.source.name));
    return out.join('\n');
  }

  var api = {
    TITLE_MAX: TITLE_MAX, PHOTOS_MAX: PHOTOS_MAX, EPOCH: EPOCH, starterTags: starterTags, safeUrl: safeUrl, emptyRecipe: emptyRecipe,
    buildRecipe: buildRecipe, totalMinutes: totalMinutes, minutesText: minutesText, find: find, mentionsAmount: mentionsAmount, restorePlan: restorePlan, asText: asText, cleanMade: cleanMade, durations: durations,
    mealOf: mealOf, groupByTag: groupByTag, cleanSections: cleanSections, sectionsFor: sectionsFor,
    coverLayout: coverLayout, cleanCover: cleanCover, bookPhotos: bookPhotos, bookIcon: bookIcon,
    version: CORE_VERSION
  };
  root.RecipeCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
