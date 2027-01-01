// Sync test for Movies (dev tool, never deployed): separate visitors play separate devices (see harness.js for what it needs).
//   node tools/movies-tests/sync.test.js [screenshot folder]
const { start, sleep, SEARCH } = require('./harness.js');

start({ port: 8084, shots: process.argv[2] }, async ({ check, visitor, servers, runPhp, answers, errors }) => {
  const unit = runPhp('sync.test.php');
  const state = d => d.page.evaluate(() => MovieSync.state());
  /** Syncs until nothing waits. */
  const settle = async d => {
    for (let i = 0; i < 5; i++) {
      await d.page.evaluate(() => MovieSync.syncNow());
      const s = await state(d);
      if (s.status === 'idle' && !s.pending) return;
      if (s.status !== 'idle' && s.status !== 'syncing') errors.push('sync ' + s.status + ' ' + s.message);
    }
  };
  const make = (d, title, fields) => d.page.evaluate(async (t, f) => {
    const m = await MovieApp.save('movies', Object.assign(MovieCore.emptyMovie(MovieStore.uuid(), MovieStore.now()),
      { title: t, watches: [{ id: MovieStore.uuid(), date: MovieCore.thisMinute() }] }, f));
    return m.id;
  }, title, fields || {});
  const change = (d, id, fields) => d.page.evaluate((i, f) => MovieApp.save('movies', Object.assign({}, MovieApp.data.movies.find(m => m.id === i), f)), id, fields);
  const titles = d => d.page.evaluate(() => MovieApp.data.movies.filter(m => !m.deleted).map(m => m.title).sort().join());
  const field = (d, id, key) => d.page.evaluate((i, k) => MovieApp.data.movies.find(m => m.id === i)[k], id, key);

  const [a, b] = await Promise.all([visitor(), visitor()]);

  // Movies made before signing in, on two devices
  const list = d => d.page.evaluate(async () => (await MovieApp.save('lists', { id: MovieStore.uuid(), created_at: MovieStore.now(), deleted: false, name: 'Favorites' })).id);
  const home = await make(a, 'Home Video');
  await make(a, 'The Big Test', { tmdb_id: 10, note: 'From A', list_ids: [await list(a)] });
  await sleep(20);
  await make(b, 'The Big Test', { tmdb_id: 10, note: 'From B', list_ids: [await list(b)] });
  await a.signIn('holly');
  await settle(a);
  check((await state(a)).pending === 0 && (await a.view()).includes('Up to date'), 'everything made while signed out is sent');
  await a.shot('sync-settings');
  await b.signIn('holly');
  await settle(b);
  await settle(a);
  await settle(b);
  check(await titles(a) === 'Home Video,The Big Test' && await titles(b) === await titles(a), 'both devices have every movie, and the same movie once: ' + await titles(b));
  const merged = d => d.page.evaluate(() => {
    const m = MovieApp.data.movies.find(x => !x.deleted && x.tmdb_id === 10);
    return JSON.stringify([m.id, m.watches.length, m.note, m.list_ids, MovieApp.liveLists().map(l => l.id)]);
  });
  check(await merged(a) === await merged(b) && (await merged(a)).includes('From A\\nFrom B') && JSON.parse(await merged(a))[1] === 2 && JSON.parse(await merged(a))[4].length === 1, 'joined with both dates, both notes and one list');

  // The later edit wins; deletes and the sort choice travel
  await change(a, home, { note: 'A' });
  await sleep(20);
  await change(b, home, { note: 'B' });
  await settle(b);
  await settle(a);
  check(await field(a, home, 'note') === 'B' && await field(b, home, 'note') === 'B', 'the later edit wins on both');
  await a.page.evaluate(() => MovieApp.save('settings', Object.assign({}, MovieApp.data.settings, { view: 'list', deleted: false })));
  await b.click('Back');
  await settle(a);
  await settle(b);
  check(await b.page.$eval('.view-switch [aria-pressed="true"]', e => e.textContent) === '☰ List', 'the view choice arrives on the open page');

  // A record arriving while the other device types a search, or fills in a form
  await b.fill(SEARCH, 'zebra');
  await b.page.focus(SEARCH);
  const zebra = await make(a, 'Zebra');
  await settle(a);
  await settle(b);
  check(await b.count('.movie') === 1 && await b.page.evaluate(s => document.activeElement === document.querySelector(s) && document.activeElement.value === 'zebra', SEARCH), 'a movie arrives without disturbing the search');
  await b.openFirst();
  await b.fill('textarea', 'Typing this');
  await change(a, zebra, { deleted: true });
  await settle(a);
  await settle(b);
  check(await b.page.$eval('textarea', e => e.value) === 'Typing this', 'a delete elsewhere leaves the open form alone');
  await b.click('Save');
  await settle(b);
  await settle(a);
  check(await field(a, zebra, 'note') === 'Typing this' && (await titles(a)).includes('Zebra'), 'and saving the form keeps the movie');
  await change(a, zebra, { deleted: true });
  await settle(a);
  await settle(b);
  check(!(await titles(b)).includes('Zebra'), 'a delete reaches the other device');

  // Two tabs on one device do not lose each other's unsent changes
  const tab = await a.page.browserContext().newPage();
  await a.page.setOfflineMode(true);
  await tab.goto(a.page.url().split('#')[0], { waitUntil: 'networkidle0' });
  await tab.setOfflineMode(true);
  await make(a, 'Tab one');
  await tab.evaluate(() => MovieApp.save('movies', Object.assign(MovieCore.emptyMovie(MovieStore.uuid(), MovieStore.now()), { title: 'Tab two', want: true })));
  await a.page.evaluate(() => MovieSync.syncNow());
  check((await state(a)).status === 'offline' && (await state(a)).pending === 2, 'changes made offline wait, from both tabs');
  await tab.close();
  await a.page.setOfflineMode(false);
  await settle(a);
  await settle(b);
  check((await titles(b)).includes('Tab one,Tab two'), 'and are all sent later');

  // Another profile on the same device
  await a.page.evaluate(() => { location.hash = '#/settings'; });
  await sleep(200);
  await a.click('Sign out');
  await a.click('Sign out', 'dialog');
  await make(a, 'Unsent');
  await a.signIn('ivy');
  await a.page.waitForFunction(() => document.querySelector('dialog[open]'));
  check((await a.page.$eval('dialog[open]', e => e.innerText)).includes('1 change has not reached the server'), 'a different profile is warned about unsent changes');
  await a.shot('sync-replace');
  await a.click('Cancel', 'dialog');
  check((await titles(a)).includes('Unsent') && (await a.view()).includes('Sync is paused'), 'saying no keeps the movies and pauses sync');
  await a.click('Back');
  check((await a.view()).includes('Sync is paused'), 'the main page says so too');
  await a.page.reload({ waitUntil: 'networkidle0' });
  await a.click('Remove and continue', 'dialog');
  await a.page.waitForFunction(() => MovieSync.state().status === 'idle');
  check(await titles(a) === '' && await a.count('.movie') === 0, 'saying yes empties the device');
  await make(a, 'Ivy only');
  await settle(a);
  await settle(b);
  check(!(await titles(b)).includes('Ivy') && !(await titles(a)).includes('Home'), 'the profiles stay apart');

  const php = await unit;
  console.log(php.out.trim());
  check(php.ok, 'PHP sync tests');
  check(!answers.some(t => t.includes('secret-test-token')), 'the TMDB token never appears');
});
