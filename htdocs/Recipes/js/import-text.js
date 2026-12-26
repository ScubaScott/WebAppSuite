// Recipes text import v1.1: pure functions, no DOM and no storage.
// Turns pasted or scanned text into recipe fields: title, description, servings, times, ingredients, steps and notes.
(function (root) {
  'use strict';

  var TEXT_IMPORT_VERSION = '1.1';
  var node = typeof module !== 'undefined' && module.exports;
  var P = node ? require('./ingredient-parser.js') : root.RecipeParser;

  var HEADS = [
    ['ingredients', /^(the\s+)?ingredients?(\s+list)?(\s+you.?ll\s+need)?\s*:?$/i],
    ['steps', /^(directions?|instructions?|method|preparation|steps|how\s+to\s+make(\s+it)?)\s*:?$/i],
    ['notes', /^((recipe\s+|cook.?s\s+)?notes?|tips?)\s*:?$/i]
  ];
  var VERB = /^(add|arrange|bake|beat|blend|boil|bring|brown|brush|chill|chop|combine|cook|cool|cover|cut|divide|drain|drizzle|fold|fry|garnish|grease|grill|heat|in|knead|layer|let|line|marinate|melt|mix|place|pour|preheat|reduce|refrigerate|remove|roast|roll|saute|sauté|season|serve|set|simmer|slice|spread|sprinkle|stir|top|toast|toss|transfer|turn|warm|whip|whisk)\b/i;

  /** 'ingredients', 'steps' or 'notes' when the line is that section heading, else ''. */
  function heading(line) {
    var head = HEADS.filter(function (h) { return h[1].test(line); })[0];
    return head ? head[0] : '';
  }

  /** Minutes in "1 hr 20 min", "45 minutes" or "1 1/2 hours"; null when there is no time. */
  function minutes(text) {
    var total = 0;
    var re = /(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?|[½¼¾])\s*(hours?|hrs?|h|minutes?|mins?|m)\b/gi, m;
    while ((m = re.exec(text))) {
      var n = P.number(m[1]);
      if (n !== null) total += /^h/i.test(m[2]) ? n * 60 : n;
    }
    return total ? Math.round(total) : null;
  }

  /** Reads "Serves 4", "Prep time: 10 min  Cook: 1 hr" and the like into out; true when the line was only that. */
  function meta(line, out) {
    if (line.length > 90) return false;
    var used = false;
    var yieldLine = /^(?:serves|servings?|yield[s]?|makes)\s*:?\s*(?:about\s+)?(\d+)(?:\s*(?:-|–|to)\s*\d+)?\s*([A-Za-z ]{0,30})\.?$/i.exec(line);
    if (yieldLine) {
      out.servings = { amount: +yieldLine[1], label: yieldLine[2].trim() || 'servings' };
      return true;
    }
    var re = /\b(prep(?:aration)?|cook(?:ing)?|bake|baking|total)(?:\s+time)?\s*:?\s*((?:(?:\d[\d\/. ]*|[½¼¾])\s*(?:hours?|hrs?|h|minutes?|mins?|m)\b[\s,and]*)+)/gi, m;
    while ((m = re.exec(line))) {
      var key = /^prep/i.test(m[1]) ? 'prep_min' : /^total/i.test(m[1]) ? 'total_min' : 'cook_min';
      out[key] = minutes(m[2]);
      used = true;
    }
    return used && /^(prep|cook|bake|baking|total|active|ready)/i.test(line);
  }

  function ingredientLike(line) {
    return line.length <= 80 && /^([-•*▢□☐]\s*)?(\d|[½⅓⅔¼¾⅛⅜⅝⅞]|a pinch|pinch|salt\b)/i.test(line) &&
      !/^\d+[.)]\s+[A-Z]/.test(line) && !/[.!]$/.test(line.replace(/\b(tsp|tbsp|oz|lb|pkg)\.$/i, ''));
  }

  function stepLike(line) {
    var bare = line.replace(/^(step\s*\d+[.:)]?|\d+[.)])\s*/i, '');
    return bare !== line || line.length > 80 || bare.split(/\s+/).length > 3 && (VERB.test(bare) || /[.!]$/.test(bare));
  }

  /** Steps from lines, rejoining a sentence that was wrapped onto the next line. */
  function joinSteps(lines) {
    var out = [];
    lines.forEach(function (line) {
      var last = out[out.length - 1];
      var numbered = /^(step\s*\d+|\d+\s*[.)](?!\d)|[•*\-–])/i.test(line);
      if (last && !numbered && !/[.!?:]$/.test(last) && /^[a-z(0-9]/.test(line)) out[out.length - 1] = last + ' ' + line;
      else out.push(line);
    });
    return P.parseSteps(out.join('\n'));
  }

  /**
   * Recipe fields from free text. With section headings ("Ingredients", "Directions") they are followed; without
   * them, lines that start with an amount are ingredients and sentences are steps.
   */
  function parse(text) {
    var out = { title: '', description: '', servings: { amount: null, label: 'servings' }, prep_min: null, cook_min: null,
      total_min: null, ingredients: [], steps: [], notes: '' };
    var lines = String(text || '').split(/\r?\n/).map(function (l) { return l.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
    var sections = { intro: [], ingredients: [], steps: [], notes: [] };
    var section = 'intro';
    var headed = false;
    lines.forEach(function (line) {
      var head = heading(line);
      if (head) { section = head; headed = true; return; }
      if (section !== 'notes' && meta(line, out)) return;
      sections[section].push(line);
    });

    var intro = sections.intro.slice();
    if (intro.length && !ingredientLike(intro[0]) && intro[0].length <= 120) out.title = intro.shift();

    if (!headed || !sections.ingredients.length) {
      // Sort what has no heading by what each line looks like
      var plain = [], found = [];
      var where = 'before';
      intro.forEach(function (line) {
        if (where !== 'steps' && ingredientLike(line)) { sections.ingredients.push(line); where = 'ingredients'; }
        else if (where === 'steps' || (stepLike(line) && (where === 'ingredients' || /^(step\s*)?\d+[.)]/i.test(line)))) { found.push(line); where = 'steps'; }
        else if (where === 'ingredients') sections.ingredients.push(line);
        else plain.push(line);
      });
      sections.steps = found.concat(sections.steps);
      intro = plain;
    }

    out.description = intro.join('\n');
    out.ingredients = sections.ingredients.map(P.parseLine).filter(Boolean);
    out.steps = joinSteps(sections.steps);
    out.notes = sections.notes.join('\n');
    return out;
  }

  /** True when an imported ingredient line is worth a second look. */
  function unsure(line) {
    if (line.type !== 'item') return false;
    return !line.item || line.item.length > 60 || /^\d/.test(line.item) || (line.amount === null && /\d/.test(line.original));
  }

  var api = { parse: parse, heading: heading, minutes: minutes, unsure: unsure, version: TEXT_IMPORT_VERSION };
  root.RecipeTextImport = api;
  if (node) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
