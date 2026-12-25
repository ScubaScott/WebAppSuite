// Recipes web page import v1.0: reads the schema.org recipe data a page carries. The mapping is pure and tested;
// fromDocument also needs a parsed page (DOMParser, which runs no scripts and loads nothing).
(function (root) {
  'use strict';

  var SCHEMA_VERSION = '1.0';
  var node = typeof module !== 'undefined' && module.exports;
  var P = node ? require('./ingredient-parser.js') : root.RecipeParser;
  var T = node ? require('./import-text.js') : root.RecipeTextImport;

  var ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', deg: '°', frac12: '½', frac14: '¼', frac34: '¾',
    ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', times: '×', eacute: 'é', egrave: 'è', ntilde: 'ñ' };

  /** Plain text from a value that may hold tags or HTML entities. */
  function plain(value) {
    if (Array.isArray(value)) value = value[0];
    if (value && typeof value === 'object') value = value['@value'] || value.text || value.name || '';
    return String(value === undefined || value === null ? '' : value)
      .replace(/<br\s*\/?>|<\/(p|li|div)>/gi, '\n').replace(/<[^>]*>/g, '')
      .replace(/&(#x?[0-9a-f]+|[a-z0-9]+);/gi, function (all, code) {
        if (code[0] === '#') {
          var n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
          return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
        }
        return Object.prototype.hasOwnProperty.call(ENTITIES, code.toLowerCase()) ? ENTITIES[code.toLowerCase()] : all;
      })
      .replace(/[ \t\u00a0]+/g, ' ').trim();
  }

  function list(value) { return value === undefined || value === null ? [] : [].concat(value); }

  /** Minutes in an ISO 8601 duration such as "PT1H30M"; also accepts "90 minutes". */
  function duration(value) {
    var text = plain(value);
    var m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?)?$/i.exec(text);
    if (!m) return T.minutes(text);
    var total = (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0);
    return total || null;
  }

  function isRecipe(item) {
    return item && typeof item === 'object' && list(item['@type']).some(function (t) { return /(^|\/)Recipe$/i.test(String(t)); });
  }

  /** The first Recipe object anywhere in parsed JSON-LD. */
  function findRecipe(data, depth) {
    if (!data || typeof data !== 'object' || depth > 8) return null;
    if (isRecipe(data)) return data;
    var values = Array.isArray(data) ? data : Object.keys(data).map(function (k) { return data[k]; });
    for (var i = 0; i < values.length; i++) {
      var found = findRecipe(values[i], depth + 1);
      if (found) return found;
    }
    return null;
  }

  function steps(value, out, section) {
    list(value).forEach(function (item) {
      if (typeof item === 'string') {
        plain(item).split(/\n+/).forEach(function (line) { if (line.trim()) out.push(line.trim()); });
      } else if (item && typeof item === 'object') {
        if (item.itemListElement) { steps(item.itemListElement, out, plain(item.name)); return; }
        var text = plain(item.text || item.name);
        if (!text) return;
        out.push(section ? section + ': ' + text : text);
        section = '';                       // the section name is written once, on its first step
      }
    });
    return out;
  }

  function imageUrl(value) {
    var first = list(value)[0];
    if (first && typeof first === 'object') first = first.url || first.contentUrl;
    return typeof first === 'string' ? first.trim() : '';
  }

  /** A link without advertising and tracking parameters. */
  function cleanUrl(url) {
    try {
      var u = new URL(url);
      Array.from(u.searchParams.keys()).forEach(function (key) {
        if (/^(utm_|gad_|hsa_|mc_)|^(gclid|gbraid|wbraid|fbclid|msclkid|dclid|igshid|ref|cmp|cid)$/i.test(key)) u.searchParams.delete(key);
      });
      u.hash = '';
      return u.toString();
    } catch (e) {
      return '';
    }
  }

  /** Recipe fields plus { image, keywords } from a schema.org Recipe object. */
  function fromRecipe(r) {
    var yields = list(r.recipeYield).map(plain).filter(Boolean);
    var amount = null, label = 'servings';
    // Prefer the form with words ("24 cookies") over a bare number
    var chosen = yields.filter(function (y) { return /\d+\s*[a-z]/i.test(y); })[0] || yields[0] || '';
    var m = /(\d+)(?:\s*(?:-|–|to)\s*\d+)?\s*([a-z][a-z ]{0,30})?/i.exec(chosen);
    if (m) {
      amount = +m[1];
      if (m[2] && !/^(serving|people|person)/i.test(m[2])) label = m[2].trim().toLowerCase().replace(/\s+(or|and)\b.*$/, '');
    }
    var nutrition = r.nutrition && typeof r.nutrition === 'object' ? Object.keys(r.nutrition)
      .filter(function (k) { return k[0] !== '@' && plain(r.nutrition[k]); })
      .map(function (k) { return k.replace(/Content$/, '').replace(/([A-Z])/g, ' $1').toLowerCase() + ': ' + plain(r.nutrition[k]); }).join(', ') : '';
    return {
      title: plain(r.name || r.headline),
      description: plain(r.description),
      servings: { amount: amount, label: label },
      prep_min: duration(r.prepTime), cook_min: duration(r.cookTime), total_min: duration(r.totalTime),
      ingredients: list(r.recipeIngredient || r.ingredients).map(function (i) { return P.parseLine(plain(i)); }).filter(Boolean),
      steps: steps(r.recipeInstructions, [], ''),
      notes: '', nutrition_text: nutrition,
      image: imageUrl(r.image),
      keywords: list(r.recipeCategory).concat(list(r.recipeCuisine), list(r.keywords), list(r.suitableForDiet))
        .map(plain).join(',').split(',').map(function (k) { return k.trim(); }).filter(Boolean)
    };
  }

  /** Recipe fields from the text of a page's JSON-LD blocks, or null when none describes a recipe. */
  function fromJsonBlocks(blocks) {
    for (var i = 0; i < blocks.length; i++) {
      var data;
      // Some sites leave raw line breaks inside strings, which JSON does not allow
      try { data = JSON.parse(String(blocks[i]).replace(/[\u0000-\u001f]+/g, ' ')); } catch (e) { continue; }
      var found = findRecipe(data, 0);
      if (found) return fromRecipe(found);
    }
    return null;
  }

  /** The same from itemprop attributes, for pages without JSON-LD. */
  function fromMicrodata(doc) {
    var scope = doc.querySelector('[itemtype*="schema.org/Recipe"]');
    if (!scope) return null;
    var props = function (name) {
      return Array.from(scope.querySelectorAll('[itemprop="' + name + '"]')).map(function (e) {
        return e.getAttribute('content') || e.getAttribute('datetime') || e.getAttribute('src') || e.getAttribute('href') || e.textContent.trim();
      }).filter(Boolean);
    };
    return fromRecipe({
      name: props('name')[0], description: props('description')[0], recipeYield: props('recipeYield'),
      prepTime: props('prepTime')[0], cookTime: props('cookTime')[0], totalTime: props('totalTime')[0],
      recipeIngredient: props('recipeIngredient').concat(props('ingredients')),
      recipeInstructions: props('recipeInstructions'), image: props('image')[0]
    });
  }

  /** The readable text of a page, one line per block. */
  function pageText(doc) {
    var main = doc.querySelector('article') || doc.querySelector('main') || doc.body;
    if (!main) return '';
    var BLOCK = /^(P|LI|H[1-6]|DIV|BR|TR|SECTION|UL|OL)$/;
    var out = [];
    (function walk(el) {
      if (/^(SCRIPT|STYLE|NAV|HEADER|FOOTER|ASIDE|FORM|BUTTON|NOSCRIPT|SVG)$/i.test(el.nodeName)) return;
      if (el.nodeType === 3) { out.push(el.nodeValue.replace(/\s+/g, ' ')); return; }
      if (BLOCK.test(el.nodeName)) out.push('\n');
      Array.from(el.childNodes).forEach(walk);
      if (BLOCK.test(el.nodeName)) out.push('\n');
    })(main);
    return out.join('').split('\n').map(function (l) { return l.trim(); }).filter(Boolean).join('\n');
  }

  /**
   * Recipe fields from a parsed page: structured data first, else its text. Returns { fields, fromText, text }.
   */
  function fromDocument(doc) {
    var blocks = Array.from(doc.querySelectorAll('script[type="application/ld+json"]')).map(function (s) { return s.textContent; });
    var fields = fromJsonBlocks(blocks) || fromMicrodata(doc);
    if (fields && fields.ingredients.length) return { fields: fields, fromText: false, text: '' };
    var text = pageText(doc);
    var guessed = T.parse(text);
    var heading = doc.querySelector('h1');
    if (heading) guessed.title = heading.textContent.trim();
    return { fields: guessed, fromText: true, text: text };
  }

  var api = { plain: plain, duration: duration, cleanUrl: cleanUrl, fromJsonBlocks: fromJsonBlocks, fromDocument: fromDocument, version: SCHEMA_VERSION };
  root.RecipeSchemaImport = api;
  if (node) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
