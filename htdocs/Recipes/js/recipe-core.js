// Recipes core v1.0: pure functions, no DOM, no storage and no network.
// Recipe and tag records, cleaning what the editor hands over, search, tag filtering, sorting and spotting amounts
// written inside directions. Every record carries id, created_at, updated_at and deleted.
(function (root) {
  'use strict';

  var CORE_VERSION = '1.0';
  var TITLE_MAX = 200;
  var TEXT_MAX = 5000;
  var LINES_MAX = 200;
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
      nutrition_text: '' };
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
          return {
            id: i.id, type: heading ? 'heading' : 'item',
            amount: !heading && typeof i.amount === 'number' ? i.amount : null,
            amount_max: !heading && typeof i.amount_max === 'number' ? i.amount_max : null,
            unit: heading ? '' : text(i.unit, 30), item: text(i.item, 300), note: heading ? '' : text(i.note, 300),
            scalable: i.scalable !== false, original: text(i.original, 600)
          };
        }),
      steps: (fields.steps || []).map(function (s) { return text(s); }).filter(Boolean),
      notes: text(fields.notes), source: { name: text(source.name, 200), url: safeUrl(source.url) },
      tag_ids: (fields.tag_ids || []).slice(), photo_ids: (fields.photo_ids || []).slice(0, PHOTOS_MAX),
      rating: Math.max(0, Math.min(5, Math.round(fields.rating || 0))), favorite: !!fields.favorite,
      nutrition_text: text(fields.nutrition_text)
    };
    if (!rec.title) return { ok: false, error: 'Give the recipe a title.' };
    if (text(source.url) && !rec.source.url) return { ok: false, error: 'The source link must be a web address (http or https).' };
    if (rec.ingredients.length > LINES_MAX || rec.steps.length > LINES_MAX) return { ok: false, error: 'No more than ' + LINES_MAX + ' ingredients or steps.' };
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
    var order = {
      title: byTitle,
      newest: function (a, b) { return b.created_at.localeCompare(a.created_at); },
      updated: function (a, b) { return b.updated_at.localeCompare(a.updated_at); },
      rating: function (a, b) { return (b.rating - a.rating) || byTitle(a, b); }
    };
    return out.sort(order[query.sort] || byTitle);
  }

  /** True when a direction names a measured amount ("add 2 cups"), which scaling does not change. */
  function mentionsAmount(step) {
    return /(\d|[½⅓⅔¼¾⅛])\s*-?\s*(cups?|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?|lbs?|pounds?|g|grams?|kg|ml|liters?|litres?|quarts?|pints?|cans?|cloves?|sticks?|eggs?)\b/i.test(step);
  }

  var api = {
    TITLE_MAX: TITLE_MAX, PHOTOS_MAX: PHOTOS_MAX, EPOCH: EPOCH, starterTags: starterTags, safeUrl: safeUrl, emptyRecipe: emptyRecipe,
    buildRecipe: buildRecipe, totalMinutes: totalMinutes, minutesText: minutesText, find: find, mentionsAmount: mentionsAmount,
    version: CORE_VERSION
  };
  root.RecipeCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
