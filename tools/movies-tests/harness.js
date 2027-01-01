// Shared by browser.test.js and sync.test.js (dev tool, never deployed): a throwaway copy of the site on the real PHP with
// SQLite, TMDB played by fake-tmdb.php, and Chrome at phone width. Needs puppeteer-core on NODE_PATH and PHP with
// pdo_sqlite and curl. Each test uses its own ports, so they can run at the same time.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile, execSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SEARCH = 'input[type="search"]';
const repo = path.join(__dirname, '..', '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Sets everything up on port (the site) and port + 1 (TMDB), runs test(tools), then cleans up and exits. */
async function start({ port, shots }, test) {
  const APP = `http://127.0.0.1:${port}/Movies/`;
  const errors = [];
  const answers = [];
  let failed = 0;
  const check = (cond, msg) => { console.log((cond ? 'ok   - ' : 'FAIL - ') + msg); if (!cond) failed++; };
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'movies-test-'));
  for (const dir of ['Movies', 'media', 'api', 'Plate/api']) fs.cpSync(path.join(repo, 'htdocs', dir), path.join(site, dir), { recursive: true });
  for (const f of ['sw.js', 'index.html', 'manifest.json']) fs.copyFileSync(path.join(repo, 'htdocs', f), path.join(site, f));
  fs.copyFileSync(path.join(__dirname, 'sqlite-config.php'), path.join(site, 'api/config.php'));
  fs.writeFileSync(path.join(site, 'Movies/api/config.php'), `<?php define('MOVIES_TMDB_TOKEN', 'secret-test-token'); define('MOVIES_TMDB_BASE', 'http://127.0.0.1:${port + 1}');`);
  const phpExe = execSync(process.platform === 'win32' ? 'where php' : 'which php').toString().split(/\r?\n/)[0].trim();
  const ext = ['-d', 'extension_dir=' + path.join(path.dirname(phpExe), 'ext'), '-d', 'extension=pdo_sqlite', '-d', 'extension=curl'];
  const servers = [spawn(phpExe, [...ext, '-S', '127.0.0.1:' + port, '-t', site], { stdio: 'ignore' }),
    spawn(phpExe, ['-S', '127.0.0.1:' + (port + 1), path.join(__dirname, 'fake-tmdb.php')], { stdio: 'ignore' })];
  let browser;
  /** Runs one of this folder's PHP tests; resolves { ok, out }. */
  const runPhp = file => new Promise(resolve => execFile(phpExe, [...ext, path.join(__dirname, file)], (err, out, bad) => resolve({ ok: !err, out: out + bad })));

  /** A separate visitor with its own storage, and the helpers to drive its page. */
  async function visitor() {
    const page = await (await browser.createBrowserContext()).newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => { errors.push('native dialog'); d.dismiss(); });
    page.on('response', async r => { if (r.url().includes('/api/movies')) answers.push(await r.text().catch(() => '')); });
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.goto(APP, { waitUntil: 'networkidle0' });
    const has = sel => page.$(sel).then(Boolean);
    return {
      page, has,
      click: (text, scope = '') => page.evaluate((t, s) => {
        const hit = [...document.querySelectorAll(['button', 'a', 'label'].map(tag => s + ' ' + tag).join())].filter(b => b.offsetParent !== null).find(b => b.textContent.trim() === t);
        if (!hit) throw new Error('no button ' + t);
        hit.click();
      }, text, scope).then(() => sleep(200)),
      view: () => page.$eval('#view', e => e.innerText),
      shot: async name => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png'), fullPage: true }); },
      fill: (sel, value) => page.$eval(sel, (e, v) => { e.value = v; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); }, value).then(() => sleep(50)),
      stored: () => page.evaluate(async () => (await MovieStore.getAll('movies')).filter(m => !m.deleted)),
      count: sel => page.$$(sel).then(l => l.length),
      openFirst: () => page.evaluate(() => document.querySelector('.movie').click()).then(() => sleep(250)),
      overflow: () => page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      async signIn(name) {
        await page.evaluate(() => { location.hash = '#/settings'; });
        await sleep(200);
        await page.type('.signin input', name);
        await page.click('.signin button');
        await page.waitForFunction(n => document.querySelector('#view').innerText.includes('Signed in as ' + n), { timeout: 15000 }, name);
      }
    };
  }
  try {
    await sleep(800);
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
    await test({ check, visitor, servers, answers, runPhp, APP, errors });
    check(!errors.length, 'no page errors ' + errors.join(' | '));
  } catch (err) {
    console.error(err);
    failed++;
  }
  if (browser) await browser.close();
  servers.forEach(s => s.kill());
  await sleep(300);
  try { fs.rmSync(site, { recursive: true, force: true }); } catch (e) { /* still held by a server that is closing */ }
  console.log(failed ? failed + ' failed' : 'all passed');
  process.exit(failed ? 1 : 0);
}

module.exports = { start, sleep, SEARCH };
