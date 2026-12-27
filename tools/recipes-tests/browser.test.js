// Browser test for Recipes in real Chrome at phone width (dev tool, never deployed).
//   python -m http.server 8077 --directory htdocs
//   node tools/recipes-tests/browser.test.js [screenshot folder]      (needs puppeteer-core on NODE_PATH)
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const URL = 'http://127.0.0.1:8077/Recipes/';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const shots = process.argv[2];
let failed = 0;
const check = (cond, msg) => { console.log((cond ? 'ok   - ' : 'FAIL - ') + msg); if (!cond) failed++; };

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', d => { errors.push('native dialog: ' + d.message()); d.dismiss(); });
  await page.goto(URL, { waitUntil: 'networkidle0' });

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const click = text => page.evaluate(t => {
    const hit = [...document.querySelectorAll('button, a')].find(b => b.textContent.trim() === t && b.offsetParent !== null);
    if (!hit) throw new Error('no button ' + t);
    hit.click();
  }, text).then(() => sleep(150));
  const text = sel => page.$eval(sel, e => e.textContent);
  const type = async (sel, value) => { await page.click(sel); await page.type(sel, value); };
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png'), fullPage: true }); };
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

  check((await text('#version')) === 'v2.9', 'footer shows the version');
  check(await page.$eval('#appsLink', e => !e.hidden), 'list has Back to Apps');

  await click('+ New recipe');
  check(await page.$eval('#appsLink', e => e.hidden), 'editor hides Back to Apps');
  await click('Save');
  check(/title/i.test(await text('.sd-message')), 'saving without a title is refused');
  await click('OK');
  await type('input[maxlength="200"]', 'Holiday Cocoa');
  await type('input[type="number"]', '4');
  // Typing in the blank line brings up the next one; each entry is one line
  const rows = () => page.$$eval('.ing-row', els => els.length);
  check((await rows()) === 1, 'starts with one blank ingredient line');
  await type('.ing-row .ing-amount', '2');
  await page.select('.ing-row .ing-unit', 'cup');
  await page.type('.ing-row .ing-name', 'water, warm');
  check((await rows()) === 2, 'a new blank line appears');
  check(await page.$$eval('.ing-row:first-child > *', els => new Set(els.map(e => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2))).size === 1), 'the entry is on one line');
  await page.click('.ing-row:first-child .ing-btn');
  check((await rows()) === 1, 'a line can be removed');
  await click('Paste a list');
  await type('.paste textarea', 'For the cocoa:\n4 cups milk\n2 tbsp sugar\n1/4 cup cocoa powder\nsalt to taste');
  await click('Add these lines');
  await click('Paste steps');
  await page.evaluate(() => { const a = [...document.querySelectorAll('.paste textarea')][1]; a.value = '1. Warm 4 cups milk.\n2. Whisk in the rest.'; });
  await page.evaluate(() => [...document.querySelectorAll('.paste button')][1].click());
  await click('Dinner');

  // A picture made in the page, given to the file input
  const png = path.join(require('os').tmpdir(), 'recipes-test.png');
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 2000; c.height = 1500;
    const g = c.getContext('2d');
    g.fillStyle = '#b3122f'; g.fillRect(0, 0, 2000, 1500);
    g.fillStyle = '#1e6b45'; g.fillRect(300, 300, 1400, 900);
    return c.toDataURL().split(',')[1];
  });
  fs.writeFileSync(png, Buffer.from(data, 'base64'));
  await (await page.$('input[type="file"]')).uploadFile(png);
  await page.waitForSelector('.photo-grid__img[src]');
  check((await overflow()) <= 0, 'editor fits a phone screen');
  await shot('editor');

  // The draft survives a reload
  await page.reload({ waitUntil: 'networkidle0' });
  check((await page.$eval('input[maxlength="200"]', e => e.value)) === 'Holiday Cocoa', 'draft restored after reload');
  await click('Save');
  await page.waitForSelector('.cover[src]');
  const lines = () => page.$$eval('.ingredients li', els => els.map(e => e.textContent));
  check((await lines()).join('|') === 'For the cocoa|4 cups milk|2 tbsp sugar|¼ cup cocoa powder|salt, to taste', 'ingredients shown: ' + (await lines()).join('|'));
  const scaleTo = async v => { await page.click('.scale-input'); await page.$eval('.scale-input', e => e.select()); await page.type('.scale-input', v); await sleep(50); };
  await scaleTo('1.25');
  check((await lines()).join('|') === 'For the cocoa|5 cups milk|2 ½ tbsp sugar|5 tbsp cocoa powder|salt, to taste', 'scaled 1.25x: ' + (await lines()).join('|'));
  check((await page.$eval('.scale-input', e => e.value)) === '1.25', 'the typed scale stays');
  await scaleTo('2');
  check((await lines()).join('|') === 'For the cocoa|8 cups milk|¼ cup sugar|½ cup cocoa powder|salt, to taste', 'scaled 2x: ' + (await lines()).join('|'));
  check(/8 servings/.test(await text('.stepper')), 'servings follow the multiplier');
  check((await page.$$('.steps .warn')).length === 1, 'the step naming an amount is flagged');
  check((await overflow()) <= 0, 'recipe fits a phone screen');
  await shot('view');
  await page.click('.heart');
  await sleep(200);
  await page.click('.star:nth-child(4)');
  await sleep(200);

  // Leaving an edit with changes asks first
  await click('Edit');
  await type('input[maxlength="200"]', '!');
  await click('Back');
  check(/not saved/.test(await text('.sd-message')), 'unsaved changes are confirmed');
  await click('Keep editing');
  check(/#\/edit\//.test(page.url()), 'keep editing stays in the editor');
  await click('Cancel');
  await click('Discard changes');
  check(/#\/recipe\//.test(page.url()), 'discard returns to the recipe');

  await click('Back');
  check((await page.$$('.recipe-card')).length === 1, 'recipe listed');
  await type('.search', 'cocoa powder');
  check((await page.$$('.recipe-card')).length === 1, 'found by ingredient');
  await type('.search', 'zzz');
  check((await page.$$('.recipe-card')).length === 0, 'search filters');
  await page.$eval('.search', e => { e.value = ''; e.dispatchEvent(new Event('input')); });
  await click('Tags');
  await click('♥ Favorites');
  check((await page.$$('.recipe-card')).length === 1 && /Tags \(1\)/.test(await text('#view .toolbar')), 'favorites is a filter under Tags');
  await click('Clear filters');
  const groupId = await page.$$eval('select[aria-label="Group by"] option', o => o.find(x => x.textContent === 'By meal').value);
  await page.select('select[aria-label="Group by"]', groupId);
  await sleep(200);
  check((await page.$$eval('#view .book-section h3, main .book-section h3', h => h.map(x => x.textContent).join('|'))) === 'Dinner', 'grouped under the meal tag');
  check((await page.$$('.recipe-card')).length === 1, 'the grouped list holds the recipe');
  await shot('list');
  await page.select('select[aria-label="Group by"]', '');

  await page.click('#gearBtn');
  await sleep(150);
  await shot('settings');
  await click('Tag groups and tags');
  check((await page.$$('#view section')).length === 6, 'six starter tag groups');
  check((await overflow()) <= 0, 'tag screen fits a phone screen');

  await page.goto(URL, { waitUntil: 'networkidle0' });
  await page.click('.recipe-card');
  await sleep(150);
  await click('Delete');
  await click('Delete recipe');
  check((await page.$$('.recipe-card')).length === 0, 'deleted recipe leaves the list');
  await page.goto(URL + '#/deleted', { waitUntil: 'networkidle0' });
  await click('Restore');
  check((await text('#view h2')) === 'Holiday Cocoa', 'restored from Recently deleted');

  // Cook mode, timers, units and the made-it history
  await page.evaluate(async () => {
    const now = RecipeStore.now();
    const built = RecipeCore.buildRecipe({ title: 'Timed Loaf', ingredients: [RecipeParser.parseLine('1 cup milk')], steps: ['Mix.', 'Bake 20-25 minutes.'] },
      { id: RecipeStore.uuid(), now });
    await RecipeApp.save('recipes', built.record);
    location.hash = '#/recipe/' + built.record.id;
  });
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const tap = label => page.evaluate(l => [...document.querySelectorAll('button')].find(b => b.textContent === l).click(), label);
  const viewText = () => page.evaluate(() => document.getElementById('view').textContent);
  await pause(300);
  await tap('Metric');
  check(/235 ml milk/.test(await viewText()), 'metric shows millilitres');
  await tap('Start cooking');
  await pause(300);
  check(/235 ml/.test(await viewText()), 'cook mode keeps the chosen units');
  await page.click('.cook-step');
  check(await page.evaluate(() => document.querySelectorAll('.cook-steps .is-done').length === 1), 'a step is checked off');
  await tap('⏱ 20 min');
  check(await page.waitForFunction(() => !document.getElementById('timers').hidden && /19:5\d/.test(document.getElementById('timers').textContent),
    { timeout: 6000, polling: 200 }).then(() => true, () => false), 'the timer counts down');
  await page.reload({ waitUntil: 'networkidle0' });
  await pause(800);
  check(await page.evaluate(() => document.querySelectorAll('.cook-steps .is-done').length === 1 && /Timed Loaf/.test(document.getElementById('timers').textContent)),
    'checks and timer survive a reload');
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'cook mode fits a phone screen');
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] + '/cook.png', fullPage: true });
  await page.evaluate(() => { localStorage.setItem('recipesTimers', JSON.stringify([{ id: '1', label: 'Egg', end: Date.now() + 700 }])); });
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector('dialog.suite-dialog[open]');
  check(/Egg/.test(await page.$eval('dialog.suite-dialog', e => e.textContent)), 'a finished timer rings');
  await page.click('.sd-confirm');
  await pause(300);
  check(await page.evaluate(() => document.getElementById('timers').hidden), 'and stops');
  await tap('I made this');
  await page.waitForSelector('dialog.suite-dialog[open]');
  await page.type('dialog.suite-dialog input', 'Great');
  await page.click('.sd-confirm');
  await pause(400);
  check(/Made once/.test(await viewText()) && /Great/.test(await viewText()), 'made it is recorded');

  check(!errors.length, 'no page errors ' + errors.join(' | '));
  await browser.close();
  console.log(failed ? failed + ' FAILED' : 'all passed');
  process.exitCode = failed ? 1 : 0;
})();
