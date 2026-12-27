// Node tests for the pure Recipes modules (dev tool, never deployed): node tools/recipes-tests/core.test.js
const assert = require('assert');
const dir = '../../htdocs/Recipes/js/';
const U = require(dir + 'units.js');
const P = require(dir + 'ingredient-parser.js');
const S = require(dir + 'scaler.js');
const C = require(dir + 'recipe-core.js');

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; } catch (e) { console.log('FAIL - ' + name + '\n  ' + e.message); process.exitCode = 1; } };
const parts = line => { const p = P.parseLine(line); return [p.amount, p.amount_max, p.unit, p.item, p.note]; };

test('units', () => {
  assert.strictEqual(U.normalize('Tablespoons'), 'tbsp');
  assert.strictEqual(U.normalize('T'), 'tbsp');
  assert.strictEqual(U.normalize('t'), 'tsp');
  assert.strictEqual(U.normalize('constructor'), null);
  assert.strictEqual(U.label('cup', 2), 'cups');
});

test('amounts', () => {
  assert.deepStrictEqual(P.amount('1 1/2'), { amount: 1.5, max: null });
  assert.deepStrictEqual(P.amount('1½'), { amount: 1.5, max: null });
  assert.deepStrictEqual(P.amount('2-3'), { amount: 2, max: 3 });
  assert.deepStrictEqual(P.amount(''), { amount: null, max: null });
  assert.strictEqual(P.amount('some'), null);
  assert.strictEqual(P.amount('1/0'), null);
});

test('ingredient lines', () => {
  assert.deepStrictEqual(parts('1 1/2 cups flour, sifted'), [1.5, null, 'cup', 'flour', 'sifted']);
  assert.deepStrictEqual(parts('• 2-3 cloves garlic (minced)'), [2, 3, 'clove', 'garlic', 'minced']);
  assert.deepStrictEqual(parts('1 (14 oz) can diced tomatoes'), [1, null, 'can', 'diced tomatoes', '14 oz']);
  assert.deepStrictEqual(parts('1 14-oz can coconut milk'), [1, null, 'can', 'coconut milk', '14-oz']);
  assert.deepStrictEqual(parts('salt to taste'), [null, null, '', 'salt', 'to taste']);
  assert.deepStrictEqual(parts('2 large eggs'), [2, null, '', 'large eggs', '']);
  assert.deepStrictEqual(parts('4 fl oz heavy cream'), [4, null, 'floz', 'heavy cream', '']);
  assert.deepStrictEqual(parts('½ tsp. vanilla'), [0.5, null, 'tsp', 'vanilla', '']);
  assert.deepStrictEqual(parts('1 cup of milk'), [1, null, 'cup', 'milk', '']);
  assert.deepStrictEqual(parts('200g sugar'), [200, null, 'g', 'sugar', '']);
  assert.strictEqual(P.parseLine('For the sauce:').type, 'heading');
  assert.strictEqual(P.parseLine('   '), null);
  assert.deepStrictEqual(P.parseSteps('1. Mix.\n\nStep 2: Bake at 350.\n- Cool'), ['Mix.', 'Bake at 350.', 'Cool']);
});

const at = (line, factor) => { const s = S.scale(P.parseLine(line), factor); return (s.quantity + ' ' + s.unit).trim(); };

test('name and note', () => {
  assert.deepStrictEqual(P.splitName('flour, sifted'), { item: 'flour', note: 'sifted' });
  assert.deepStrictEqual(P.splitName('beans (black, rinsed)'), { item: 'beans (black, rinsed)', note: '' });
});

test('scaling', () => {
  assert.strictEqual(at('1 cup flour', 1), '1 cup');
  assert.strictEqual(at('1 cup flour', 2), '2 cups');
  assert.strictEqual(at('4 tbsp butter', 1), '4 tbsp');
  assert.strictEqual(at('2 tbsp butter', 2), '¼ cup');
  assert.strictEqual(at('1/4 cup oil', 0.5), '2 tbsp');
  assert.strictEqual(at('1 tbsp sugar', 0.5), '1 ½ tsp');
  assert.strictEqual(at('3 tsp soda', 2), '2 tbsp');
  assert.strictEqual(at('6 tbsp milk', 1), '6 tbsp');
  assert.strictEqual(at('1/3 cup water', 2), '⅔ cup');
  assert.strictEqual(at('8 oz cheese', 2), '1 lb');
  assert.strictEqual(at('600 g beef', 2), '1.2 kg');
  assert.strictEqual(at('1 qt stock', 0.5), '2 cups');
  assert.strictEqual(at('3 cups stock', 2), '6 cups');
  assert.strictEqual(at('2-3 cloves garlic', 2), '4–6 cloves');
  assert.strictEqual(at('3 eggs', 0.5), '1 ½');
  assert.strictEqual(at('salt to taste', 3), '');
  assert.strictEqual(S.scale({ amount: 1, unit: 'tsp', scalable: false }, 3).quantity, '1');
  assert.strictEqual(S.editText(1.5, 2), '1 1/2-2');
});

test('recipes', () => {
  const built = C.buildRecipe({ title: ' Chili ', servings: { amount: '4' }, ingredients: [P.parseLine('1 lb beef'), { item: '' }],
    steps: ['Cook.', ' '], source: { url: 'example.com/chili' } }, { id: 'a', now: '2026-01-01T00:00:00.000Z' });
  assert.ok(built.ok);
  assert.strictEqual(built.record.title, 'Chili');
  assert.strictEqual(built.record.ingredients.length, 1);
  assert.strictEqual(built.record.steps.length, 1);
  assert.strictEqual(built.record.source.url, 'https://example.com/chili');
  assert.strictEqual(C.safeUrl('javascript:alert(1)'), '');
  assert.ok(!C.buildRecipe({ title: '' }, { id: 'b', now: 'x' }).ok);
  assert.ok(!C.buildRecipe({ title: 'T', source: { url: 'data:text/html,x' } }, { id: 'b', now: 'x' }).ok);
  assert.strictEqual(C.minutesText(80), '1 hr 20 min');
  assert.ok(C.mentionsAmount('Stir in 2 cups broth'));
  assert.ok(!C.mentionsAmount('Bake at 350 for 20 minutes'));
});

test('search, tags and sort', () => {
  const tags = C.starterTags().tags;
  const make = (title, ids, rating) => C.buildRecipe({ title, tag_ids: ids, rating, ingredients: [P.parseLine('1 cup rice')] }, { id: title, now: '2026-01-01T00:00:00.000Z' }).record;
  const list = [make('Beta', ['tag-meal-dinner', 'tag-diet-vegan'], 5), make('Alpha', ['tag-meal-lunch'], 2)];
  const names = q => C.find(list, tags, q).map(r => r.title).join();
  assert.strictEqual(names({}), 'Alpha,Beta');
  assert.strictEqual(names({ sort: 'rating' }), 'Beta,Alpha');
  assert.strictEqual(names({ search: 'rice vegan' }), 'Beta');
  assert.strictEqual(names({ tagIds: ['tag-meal-dinner', 'tag-meal-lunch'] }), 'Alpha,Beta');
  assert.strictEqual(names({ tagIds: ['tag-meal-lunch', 'tag-diet-vegan'] }), '');
});

test('restore plan', () => {
  const now = '2026-02-01T00:00:00.000Z', old = '2026-01-01T00:00:00.000Z', mid = '2026-01-15T00:00:00.000Z';
  const id = n => '00000000-0000-4000-8000-00000000000' + n;
  const rec = (n, at, extra) => Object.assign({ id: id(n), created_at: old, updated_at: at, deleted: false, title: 'R' + n, ingredients: [], steps: [], tag_ids: [], photo_ids: [] }, extra);
  const plan = C.restorePlan('recipes', [rec(1, mid), rec(2, old), rec(3, mid, { deleted: true })],
    [rec(1, old), rec(2, mid), rec(3, old), rec(4, old, { source: { url: 'javascript:alert(1)' } }), rec(5, old, { id: '<bad>' }), null], now);
  assert.deepStrictEqual(plan.map(r => r.title), ['R2', 'R3']);
  assert.strictEqual(plan[1].updated_at, now);
  assert.strictEqual(C.restorePlan('recipes', [], [rec(4, old)], now).length, 1);
  assert.strictEqual(C.restorePlan('tags', [], [{ id: 'tag-meal-x', updated_at: old, name: 'X', group_id: 'group-meal' }], now).length, 1);
});

test('as text, and cookbook restore', () => {
  const r = C.buildRecipe({ title: 'Cocoa', servings: { amount: 2 }, ingredients: [P.parseLine('1 cup milk, warm')], steps: ['Stir.'] },
    { id: 'x', now: '2026-01-01T00:00:00.000Z' }).record;
  assert.strictEqual(C.asText(r, 2, S), 'Cocoa\nMakes 4 servings\n\nIngredients\n- 2 cups milk, warm\n\nDirections\n1. Stir.');
  const id = '00000000-0000-4000-8000-000000000001';
  const plan = C.restorePlan('cookbooks', [], [{ id, updated_at: '2026-01-01T00:00:00.000Z', name: 'Holiday', recipe_ids: [id, '<bad>'] }], 'now');
  assert.deepStrictEqual(plan[0].recipe_ids, [id]);
});

test('US and metric display', () => {
  const show = (line, system, factor) => { const s = S.scale(P.parseLine(line), factor || 1, system); return (s.quantity + ' ' + s.unit).trim(); };
  assert.strictEqual(show('1 cup milk', 'metric'), '235 ml');
  assert.strictEqual(show('5 cups stock', 'metric'), '1.18 L');
  assert.strictEqual(show('1 lb beef', 'metric'), '455 g');
  assert.strictEqual(show('2 tbsp oil', 'metric'), '2 tbsp');
  assert.strictEqual(show('2 cloves garlic', 'metric'), '2 cloves');
  assert.strictEqual(show('250 ml cream', 'us'), '1 cup');
  assert.strictEqual(show('15 ml oil', 'us'), '1 tbsp');
  assert.strictEqual(show('500 g flour', 'us'), '1 ⅛ lb');
  assert.strictEqual(show('100 g butter', 'us', 2), '7 oz');
  assert.strictEqual(show('1 cup milk', 'us'), '1 cup');
  assert.strictEqual(show('200 g sugar', ''), '200 g');
});

test('times in directions, and the made-it history', () => {
  const d = t => C.durations(t).map(x => x.seconds);
  assert.deepStrictEqual(d('Bake 20-25 minutes, then rest 5 mins.'), [1200, 300]);
  assert.deepStrictEqual(d('Simmer 1 1/2 hours.'), [5400]);
  assert.deepStrictEqual(d('Roast for 1 hour and 15 minutes'), [4500]);
  assert.deepStrictEqual(d('Chill ½ hour; whisk 30 seconds'), [1800, 30]);
  assert.deepStrictEqual(d('Add 2 cups flour at 350 degrees.'), []);
  assert.deepStrictEqual(C.cleanMade([{ date: '2026-01-02' }, { date: 'x' }, { date: '2026-12-25', note: ' good ' }]),
    [{ date: '2026-12-25', note: 'good' }, { date: '2026-01-02', note: '' }]);
});

test('cookbook sections', () => {
  const tags = C.starterTags().tags;
  assert.strictEqual(C.mealOf({ tag_ids: ['tag-course-dessert'] }, tags), 'Dessert');
  assert.strictEqual(C.mealOf({ tag_ids: ['tag-course-main', 'tag-meal-dinner'] }, tags), 'Dinner');
  const items = [{ id: 'a', title: 'Zed', meal: 'Dessert' }, { id: 'b', title: 'Eggs', meal: 'Breakfast' }, { id: 'c', title: 'Ale', meal: '' }, { id: 'd', title: 'Ambrosia', meal: 'Dessert' }];
  const read = sections => C.sectionsFor(sections, items).map(s => s.title + ':' + s.items.map(i => i.id).join(''));
  assert.deepStrictEqual(read(null), ['Breakfast:b', 'Dessert:da', 'Other:c']);
  assert.deepStrictEqual(read([{ id: 's', title: 'Mine', text: '', photo_id: '', recipe_ids: ['c', 'gone', 'a'] }]), ['Mine:ca', 'More recipes:db']);
  assert.strictEqual(C.cleanSections([]), null);
});

test('cookbook cover', () => {
  assert.strictEqual(C.cleanCover(null), null);
  const c = C.cleanCover({ text: ' hi ', color: 'plaid', at: { title: { x: 200, y: 10 } } });
  assert.deepStrictEqual([c.text, c.color, c.at.title.x, c.at.title.y, c.at.title.size], ['hi', 'white', 100, 10, 10]);
  const wide = C.coverLayout(0.66), tall = C.coverLayout(1.5);
  assert.ok(wide.title.y > 25 && wide.title.y < 45 && tall.title.y < 20 && tall.photo.w < 75, 'the title starts over the picture');
});

test('nutrition', () => {
  const N = require(dir + 'nutrition-core.js');
  const sugar = { for: 'sugar', name: 'Sugars, granulated', source: 'usda', basis: { amount: 100, unit: 'g' }, values: { calories: 387, sugars: 99.8 },
    portions: [N.portion('cup', 200), N.portion('tsp', 4.2), N.portion('serving 1 cube', 2.3)] };
  const egg = { for: 'eggs', name: 'Egg', source: 'usda', basis: { amount: 100, unit: 'g' }, values: { calories: 143, protein: 12.56 },
    portions: [N.portion('large', 50), N.portion('medium', 44)] };
  const line = (amount, unit, item, food, extra) => Object.assign({ id: 'x', type: 'item', amount, unit, item, food }, extra);
  const m = (l, f) => N.measure(l, f);
  assert.strictEqual(m(line(1, 'cup', 'sugar'), sugar).mult, 2);
  assert.ok(Math.abs(m(line(2, 'tbsp', 'sugar'), sugar).mult - 0.25) < 0.001, 'a spoon follows the cup weight');
  assert.ok(Math.abs(m(line(1, 'lb', 'sugar'), sugar).mult - 4.5359) < 0.001);
  assert.strictEqual(m(line(1, 'cup', 'sugar', null, { amount_max: 2 }), sugar).mult, 3);
  assert.strictEqual(m(line(null, '', 'sugar'), sugar).status, 'noamount');
  assert.strictEqual(m(line(2, '', 'eggs'), egg).status, 'weight', 'the size of an egg is asked');
  assert.strictEqual(m(line(2, '', 'eggs'), Object.assign({ weigh: { unit: '', grams: 50 } }, egg)).mult, 1);
  const label = { for: 'broth', basis: { amount: 1, unit: 'cup' }, values: { sodium: 800 }, portions: [] };
  assert.strictEqual(m(line(2, 'cup', 'broth'), label).mult, 2);
  assert.strictEqual(m(line(1, 'can', 'broth'), label).status, 'weight');

  const recipe = { updated_at: '2026-01-02', ingredients: [line(1, 'cup', 'Sugar', sugar), line(2, '', 'eggs', Object.assign({ weigh: { unit: '', grams: 50 } }, egg)),
    line(1, 'tsp', 'salt', { for: 'salt', skip: true }), line(1, 'cup', 'milk')] };
  const t = N.totals(recipe, {});
  assert.deepStrictEqual([t.counted, t.of, Math.round(t.total.calories), t.partial.protein, t.partial.calories], [2, 3, 917, true, undefined]);

  // Remembered by name on another recipe, and dropped when the line's name changes
  const known = N.memory([recipe]);
  assert.strictEqual(N.totals({ ingredients: [line(2, 'cup', 'sugar')] }, known).total.calories, 1548);
  assert.strictEqual(N.cleanFood(sugar, 'brown sugar'), null);
  const saved = C.buildRecipe({ title: 'x', ingredients: [line(1, 'cup', 'sugar', sugar), line(1, 'cup', 'oats', sugar)] },
    { id: 'i', now: '2026-01-01T00:00:00.000Z' }).record;
  assert.deepStrictEqual(saved.ingredients.map(i => !!i.food), [true, false]);
});

test('grouping by a tag group repeats a recipe under each of its tags', () => {
  const tags = [{ id: 't2', group_id: 'g', name: 'Lunch' }, { id: 't1', group_id: 'g', name: 'Dinner' }, { id: 't3', group_id: 'other', name: 'X' }];
  const list = [{ id: 'a', tag_ids: ['t1', 't2'] }, { id: 'b', tag_ids: ['t3'] }, { id: 'c', tag_ids: ['t2'] }];
  assert.deepStrictEqual(C.groupByTag(list, tags, 'g').map(s => [s.title, s.items.map(r => r.id).join()]),
    [['Dinner', 'a'], ['Lunch', 'a,c'], ['', 'b']]);
});

console.log(passed + ' tests passed' + (process.exitCode ? ', some FAILED' : ''));
