// End-to-end sync and backup test (dev tool, never deployed): the real api PHP on a SQLite stand-in, with separate
// Chrome sessions playing separate devices.
//   node tools/recipes-tests/sync.test.js      (needs puppeteer-core on NODE_PATH and PHP with pdo_sqlite)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 8078;
const URL_APP = `http://127.0.0.1:${PORT}/Recipes/`;
const repo = path.join(__dirname, '..', '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (cond, msg) => { console.log((cond ? 'ok   - ' : 'FAIL - ') + msg); if (!cond) failed++; };

(async () => {
  // A throwaway copy of the site, with the database config replaced
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'recipes-sync-'));
  for (const dir of ['Recipes', 'media', 'api']) fs.cpSync(path.join(repo, 'htdocs', dir), path.join(site, dir), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'sqlite-config.php'), path.join(site, 'api', 'config.php'));
  const phpExe = execSync(process.platform === 'win32' ? 'where php' : 'which php').toString().split(/\r?\n/)[0].trim();
  const php = spawn(phpExe, ['-d', 'extension_dir=' + path.join(path.dirname(phpExe), 'ext'), '-d', 'extension=pdo_sqlite', '-d', 'extension=curl',
    '-S', '127.0.0.1:' + PORT, '-t', site], { stdio: ['ignore', 'ignore', 'ignore'] });
  await sleep(800);
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  const errors = [];

  async function device() {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 390, height: 844 });
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => { errors.push('native dialog'); d.dismiss(); });
    await page.goto(URL_APP, { waitUntil: 'networkidle0' });
    return page;
  }
  const idle = async page => {
    await sleep(100);
    await page.evaluate(async () => { await RecipeSync.syncNow(); });
    await sleep(100);
    const s = await page.evaluate(() => RecipeSync.state());
    if (s.status !== 'idle') errors.push('sync ' + s.status + ' ' + s.message);
    return s;
  };
  const signIn = async (page, name) => {
    await page.goto(URL_APP + '#/settings', { waitUntil: 'networkidle0' });
    await page.type('.signin input', name);
    await page.click('.signin button');
    await sleep(700);
  };
  const titles = page => page.evaluate(() => RecipeApp.data.recipes.filter(r => !r.deleted).map(r => r.title).sort().join());
  const addRecipe = (page, title, withPhoto) => page.evaluate(async (t, p) => {
    const photo_ids = [];
    if (p) {
      const c = document.createElement('canvas'); c.width = 1600; c.height = 1200;
      c.getContext('2d').fillStyle = '#b3122f'; c.getContext('2d').fillRect(0, 0, 1600, 1200);
      photo_ids.push((await RecipePhotos.add(await new Promise(r => c.toBlob(r, 'image/png')))).id);
    }
    const built = RecipeCore.buildRecipe({ title: t, photo_ids, ingredients: [RecipeParser.parseLine('1 cup milk')], tag_ids: ['tag-meal-dinner'] },
      { id: RecipeStore.uuid(), now: RecipeStore.now() });
    await RecipeApp.save('recipes', built.record);
    return built.record.id;
  }, title, withPhoto);
  const photoState = page => page.evaluate(async () => (await RecipeStore.getAll('photos')).map(p => (p.full ? 'full' : 'thumb')).join());

  // Device A makes a recipe signed out, then signs in
  const a = await device();
  const id = await addRecipe(a, 'Cocoa', true);
  await signIn(a, 'holly');
  let state = await idle(a);
  check(state.pending === 0, 'first sync sends everything made while signed out');

  // Device B
  const b = await device();
  await addRecipe(b, 'Toast', false);
  await signIn(b, 'holly');
  await idle(b);
  check((await titles(b)) === 'Cocoa,Toast', 'B gets A’s recipe and keeps its own: ' + await titles(b));
  check((await photoState(b)) === 'thumb', 'B has only the thumbnail at first');
  await b.goto(URL_APP + '#/recipe/' + id, { waitUntil: 'networkidle0' });
  await sleep(500);
  check((await photoState(b)) === 'full', 'opening the recipe fetches the full photo');
  await idle(a);
  check((await titles(a)) === 'Cocoa,Toast', 'A gets B’s recipe');
  check(await a.evaluate(() => RecipeApp.data.groups.length) === 6, 'starter groups are not doubled');

  // Edits and deletes travel; the later one wins
  const change = (page, fields) => page.evaluate(async (rid, f) => {
    await sleepFor(5);
    function sleepFor(ms) { return new Promise(r => setTimeout(r, ms)); }
    await RecipeApp.save('recipes', Object.assign({}, RecipeApp.data.recipes.find(r => r.id === rid), f, { updated_at: RecipeStore.now() }));
  }, id, fields);
  await change(a, { title: 'Cocoa A' });
  await change(b, { title: 'Cocoa B' });
  await idle(b);
  await idle(a);
  await idle(b);
  check((await titles(a)).includes('Cocoa B') && (await titles(b)).includes('Cocoa B'), 'the later edit wins on both');
  await change(a, { deleted: true });
  await idle(a);
  await idle(b);
  check((await titles(b)) === 'Toast', 'a delete reaches the other device');
  await change(a, { deleted: false });
  await idle(a);
  await idle(b);
  check((await titles(b)) === 'Cocoa B,Toast', 'so does a restore');

  // Another profile sees nothing of holly's, and nobody gets in without a session
  const c = await device();
  await signIn(c, 'ivy');
  await idle(c);
  check((await titles(c)) === '', 'another profile has its own empty list');
  const api = (page, url, init) => page.evaluate(async (u, i) => (await fetch(u, i)).status, url, init || {});
  check(await api(c, '../api/recipes.php?action=pull') === 401, 'no token is refused');
  const photoId = await a.evaluate(async () => (await RecipeStore.getAll('photos'))[0].id);
  const token = await c.evaluate(() => SuiteProfile.getUser().token);
  check(await api(c, `../api/recipes.php?action=photo&size=full&id=${photoId}&token=${token}`) === 404, 'another profile cannot read the photo');

  // Website import is for signed-in profiles and only reaches public addresses
  check(await api(c, '../api/recipes-import.php?action=page&u=https://example.com/') === 401, 'import needs a session');
  const inside = await c.evaluate(async () => (await (await fetch('../api/recipes-import.php?action=page&u=' +
    encodeURIComponent('http://127.0.0.1:8078/api/recipes.php') + '&token=' + SuiteProfile.getUser().token)).json()).error);
  check(/not allowed|normal web ports|not a web address/.test(inside), 'import refuses the server itself: ' + inside);

  // Cookbooks travel between devices
  await a.evaluate(async rid => {
    const now = RecipeStore.now();
    await RecipeApp.save('cookbooks', { id: RecipeStore.uuid(), created_at: now, updated_at: now, deleted: false, name: 'Holiday', description: '', recipe_ids: [rid] });
  }, id);
  await idle(a);
  await idle(b);
  check(await b.evaluate(() => RecipeApp.data.cookbooks.map(k => k.name + ':' + k.recipe_ids.length).join()) === 'Holiday:1', 'a cookbook reaches the other device');

  // A read-only link needs a password, shows only that recipe, and can be turned off
  const linkCall = (page, action) => page.evaluate(async (act, rid) => {
    const token = SuiteProfile.getUser().token;
    const res = await fetch('../api/recipes.php?action=' + act, { method: 'POST', body: JSON.stringify({ token, recipe_id: rid }) });
    return res.json();
  }, action, id);
  check((await linkCall(a, 'link_create')).passwordRequired === true, 'a link is refused without a password');
  await a.evaluate(() => SuiteProfile.setPassword('mistletoe'));
  const link = (await linkCall(a, 'link_create')).token;
  check(/^[0-9a-f]{32}$/.test(link) && (await linkCall(a, 'link_create')).token === link, 'the link is made once');
  check((await linkCall(c, 'link_create')).success === false, 'another profile cannot link the recipe');
  const guest = await device();
  await guest.goto(URL_APP + 'share.html?t=' + link, { waitUntil: 'networkidle0' });
  await sleep(300);
  const seen = await guest.evaluate(() => document.getElementById('view').textContent);
  check(/Cocoa B/.test(seen) && /1 cup milk/.test(seen) && !/holly/.test(seen), 'the link shows the recipe and no account');
  check(await guest.evaluate(() => { const i = document.querySelector('.cover'); return !!i && i.naturalWidth > 0; }), 'and its photo');
  await guest.type('.scale-input', '');
  await guest.$eval('.scale-input', e => { e.value = '2'; e.dispatchEvent(new Event('input')); });
  check(/2 cups milk/.test(await guest.evaluate(() => document.getElementById('view').textContent)), 'it scales');
  await linkCall(a, 'link_revoke');
  await guest.reload({ waitUntil: 'networkidle0' });
  await sleep(300);
  check(/not working/.test(await guest.evaluate(() => document.getElementById('view').textContent)), 'a turned-off link shows nothing');
  check(await api(guest, '../api/recipes-public.php?t=' + link + '&photo=1') === 404, 'including the photo');

  // The recipe screen: send as text, print, and the cookbook screen
  await a.goto(URL_APP + '#/recipe/' + id, { waitUntil: 'networkidle0' });
  const press = (page, label) => page.evaluate(l => [...document.querySelectorAll('button')].find(x => x.textContent === l).click(), label);
  await a.evaluate(() => { window.printed = 0; window.print = () => { window.printed++; }; });
  await press(a, 'As text');
  check(await a.evaluate(() => [...document.querySelectorAll('button')].some(x => x.textContent === 'Email')), 'text and email are offered');
  await press(a, 'Print or save as PDF');
  await sleep(500);
  check(await a.evaluate(() => window.printed === 1 && /Ingredients/.test(document.getElementById('printSheet').textContent)), 'a recipe prints');
  await a.emulateMediaType('print');
  check(await a.evaluate(() => getComputedStyle(document.querySelector('.suite-header')).display === 'none' &&
    getComputedStyle(document.getElementById('printSheet')).display === 'block'), 'paper shows only the recipe');
  await a.emulateMediaType('screen');
  await a.evaluate(() => { location.hash = '#/books'; });
  await sleep(200);
  await a.click('.recipe-card');
  await sleep(200);
  await press(a, 'Print cookbook');
  await sleep(600);
  check(await a.evaluate(() => document.querySelectorAll('#printSheet article').length === 2), 'a cookbook prints with a contents page');

  // Backup from A
  await a.goto(URL_APP + '#/settings', { waitUntil: 'networkidle0' });
  const backup = await a.evaluate(async () => {
    let blob;
    const real = URL.createObjectURL;
    URL.createObjectURL = x => { blob = x; return real(x); };
    await RecipeBackup.save();
    URL.createObjectURL = real;
    return blob.text();
  });
  const file = path.join(site, 'backup.json');
  fs.writeFileSync(file, backup);
  const d = await device();
  await d.goto(URL_APP + '#/settings', { waitUntil: 'networkidle0' });
  await (await d.$('#restoreFile')).uploadFile(file);
  await d.waitForSelector('dialog.suite-dialog[open]');
  check(/2 recipes were restored/.test(await d.$eval('.sd-message', e => e.textContent)), 'restore reports the recipes');
  check((await titles(d)) === 'Cocoa B,Toast' && (await photoState(d)) === 'full', 'restore brings back recipes and photos');

  // Removing a photo removes it from the server
  await change(a, { photo_ids: [] });
  await idle(a);
  const count = await a.evaluate(async () => (await (await fetch('../api/recipes.php?action=photos&token=' + SuiteProfile.getUser().token)).json()).ids.length);
  check(count === 0, 'a removed photo is deleted on the server');

  // A different profile on device B is asked before holly's records leave it
  await b.goto(URL_APP + '#/settings', { waitUntil: 'networkidle0' });
  await b.evaluate(() => { SuiteProfile.login('ivy'); });
  await b.waitForSelector('dialog.suite-dialog[open]');
  check(/holds recipes for "holly"/.test(await b.$eval('dialog.suite-dialog', e => e.textContent)), 'switching profile asks first');
  await b.click('.sd-confirm');
  await sleep(700);
  await idle(b);
  check((await titles(b)) === '', 'the other profile’s recipes are removed');
  await idle(a);
  check((await titles(a)) === 'Cocoa B,Toast', 'and holly’s stay on the server and device A');

  check(!errors.length, 'no errors ' + errors.join(' | '));
  await browser.close();
  php.kill();
  await sleep(300);
  console.log('The throwaway test site is left in ' + site);
  console.log(failed ? failed + ' FAILED' : 'all passed');
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.log(e); process.exit(1); });
