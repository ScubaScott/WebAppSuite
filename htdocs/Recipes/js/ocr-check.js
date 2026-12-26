// Recipes photo check v1.1: pure functions, no DOM and no storage.
// Looks over text read from a photo: repairs the misreadings that have only one sensible meaning, and lists
// everything else worth checking (spelling, amounts, units, words the reader was not sure of).
(function (root) {
  'use strict';

  var OCR_CHECK_VERSION = '1.1';
  var node = typeof module !== 'undefined' && module.exports;
  var U = node ? require('./units.js') : root.RecipeUnits;

  // Cooking words: accepted as spelled, and offered as the correction for a near miss
  var WORDS = ('all allspice almond almonds anchovy apple apples applesauce apricot apricots artichoke asparagus avocado ' +
    'bacon bag bake baked baking balsamic banana bananas barbecue basil baste batter bay bean beans beat beaten beef beer beet beets ' +
    'bell berries berry biscuit biscuits bite bitter black blackberries blanch blend blender blueberries boil boiled boiling boneless ' +
    'bottle bottom bouillon bowl braise bran brandy bread breadcrumbs breast breasts brine brisket broccoli broil broth brown browned ' +
    'brownies brush bubbly bun buns butter buttermilk butterscotch ' +
    'cabbage cake cakes can candied candy canned canola caper capers caramel caraway cardamom carrot carrots cashews casserole ' +
    'cauliflower cayenne celery cereal cheddar cheese cheesecake cherries cherry chicken chickpeas chili chill chilled chips chives ' +
    'chocolate chop chopped chopping chowder chunks cider cilantro cinnamon citrus clam clams clove cloves cocoa coconut cod coffee ' +
    'cognac colander cold combine combined condensed confectioners consistency container cook cooked cookie cookies cooking cool cooled ' +
    'cooling coriander corn cornmeal cornstarch cottage cover covered crab crackers cranberries cranberry cream creamed creamy crisp ' +
    'croutons crumble crumbled crumbs crush crushed crust cube cubed cubes cucumber cumin cup cups curry custard cut cutlets cutting ' +
    'dairy dash dates deep defrost degrees dessert dice diced dill dinner dish dissolve dissolved divide divided double dough drain ' +
    'drained dredge dressing dried drippings drizzle dry dumplings ' +
    'each edges egg eggplant eggs enough envelope evaporated evenly extract ' +
    'fennel feta fill filling fillet fillets fine finely firm fish flake flaked flakes flank flat flavor flour floured fluffy foil fold ' +
    'fork fraiche freeze freezer fresh freshly fried fritters from frost frosting frozen fruit fry frying fudge ' +
    'garlic garnish gelatin ginger glaze golden gradually grain granulated grape grapes grate grated gravy grease greased greek green ' +
    'greens grill grilled grind ground gruyere ' +
    'half halibut halved halves ham handful hazelnuts head heart heat heated heavy herbs high hollandaise hominy honey horseradish hot ' +
    'hour hours ' +
    'ice iced icing inch inches ingredient ingredients instant italian ' +
    'jalapeno jam jar jelly juice juiced juices julienne ' +
    'kale kernels ketchup kidney knead kosher ' +
    'ladle lamb lard large lasagna layer layers lean leaves leek leeks leftover lemon lemons lentils let lettuce lid light lightly lime ' +
    'limes linguine liquid liqueur loaf lobster loin low lukewarm ' +
    'macaroni maple maraschino margarine marinade marinate marjoram marshmallows mash mashed mayonnaise meal measure meat meatballs ' +
    'medium melt melted meringue microwave milk mince minced mincemeat mint minute minutes mix mixed mixer mixing mixture moist ' +
    'molasses mold mozzarella muffin muffins mushroom mushrooms mustard mutton ' +
    'napkin nectar needed neutral noodles nutmeg nuts ' +
    'oats oatmeal offset oil okra olive olives onion onions optional orange oranges oregano oven overnight oysters ' +
    'package packed packet pan pancakes pans paper paprika parchment parmesan parsley parsnips pasta paste pastry pat patties peach ' +
    'peaches peanut peanuts pear pears peas pecan pecans peel peeled pepper peppermint peppers pickles pie pieces pinch pineapple ' +
    'pint pistachios pit pitted pizza place plain plate platter plum plums poach pork portion pot potato potatoes pound pounds pour ' +
    'powder powdered preheat preheated prepare prepared preserves press prunes pudding puff pulse pumpkin puree ' +
    'quart quarter quartered quickly quinoa ' +
    'rack radish raisin raisins ramekins ranch raspberries raspberry raw reduce reduced refrigerate refrigerated refrigerator relish ' +
    'remaining remove removed rest return rhubarb rib ribs rice ricotta rim rind rinse rinsed ripe rise roast roasted roll rolled rolls ' +
    'romaine room rosemary roughly round roux rum rump rye ' +
    'saffron sage salad salmon salsa salt salted sauce saucepan sauerkraut sausage saute sauteed savory scald scallions scallops score ' +
    'scrape sear season seasoned seasoning seasonings seed seeded seeds separate separated serve serves serving servings sesame set ' +
    'several shallot shallots shape shaved sheet shell shells sherry shortening shoulder shred shredded shrimp sieve sift sifted simmer ' +
    'simmered sirloin skillet skim skin skinless slice sliced slices slightly slowly small smoked smooth snap soak soda soften softened ' +
    'soup sour soy spaghetti spatula spice spices spinach split sponge spoon spoonful spray spread sprig sprigs sprinkle sprouts squash ' +
    'stalk stalks steak steam steamed steep stew stick sticks stiff stir stirred stirring stock stockpot strain strained strainer ' +
    'strawberries strawberry strips stuff stuffed stuffing suet sugar sugared sugars sultanas sunflower surface sweet sweetened swiss ' +
    'syrup ' +
    'tablespoon tablespoons taco tangerine tarragon tart tartar taste teaspoon teaspoons temperature tender tenderloin thaw thawed ' +
    'thick thicken thickened thighs thin thinly thoroughly thyme tin tinned toast toasted toffee tofu together tomato tomatoes tongs ' +
    'top topping toss tossed tortillas towel transfer tray trim trimmed tube tuna turkey turmeric turn turnips twice ' +
    'unbaked uncooked uncovered under unsalted unsweetened until ' +
    'vanilla veal vegetable vegetables venison vermouth vinegar vinaigrette ' +
    'waffles walnut walnuts warm warmed water watercress watermelon well wheat whip whipped whipping whisk white whole wine wire ' +
    'with without wok wooden worcestershire wrap ' +
    'yeast yellow yield yogurt yolk yolks zest zested zucchini ' +
    'about after again along also and are around back before begin being between both but cannot completely continue direction ' +
    'directions easily either few first five flame for four gently good has have into its just keep last least longer make makes ' +
    'making may method more most much must nearly next not note notes off often one only other our out over part per possible ' +
    'prep put ready recipe recipes return right same should side sides six some soon stand start such sure take than that the their ' +
    'them then there these they thing this three through till time times two use used using very way when where which while will ' +
    'wish works would you your').split(' ');
  var KNOWN = {};
  WORDS.forEach(function (w) { KNOWN[w] = true; });

  var UNIT_WORDS = ['teaspoon', 'tablespoon', 'tsp', 'tbsp', 'cup', 'ounce', 'pound', 'pint', 'quart', 'gallon', 'gram', 'pinch', 'dash',
    'clove', 'can', 'package', 'slice', 'stick'];
  // The most of one unit a recipe plausibly asks for
  var MOST = { tsp: 12, tbsp: 16, cup: 24, lb: 20, oz: 128, pt: 12, qt: 12, gal: 5, clove: 40, can: 24 };

  /** Letters that changed between two words, counting a swapped pair as one; stops mattering above `max`. */
  function distance(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    var rows = [], i, j;
    for (i = 0; i <= a.length; i++) rows.push([i]);
    for (j = 1; j <= b.length; j++) rows[0][j] = j;
    for (i = 1; i <= a.length; i++) {
      for (j = 1; j <= b.length; j++) {
        var d = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, rows[i - 2][j - 2] + 1);
        rows[i][j] = d;
      }
    }
    return rows[a.length][b.length];
  }

  /** The cooking word this one was probably meant to be, or ''. */
  function closest(word, list) {
    if (word.length < 4) return '';
    var max = word.length >= 7 ? 2 : 1, best = '', score = max + 1;
    (list || WORDS).forEach(function (w) {
      var d = distance(word, w, max);
      // Among equally near words, one starting with the same letter is the likelier
      if (d < score || (d === score && best && w[0] === word[0] && best[0] !== word[0])) { best = w; score = d; }
    });
    return score <= max ? best : '';
  }

  /** One line with its unambiguous misreadings put right, and what was changed. */
  function repairLine(line) {
    var changes = [];
    function swap(re, make) {
      line = line.replace(re, function () {
        var next = make.apply(null, arguments);
        changes.push({ from: arguments[0].trim(), to: next.trim() });
        return next;
      });
    }
    // "11/2" is "1 1/2" with the space lost
    swap(/(^|\s)([1-9])([1-7])\/([2348]|16)(?=\s|$|[.,)])/g, function (all, lead, whole, top, bottom) {
      return +top < +bottom ? lead + whole + ' ' + top + '/' + bottom : all;
    });
    swap(/(\d\s+)(?:1b|Ib|1B)(s?)(?=\s|$|[.,])/g, function (all, lead, s) { return lead + 'lb' + s; });
    swap(/^(\s*[-•*]?\s*)[lI|](?=\s+(?:cups?|tsp|tbsp|teaspoons?|tablespoons?|lbs?|pounds?|oz|ounces?|pints?|quarts?|cans?|pinch)\b)/g,
      function (all, lead) { return lead + '1'; });
    return { line: line, changes: changes.filter(function (c) { return c.from !== c.to; }) };
  }

  /** The whole text repaired; `changes` maps each changed line (trimmed) to what was done to it. */
  function repair(text) {
    var changes = {};
    var lines = String(text || '').split(/\r?\n/).map(function (raw) {
      var fixed = repairLine(raw);
      if (fixed.changes.length) changes[fixed.line.replace(/\s+/g, ' ').trim()] = fixed.changes;
      return fixed.line;
    });
    return { text: lines.join('\n'), changes: changes };
  }

  function bare(word) { return String(word).toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''); }

  /** What the reader said about each word: the lowest confidence, and whether its dictionary has it. */
  function readings(words) {
    var out = {};
    (words || []).forEach(function (w) {
      String(w.text).split(/[\s\-–—]+/).forEach(function (part) {
        var key = bare(part);
        if (!key) return;
        var seen = out[key] || { confidence: 100, dictionary: false };
        out[key] = { confidence: Math.min(seen.confidence, w.confidence), dictionary: seen.dictionary || !!w.dictionary };
      });
    });
    return out;
  }

  /** A spelling problem in one word, or null. */
  function spelling(word, read) {
    var low = word.toLowerCase().replace(/[’']s$/, '');
    if (low.length < 3) return null;
    var info = read[low] || read[word.toLowerCase()];
    var sure = !info || info.confidence >= 70;
    var known = KNOWN[low] || (/s$/.test(low) && KNOWN[low.slice(0, -1)]) || (/es$/.test(low) && KNOWN[low.slice(0, -2)]);
    if (known) return !info || info.confidence >= 50 ? null : { word: word, suggest: '', message: '“' + word + '” was hard to read.' };
    if (info && info.dictionary && sure) return null;
    var suggest = closest(low);
    if (suggest && /^[A-Z]/.test(word)) suggest = suggest[0].toUpperCase() + suggest.slice(1);
    if (suggest) return { word: word, suggest: suggest, message: '“' + word + '” may be misspelled.' };
    return { word: word, suggest: '', message: '“' + word + '” ' + (sure ? 'is not a word the reader knows.' : 'was hard to read.') };
  }

  /** Why an ingredient line's amount or unit is worth checking. */
  function lineProblems(line, read) {
    var out = [];
    if (line.type !== 'item') return out;
    var text = line.original || '';
    var first = text.replace(/^[\s\-–•*·▢□☐]+/, '').split(/\s+/);
    if (line.amount === null) {
      if (first.length > 1 && U.normalize(first[1])) out.push('“' + first[0] + '” may be a misread amount.');
      else if (!/to taste|as needed|for serving|for garnish|for greasing|for dusting|to roll|for rolling/i.test(text)) out.push('No amount was read.');
    } else {
      var most = MOST[line.unit];
      if (most && line.amount > most) out.push(line.amount + ' ' + line.unit + ' is an unusually large amount.');
      if (!line.unit && line.amount > 48) out.push(line.amount + ' is an unusually large number.');
      var odd = /\d+\s*\/\s*(\d+)/.exec(text);
      if (odd && [2, 3, 4, 8, 16].indexOf(+odd[1]) < 0) out.push('“' + odd[0] + '” is an unusual fraction.');
    }
    if (!line.unit) {
      var word = bare((line.item || '').split(' ')[0]);
      var meant = word && !KNOWN[word] && !U.normalize(word) ? closest(word, UNIT_WORDS) : '';
      if (meant) out.push('“' + word + '” may be the unit “' + meant + '”.');
    }
    if (!line.item) out.push('No ingredient name was read.');
    else if (/^[^A-Za-z(]/.test(line.item)) out.push('The name starts oddly; part of the amount may be in it.');
    text.split(/\s+/).forEach(function (token) {
      var info = read[bare(token)];
      if (/\d|[½⅓⅔¼¾⅛⅜⅝⅞]/.test(token) && info && info.confidence < 80) out.push('“' + token + '” was hard to read.');
    });
    return out;
  }

  /**
   * Checks what was read from a photo. fields: the parsed recipe; words: [{ text, confidence, dictionary }];
   * changes: from repair(). Returns { lines: one list of reasons per ingredient, words: spelling problems,
   * notes: other things to check, poor: true when the photo as a whole read badly }.
   */
  function check(fields, words, changes) {
    var read = readings(words);
    changes = changes || {};
    var changedIn = function (text) {
      var t = String(text || '').replace(/\s+/g, ' ').trim();
      return changes[t] || [];
    };
    var said = function (c) { return 'Read as “' + c.from + '”, changed to “' + c.to + '”.'; };
    var lines = fields.ingredients.map(function (line) {
      var reasons = changedIn(line.original).map(said).concat(lineProblems(line, read));
      return reasons.filter(function (r, i) { return reasons.indexOf(r) === i; });
    });

    var notes = [];
    var used = {};
    fields.ingredients.forEach(function (l) { used[String(l.original).replace(/\s+/g, ' ').trim()] = true; });
    Object.keys(changes).forEach(function (line) {
      if (!used[line]) changes[line].forEach(function (c) { notes.push(said(c)); });
    });
    (fields.steps || []).forEach(function (step, i) {
      String(step).split(/\s+/).forEach(function (token) {
        var info = read[bare(token)];
        if (/\d/.test(token) && info && info.confidence < 80) notes.push('Step ' + (i + 1) + ': “' + token + '” was hard to read.');
      });
    });
    if (!fields.title) notes.push('No title was found.');
    if (!fields.ingredients.length) notes.push('No ingredients were found.');
    if (!fields.steps.length) notes.push('No directions were found.');

    var problems = [], seen = {};
    var all = [fields.title, fields.description, fields.notes].concat(fields.steps || [],
      fields.ingredients.map(function (l) { return [l.item, l.note].join(' '); }));
    all.forEach(function (text) {
      (String(text || '').match(/[A-Za-z][A-Za-z’']*/g) || []).forEach(function (word) {
        var key = word.toLowerCase();
        if (seen[key]) return;
        seen[key] = true;
        var problem = spelling(word, read);
        if (problem) problems.push(problem);
      });
    });

    var total = (words || []).reduce(function (sum, w) { return sum + w.confidence; }, 0);
    return { lines: lines, words: problems.slice(0, 40), notes: notes, poor: !!(words && words.length) && total / words.length < 65 };
  }

  var api = { check: check, repair: repair, closest: closest, version: OCR_CHECK_VERSION };
  root.RecipeOcrCheck = api;
  if (node) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
