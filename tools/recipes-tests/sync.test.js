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
    // Another sync may be scheduled at any moment, so the state is taken as soon as none is running
    const settled = await page.waitForFunction(() => RecipeSync.state().status !== 'syncing' && RecipeSync.state());
    const s = await settled.jsonValue();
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
  await a.waitForFunction(() => window.printed > 0, { timeout: 8000, polling: 100 }).catch(() => {});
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

  // Sending a recipe and sharing a cookbook (holly has a password by now, ivy does not yet)
  const post = (page, action, fields) => page.evaluate(async (act, f) => {
    const token = SuiteProfile.getUser().token;
    const res = await fetch('../api/recipes.php?action=' + act, { method: 'POST', body: JSON.stringify(Object.assign({ token }, f)) });
    return res.json();
  }, action, fields);
  const social = page => page.evaluate(async () => (await fetch('../api/recipes.php?action=social&token=' + encodeURIComponent(SuiteProfile.getUser().token))).json());
  const ivy = await device();
  await signIn(ivy, 'ivy');
  await idle(ivy);
  check((await post(a, 'send', { recipe_id: id, username: 'nobody' })).success === false, 'an unknown username is refused');
  check((await post(ivy, 'send', { recipe_id: id, username: 'holly' })).passwordRequired === true, 'sending needs a password');
  check((await post(a, 'send', { recipe_id: id, username: 'IVY' })).sentTo === 'ivy', 'a recipe is sent');
  check((await post(a, 'send', { recipe_id: id, username: 'ivy' })).success && (await social(ivy)).offers.length === 1, 'sending again does not double it');
  await ivy.goto(URL_APP + '#/', { waitUntil: 'networkidle0' });
  await sleep(900);
  await ivy.click('.inbox-banner');
  await sleep(300);
  await press(ivy, 'Accept');
  await sleep(1500);
  await idle(ivy);
  check(/Cocoa B/.test(await titles(ivy)), 'accepting gives ivy a copy: ' + await titles(ivy));
  check((await photoState(ivy)).length > 0, 'with its photo');
  check(await ivy.evaluate(() => { const r = RecipeApp.data.recipes.find(x => /Cocoa/.test(x.title)); return r.tag_ids.join(); }) === 'tag-meal-dinner', 'and its tags');

  const bookId = await a.evaluate(() => RecipeApp.data.cookbooks.find(k => !k.deleted).id);
  check((await post(a, 'invite', { cookbook_id: bookId, username: 'ivy', role: 'viewer' })).invited === 'ivy', 'ivy is invited');
  const invite = (await social(ivy)).invites[0];
  check(!!invite && (await social(ivy)).joined.length === 0, 'nothing is shown before accepting');
  const join = { owner: invite.ownerId, cookbook_id: bookId, accept: true };
  check((await post(ivy, 'join', join)).passwordRequired === true, 'joining needs a password');
  await ivy.evaluate(() => SuiteProfile.setPassword('tinsel99'));
  await post(ivy, 'join', join);
  let seenBooks = (await social(ivy)).joined;
  check(seenBooks.length === 1 && seenBooks[0].recipes.length === 1 && !('rating' in seenBooks[0].recipes[0].recipe), 'ivy sees the cookbook, without ratings');
  const sharedPhotoId = seenBooks[0].recipes[0].recipe.photo_ids[0];
  const sharedPhoto = page => page.evaluate(async (o, p) => (await fetch('../api/recipes.php?action=shared_photo&owner=' + o + '&id=' + p + '&token=' +
    encodeURIComponent(SuiteProfile.getUser().token))).status, invite.ownerId, sharedPhotoId);
  const outsider = await device();
  await signIn(outsider, 'noel');
  check(await sharedPhoto(ivy) === 200 && await sharedPhoto(outsider) === 404, 'only a member gets its photos');
  const mineId = await addRecipe(ivy, 'Ivy Fudge', true);
  await idle(ivy);
  const add = { owner: invite.ownerId, cookbook_id: bookId, recipe_id: mineId, on: true };
  check((await post(ivy, 'contribute', add)).success === false, 'a viewer cannot add recipes');
  await post(a, 'invite', { cookbook_id: bookId, username: 'ivy', role: 'contributor' });
  check((await post(ivy, 'contribute', add)).success === true, 'a contributor can');
  check((await social(a)).mine[0].added[0].recipe.title === 'Ivy Fudge', 'the owner sees what was added');

  // The screens: owner's cookbook, the shared one, saving a copy
  await a.goto(URL_APP + '#/book/' + bookId, { waitUntil: 'networkidle0' });
  await a.evaluate(() => RecipeSocial.refresh(true));
  await sleep(800);
  check(await a.evaluate(() => /Added by members/.test(document.getElementById('view').textContent) && /Can add recipes/.test(document.getElementById('view').textContent)), 'the owner’s cookbook shows members');
  await a.screenshot({ path: path.join(site, 'm5-owner.png'), fullPage: true });
  const roleBox = () => a.evaluate(() => document.querySelector('.member input').checked);
  check(await roleBox(), 'the member’s box shows they can add');
  for (const [wanted, role] of [[false, 'viewer'], [true, 'contributor']]) {
    await a.click('.member input');
    await sleep(1200);
    const seenRole = (await social(a)).mine[0];
    check(await roleBox() === wanted && seenRole.members[0].role === role && seenRole.members[0].status === 'accepted' && seenRole.added.length === (wanted ? 1 : 0),
      'the owner can switch them to ' + role);
  }
  await ivy.goto(URL_APP + '#/shared/' + invite.ownerId + '~' + bookId, { waitUntil: 'networkidle0' });
  await sleep(1200);
  check(await ivy.evaluate(() => /Cocoa B/.test(document.getElementById('view').textContent) && /Leave cookbook/.test(document.getElementById('view').textContent)), 'the shared cookbook screen lists the recipes');
  await ivy.screenshot({ path: path.join(site, 'm5-shared.png'), fullPage: true });
  check(await ivy.$$eval('.recipe-card .label', e => e.some(l => l.textContent === 'Dinner')), 'shared cards name the owner’s tags');
  await ivy.click('.cards .recipe-card');
  await sleep(700);
  check(await ivy.evaluate(() => /Ingredients/.test(document.getElementById('view').textContent) && ![...document.querySelectorAll('button')].some(x => x.textContent === 'Edit')), 'a shared recipe is read-only');
  check(await ivy.evaluate(() => [...document.querySelectorAll('#view .label, main .label')].some(l => l.textContent === 'Dinner') && !document.querySelector('.chip')), 'a shared recipe shows the tags, with nothing to change them');
  const before = (await titles(ivy)).split(',').length;
  await press(ivy, 'Save a copy to my recipes');
  await sleep(2500);
  check((await titles(ivy)).split(',').length === before + 1, 'a copy can be saved: ' + await titles(ivy));

  await post(a, 'remove_member', { cookbook_id: bookId, username: 'ivy' });
  const after = await social(ivy);
  check(after.joined.length === 0 && await sharedPhoto(ivy) === 404 && (await social(a)).mine.length === 0, 'a removed member loses access and their additions go');
  await ivy.evaluate(() => RecipeSocial.refresh(true));
  check(await ivy.evaluate(async () => (await RecipeStore.get('shared', 'social')).social.joined.length === 0 && (await RecipeStore.getAll('shared_photos')).length === 0), 'and the device clears it');

  // Cookbook sections with a picture travel to another device and to a member; unused pills are hidden
  await a.goto(URL_APP + '#/book/' + bookId, { waitUntil: 'networkidle0' });
  await sleep(600);
  await press(a, 'Edit sections');
  await sleep(300);
  await a.evaluate(() => { const i = document.querySelector('.section-edit input[aria-label="Section title"]'); i.value = 'Sweet things'; i.dispatchEvent(new Event('change')); });
  await sleep(400);
  const picture = path.join(site, 'section.png');
  fs.writeFileSync(picture, Buffer.from(await a.evaluate(() => {
    const cv = document.createElement('canvas'); cv.width = 800; cv.height = 500;
    cv.getContext('2d').fillStyle = '#1e6b45'; cv.getContext('2d').fillRect(0, 0, 800, 500);
    return cv.toDataURL().split(',')[1];
  }), 'base64'));
  await (await a.$('.section-edit input[type=file]')).uploadFile(picture);
  await sleep(1500);
  await a.screenshot({ path: path.join(site, 'sections-edit.png'), fullPage: true });
  await idle(a);
  const section = await a.evaluate(i => RecipeApp.data.cookbooks.find(k => k.id === i).sections[0], bookId);
  const onServer = await a.evaluate(async () => (await (await fetch('../api/recipes.php?action=photos&token=' + SuiteProfile.getUser().token)).json()).ids);
  check(section.title === 'Sweet things' && onServer.includes(section.photo_id), 'a section and its picture are saved and uploaded');
  await post(a, 'invite', { cookbook_id: bookId, username: 'ivy', role: 'viewer' });
  await post(ivy, 'join', join);
  seenBooks = (await social(ivy)).joined;
  const sectionStatus = await ivy.evaluate(async (o, p) => (await fetch('../api/recipes.php?action=shared_photo&owner=' + o + '&id=' + p + '&token=' +
    encodeURIComponent(SuiteProfile.getUser().token))).status, invite.ownerId, section.photo_id);
  check(seenBooks[0].sections[0].title === 'Sweet things' && sectionStatus === 200, 'a member sees the section and its picture');
  await a.evaluate(() => { window.printed = 0; window.print = () => { window.printed++; }; });
  await press(a, 'Done');
  await sleep(500);
  await press(a, 'Print cookbook');
  await sleep(1500);
  check(await a.evaluate(() => window.printed === 1 && !!document.querySelector('#printSheet .divider img') && /Sweet things/.test(document.getElementById('printSheet').textContent)), 'the section prints');
  await a.emulateMediaType('print');
  await a.setViewport({ width: 816, height: 1056 });
  check(await a.evaluate(() => { const i = document.querySelector('#printSheet img.beside'); return !i || (getComputedStyle(i).float === 'right' && i.clientWidth < 816 * 0.5); }), 'recipe pictures sit to the right');
  await a.screenshot({ path: path.join(site, 'print.png'), fullPage: true });
  await a.emulateMediaType('screen');
  await a.setViewport({ width: 390, height: 844 });
  await a.evaluate(() => { location.hash = '#/'; });
  await sleep(400);
  await a.evaluate(() => [...document.querySelectorAll('button')].find(x => /^Tags/.test(x.textContent)).click());
  const pills = await a.evaluate(() => [...document.querySelectorAll('.filters .chip')].map(x => x.textContent));
  check(pills.join() === '♥ Favorites,Dinner', 'only tags in use are offered: ' + pills.join());

  // Tags show as small labels, and recipes in no cookbook are listed under None
  await a.goto(URL_APP, { waitUntil: 'networkidle0' });
  await sleep(400);
  check(await a.$$eval('.recipe-card .label', e => e.some(l => l.textContent === 'Dinner' && l.tagName === 'SPAN')), 'a recipe card names its tags');
  const bookName = await a.evaluate(i => RecipeApp.data.cookbooks.find(k => k.id === i).name, bookId);
  check(await a.$$eval('.recipe-card .label--book', (e, n) => e.some(l => l.textContent === n), bookName), 'and its cookbooks, in their own colour');
  await a.screenshot({ path: path.join(site, 'labels.png') });
  await a.goto(URL_APP + '#/books', { waitUntil: 'networkidle0' });
  await sleep(400);
  const loose = await a.evaluate(() => {
    const filed = new Set(RecipeApp.data.cookbooks.filter(c => !c.deleted).flatMap(c => c.recipe_ids));
    return RecipeApp.data.recipes.filter(r => !r.deleted && !filed.has(r.id)).map(r => r.title).sort();
  });
  check(await a.$eval('a[href="#/book/none"]', (e, n) => e.textContent.includes(n + (n === 1 ? ' recipe ' : ' recipes ') + 'not in a cookbook'), loose.length), 'the None card counts loose recipes: ' + loose.length);
  await a.goto(URL_APP + '#/book/none', { waitUntil: 'networkidle0' });
  await sleep(400);
  const listed = await a.$$eval('#view .recipe-card h2, main .recipe-card h2', e => e.map(h => h.textContent).sort());
  check(listed.join('|') === loose.join('|'), 'None lists them: ' + listed.join(', '));

  // The list picture: chosen for the cookbook, synced, and kept by the server
  await a.goto(URL_APP + '#/book/' + bookId, { waitUntil: 'networkidle0' });
  await a.waitForSelector('#bookIcon');
  const bookNow = () => a.evaluate(i => RecipeApp.data.cookbooks.find(k => k.id === i), bookId);
  const iconFile = path.join(site, 'icon.png');
  fs.writeFileSync(iconFile, Buffer.from(await a.evaluate(() => {
    const c = document.createElement('canvas'); c.width = c.height = 200;
    c.getContext('2d').fillRect(20, 20, 100, 100);
    return c.toDataURL().split(',')[1];
  }), 'base64'));
  await (await a.$('#bookIcon')).uploadFile(iconFile);
  await a.waitForFunction(i => !!RecipeApp.data.cookbooks.find(k => k.id === i).icon_photo_id, {}, bookId);
  const iconId = (await bookNow()).icon_photo_id;
  check(await a.evaluate((i, p) => RecipeCore.bookIcon(RecipeApp.data.cookbooks.find(k => k.id === i), []) === p, bookId, iconId), 'the chosen picture is the list picture');
  const serverIds = () => a.evaluate(async () => (await (await fetch('../api/recipes.php?action=photos&token=' + SuiteProfile.getUser().token)).json()).ids);
  const settle = async () => { await sleep(500); await a.evaluate(() => RecipeSync.syncNow()); await sleep(1500); };
  await settle();
  check((await serverIds()).includes(iconId) && (await social(ivy)).joined[0].icon_photo_id === iconId, 'the list picture is on the server and shared');
  await press(a, 'Remove picture');
  await a.waitForFunction(i => !RecipeApp.data.cookbooks.find(k => k.id === i).icon_photo_id, {}, bookId);
  await settle();
  check(!(await serverIds()).includes(iconId), 'and removing it deletes it there');

  await a.goto(URL_APP + '#/cover/' + bookId, { waitUntil: 'networkidle0' });
  await sleep(600);
  await press(a, 'Add a cover page');
  await sleep(500);
  await (await a.$('input[type=file]')).uploadFile(picture);
  await sleep(1500);
  await a.evaluate(() => { const w = document.querySelector('textarea[aria-label="Words at the bottom"]'); w.value = 'From our kitchen'; w.dispatchEvent(new Event('change')); });
  await sleep(700);
  const cover = () => a.evaluate(i => RecipeApp.data.cookbooks.find(k => k.id === i).cover, bookId);
  const boxes = () => a.evaluate(() => ['photo', 'title'].map(p => { const r = document.querySelector('.book-cover__' + p).getBoundingClientRect(); return [r.top, r.bottom, r.left + r.width / 2]; }));
  const [ph, ti] = await boxes();
  check(ti[0] < ph[1] && ti[1] > ph[0] && Math.abs(ti[2] - ph[2]) < 3, 'the title starts centered over the picture');
  const before2 = (await cover()).at.title;
  await a.evaluate(() => document.querySelector('.book-cover__title').scrollIntoView({ block: 'center' }));
  const grip = await (await a.$('.book-cover__title')).boundingBox();
  await a.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await a.mouse.down();
  await a.mouse.move(grip.x + grip.width / 2 + 40, grip.y + grip.height / 2 + 60, { steps: 5 });
  await a.mouse.up();
  await sleep(700);
  const after2 = (await cover()).at.title;
  check(after2.x > before2.x + 5 && after2.y > before2.y + 5, 'the title can be dragged');
  await press(a, 'Center');
  await sleep(600);
  check((await cover()).at.title.x === 50, 'and centered again');
  check(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the cover editor fits a phone');
  await a.screenshot({ path: path.join(site, 'cover-edit.png'), fullPage: true });
  await idle(a);
  const coverPhoto = (await cover()).photo_id;
  const kept = await a.evaluate(async () => (await (await fetch('../api/recipes.php?action=photos&token=' + SuiteProfile.getUser().token)).json()).ids);
  seenBooks = (await social(ivy)).joined;
  check(kept.includes(coverPhoto) && seenBooks[0].cover.text === 'From our kitchen', 'the cover and its picture are on the server and shared');
  await a.evaluate(i => { location.hash = '#/book/' + i; }, bookId);
  await sleep(500);
  await a.evaluate(() => { window.printed = 0; window.print = () => { window.printed++; }; });
  await press(a, 'Print cookbook');
  await sleep(1500);
  check(await a.evaluate(() => { const first = document.querySelector('#printSheet article'); return !!first.querySelector('.book-cover img') && /Contents/.test(first.nextElementSibling.textContent); }),
    'the cover prints before the contents');
  await a.emulateMediaType('print');
  await a.setViewport({ width: 720, height: 1000 });
  await (await a.$('#printSheet article')).screenshot({ path: path.join(site, 'cover-print.png') });
  await a.emulateMediaType('screen');
  await a.setViewport({ width: 390, height: 844 });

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
  check((await titles(d)) === 'Cocoa B,Toast' && (await photoState(d)) === 'full,full,full', 'restore brings back recipes and photos');

  // Removing a photo removes it from the server
  await change(a, { photo_ids: [] });
  await idle(a);
  const count = await a.evaluate(async () => (await (await fetch('../api/recipes.php?action=photos&token=' + SuiteProfile.getUser().token)).json()).ids.length);
  check(count === 2, 'a removed photo is deleted on the server (the section and cover pictures stay)');

  // A different profile on device B is asked before holly's records leave it
  await b.goto(URL_APP + '#/settings', { waitUntil: 'networkidle0' });
  await b.evaluate(() => { SuiteProfile.login('noel'); });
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
