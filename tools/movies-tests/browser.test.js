// End-to-end test for Movies at phone width (dev tool, never deployed), on the real PHP (see harness.js for what it needs).
//   node tools/movies-tests/browser.test.js [screenshot folder]
const { start, sleep, SEARCH } = require('./harness.js');

start({ port: 8080, shots: process.argv[2] }, async ({ check, visitor, servers, answers, runPhp, APP }) => {
  const unit = runPhp('tmdb.test.php');        // beside the browser

  /** Searching, adding, editing and sharing, then working offline. */
  async function mainFlow() {
    const { page, click, view, shot, fill, stored, count, openFirst, overflow, signIn, has } = await visitor();
    check(await page.$eval('#appsLink', e => !e.hidden) && (await view()).includes('No movies logged for'), 'starts on my movies, this year, empty');
    await signIn('holly');
    check((await view()).includes('not endorsed, certified, or otherwise approved by TMDB') && await page.$eval('.tmdb img', i => i.naturalWidth > 0), 'TMDB credit and logo');
    await shot('settings');
    await click('Back');

    await page.type(SEARCH, 'big');
    await page.waitForSelector('.result');
    check(await count('button.result') === 3 && (await view()).includes('<b>Big</b> Markup') && (await view()).includes('None of your movies match'), 'typing lists new movies, markup shown as text');
    await page.click('button.result');
    await sleep(200);
    check(await page.$eval('dialog .sd-title', e => e.textContent) === 'Add to…' && await page.$$eval('dialog .sd-btn', l => l.map(b => b.textContent).sort().join()) === 'Cancel,Want to watch,Watched', 'tapping a new movie asks');
    await shot('ask');
    await click('Cancel', 'dialog');
    check((await stored()).length === 0, 'no adds nothing');
    await page.click('button.result');
    await sleep(200);
    await click('Watched', 'dialog');
    await page.waitForFunction(() => document.querySelectorAll('.movie').length === 1);
    let m = (await stored())[0];
    check(Math.abs(new Date(m.watches[0].date) - Date.now()) < 120000 && m.watches[0].date.length === 16, 'yes adds it with this date and time');
    check(await count('button.result') === 0 && await count('.movie') === 1 && await page.$eval(SEARCH, e => e.value) === '', 'the search is cleared and the movie shows');
    await page.type(SEARCH, 'big');
    await page.waitForSelector('button.result');
    check(await count('button.result') === 2 && await count('.movie') === 1, 'searching again, it is mine and no longer new');
    await shot('searching');

    // Tapping an added movie opens the form
    await openFirst();
    await page.waitForFunction(() => document.querySelector('#view').innerText.includes('Ann One, Bob Two, Cy Three'));
    check(await page.$eval('input[type="datetime-local"]', e => e.value) === m.watches[0].date, 'an added movie opens with its date');
    await fill('textarea', 'Watched with Sam');
    await click('+ New list');
    await page.type('.sd-input', 'Favorites');
    await click('Add list');
    await page.select('select[aria-label="How exact is the date"]', 'year');
    await fill('input[aria-label="Year watched"]', '2999');
    await click('Save');
    check((await view()).includes('not in the future'), 'a future year is refused');
    await page.select('select[aria-label="How exact is the date"]', 'time');
    await shot('form');
    await click('Back');
    check((await page.$eval('dialog', e => e.innerText)).includes('Discard your changes?'), 'leaving unsaved changes asks');
    await click('Keep editing', 'dialog');
    check(await page.$eval('textarea', e => e.value) === 'Watched with Sam', 'and keeps them');
    await click('Save');
    m = (await stored())[0];
    check(m.list_ids.length === 1 && m.note === 'Watched with Sam', 'saved with its list and note');
    check(!JSON.stringify(m).includes('Ann One') && !JSON.stringify(m).includes('big.jpg'), 'TMDB details stay out of the record');
    check(await has('button.result') && await page.$eval(SEARCH, e => e.value) === 'big', 'saving returns to the same search');

    // Sharing text, captured from the phone's share menu
    await page.evaluate(() => { navigator.share = d => { window.shared = d.text; return Promise.resolve(); }; });
    await openFirst();
    await click('Share…');
    const plain = await page.evaluate(() => window.shared);
    check(plain.includes('The Big Test (1999)') && plain.includes('themoviedb.org/movie/10') && !plain.includes('Sam'), 'shared without the note');
    await click('Include my notes');
    await click('Share…');
    check((await page.evaluate(() => window.shared)).includes('Watched with Sam'), 'the note goes along when switched on');

    // Rewatch, then moving to want to watch
    await click('+ Watched it again');
    await click('Save');
    await fill(SEARCH, '');
    check((await page.$eval('.count', e => e.textContent)).startsWith('1 movie, 2 viewings in'), 'count with a rewatch, once the search is cleared');
    await openFirst();
    await click('Want to watch');
    await click('Save');
    await click('Cancel', 'dialog');
    check((await stored())[0].watches.length === 2, 'losing two watch dates asks first');
    await click('Save');
    await click('Remove dates', 'dialog');
    m = (await stored())[0];
    check(m.want && m.watches.length === 0, 'then moves it to want to watch');

    // Adding to want to watch from the watched tab
    await click('Want to watch');
    check(await count('.movie') === 1, 'want to watch');
    await click('Watched');
    await fill(SEARCH, 'sequel');
    await page.waitForSelector('button.result');
    await page.click('button.result');
    await sleep(200);
    await click('Want to watch', 'dialog');
    check((await stored()).some(x => x.tmdb_id === 11 && x.want && !x.watches.length), 'a movie can be added to want to watch');
    check(await page.$eval(SEARCH, e => e.value) === '' && await count('.movie') === 2, 'and its tab opens with the search cleared');
    await click('All');
    await page.waitForSelector('select[aria-label="Genre"]');
    await page.waitForFunction(() => [...document.querySelectorAll('option')].some(o => o.value === 'Action'));
    await page.select('select[aria-label="Genre"]', 'Action');
    check(await count('.movie') === 1, 'genre filter');
    await page.select('select[aria-label="Genre"]', '');
    await page.select('select[aria-label="Sort by"]', 'title');
    check((await page.$eval('.movie__title', e => e.textContent)).includes('Big Sequel') && await count('.movie') === 2, 'sort by title');
    check(!(await overflow()), 'no sideways scrolling');
    await shot('tiles');
    await click('☰ List');
    check(await count('.results .movie') === 2 && (await view()).includes('Ann One'), 'list with thumbnails and actors');
    check(!(await overflow()), 'no sideways scrolling in the list');
    await shot('list-view');

    // Lists: adding a movie already kept, and a new one
    await click('Lists');
    await click('Favorites1 movie');
    await click('+ Add a movie');
    await page.type(SEARCH, 'big');
    await page.waitForFunction(() => document.querySelectorAll('button.result').length === 3);
    await page.evaluate(() => [...document.querySelectorAll('button.result')].find(b => b.textContent.includes('Sequel')).click());
    await sleep(200);
    await click('Add to list', 'dialog');
    check((await stored()).find(x => x.tmdb_id === 11).list_ids.length === 1, 'a movie already kept can be put in the list');
    check(await page.$eval(SEARCH, e => e.value) === '' && (await view()).includes('Big Sequel (2004) was added.'), 'the list search is cleared and says so');
    await page.type(SEARCH, 'big');
    await page.waitForFunction(() => document.querySelectorAll('button.result').length === 3);
    await page.evaluate(() => [...document.querySelectorAll('button.result')].find(b => b.textContent.includes('Markup')).click());
    await sleep(200);
    await click('Watched', 'dialog');
    await click('Back');
    check(await count('.movie') === 3, 'a new one is added to the list');
    await shot('list');
    await click('Delete list');
    await click('Delete list', 'dialog');
    check((await stored()).length === 3, 'deleting a list keeps its movies');

    await page.evaluate(() => navigator.serviceWorker.ready);
    return { page, click, count, view, fill };
  }

  /** Signed out with typed-in movies, and the themes. */
  async function typedFlow() {
    const { page, click, view, shot, fill, stored, count, openFirst, signIn } = await visitor();
    await fill(SEARCH, 'Home');
    check((await view()).includes('Sign in to search'), 'new movies need sign-in');
    await click('Type it in myself');
    await fill('input[aria-label="Title"]', '');
    await click('Add movie');
    check((await view()).includes('Enter a title.'), 'a title is required');
    await fill('input[aria-label="Title"]', 'Home Video');
    await fill('input[aria-label="Top actors"]', 'Mum, Dad');
    await click('Add movie');
    await click('Watched', 'dialog');
    check(await count('.movie') === 1 && (await stored())[0].title === 'Home Video' && await page.$eval(SEARCH, e => e.value) === '', 'a typed movie is added');
    await openFirst();
    await fill('input[aria-label="Release year"]', '2001');
    await page.select('select[aria-label="How exact is the date"]', 'year');
    await fill('input[aria-label="Year watched"]', '2020');
    await click('Save');
    const m = (await stored())[0];
    check(m.year === 2001 && m.watches[0].date === '2020', 'its details and a date with only a year');
    await fill(SEARCH, 'mum');
    check(await count('.movie') === 1, 'search by actor looks past the year on show');
    await openFirst();
    await click('Delete movie');
    await click('Delete movie', 'dialog');
    check((await stored()).length === 0, 'delete');

    // Contrast of every text and background pair, both themes
    await signIn('ivy');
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
    await page.reload({ waitUntil: 'networkidle0' });
    check(await page.evaluate(() => document.documentElement.dataset.theme) === 'light', 'the theme is remembered');
    await shot('light');
  }

  const [main] = await Promise.all([mainFlow(), typedFlow()]);
  const php = await unit;
  console.log(php.out.trim());
  check(php.ok, 'PHP lookup tests');

  // TMDB down, then the whole network
  const { page, click, count, view, fill } = main;
  await page.goto(APP, { waitUntil: 'networkidle0' });
  check(await page.$eval('.view-switch [aria-pressed="true"]', e => e.textContent) === '☰ List' && await page.$eval('select[aria-label="Sort by"]', e => e.value) === 'title', 'the view and sort are remembered');
  servers[1].kill();
  await sleep(200);
  await page.type(SEARCH, 'zzz');
  await page.waitForFunction(() => document.querySelector('#view').innerText.includes('could not be reached'), { timeout: 15000 });
  check(true, 'a failed search says so');
  await sleep(1000);
  servers[0].kill();
  await sleep(300);
  await page.goto(APP, { waitUntil: 'load' });
  await sleep(500);
  await click('All');
  check(await count('.movie') === 3, 'opens offline with its movies');
  await fill(SEARCH, 'big test');
  await sleep(700);
  check(await count('.movie') === 1 && (await view()).includes('You appear to be offline'), 'searching my movies works offline');

  check(answers.length > 0 && !answers.some(a => a.includes('secret-test-token')), 'the token never reaches the browser');
});
