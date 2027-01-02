// Movies sharing between users v1.0: movies sent to you, lists others share with you (view only), who your own lists are
// shared with, and their web links. What the server says is kept in the "shared" store for reading offline, apart from your
// own records; anything no longer shared goes at the next refresh.
const MovieSocial = (function () {
  'use strict';
  const { el, button, data, save, go } = MovieApp;

  const EMPTY = { offers: [], invites: [], joined: [], members: [] };
  const FRESH_MS = 120000;
  let saved = null;                      // { id: 'social', username, social }
  let fetchedAt = 0;
  let fetching = null;

  const me = () => { const u = MovieApp.sessionUser(); return u && u.token ? u.username : null; };
  const current = () => (saved && me() && saved.username === me() ? saved.social : EMPTY);
  const count = () => current().offers.length + current().invites.length;

  /** Asks the server again (at most every two minutes unless forced) and redraws when something changed. Never rejects. */
  function refresh(force) {
    if (fetching) return fetching;
    const username = me();
    if (!username) {
      if (saved) { saved = null; MovieStore.remove('shared', 'social'); }
      return Promise.resolve();
    }
    if (!force && saved && saved.username === username && Date.now() - fetchedAt < FRESH_MS) return Promise.resolve();
    fetching = (async () => {
      try {
        const { offers, invites, joined, members } = await MovieSync.call('social');
        if (me() !== username) return;
        fetchedAt = Date.now();
        const next = { id: 'social', username, social: { offers, invites, joined, members } };
        if (JSON.stringify(next) === JSON.stringify(saved)) return;
        saved = next;
        await MovieStore.put('shared', saved, { remote: true });
        MovieApp.socialChanged();
      } catch (e) { /* the saved copy stays */ } finally {
        fetching = null;
      }
    })();
    return fetching;
  }

  /**
   * Runs one sharing action on the server, then refreshes. A profile without a password is offered to set one first.
   * Resolves the answer, or null when that was declined.
   */
  async function act(action, json) {
    try {
      const result = await MovieSync.call(action, { json });
      if (fetching) await fetching;      // one that began before this change does not count
      await refresh(true);
      return result;
    } catch (err) {
      if (!(err.data && err.data.passwordRequired)) throw err;
      if (!await setPassword()) return null;
      return act(action, json);
    }
  }

  async function setPassword() {
    const first = await SuiteDialog.prompt('Without one, anyone who types your profile name could see what is shared. You will use it to sign in to all the suite apps.',
      { title: 'Set a password to share', type: 'password', placeholder: 'At least 3 characters', confirmLabel: 'Next' });
    if (first === null) return false;
    const again = await SuiteDialog.prompt('', { title: 'Type it again', type: 'password', confirmLabel: 'Set password' });
    if (again === null) return false;
    if (first.trim() !== again.trim()) throw new Error('The two passwords were not the same. Nothing was changed.');
    await SuiteProfile.setPassword(first);
    return true;
  }

  /** Runs work, showing what goes wrong in a status line. */
  async function trying(status, work) {
    status.textContent = 'Working…';
    try { status.textContent = (await work()) || ''; } catch (err) { status.textContent = err.message; }
  }

  const askUsername = (title, confirmLabel) => SuiteDialog.prompt('Type their profile name exactly.', { title, placeholder: 'Profile name', maxLength: 50, confirmLabel })
    .then(name => (name || '').trim());

  /** Puts waiting changes on the server first: it can only share what it has. */
  async function sendChanges() {
    await MovieSync.syncNow();
    const s = MovieSync.state();
    if (s.status !== 'idle') throw new Error(s.message || 'Sync is not working right now. See Settings.');
  }

  /* -------------------------------------------------------- a movie to a user */

  async function sendMovie(id, notes, status) {
    if (!me()) { status.textContent = 'Sign in under the gear to send to a user.'; return; }
    const username = await askUsername('Send to a user', 'Send');
    if (!username) return;
    await trying(status, async () => {
      await sendChanges();
      const sent = await act('send', { movie_id: id, username, notes });
      return sent && 'Sent to ' + sent.sentTo + '. It waits in their Movies app.';
    });
  }

  /* ------------------------------------------------------ sharing a list */

  /** The cards of one of the user's lists: people who can see it, and its web link. */
  function listCards(list) {
    const box = el('div', { class: 'stack' });
    if (!me()) {
      box.append(el('section', { class: 'card' }, el('h3', { text: 'Share with people' }),
        el('p', { class: 'muted', text: 'Sign in under the gear to share this list with other users or by web link.' })));
      return { node: box, draw() {} };
    }
    const people = el('div', { class: 'stack' });
    const peopleStatus = el('p', { class: 'muted', role: 'status' });
    const link = el('div', { class: 'stack' });
    const linkStatus = el('p', { class: 'muted', role: 'status' });
    let linkState = null;                // { token, notes } once known

    const notesSwitch = (on, onchange) => el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: on, onchange: e => onchange(e.target.checked) }), 'Include my notes');

    function drawPeople() {
      people.textContent = '';
      people.append(...current().members.filter(m => m.listId === list.id).map(m => el('div', { class: 'person' },
        el('div', { class: 'row' }, el('span', { class: 'grow' }, el('strong', { text: m.username }), el('span', { class: 'muted small', text: m.joined ? ' · can see it' : ' · invited' })),
          button('Remove', async () => {
            const ok = await SuiteDialog.confirm('They will no longer see this list.', { title: 'Remove ' + m.username + '?', confirmLabel: 'Remove', danger: true });
            if (ok) trying(peopleStatus, async () => { await act('remove_member', { list_id: list.id, username: m.username }); });
          })),
        notesSwitch(m.notes, on => trying(peopleStatus, async () => {
          try { await act('invite', { list_id: list.id, username: m.username, notes: on }); } finally { drawPeople(); }
        })))));
    }

    async function invite() {
      const username = await askUsername('Share ' + list.name, 'Invite');
      if (!username) return;
      await trying(peopleStatus, async () => {
        await sendChanges();
        // Someone already on the list keeps their notes setting
        const have = current().members.find(m => m.listId === list.id && m.username.toLowerCase() === username.toLowerCase());
        if (have) return have.username + ' is already on this list.';
        const done = await act('invite', { list_id: list.id, username, notes: false });
        return done && 'Invited ' + done.invited + '. They can join from their Movies app.';
      });
    }

    const setLink = notes => trying(linkStatus, async () => {
      try {
        await sendChanges();
        linkState = (await act('link_set', { list_id: list.id, notes })) || linkState;
      } finally { drawLink(); }
    });

    function drawLink() {
      link.textContent = '';
      if (!linkState) return;
      if (!linkState.token) {
        link.append(el('p', { class: 'muted', text: 'Anyone with the link can see this list, without signing in. It shows your later changes.' }), button('Create a link', () => setLink(false)));
        return;
      }
      const url = new URL('share.html?t=' + linkState.token, location.href.split('#')[0]).href;
      link.append(el('input', { readonly: true, value: url, 'aria-label': 'Link to this list', onfocus: e => e.target.select() }),
        notesSwitch(linkState.notes, setLink),
        MovieShare.sendButtons(list.name, () => list.name + '\n' + url, linkStatus),
        button('Turn off this link', async () => {
          const ok = await SuiteDialog.confirm('Anyone who has it will no longer see the list.', { title: 'Turn off the link?', confirmLabel: 'Turn off link', danger: true });
          if (ok) trying(linkStatus, async () => { linkState = await act('link_revoke', { list_id: list.id }); drawLink(); return 'The link is off.'; });
        }, 'btn--danger'));
    }

    box.append(
      el('section', { class: 'card stack' }, el('h3', { text: 'Share with people' }),
        el('p', { class: 'muted', text: 'They see this list and your later changes to it, but cannot change it.' }),
        people, button('Invite someone', invite), peopleStatus),
      el('section', { class: 'card stack' }, el('h3', { text: 'Web link' }), link, linkStatus));
    drawPeople();
    trying(linkStatus, async () => { linkState = await MovieSync.call('link_get', { query: 'list_id=' + encodeURIComponent(list.id) }); drawLink(); });
    return { node: box, draw: drawPeople };
  }

  /* --------------------------------------------------- what others share */

  const posterPath = m => (MovieTmdb.infos.get(m.tmdb_id) || {}).poster_path;
  const castText = m => MovieCore.castOf(m, MovieTmdb.infos.get(m.tmdb_id)).join(', ');
  const openMine = have => go('#/movie/' + have.id);

  /** A note on the main page when something waits for an answer. */
  function banner() {
    const n = count();
    return n ? el('a', { class: 'btn btn--wide banner', href: '#/inbox', text: n + (n === 1 ? ' thing' : ' things') + ' shared with you' }) : '';
  }

  function renderInbox(view) {
    const box = el('div', { class: 'stack' });
    const status = el('p', { class: 'muted', role: 'status' });

    function offer(o) {
      const have = MovieCore.duplicate(data.movies, o.movie);
      const gone = () => act('answer', { sender: o.senderId, movie_id: o.movieId });
      return el('section', { class: 'card stack' },
        el('div', { class: 'picked' }, MovieApp.poster(o.movie.title, posterPath(o.movie), 'w154'),
          el('div', { class: 'stack' }, el('h3', { text: MovieCore.titleYear(o.movie) }), el('p', { text: castText(o.movie) }),
            el('p', { class: 'muted', text: 'From ' + o.from }), el('p', { class: 'pre', text: o.movie.note ? '“' + o.movie.note + '”' : '' }))),
        have ? el('p', { class: 'muted', text: 'You already have this movie.' }) : '',
        el('div', { class: 'toolbar' },
          have ? button('Open mine', () => openMine(have)) : button('Add to…', async () => {
            // Kept on this device first, so nothing is lost if the answer does not reach the server
            const added = await MovieAdd.add(o.movie, { note: o.movie.note ? 'From ' + o.from + ': ' + o.movie.note : '' });
            if (added) { draw(); trying(status, async () => { await gone(); return MovieCore.titleYear(o.movie) + ' was added.'; }); }
          }, 'btn--primary'),
          button(have ? 'Dismiss' : 'No thanks', () => trying(status, async () => { await gone(); }))));
    }

    const invitation = i => el('section', { class: 'card stack' }, el('h3', { text: i.name }), el('p', { class: 'muted', text: i.owner + ' wants to share this list with you.' }),
      el('div', { class: 'toolbar' },
        button('Join', () => trying(status, async () => (await act('join', { owner: i.ownerId, list_id: i.listId, accept: true })) && i.name + ' is now under Lists.'), 'btn--primary'),
        button('No thanks', () => trying(status, async () => { await act('join', { owner: i.ownerId, list_id: i.listId, accept: false }); }))));

    function draw() {
      const social = current();
      box.textContent = '';
      box.append(...social.offers.map(offer), ...social.invites.map(invitation));
      if (!count()) box.append(el('p', { class: 'empty', text: 'Nothing is waiting.' }));
    }

    view.append(el('h2', { text: 'Shared with you' }), status, box);
    draw();
    MovieTmdb.ensure(current().offers.map(o => o.movie.tmdb_id)).then(changed => { if (changed) draw(); });
    return { onSocial: draw };
  }

  /** The part of the Lists screen about other people's lists. */
  function listsSection() {
    const { joined } = current();
    return [banner(), joined.length ? el('h2', { text: 'Shared with me' }) : '',
      joined.length ? el('div', { class: 'stack' }, joined.map(j => el('a', { class: 'card row', href: '#/shared/' + j.ownerId + '_' + j.listId },
        el('span', { class: 'grow' }, el('strong', { text: j.name }), el('span', { class: 'muted small', text: ' · from ' + j.owner })),
        el('span', { class: 'muted', text: j.movies.length + (j.movies.length === 1 ? ' movie' : ' movies') })))) : ''].filter(Boolean);
  }

  /** Someone else's list, view only. Tapping a movie offers to add it to the user's own, or opens theirs. */
  function renderShared(view, id) {
    const [ownerId, listId] = id.split('_');
    const find = () => current().joined.find(j => String(j.ownerId) === ownerId && j.listId === listId);
    const box = el('div', { class: 'stack' });
    const status = el('p', { class: 'muted', role: 'status' });

    async function pick(m) {
      const have = MovieCore.duplicate(data.movies, m);
      if (have) { openMine(have); return; }
      if (await MovieAdd.add(m)) { status.textContent = MovieCore.titleYear(m) + ' was added to your movies.'; draw(); }
    }

    function draw() {
      const list = find();
      box.textContent = '';
      if (!list) { box.append(el('p', { class: 'empty', text: 'This list is not shared with you any more.' })); return; }
      box.append(el('h2', { text: list.name }), el('p', { class: 'muted', text: 'From ' + list.owner + ' · view only. Tap a movie to add it to yours.' }),
        status,
        el('div', { class: 'results' }, MovieAdd.rows(list.movies.map(m => Object.assign({ poster_path: posterPath(m) }, m)), pick, m => [castText(m),
          list.owner + (m.watched ? ' has watched it' : ' wants to watch it') + (MovieCore.duplicate(data.movies, m) ? ' · in my movies' : ''),
          m.note ? '“' + m.note + '”' : ''].filter(Boolean).join('\n'))),
        list.movies.length ? '' : el('p', { class: 'empty', text: 'No movies in this list yet.' }),
        button('Leave this list', async () => {
          const ok = await SuiteDialog.confirm('You will no longer see it unless ' + list.owner + ' invites you again.', { title: 'Leave ' + list.name + '?', confirmLabel: 'Leave list', danger: true });
          if (ok) trying(status, async () => { await act('join', { owner: list.ownerId, list_id: list.listId, accept: false }); MovieApp.back(); });
        }, 'btn--danger'));
    }

    view.append(box);
    draw();
    const list = find();
    if (list) MovieTmdb.ensure(list.movies.map(m => m.tmdb_id)).then(changed => { if (changed) draw(); });
    refresh(false);
    return { onSocial: draw, onInfo: draw };
  }

  /** Reads what was last known, so it shows before the server answers and while offline. */
  async function load() { saved = (await MovieStore.get('shared', 'social')) || null; }

  /** Forgets it in memory (another profile has taken over the device). */
  function forget() { saved = null; fetchedAt = 0; }

  MovieApp.screens.inbox = { render: renderInbox };
  MovieApp.screens.shared = { render: renderShared };
  return { load, forget, refresh, banner, sendMovie, listCards, listsSection };
})();
