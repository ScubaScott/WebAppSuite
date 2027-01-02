// Sharing test for Movies (dev tool, never deployed): two accounts in separate browsers, and a visitor with only a link
// (see harness.js for what it needs).
//   node tools/movies-tests/social.test.js [screenshot folder]
const { start, sleep } = require('./harness.js');

start({ port: 8088, shots: process.argv[2] }, async ({ check, visitor, runPhp, answers, APP }) => {
  const unit = runPhp('social.test.php');
  const [a, b] = await Promise.all([visitor(), visitor()]);
  const go = async (d, hash) => { await d.page.evaluate(h => { location.hash = h; }, hash); await sleep(300); };
  /** Waits until the page (or an open dialog) says something; false when it never does. */
  const says = (d, text, sel = '#view') => d.page.waitForFunction((t, s) => [...document.querySelectorAll(s)].some(e => e.innerText.includes(t)), { timeout: 8000 }, text, sel).then(() => true, () => false);
  /** Answers the open dialog, typing first when it asks for text. */
  const answer = async (d, button, text) => {
    await d.page.waitForSelector('dialog[open]', { timeout: 8000 });
    if (text !== undefined) { await d.page.$eval('dialog[open] input', e => { e.value = ''; }); await d.page.type('dialog[open] input', text); }
    await d.click(button, 'dialog[open]');
  };
  const fresh = d => d.page.evaluate(async () => { await MovieSync.syncNow(); await MovieSocial.refresh(true); await MovieSocial.refresh(true); }).then(() => sleep(150));

  // The device already holds movies in the older database layout
  const old = await visitor();
  await old.page.evaluate(() => { location.href = '../media/tmdb-none.txt'; });
  await sleep(300);
  await old.page.evaluate(() => new Promise((done, bad) => {
    indexedDB.deleteDatabase('movies').onsuccess = () => {
      const req = indexedDB.open('movies', 1);
      req.onupgradeneeded = () => ['movies', 'lists', 'settings', 'info'].forEach(n => req.result.createObjectStore(n, { keyPath: 'id' }));
      req.onerror = bad;
      req.onsuccess = () => {
        const tx = req.result.transaction('movies', 'readwrite');
        tx.objectStore('movies').put({ id: 'x1', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', deleted: false, tmdb_id: null, title: 'Old Keeper', year: 1999, cast: [], watches: [], want: true, list_ids: [], note: '' });
        tx.oncomplete = () => { req.result.close(); done(); };
      };
    };
  }));
  await old.page.goto(APP, { waitUntil: 'networkidle0' });
  check((await old.stored()).map(m => m.title).join() === 'Old Keeper' && await old.page.evaluate(() => MovieStore.isPersistent()), 'movies saved by the earlier version are still there');

  // Olive's movies and list
  await a.signIn('olive');
  await b.signIn('max');
  const ids = await a.page.evaluate(async () => {
    const list = await MovieApp.save('lists', { id: MovieStore.uuid(), created_at: MovieStore.now(), deleted: false, name: 'Scary ones' });
    const make = f => MovieApp.save('movies', Object.assign(MovieCore.emptyMovie(MovieStore.uuid(), MovieStore.now()), f));
    const big = await make({ tmdb_id: 10, title: 'The Big Test', note: 'My secret note', list_ids: [list.id], watches: [{ id: MovieStore.uuid(), date: '2026-12-25' }] });
    await make({ title: 'Home Video', want: true, list_ids: [list.id] });
    return { list: list.id, big: big.id };
  });

  // Sending a movie; the first share asks for a password
  await go(a, '#/movie/' + ids.big);
  await a.click('To a user');
  await answer(a, 'Send', 'max');
  check(await says(a, 'Set a password to share', 'dialog[open]'), 'a profile without a password is asked to set one');
  check(await a.page.$eval('dialog[open] input', e => e.type) === 'password', 'and it is hidden while typed');
  await a.shot('social-password');
  await answer(a, 'Next', 'popcorn');
  await answer(a, 'Set password', 'popcorm');
  check(await says(a, 'were not the same'), 'two different passwords change nothing');
  await a.click('To a user');
  await answer(a, 'Send', 'nobody');
  await answer(a, 'Next', 'popcorn');
  await answer(a, 'Set password', 'popcorn');
  check(await says(a, 'No one has that username'), 'an unknown username is explained');
  await a.click('To a user');
  await answer(a, 'Send', 'max');
  check(await says(a, 'Sent to max'), 'the movie is sent');
  await a.shot('social-movie');

  // It waits for Max
  await go(b, '#/');
  await fresh(b);
  check(await says(b, '1 thing shared with you'), 'the main page says something waits');
  await b.shot('social-banner');
  await b.click('1 thing shared with you');
  check(await says(b, 'The Big Test') && await says(b, 'From olive') && !(await b.view()).includes('secret'), 'the movie waits, without the note');
  await b.shot('social-inbox');
  await b.click('Add to…');
  await answer(b, 'Want to watch');
  check(await says(b, 'Nothing is waiting') && await says(b, 'was added'), 'adding it empties the inbox');
  check((await b.stored()).some(m => m.tmdb_id === 10 && m.want && !m.note && !m.watches.length), 'and it is in Max\'s movies');

  // With the note this time
  await a.click('Include my notes');
  await a.click('To a user');
  await answer(a, 'Send', 'max');
  await says(a, 'Sent to max');
  await fresh(b);
  check(await says(b, 'My secret note') && await says(b, 'already have'), 'with the switch on the note travels, and a movie Max has is recognised');
  await b.click('Dismiss');
  check(await says(b, 'Nothing is waiting'), 'it can be dismissed');

  // A list
  await go(a, '#/list/' + ids.list);
  await a.click('Invite someone');
  await answer(a, 'Invite', 'max');
  check(await says(a, 'Invited max') && await says(a, 'max · invited'), 'the list shows who is invited');
  await fresh(b);
  check(await says(b, 'Scary ones') && await says(b, 'wants to share this list'), 'the invitation arrives on the open page');
  await b.click('Join');
  check(await says(b, 'Set a password to share', 'dialog[open]'), 'joining needs a password too');
  await answer(b, 'Next', 'butter');
  await answer(b, 'Set password', 'butter');
  check(await says(b, 'is now under Lists'), 'Max joins');
  await go(b, '#/lists');
  check(await says(b, 'Shared with me') && await says(b, '2 movies'), 'the list is under Lists');
  await b.shot('social-lists');
  await b.page.evaluate(() => [...document.querySelectorAll('#view a')].find(x => x.textContent.includes('Scary ones')).click());
  const shared = async () => { await sleep(300); return b.view(); };
  check(/olive has watched it · in my movies/.test(await shared()) && /olive wants to watch it/.test(await shared()) && !(await shared()).includes('secret'), 'it shows watched or want to watch, without notes');
  await b.shot('social-shared');
  check(!await b.overflow(), 'nothing is cut off at phone width');

  // Live, and the notes switch
  await fresh(a);
  check(await says(a, 'max · can see it'), 'Olive sees that Max joined');
  await a.click('Include my notes', '.person');
  await sleep(600);
  await a.page.evaluate(async list => { await MovieApp.save('movies', Object.assign(MovieCore.emptyMovie(MovieStore.uuid(), MovieStore.now()), { title: 'Added Later', want: true, list_ids: [list] })); await MovieSync.syncNow(); }, ids.list);
  await fresh(b);
  check(await says(b, 'Added Later') && await says(b, 'My secret note'), 'a later change and the switched-on notes show on the open list');
  await a.shot('social-list');
  await b.page.evaluate(() => [...document.querySelectorAll('.result')].find(r => r.textContent.includes('Added Later')).click());
  await answer(b, 'Watched');
  check(await says(b, 'was added to your movies') && (await b.stored()).some(m => m.title === 'Added Later' && !m.list_ids.length), 'a movie from it can be added to my own');
  await b.page.evaluate(() => [...document.querySelectorAll('.result')].find(r => r.textContent.includes('Added Later')).click());
  await sleep(300);
  await b.click('Back');
  check((await shared()).includes('view only'), 'Back from a movie returns to the shared list');

  // Offline it is still there
  await b.page.setOfflineMode(true);
  await go(b, '#/lists');
  check(await says(b, 'Scary ones'), 'the shared list shows offline');
  await b.page.setOfflineMode(false);

  // The web link, opened by someone without an account
  await a.click('Create a link');
  await a.page.waitForSelector('input[readonly]');
  const url = await a.page.$eval('input[readonly]', e => e.value);
  await a.shot('social-link');
  const anon = await visitor();
  const open = async () => { await anon.page.goto(url, { waitUntil: 'networkidle0' }); return anon.view(); };
  let text = await open();
  check(/Scary ones/.test(text) && /3 movies/.test(text) && /The Big Test/.test(text) && /not endorsed/.test(text), 'the link shows the list and credits TMDB');
  check(!/secret|2026|olive/i.test(text), 'without notes, watch dates or whose it is');
  check(await anon.page.$eval('meta[name=robots]', e => e.content.includes('noindex')) && !await anon.overflow(), 'it is kept out of search engines and fits a phone');
  await anon.shot('social-page');
  await a.page.evaluate(() => [...document.querySelectorAll('.check')].pop().click());
  await sleep(600);
  check((await open()).includes('My secret note'), 'notes show once switched on for the link');
  await a.click('Turn off this link');
  await answer(a, 'Turn off link');
  await says(a, 'The link is off');
  text = await open();
  check(text.includes('not working any more') && !text.includes('The Big Test'), 'a link that is off shows nothing');

  // Removing Max
  await a.click('Remove', '.person');
  await answer(a, 'Remove');
  await sleep(600);
  await fresh(b);
  check(!(await b.view()).includes('Scary ones') && !(await b.page.evaluate(async () => JSON.stringify(await MovieStore.getAll('shared')))).includes('Scary ones'), 'a removed member loses the list, also on the device');

  check(!answers.some(t => t.includes('secret-test-token')), 'the TMDB token never appears');
  const php = await unit;
  console.log(php.out.trim());
  check(php.ok, 'PHP sharing tests');
});
