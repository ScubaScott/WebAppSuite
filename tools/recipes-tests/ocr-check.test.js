// Tests for the checks on text read from a photo: node tools/recipes-tests/ocr-check.test.js
const assert = require('assert');
const Check = require('../../htdocs/Recipes/js/ocr-check.js');
const Text = require('../../htdocs/Recipes/js/import-text.js');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok - ' + name); }

// Every word read confidently, with the dictionary knowing all but those named
function words(text, unknown = [], low = []) {
  return text.split(/\s+/).filter(Boolean).map(t => ({ text: t, confidence: low.includes(t) ? 30 : 95,
    dictionary: !unknown.includes(t) }));
}

function run(text, unknown, low) {
  const fixed = Check.repair(text);
  const fields = Text.parse(fixed.text);
  return { fields, out: Check.check(fields, words(text, unknown, low), fixed.changes) };
}

const PIE = 'Mincemeat Pie\nIngredients\n11/2 cups raisins\n1/2 cup brown sugar\n21/4 tsp cinamon\n1 1b apples, choped\n' +
  'Ya tsp cloves\nDirections\n1. Combine all ingredients in a large pot.\n2. Simmer for 45 minutes, stiring often.';

test('lost spaces and a misread lb are put right and said so', () => {
  const { fields, out } = run(PIE, ['11/2', '21/4', 'cinamon', 'choped', 'stiring'], ['1b']);
  assert.deepStrictEqual(fields.ingredients.map(i => i.amount), [1.5, 0.5, 2.25, 1, null]);
  assert.strictEqual(fields.ingredients[3].unit, 'lb');
  assert.ok(/11\/2.*1 1\/2/.test(out.lines[0].join()), out.lines[0].join());
  assert.deepStrictEqual(out.lines[1], []);
});

test('an amount that cannot be read is flagged, not guessed', () => {
  const { out } = run(PIE, [], []);
  assert.ok(/Ya.*misread amount/.test(out.lines[4].join()), out.lines[4].join());
});

test('misspellings get a suggestion', () => {
  const { out } = run(PIE, ['cinamon', 'choped', 'stiring'], []);
  const found = Object.fromEntries(out.words.map(w => [w.word, w.suggest]));
  assert.strictEqual(found.cinamon, 'cinnamon');
  assert.strictEqual(found.choped, 'chopped');
  assert.strictEqual(found.stiring, 'stirring');
  assert.strictEqual(Check.closest('vinager'), 'vinegar');
  assert.ok(!found.raisins && !found.Mincemeat && !found.Combine, JSON.stringify(found));
});

test('clean text is left alone', () => {
  const clean = 'Cocoa\nIngredients\n2 cups milk\nsalt to taste\nDirections\nWarm the milk in a pot.';
  const { out } = run(clean);
  assert.deepStrictEqual(out.lines, [[], []]);
  assert.deepStrictEqual(out.words, []);
  assert.deepStrictEqual(out.notes, []);
  assert.strictEqual(out.poor, false);
});

test('odd amounts, units and unsure numbers are flagged', () => {
  const { out } = run('X\nIngredients\n40 cups flour\n2 tbps oil\n3 eggs\n1/7 cup milk\nDirections\nBake at 350 for 1 hour.', [], ['3', '350']);
  assert.ok(/unusually large/.test(out.lines[0].join()));
  assert.ok(/tablespoon|tbsp/.test(out.lines[1].join()), out.lines[1].join());
  assert.ok(/hard to read/.test(out.lines[2].join()));
  assert.ok(/unusual fraction/.test(out.lines[3].join()));
  assert.ok(out.notes.some(n => /350/.test(n)), out.notes.join());
});

test('a picture that reads badly says so', () => {
  const fields = Text.parse('abc def');
  assert.strictEqual(Check.check(fields, [{ text: 'abc', confidence: 20, dictionary: false }]).poor, true);
});

const Layout = require('../../htdocs/Recipes/js/ocr-layout.js');
const line = (text, x, y, h = 20) => ({ text, box: { x0: x, y0: y, x1: x + text.length * 9, y1: y + h }, words: [{ text, confidence: 90 }] });

test('side by side columns are read one after the other', () => {
  const out = Layout.arrange([line('basics', 0, 300), line('Ingredients', 180, 200), line('2 cups', 180, 250), line('1 egg', 180, 280),
    line('flour', 270, 251), line('Christmas Cookies', 420, 40, 34), line('Dessert', 500, 100), line('Directions', 500, 202),
    line('Mix it all.', 500, 252), line('Notes', 180, 500), line('Keeps a week.', 180, 540),
    { text: '~~', box: { x0: 900, y0: 900, x1: 950, y1: 920 }, words: [{ text: '~~', confidence: 10 }] }]);
  assert.strictEqual(out, ['Christmas Cookies', 'Dessert', 'Ingredients', '2 cups flour', '1 egg', 'Directions', 'Mix it all.',
    'Notes', 'Keeps a week.'].join('\n'));
});

test('a row run across both columns is cut at the gap', () => {
  const word = (text, x) => ({ text, confidence: 90, box: { x0: x, y0: 250, x1: x + text.length * 9, y1: 270 } });
  const across = { text: '2 eggs Mix well.', box: { x0: 180, y0: 250, x1: 560, y1: 270 }, words: [word('2', 180), word('eggs', 195), word('Mix', 500), word('well.', 535)] };
  assert.strictEqual(Layout.arrange([line('Ingredients', 180, 200), line('Directions', 500, 202), across]),
    'Ingredients\n2 eggs\nDirections\nMix well.');
});

test('a single column keeps the order it was read in', () => {
  assert.strictEqual(Layout.arrange([line('Cocoa', 20, 10), line('Ingredients', 20, 40), line('milk', 20, 70), line('Directions', 20, 100)]),
    'Cocoa\nIngredients\nmilk\nDirections');
});

console.log(passed + ' passed');
