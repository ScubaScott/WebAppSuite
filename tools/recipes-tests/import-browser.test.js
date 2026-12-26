// Browser test of the three import routes in real Chrome (dev tool, never deployed). The page fetch is answered by the
// test; text recognition really runs, with the engine under htdocs/Bingo/scan/engine.
//   python -m http.server 8077 --directory htdocs
//   node tools/recipes-tests/import-browser.test.js [screenshot folder]      (needs puppeteer-core on NODE_PATH)
const fs = require('fs');
const os = require('os');
const path = require('path');
const puppeteer = require('puppeteer-core');

const URL_APP = 'http://127.0.0.1:8077/Recipes/';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const shots = process.argv[2];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (cond, msg) => { console.log((cond ? 'ok   - ' : 'FAIL - ') + msg); if (!cond) failed++; };

const PAGE = `<html><head><script type="application/ld+json">{"@type":"Recipe","name":"Gingerbread","recipeYield":"24 cookies",
"prepTime":"PT30M","image":"/pic.png","recipeIngredient":["3 cups flour","1-1/2 tsp ginger","about 2 eggs worth of yolk"],
"recipeInstructions":[{"text":"Mix."},{"text":"Bake."}],"keywords":"Dessert, Baking"}</script></head><body></body></html>`;

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => { errors.push('native dialog'); d.dismiss(); });
  await page.goto(URL_APP, { waitUntil: 'networkidle0' });
  const click = text => page.evaluate(t => {
    const hit = [...document.querySelectorAll('button, a')].find(b => b.textContent.trim() === t && b.offsetParent !== null);
    if (!hit) throw new Error('no button ' + t);
    hit.click();
  }, text).then(() => sleep(200));
  const title = () => page.$eval('input[maxlength="200"]', e => e.value);
  const names = () => page.$$eval('.ing-name', els => els.map(e => e.value).filter(Boolean));
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png'), fullPage: true }); };

  // Paste
  await click('Import');
  check((await overflow()) <= 0, 'import screen fits a phone');
  await shot('import');
  await click('Get recipe');
  check(/Sign in/.test(await page.$eval('.note', e => e.textContent)), 'a link needs sign in');
  await page.type('#importText', 'Cocoa\nServes 2\nIngredients\n2 cups milk\nflour about 2 spoons\nDirections\nWarm it.');
  await click('Use this text');
  check((await title()) === 'Cocoa', 'pasted text opens in the editor');
  check((await names()).join('|') === 'milk|flour about 2 spoons', 'ingredients read: ' + await names());
  check((await page.$$('.ing-row--unsure')).length === 1, 'the doubtful line is highlighted');
  check(!!(await page.$('.card--review details')), 'the original text is kept alongside');
  check(await page.evaluate(() => RecipeApp.data.recipes.length) === 0, 'nothing is saved before Save');
  await click('Save');
  check(await page.evaluate(() => RecipeApp.data.recipes.length) === 1, 'saved after review');

  // Web link: a stand-in signed-in profile, with the server's answers supplied here
  await page.setRequestInterception(true);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGO4IyIFRwzEcQCnMA7hVa4ydgAAAABJRU5ErkJggg==', 'base64');
  page.on('request', req => {
    const u = req.url();
    if (u.includes('recipes-import.php?action=page')) {
      req.respond({ contentType: 'application/json', body: JSON.stringify({ success: true, url: 'https://www.cookies.example/ginger?utm_source=x', html: PAGE }) });
    } else if (u.includes('recipes-import.php?action=image')) {
      req.respond({ contentType: 'image/png', body: png });
    } else if (u.includes('/api/')) {
      req.respond({ status: 503, contentType: 'application/json', body: '{"success":false}' });
    } else req.continue();
  });
  await page.evaluate(() => { SuiteProfile.getUser = () => ({ username: 'holly', token: 'x' }); location.hash = '#/import'; });
  await sleep(200);
  await page.type('#importLink', 'cookies.example/ginger');
  await click('Get recipe');
  await sleep(800);
  check((await title()) === 'Gingerbread', 'a link opens in the editor');
  check((await names()).join('|') === 'flour|ginger|about 2 eggs worth of yolk', 'page ingredients: ' + await names());
  check((await page.$$('.photo-grid__img')).length === 1, 'the page picture comes along');
  check((await page.$$eval('.chip[aria-pressed="true"]', els => els.map(e => e.textContent).join())) === 'Dessert,Baking', 'matching tags are chosen');
  check((await page.$eval('input[type="url"]', e => e.value)) === 'https://www.cookies.example/ginger', 'the source link loses its tracking');
  await shot('review');
  await click('Cancel');
  await click('Discard changes');

  // Photo: a picture of a printed recipe, read on the device
  await page.evaluate(() => { location.hash = '#/import'; });
  await sleep(200);
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1200; c.height = 900;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 1200, 900);
    g.fillStyle = '#000'; g.font = '42px Arial';
    ['Peppermint Bark', 'Ingredients', '2 cups chocolate chips', '1 tsp peppermint extract', '6 candy canes', 'Directions',
      'Melt the chocolate in a bowl.', 'Spread it on a sheet and cool.'].forEach((t, i) => g.fillText(t, 80, 100 + i * 90));
    return c.toDataURL().split(',')[1];
  });
  const file = path.join(os.tmpdir(), 'recipes-scan.png');
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  check(await page.$eval('#importCamera', e => e.getAttribute('capture') === 'environment'), 'the camera can be opened directly');
  await (await page.$('#importCamera')).uploadFile(file);
  await page.waitForSelector('.crop');
  await shot('photo');
  await click('Read the text');
  await page.waitForSelector('.card--review', { timeout: 90000 });
  check((await title()) === 'Peppermint Bark', 'the photo title is read: ' + await title());
  check((await names()).join('|') === 'chocolate chips|peppermint extract|candy canes', 'photo ingredients: ' + await names());
  check((await page.$$('textarea[aria-label^="Step"]')).length === 2, 'photo steps are read');
  check((await page.$$('.photo-grid__img')).length === 1, 'the photo is kept with the recipe');

  // A flawed page: problems are flagged, and a suggested spelling can be taken
  await click('Cancel');
  await click('Discard changes');
  await page.evaluate(() => { location.hash = '#/import'; });
  await sleep(200);
  const flawed = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1200; c.height = 900;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 1200, 900);
    g.fillStyle = '#000'; g.font = '40px Georgia';
    ['Mincemeat Pie', 'Ingredients', '1 1/2 cups raisins', '2 1/4 tsp cinamon', '1/2 cup brown sugar', 'Directions',
      'Combine all ingredients in a large pot.', 'Simmer for 45 minutes, stiring often.'].forEach((t, i) => g.fillText(t, 80, 100 + i * 90));
    return c.toDataURL().split(',')[1];
  });
  fs.writeFileSync(file, Buffer.from(flawed, 'base64'));
  await (await page.$('#importPhotos')).uploadFile(file);
  await page.waitForSelector('.crop');
  await click('Read the text');
  await page.waitForSelector('.card--review', { timeout: 90000 });
  const amounts = await page.$$eval('.ing-amount', e => e.map(i => i.value).filter(Boolean));
  check(amounts.join('|') === '1 1/2|2 1/4|1/2', 'fractions come through: ' + amounts.join('|'));
  const checks = await page.$eval('.checks', e => e.textContent);
  check(/cinamon/.test(checks) && /stiring/.test(checks), 'misspellings are listed: ' + checks);
  await shot('photo-checks');
  await click('Use “cinnamon”');
  await click('Use “stirring”');
  check((await names()).includes('cinnamon'), 'the ingredient is respelled');
  check(/stirring often/.test(await page.$$eval('textarea[aria-label^="Step"]', e => e.map(t => t.value).join(' '))), 'the step is respelled');
  check(!(await page.$('.checks li')), 'dealt-with problems leave the list');
  check((await page.$$('.photo-grid__img')).length === 1, 'the flawed photo is kept too');

  // Two columns side by side, a centred title and a label in the margin
  await click('Cancel');
  await click('Discard changes');
  await page.evaluate(() => { location.hash = '#/import'; });
  await sleep(200);
  const columned = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1200; c.height = 900;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 1200, 900);
    g.fillStyle = '#000';
    const write = (font, x, y, t) => { g.font = font; g.fillText(t, x, y); };
    write('bold 48px Arial', 420, 100, 'Holiday Cookies');
    write('28px Arial', 560, 160, 'Dessert');
    write('bold 34px Arial', 160, 250, 'Ingredients');
    write('bold 34px Arial', 560, 250, 'Directions');
    ['3/4 cup shortening', '2 cups brown sugar', '1 cup sour milk', '2 eggs', 'flour to roll'].forEach((t, i) => write('28px Arial', 160, 310 + i * 40, t));
    ['Put a spoon of vinegar in the milk and', 'let it stand for a while.', 'Add flour until it makes a soft dough.'].forEach((t, i) => write('28px Arial', 560, 310 + i * 40, t));
    write('22px Arial', 20, 450, 'basics');
    return c.toDataURL().split(',')[1];
  });
  fs.writeFileSync(file, Buffer.from(columned, 'base64'));
  await (await page.$('#importPhotos')).uploadFile(file);
  await page.waitForSelector('.crop');
  await click('Read the text');
  await page.waitForSelector('.card--review', { timeout: 90000 });
  check((await title()) === 'Holiday Cookies', 'columns: the title: ' + await title());
  check((await names()).join('|') === 'shortening|brown sugar|sour milk|eggs|flour to roll', 'columns: only ingredients on the left: ' + await names());
  const made = await page.$$eval('textarea[aria-label^="Step"]', e => e.map(t => t.value));
  check(made.length === 2 && /milk and let it stand/.test(made[0]) && /soft dough/.test(made[1]), 'columns: the directions: ' + made.join(' / '));
  check(await page.$$eval('.chip[aria-pressed="true"]', e => e.some(b => b.textContent === 'Dessert')), 'columns: the Dessert tag is picked');

  // Shared from another app
  await click('Cancel');
  await click('Discard changes');
  await page.goto(URL_APP + '?title=Tea&text=' + encodeURIComponent('1 cup water\n1 bag tea'), { waitUntil: 'networkidle0' });
  await sleep(300);
  check(/1 cup water/.test(await page.$eval('#importText', e => e.value)) && !page.url().includes('?'), 'shared text lands on the import screen');

  check(!errors.length, 'no page errors ' + errors.join(' | '));
  await browser.close();
  console.log(failed ? failed + ' FAILED' : 'all passed');
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.log(e); process.exit(1); });
