// Recipes photo layout v1.0: pure functions, no DOM and no storage.
// Puts the lines read from one picture into recipe order. A page with "Ingredients" and "Directions" side by side
// gives the title first, then the ingredient column, then the directions column. Specks and margin print are dropped.
(function (root) {
  'use strict';

  var LAYOUT_VERSION = '1.0';
  var node = typeof module !== 'undefined' && module.exports;
  var T = node ? require('./import-text.js') : root.RecipeTextImport;

  function middle(line) { return (line.box.y0 + line.box.y1) / 2; }
  function height(line) { return line.box.y1 - line.box.y0; }

  /** True when the line holds at least one word the reader could make out. */
  function legible(line) {
    return (line.words || []).some(function (w) { return w.confidence >= 40 && /[A-Za-z0-9½⅓⅔¼¾⅛⅜⅝⅞]/.test(w.text); });
  }

  /** A line cut wherever a wide gap separates its words: the reader may run one row straight across two columns. */
  function pieces(line) {
    var words = (line.words || []).filter(function (w) { return w.box; });
    if (words.length < 2) return [line];
    var gap = 1.5 * height(line), groups = [[words[0]]];
    for (var i = 1; i < words.length; i++) {
      if (words[i].box.x0 - words[i - 1].box.x1 > gap) groups.push([]);
      groups[groups.length - 1].push(words[i]);
    }
    if (groups.length === 1) return [line];
    return groups.map(function (group) {
      return { text: group.map(function (w) { return w.text; }).join(' '), words: group,
        box: { x0: group[0].box.x0, y0: line.box.y0, x1: group[group.length - 1].box.x1, y1: line.box.y1 } };
    });
  }

  /** Lines top to bottom, with pieces that share a row (an amount set apart from its name) joined left to right. */
  function rows(lines) {
    var out = [];
    lines.slice().sort(function (a, b) { return middle(a) - middle(b); }).forEach(function (line) {
      var last = out[out.length - 1];
      if (last && Math.abs(middle(line) - middle(last[0])) < Math.min(height(line), height(last[0])) / 2) last.push(line);
      else out.push([line]);
    });
    return out.map(function (row) {
      return row.sort(function (a, b) { return a.box.x0 - b.box.x0; }).map(function (l) { return l.text; }).join(' ');
    });
  }

  /** The two column headings when they stand next to each other, else null. */
  function columns(lines) {
    var find = function (name) { return lines.filter(function (l) { return T.heading(l.text) === name; })[0]; };
    var ingredients = find('ingredients'), steps = find('steps');
    if (!ingredients || !steps) return null;
    var level = Math.abs(middle(ingredients) - middle(steps)) < 3 * Math.max(height(ingredients), height(steps));
    var apart = ingredients.box.x1 < steps.box.x0 || steps.box.x1 < ingredients.box.x0;
    return level && apart ? { ingredients: ingredients, steps: steps } : null;
  }

  /** The text of one picture. lines: [{ text, box: { x0, y0, x1, y1 }, words: [{ text, confidence, box }] }]. */
  function arrange(lines) {
    var read = (lines || []).reduce(function (all, l) { return all.concat(pieces(l)); }, []).map(function (l) {
      return { text: String(l.text).replace(/\s+/g, ' ').trim(), box: l.box, words: l.words };
    }).filter(function (l) { return l.text && legible(l); });
    var heads = columns(read);
    if (!heads) return read.map(function (l) { return l.text; }).join('\n');

    var ingredientsFirst = heads.ingredients.box.x0 < heads.steps.box.x0;
    var left = ingredientsFirst ? heads.ingredients : heads.steps;
    var right = ingredientsFirst ? heads.steps : heads.ingredients;
    var size = height(left);
    var top = Math.min(left.box.y0, right.box.y0) - size / 2;
    var split = right.box.x0 - 2 * size;
    // Print wholly to the left of the left column (a binder or sleeve label) is not part of the recipe
    read = read.filter(function (l) { return l.box.x1 >= left.box.x0 - size; });

    var notes = read.filter(function (l) { return T.heading(l.text) === 'notes' && l.box.y0 > top; })[0];
    var end = notes ? notes.box.y0 - 1 : Infinity;
    var header = read.filter(function (l) { return middle(l) < top; });
    var body = read.filter(function (l) { return middle(l) >= top && l.box.y0 < end; });
    var tail = read.filter(function (l) { return middle(l) >= top && l.box.y0 >= end; });
    var a = body.filter(function (l) { return l.box.x0 < split; });
    var b = body.filter(function (l) { return l.box.x0 >= split; });

    // The tallest print above the columns is the title, so it goes first
    var title = header.slice().sort(function (x, y) { return height(y) - height(x); })[0];
    if (title) header.splice(header.indexOf(title), 1);
    return (title ? [title.text] : []).concat(rows(header), rows(ingredientsFirst ? a : b), rows(ingredientsFirst ? b : a), rows(tail))
      .join('\n');
  }

  var api = { arrange: arrange, version: LAYOUT_VERSION };
  root.RecipeOcrLayout = api;
  if (node) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
