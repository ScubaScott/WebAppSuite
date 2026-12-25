// Browser test for Recipes nutrition at phone width (dev tool, never deployed). The server search is answered here
// from the saved USDA responses, mapped by the real PHP.
//   python -m http.server 8077 --directory htdocs
//   node tools/recipes-tests/nutrition-browser.test.js [screenshot folder]      (needs puppeteer-core and php)
const path = require('path');
const { execFileSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const URL = 'http://127.0.0.1:8077/Recipes/';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const shots = process.argv[2];
const usda = JSON.parse(execFileSync('php', [path.join(__dirname, 'foods.test.php'), 'dump']).toString());
let failed = 0;
const check = (cond, msg) => { console.log((cond ? 'ok   - ' : 'FAIL - ') + msg); if (!cond) failed++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const errors = [], searches = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => { errors.push('native dialog: ' + d.message()); d.dismiss(); });
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = new globalThis.URL(req.url());
    if (!url.pathname.includes('/api/')) return req.continue();
    const answer = body => req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (!url.pathname.endsWith('recipes-foods.php')) return req.respond({ status: 503, contentType: 'application/json', body: '{}' });
    if (url.searchParams.get('action') === 'search') {
      searches.push(url.searchParams.get('q'));
      return answer({ success: true, foods: usda.search });
    }
    return answer({ success: true, food: searches[searches.length - 1].includes('egg') ? usda.egg : usda.sugar });
  });
  await page.goto(URL, { waitUntil: 'networkidle0' });

  const click = (text, scope) => page.evaluate((t, s) => {
    const hit = [...(s ? document.querySelector(s) : document).querySelectorAll('button, a')]
      .find(b => b.textContent.trim().startsWith(t) && b.offsetParent !== null);
    if (!hit) throw new Error('no button ' + t);
    hit.click();
  }, text, scope).then(() => sleep(300));
  const view = () => page.$eval('#view', e => e.textContent);
  const line = n => '.food-line:nth-of-type(' + n + ')';
  const addRecipe = async (title, list) => {
    await page.evaluate(() => { location.hash = '#/'; });
    await sleep(200);
    await click('+ New recipe');
    await page.type('input[maxlength="200"]', title);
    await page.type('input[type="number"]', '4');
    await click('Paste a list');
    await page.type('.paste textarea', list);
    await click('Add these lines');
    await click('Save');
    await sleep(300);
  };

  check((await page.$eval('#version', e => e.textContent)) === 'v2.1', 'footer shows the version');
  await addRecipe('Sweet Eggs', '1 cup sugar\n2 eggs\nsalt to taste');
  await click('Work out nutrition');
  check((await page.$$('.food-line')).length === 3, 'each ingredient has a row');
  await click('Search', line(1));
  await sleep(200);
  check(/Sign in/.test(await view()), 'signed out, searching asks to sign in');

  await page.evaluate(() => localStorage.setItem('webappsuite_profile_session', JSON.stringify({ token: 't', username: 'tester' })));
  await click('Search', line(1));
  await click('Search', line(1));
  await page.waitForSelector('.food-result');
  check(searches[0] === 'sugar', 'the search starts with the ingredient name');
  await click('Sugars, granulated', line(1));
  check(/Sugars, granulated · 774 kcal/.test(await view()), 'sugar is matched and counted');

  await click('Search', line(2));
  await page.waitForSelector('.food-result');
  await click('Sugars, granulated', line(2));
  check(/needs a weight/.test(await view()), 'eggs ask for a weight');
  await click('large =', line(2));
  check(/143 kcal/.test(await view()), 'picking a size counts the eggs');

  await click('Leave out', line(3));
  check(/Left out/.test(await view()), 'salt is left out');
  const totals = await page.$eval('.card', e => e.textContent);
  check(/Per serving \(1 of 4\), estimated from 2 of 2/.test(totals) && /Calories229 kcal/.test(totals), 'per serving totals: ' + totals.slice(0, 160));
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits a phone screen');
  if (shots) await page.screenshot({ path: path.join(shots, 'nutrition.png'), fullPage: true });

  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(300);
  check(/Calories229 kcal/.test(await view()), 'choices survive a reload');

  await addRecipe('More Eggs', '1/2 cup sugar\n1 cup milk');
  check(/estimated from 1 of 2/.test(await view()), 'sugar is remembered on another recipe');
  if (shots) await page.screenshot({ path: path.join(shots, 'nutrition-card.png'), fullPage: true });

  await click('Edit');
  await click('Save');
  await sleep(300);
  await click('Check ingredient matches');
  await click('Type values', line(2));
  const fields = await page.$$('.food-fields input');
  await fields[0].type('150');
  await page.select('.food-basis select', 'cup');
  await click('Save figures');
  check(/150 kcal/.test(await view()) && /estimated from 2 of 2/.test(await view()), 'typed label figures count');

  check(!errors.length, 'no page errors ' + errors.join(' | '));
  await browser.close();
  console.log(failed ? failed + ' FAILED' : 'all passed');
  process.exitCode = failed ? 1 : 0;
})();
