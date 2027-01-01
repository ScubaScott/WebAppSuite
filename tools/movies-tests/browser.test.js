// End-to-end test for Movies at phone width (dev tool, never deployed): the real api PHP on SQLite, TMDB played by fake-tmdb.php.
//   node tools/movies-tests/browser.test.js [screenshot folder]      (needs puppeteer-core on NODE_PATH, PHP with pdo_sqlite and curl)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const APP = 'http://127.0.0.1:8080/Movies/';
const repo = path.join(__dirname, '..', '..');
const shots = process.argv[2];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
const check = (cond, msg) => { console.log((cond ? 'ok   - ' : 'FAIL - ') + msg); if (!cond) failed++; };

(async () => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'movies-test-'));
  for (const dir of ['Movies', 'media', 'api', 'Plate/api']) fs.cpSync(path.join(repo, 'htdocs', dir), path.join(site, dir), { recursive: true });
  for (const f of ['sw.js', 'index.html', 'manifest.json']) fs.copyFileSync(path.join(repo, 'htdocs', f), path.join(site, f));
  fs.copyFileSync(path.join(repo, 'tools/recipes-tests/sqlite-config.php'), path.join(site, 'api/config.php'));
  fs.writeFileSync(path.join(site, 'Movies/api/config.php'), "<?php define('MOVIES_TMDB_TOKEN', 'secret-test-token'); define('MOVIES_TMDB_BASE', 'http://127.0.0.1:8081');");
  const phpExe = execSync(process.platform === 'win32' ? 'where php' : 'which php').toString().split(/\r?\n/)[0].trim();
  const ext = ['-d', 'extension_dir=' + path.join(path.dirname(phpExe), 'ext'), '-d', 'extension=pdo_sqlite', '-d', 'extension=curl'];
  const servers = [spawn(phpExe, [...ext, '-S', '127.0.0.1:8080', '-t', site], { stdio: 'ignore' }),
    spawn(phpExe, ['-S', '127.0.0.1:8081', path.join(__dirname, 'fake-tmdb.php')], { stdio: 'ignore' })];
  await sleep(800);
  const unit = spawnSync(phpExe, [...ext, path.join(__dirname, 'tmdb.test.php')], { encoding: 'utf8' });
  console.log(unit.stdout.trim() + unit.stderr);
  check(unit.status === 0, 'PHP lookup tests');

  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage();
  const errors = [];
  const answers = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => { errors.push('native dialog'); d.dismiss(); });
  page.on('response', async r => { if (r.url().includes('movies-tmdb')) answers.push(await r.text().catch(() => '')); });
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.goto(APP, { waitUntil: 'networkidle0' });

  const click = (text, scope) => page.evaluate((t, s) => {
    const hit = [...document.querySelectorAll((s || '') + ' button, ' + (s || '') + ' a, ' + (s || '') + ' label')].filter(b => b.offsetParent !== null).find(b => b.textContent.trim() === t);
    if (!hit) throw new Error('no button ' + t);
    hit.click();
  }, text, scope).then(() => sleep(250));
  const view = () => page.$eval('#view', e => e.innerText);
  const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png'), fullPage: true }); };
  const fill = (sel, value) => page.$eval(sel, (e, v) => { e.value = v; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); }, value);
  const stored = () => page.evaluate(() => MovieStore.getAll('movies'));
  const reload = () => page.reload({ waitUntil: 'networkidle0' });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > innerWidth);

  check((await view()).includes('No movies logged for'), 'starts on this year, empty');

  // Signed out: typing a movie in works
  await click('+ Add a movie');
  check((await view()).includes('Sign in to search'), 'search needs sign-in');
  await click('Type it in myself');
  await click('Next');
  check((await view()).includes('Enter a title.'), 'a title is required');
  await fill('input[aria-label="Title"]', 'Home Video');
  await fill('input[aria-label="Top actors"]', 'Mum, Dad');
  await click('Next');
  await page.select('select[aria-label="How exact is the date"]', 'year');
  await fill('input[aria-label="Year watched"]', '2999');
  await click('Save');
  check((await view()).includes('not in the future'), 'a future year is refused');
  await fill('input[aria-label="Year watched"]', '2020');
  await click('Save');
  check((await view()).includes('Mum, Dad') && (await stored())[0].watches[0].date === '2020', 'a typed movie is saved with only a year');

  // Sign in and search
  await page.goto(APP + '#/settings');
  await sleep(200);
  await page.type('.signin input', 'holly');
  await click('Sign in');
  await sleep(700);
  check((await view()).includes('Signed in as holly'), 'sign in');
  check((await view()).includes('not endorsed, certified, or otherwise approved by TMDB') && await page.$eval('.tmdb img', i => i.naturalWidth > 0), 'TMDB credit and logo');
  await shot('settings');
  await click('Back');
  await click('+ Add a movie');
  await page.type('input[aria-label="Movie title"]', 'big');
  await page.waitForSelector('.result');
  check((await page.$$('.result')).length === 3 && (await view()).includes('<b>Big</b> Markup'), 'results, with markup shown as text');
  await shot('search');
  await page.click('.result');
  await sleep(600);
  check((await view()).includes('Ann One, Bob Two, Cy Three'), 'actors arrive with the details');
  await click('+ New list');
  await page.type('.sd-input', 'Favorites');
  await click('Add list');
  await fill('textarea', 'Watched with Sam');
  await shot('form');
  await click('Save');
  let m = (await stored()).find(x => x.tmdb_id === 10);
  check(m.list_ids.length === 1 && m.note === 'Watched with Sam' && m.watches.length === 1, 'saved with its list and note');
  check(!JSON.stringify(m).includes('Ann One') && !JSON.stringify(m).includes('big.jpg'), 'TMDB details stay out of the record');
  await shot('movie');

  // Sharing text, captured from the phone's share menu
  await page.evaluate(() => { navigator.share = d => { window.shared = d.text; return Promise.resolve(); }; });
  await click('Back');
  await page.evaluate(() => { location.hash = document.querySelector('.tile').hash; });
  await sleep(250);
  await click('Share…');
  const plain = await page.evaluate(() => window.shared);
  check(plain.includes('The Big Test (1999)') && plain.includes('themoviedb.org/movie/10') && !plain.includes('Sam'), 'shared without the note');
  await click('Include my notes');
  await click('Share…');
  check((await page.evaluate(() => window.shared)).includes('Watched with Sam'), 'the note goes along when switched on');

  // The same movie again, a rewatch, and removing dates
  await click('Back');
  await click('+ Add a movie');
  await page.type('input[aria-label="Movie title"]', 'big');
  await page.waitForSelector('.result');
  await page.click('.result');
  await sleep(300);
  await click('Add a watch date');
  await click('Save');
  check((await stored()).length === 2 && (await view()).includes('Watched 2 times'), 'adding it again adds a watch, not a copy');
  await click('Back');
  check((await page.$eval('.count', e => e.textContent)).startsWith('1 movie, 2 viewings in'), 'count with a rewatch');
  await page.evaluate(() => { location.hash = document.querySelector('.tile').hash; });
  await sleep(250);

  // A note followed at once by another change: neither is lost
  await page.evaluate(() => {
    const t = document.querySelector('textarea');
    t.value = 'New note';
    t.dispatchEvent(new Event('change'));
    [...document.querySelectorAll('.chip')].find(c => c.textContent === 'Favorites').click();
  });
  await sleep(200);
  m = (await stored()).find(x => x.tmdb_id === 10);
  check(m.note === 'New note' && m.list_ids.length === 0, 'two quick changes are both kept');
  await click('Favorites');
  for (let i = 0; i < 2; i++) { await click('Remove'); await click('Remove date'); }
  m = (await stored()).find(x => x.tmdb_id === 10);
  check(m.want && m.watches.length === 0, 'removing the last date moves it to want to watch');

  // Want to watch, filters, lists
  await click('Back');
  await click('Want to watch');
  check((await page.$$('.tile')).length === 1, 'want to watch');
  await click('All');
  await page.select('select[aria-label="Genre"]', 'Comedy');
  check((await page.$$('.tile')).length === 1, 'genre filter');
  await page.select('select[aria-label="Genre"]', '');
  await fill('input[type="search"]', 'mum');
  check((await page.$$('.tile')).length === 1 && (await view()).includes('Home Video'), 'search by actor');
  await fill('input[type="search"]', '');
  await page.select('select[aria-label="Sort by"]', 'title');
  check((await page.$eval('.tile__title', e => e.textContent)).includes('Big Test'), 'sort by title ignores The');
  check(!(await overflow()), 'no sideways scrolling');
  await shot('home-dark');
  await reload();
  check(await page.$eval('select[aria-label="Sort by"]', e => e.value) === 'title', 'the sort is remembered');
  await click('Lists');
  await click('Favorites1 movie');
  check((await page.$$('.tile')).length === 1, 'the list shows its movie');
  await shot('list');
  await click('Delete list');
  await click('Delete list', 'dialog');
  check((await stored()).filter(x => !x.deleted).length === 2, 'deleting a list keeps its movies');

  // Contrast of every text and background pair, both themes
  await page.goto(APP + '#/settings');
  await sleep(200);
  for (const theme of ['dark', 'light']) {
    await page.select('select[aria-label="Theme"]', theme);
    const low = await page.evaluate(() => {
      const css = getComputedStyle(document.documentElement);
      const lum = name => {
        const c = css.getPropertyValue(name).trim().slice(1).match(/../g).map(h => parseInt(h, 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      };
      const pairs = ['--text', '--muted', '--accent', '--danger'].flatMap(f => ['--bg', '--surface'].map(b => [f, b]))
        .concat([['--text', '--surface-2'], ['--text', '--note-bg'], ['--accent', '--note-bg'], ['--on-accent', '--accent'], ['--sd-on-danger', '--danger'], ['--hdr-fg', '--hdr-bg'], ['--hdr-muted', '--hdr-bg']]);
      return pairs.filter(([f, b]) => { const [x, y] = [lum(f), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) < 4.5; }).join(' | ');
    });
    check(!low, theme + ' theme contrast ' + low);
  }
  await page.goto(APP + '#/');
  await reload();
  check(await page.evaluate(() => document.documentElement.dataset.theme) === 'light', 'the theme is remembered');
  await click('All');
  await shot('home-light');

  // TMDB down, then the whole network
  servers[1].kill();
  await sleep(200);
  await click('+ Add a movie');
  await page.type('input[aria-label="Movie title"]', 'zzz');
  await page.waitForFunction(() => document.querySelector('#view').innerText.includes('could not be reached'), { timeout: 15000 });
  check(true, 'a failed search says so');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await sleep(1500);
  servers[0].kill();
  await sleep(300);
  await page.goto(APP, { waitUntil: 'load' });
  await sleep(500);
  await click('All');
  check((await page.$$('.tile')).length === 2, 'opens offline with its movies');

  check(answers.length > 0 && !answers.some(a => a.includes('secret-test-token')), 'the token never reaches the browser');
  check(!errors.length, 'no page errors ' + errors.join(' | '));
  await browser.close();
  fs.rmSync(site, { recursive: true, force: true });
  console.log(failed ? failed + ' failed' : 'all passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
