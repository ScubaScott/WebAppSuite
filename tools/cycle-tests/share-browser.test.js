// Partner sharing end to end at phone width on the real PHP (dev tool, never deployed): the owner and the partner are
// separate visitors. Needs puppeteer-core on NODE_PATH and Chrome, besides what harness.js needs.
// Two independent parts, each on its own port, so they can run at the same time:
//   node tools/cycle-tests/share-browser.test.js main [screenshot folder]
//   node tools/cycle-tests/share-browser.test.js leave
const path = require('path');
const puppeteer = require('puppeteer-core');
const { start, sleep, sample, daysAgo } = require('./harness.js');

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const part = process.argv[2] || 'main';
const shots = process.argv[3];

start(part === 'main' ? 8092 : 8093, async ({ check, api, base }) => {
  const errors = [];
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  async function visitor(name) {
    const page = await (await browser.createBrowserContext()).newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => { errors.push('native dialog'); d.dismiss(); });
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.goto(base + '/media/suite-header.css');
    await page.evaluate(n => localStorage.setItem('webappsuite_profile_session',
      JSON.stringify({ username: n, token: 'tok-' + n, allowedApps: ['cycle'], hasPassword: true })), name);
    await page.goto(base + '/cycle/', { waitUntil: 'load' });
    await sleep(700);
    const v = {
      page,
      text: () => page.evaluate(() => document.body.innerText),
      // Clicks the visible button with this text in the topmost dialog, or on the page when none is open
      click: async t => {
        await page.evaluate(label => {
          const open = [...document.querySelectorAll('dialog[open]')];
          const hit = [...(open.pop() || document).querySelectorAll('button')].find(b => b.offsetParent !== null && b.textContent.trim() === label);
          if (!hit) throw new Error('no button ' + label);
          hit.click();
        }, t);
        await sleep(450);
      },
      wait: t => page.waitForFunction(x => document.body.innerText.includes(x), { timeout: 8000 }, t).then(() => true, () => false),
      settings: async () => { await page.click('#settingsBtn'); await sleep(600); },
      focus: async () => { await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await sleep(700); },
      fits: () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      shot: async n => { if (shots) await page.screenshot({ path: path.join(shots, n + '.png') }); }
    };
    return v;
  }
  try {
    await api('holly', 'enable');
    await api('holly', 'push', { records: sample() });
    await (part === 'main' ? mainFlow() : leaveFlow());
    check(!errors.length, 'no page errors ' + errors.join(' | '));
  } finally {
    await browser.close();
  }

  async function mainFlow() {
    const [holly, sam] = await Promise.all([visitor('holly'), visitor('sam')]);

    // Owner: needs backup first, then invites
    await holly.settings();
    check(await holly.wait('Turn on server backup first'), 'the owner is told to turn on backup');
    await holly.click('Turn on server backup');
    await holly.click('Turn on backup');
    check(await holly.wait('Share with a partner'), 'then can share');
    await holly.click('Share with a partner');
    const boxes = () => holly.page.$$eval('[data-share]', l => l.map(i => (i.checked ? '1' : '0') + (i.disabled ? 'x' : '')).join());
    check(await boxes() === '0,0,0,0x,0', 'every switch starts off, reasons wait for declines');
    await holly.click('Send invite');
    check(await holly.wait('Enter your partner’s username.'), 'an empty username is explained in the sheet');
    await holly.page.evaluate(() => document.querySelector('[data-share="declines"]').click());
    await holly.page.evaluate(() => document.querySelector('[data-share="decline_reasons"]').click());
    await holly.page.evaluate(() => document.querySelector('[data-share="declines"]').click());
    check(await boxes() === '0,0,0,0x,0', 'turning declines off turns reasons off');
    await holly.page.type('dialog[open]:last-of-type input[type="text"]', 'sam');
    await holly.shot('owner-invite');
    await holly.click('Send invite');
    check(await holly.wait('Waiting for sam to accept'), 'the invite waits');

    // Partner without a tracker of their own
    check((await sam.text()).includes('Step 1 of 6') && !(await sam.text()).includes('holly'), 'the partner starts on first-run setup');
    await sam.focus();
    check(await sam.wait('holly wants to share their cycle with you'), 'the invite appears');
    await sam.shot('partner-invite');
    await sam.click('Accept');
    check(await sam.wait('Day 11') && !(await sam.text()).includes('Step 1'), 'accepting opens the shared calendar in place of setup');
    let t = await sam.text();
    check(t.includes('Next period likely') && !/Luteal|Follicular|ovulation|Intimacy|Declined|Mood/i.test(t.split('Shared by')[0]), 'only periods and predictions are shown');
    check(await sam.page.$$eval('#partnerRoot .day.logged', l => l.length) > 0 && await sam.page.$('#partnerRoot [class*="ph-"]') === null, 'logged days show, without phase tints');
    await sam.shot('partner-basic');
    const openDay = n => sam.page.evaluate(num => {
      const label = new Date(num + 'T12:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
      const find = () => [...document.querySelectorAll('#partnerRoot .day')].find(b => (b.getAttribute('aria-label') || '').startsWith(label));
      if (!find()) document.querySelector('#partnerRoot [aria-label="Previous month"]').click();
      find().click();
    }, n);

    // Owner widens it; the partner sees it at the next check
    await holly.focus();
    check(await holly.wait('Sharing with sam.'), 'the owner sees it was accepted');
    await holly.click('Change what they see');
    await holly.page.evaluate(() => ['phases', 'intimacy', 'declines', 'decline_reasons', 'notes'].forEach(k => document.querySelector(`[data-share="${k}"]`).click()));
    await holly.click('Save');
    check(await holly.wait('decline reasons, day and period notes.'), 'the owner sees what is shared');
    await holly.page.evaluate(() => document.querySelector('.sheet-body').scrollTo(0, 99999));
    await holly.page.evaluate(() => [...document.querySelectorAll('h3')].find(h => h.textContent === 'Partner sharing').scrollIntoView());
    await holly.shot('owner-settings');
    await sam.focus();
    check(await sam.wait('Follicular phase') && await sam.page.$('#partnerRoot [class*="ph-"]') !== null, 'phases appear');
    await sam.page.evaluate(() => scrollTo(0, 0));
    await sam.shot('partner-all');
    await openDay(daysAgo(2));
    await sleep(200);
    t = await sam.page.$eval('dialog[open]', d => d.innerText);
    check(t.includes('Declined (partner): NEWREASON') && !/Mark|Remove|Save/.test(t) && await sam.page.$('dialog[open] textarea') === null, 'a day opens read-only with its decline');
    await sam.shot('partner-day');
    await sam.click('Close');
    await openDay(daysAgo(1));
    await sleep(200);
    check(/Intimacy: Oral[\s\S]*Note: DAYNOTE/.test(await sam.page.$eval('dialog[open]', d => d.innerText)), 'and with intimacy and the note');
    await sam.click('Close');
    check(!/\b(null|undefined|NaN)\b/.test(await holly.text() + await sam.text()), 'no stray values in the text');
    check(await sam.fits() && await holly.fits(), 'nothing is wider than the phone');

    // Nothing is kept on the partner's device
    const kept = await sam.page.evaluate(async () => {
      const stores = await Promise.all(CycleStore.storeNames.map(n => CycleStore.getAll(n)));
      const cached = [];
      for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) cached.push(r.url);
      return JSON.stringify([stores, Object.assign({}, localStorage), cached.filter(u => u.includes('/api/'))]);
    });
    check(!/DAYNOTE|NEWREASON|holly|start_date|cycle\.php/.test(kept), 'nothing shared is stored on the partner’s device');

    // Switching between calendars
    await sam.click('My cycle');
    check((await sam.text()).includes('Step 1 of 6') && !(await sam.text()).includes('Day 11'), 'My cycle goes to their own setup');
    await sam.focus();
    check((await sam.text()).includes('Step 1 of 6'), 'and stays there after a check');
    await sam.click('holly’s cycle');
    check(await sam.wait('Day 11'), 'and back');

    // Offline keeps the open copy; stopping closes it
    await sam.page.setOfflineMode(true);
    await sam.focus();
    await sam.page.setOfflineMode(false);
    check((await sam.text()).includes('Day 11'), 'losing the connection keeps the open calendar');
    await holly.click('Stop sharing');
    await holly.click('Stop sharing');
    check(await holly.wait('Share with a partner'), 'the owner stops sharing');
    await sam.focus();
    t = await sam.text();
    check(t.includes('holly is no longer sharing with you') && t.includes('Step 1 of 6') && !t.includes('Day 11'), 'the partner’s view closes');
    check(await sam.page.$eval('#partnerRoot', e => e.hidden && e.childElementCount === 0), 'and its content is gone');

  }

  // The partner leaves; then another profile signs in on the partner's device
  async function leaveFlow() {
    const sam = await visitor('sam');
    await api('holly', 'share_invite', { username: 'sam', shows: {} });
    await sam.focus();
    await sam.click('Accept');
    await sam.wait('Day 11');
    await sam.click('Stop viewing holly’s cycle');
    await sam.click('Stop viewing');
    check((await api('holly', 'share_status')).data.sharing === null && (await sam.text()).includes('You stopped viewing'), 'the partner can leave');
    await api('holly', 'share_invite', { username: 'sam', shows: {} });
    await sam.focus();
    await sam.click('Accept');
    await sam.wait('Day 11');
    await sam.page.evaluate(() => {
      localStorage.setItem('webappsuite_profile_session', JSON.stringify({ username: 'eve', token: 'tok-eve', allowedApps: ['cycle'] }));
      dispatchEvent(new CustomEvent('suite-profile-changed', { detail: {} }));
    });
    await sleep(500);
    check(await sam.page.$eval('#partnerRoot', e => e.hidden && !e.textContent) && await sam.page.$eval('#shareBar', e => !e.textContent), 'signing in as someone else clears the shared calendar');
  }
});
