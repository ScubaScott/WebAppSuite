// Node tests for the text and web page importers (dev tool, never deployed): node tools/recipes-tests/import.test.js
const assert = require('assert');
const dir = '../../htdocs/Recipes/js/';
const T = require(dir + 'import-text.js');
const S = require(dir + 'import-schema.js');

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; } catch (e) { console.log('FAIL - ' + name + '\n  ' + e.message); process.exitCode = 1; } };
const items = r => r.ingredients.map(i => i.item);

test('text with headings', () => {
  const r = T.parse(`Grandma's Sugar Cookies
A family favorite.
Makes 24 cookies
Prep time: 15 min | Cook time: 1 hr 5 min

Ingredients
2 cups flour
For the icing:
1 cup powdered sugar

Directions
1. Preheat the oven to 350.
2. Mix the flour and butter until the dough
comes together.

Notes
Keeps a week.`);
  assert.strictEqual(r.title, "Grandma's Sugar Cookies");
  assert.strictEqual(r.description, 'A family favorite.');
  assert.deepStrictEqual(r.servings, { amount: 24, label: 'cookies' });
  assert.strictEqual(r.prep_min, 15);
  assert.strictEqual(r.cook_min, 65);
  assert.deepStrictEqual(items(r), ['flour', 'For the icing', 'powdered sugar']);
  assert.deepStrictEqual(r.steps, ['Preheat the oven to 350.', 'Mix the flour and butter until the dough comes together.']);
  assert.strictEqual(r.notes, 'Keeps a week.');
});

test('text without headings', () => {
  const r = T.parse('Cocoa\nServes 2\n2 cups milk\n2 tbsp cocoa\nsalt\nWarm the milk in a small pan.\nWhisk in the rest.');
  assert.strictEqual(r.title, 'Cocoa');
  assert.strictEqual(r.servings.amount, 2);
  assert.deepStrictEqual(items(r), ['milk', 'cocoa', 'salt']);
  assert.deepStrictEqual(r.steps, ['Warm the milk in a small pan.', 'Whisk in the rest.']);
});

test('lines as recipe sites write them', () => {
  const P = require(dir + 'ingredient-parser.js');
  const parts = line => { const p = P.parseLine(line); return [p.amount, p.amount_max, p.unit, p.item, p.note]; };
  assert.deepStrictEqual(parts('1-3/4 cups sliced carrots'), [1.75, null, 'cup', 'sliced carrots', '']);
  assert.deepStrictEqual(parts('2 and 1/4 cups (281g) flour'), [2.25, null, 'cup', 'flour', '281g']);
  assert.deepStrictEqual(parts('15.5 oz. can kidney beans'), [1, null, 'can', 'kidney beans', '15.5 oz']);
  assert.deepStrictEqual(parts('2 Tbsp olive oil ($0.35)'), [2, null, 'tbsp', 'olive oil', '']);
  assert.deepStrictEqual(parts('180g (6oz ) chicken breast (, thinly sliced)'), [180, null, 'g', 'chicken breast', '6oz, thinly sliced']);
  assert.deepStrictEqual(parts('1 tbsp Oyster Sauce ((Note 4))'), [1, null, 'tbsp', 'Oyster Sauce', 'Note 4']);
  assert.strictEqual(P.parseLine('15 oz. can beans (one can, (rinsed) $0.86)').item, 'beans (one can, (rinsed))');
});

test('unsure lines', () => {
  assert.ok(!T.unsure({ type: 'item', item: 'salt', amount: null, original: 'salt' }));
  assert.ok(T.unsure({ type: 'item', item: 'flour about 2 cups', amount: null, original: 'flour about 2 cups' }));
});

test('structured data', () => {
  const block = JSON.stringify({ '@graph': [{ '@type': 'WebPage' }, { '@type': ['Recipe'], name: 'Mac &amp; Cheese',
    recipeYield: ['6', '6 servings'], prepTime: 'PT20M', totalTime: 'PT1H30M', image: [{ url: 'https://x.example/a.jpg' }],
    recipeIngredient: ['1 lb elbows', '2 cups cheddar, shredded'],
    recipeInstructions: [{ '@type': 'HowToSection', name: 'Sauce', itemListElement: [{ text: 'Melt.' }, { text: 'Stir.' }] }, { text: '<p>Bake.</p>' }],
    recipeCuisine: 'American', keywords: 'dinner, comfort' }] });
  const r = S.fromJsonBlocks(['not json', block]);
  assert.strictEqual(r.title, 'Mac & Cheese');
  assert.deepStrictEqual(r.servings, { amount: 6, label: 'servings' });
  assert.strictEqual(r.total_min, 90);
  assert.strictEqual(r.ingredients[1].note, 'shredded');
  assert.deepStrictEqual(r.steps, ['Sauce: Melt.', 'Stir.', 'Bake.']);
  assert.strictEqual(r.image, 'https://x.example/a.jpg');
  assert.deepStrictEqual(r.keywords, ['American', 'dinner', 'comfort']);
  assert.strictEqual(S.fromJsonBlocks(['{"@type":"Article"}']), null);
});

test('tracking is removed from links', () => {
  assert.strictEqual(S.cleanUrl('https://a.example/r?id=4&utm_source=x&gclid=y&gad_source=1#top'), 'https://a.example/r?id=4');
});

console.log(passed + ' tests passed' + (process.exitCode ? ', some FAILED' : ''));
