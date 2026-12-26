// Recipes sharing between users v1.6: recipes sent to you, cookbooks shared with you, and who is in your own.
// What the server says is kept in the "shared" store (and its pictures in "shared_photos") for reading offline. It is
// read-only and apart from your own records; anything no longer shared with you goes at the next refresh.
const RecipeSocial = (function () {
  'use strict';
  const { el, button, data, go } = RecipeApp;

  const EMPTY = { offers: [], invites: [], joined: [], mine: [] };
  const FRESH_MS = 30000;
  let saved = null;                      // { username, social }
  let fetchedAt = 0;
  let fetching = null;

  const signedIn = () => { const u = RecipeApp.sessionUser(); return u && u.token ? u : null; };
  const current = () => (saved && signedIn() && saved.username === signedIn().username ? saved.social : EMPTY);

  async function call(action, fields) {
    const user = signedIn();
    if (!user) throw new Error('Sign in under the gear first.');
    let res;
    try {
      res = await fetch('../api/recipes.php?action=' + action + (fields ? '' : '&token=' + encodeURIComponent(user.token)),
        fields ? { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + user.token }, body: JSON.stringify(Object.assign({ token: user.token }, fields)) }
          : { headers: { Authorization: 'Bearer ' + user.token }, cache: 'no-store' });
    } catch (e) {
      throw new Error('You appear to be offline.');
    }
    let body = null;
    try { body = await res.json(); } catch (e) { /* the host's security check or an error page */ }
    if (!body || !body.success) throw new Error((body && body.error) || 'The server did not answer properly. Reload and try again.');
    return body;
  }

  /** Asks the server again (at most every half minute unless forced) and redraws the list screens when something changed. */
  function refresh(force) {
    if (fetching) return fetching;
    if (!signedIn() || (!force && Date.now() - fetchedAt < FRESH_MS)) return Promise.resolve();
    fetching = (async () => {
      const username = signedIn().username;
      try {
        const body = await call('social');
        fetchedAt = Date.now();
        const social = { offers: body.offers, invites: body.invites, joined: body.joined, mine: body.mine };
        const changed = JSON.stringify(social) !== JSON.stringify(current());
        saved = { id: 'social', username, social };
        await RecipeStore.put('shared', saved);
        await prunePhotos();
        if (changed && /^(#\/?$|#$|#\/(books|book\/|inbox|shared\/))|^$/.test(location.hash)) await RecipeApp.refresh();
      } catch (e) { /* offline: what was saved stays */ }
    })().finally(() => { fetching = null; });
    return fetching;
  }

  async function prunePhotos() {
    const { joined, mine } = current();
    const wanted = new Set();
    joined.forEach(b => RecipeCore.bookPhotos(b).forEach(id => wanted.add(b.ownerId + ':' + id)));
    joined.flatMap(b => b.recipes).concat(mine.flatMap(b => b.added))
      .forEach(item => (item.recipe.photo_ids || []).forEach(id => wanted.add(item.owner + ':' + id)));
    for (const photo of await RecipeStore.getAll('shared_photos')) {
      if (!wanted.has(photo.id.replace(/:(thumb|full)$/, ''))) await RecipeStore.remove('shared_photos', photo.id);
    }
  }

  async function photoBlob(owner, id, size) {
    const key = owner + ':' + id + ':' + size;
    const have = await RecipeStore.get('shared_photos', key);
    if (have) return have.blob;
    const user = signedIn();
    if (!user) return null;
    try {
      const res = await fetch('../api/recipes.php?action=shared_photo&owner=' + owner + '&size=' + size + '&id=' + encodeURIComponent(id) +
        '&token=' + encodeURIComponent(user.token), { headers: { Authorization: 'Bearer ' + user.token } });
      if (!res.ok || !(res.headers.get('content-type') || '').startsWith('image/jpeg')) return null;
      const blob = await res.blob();
      await RecipeStore.put('shared_photos', { id: key, blob });
      return blob;
    } catch (e) {
      return null;
    }
  }

  function image(owner, id, size, cls, alt) {
    const img = el('img', { class: cls, alt: alt || '' });
    photoBlob(owner, id, size).then(blob => { if (blob) img.src = URL.createObjectURL(blob); });
    return img;
  }

  /** A card for someone else's recipe in a list. */
  function sharedCard(item) {
    const id = item.recipe.photo_ids && item.recipe.photo_ids[0];
    return el('a', { class: 'card recipe-card', href: '#/sharedrecipe/' + item.owner + '~' + item.recipe.id },
      id ? image(item.owner, id, 'thumb', 'recipe-card__img') : el('div', { class: 'recipe-card__img recipe-card__img--none', 'aria-hidden': 'true', text: '🍲' }),
      el('div', { class: 'recipe-card__body' }, el('h2', { text: item.recipe.title }), el('p', { class: 'muted', text: 'From ' + item.by }),
        (item.recipe.tags || []).length ? el('div', { class: 'labels' }, item.recipe.tags.map(name => el('span', { class: 'label', text: name }))) : ''));
  }

  /** Runs a server action, then syncs and asks again; problems are shown in a dialog. */
  async function act(action, fields, sync) {
    try {
      const body = await call(action, fields);
      if (sync) await RecipeSync.syncNow();
      await refresh(true);
      return body;
    } catch (e) {
      await SuiteDialog.alert(e.message, { title: 'That did not work' });
      return null;
    }
  }

  const askUsername = (title, confirmLabel) => SuiteDialog.prompt('Type their username exactly.', { title, maxLength: 64, confirmLabel })
    .then(name => (name || '').trim());

  /** Sends a copy of one of your recipes. */
  async function send(recipe) {
    if (!signedIn()) { await SuiteDialog.alert('Sign in under the gear to send recipes to people.'); return; }
    const username = await askUsername('Send ' + recipe.title, 'Send recipe');
    if (!username) return;
    await RecipeSync.syncNow();                        // the server needs the latest copy and its pictures
    const body = await act('send', { recipe_id: recipe.id, username });
    if (body) await SuiteDialog.alert(body.sentTo + ' will find it in Recipes and can accept it.', { title: 'Sent' });
  }

  /** The line on the main list when something is waiting. */
  function banner() {
    const { offers, invites } = current();
    const n = offers.length + invites.length;
    return n ? button(n === 1 ? '1 thing shared with you' : n + ' things shared with you', () => go('#/inbox'), 'btn--primary btn--wide inbox-banner') : '';
  }

  function renderInbox(view) {
    const { offers, invites } = current();
    const answer = (label, note, yes, no) => el('section', { class: 'card' }, el('h3', { text: label }), el('p', { class: 'muted', text: note }),
      el('div', { class: 'toolbar' }, button('Accept', yes, 'btn--primary'), button('Decline', no)));
    view.append(el('h2', { text: 'Shared with you' }),
      el('div', { class: 'cards' },
        offers.map(o => answer(o.title, o.from + ' sent you this recipe. Accepting saves your own copy.',
          async () => { if (await act('answer', { id: o.id, accept: true }, true)) go('#/inbox'); },
          async () => { await act('answer', { id: o.id, accept: false }); go('#/inbox'); })),
        invites.map(i => answer(i.name, i.owner + ' invited you to this cookbook' + (i.role === 'contributor' ? '. You can add your own recipes.' : '.'),
          async () => { if (await act('join', { owner: i.ownerId, cookbook_id: i.cookbookId, accept: true })) go('#/shared/' + i.ownerId + '~' + i.cookbookId); },
          async () => { await act('join', { owner: i.ownerId, cookbook_id: i.cookbookId, accept: false }); go('#/inbox'); })),
        offers.length + invites.length ? '' : el('p', { class: 'empty', text: 'Nothing is waiting.' })));
    refresh();
  }

  /** The "Shared with you" part of the cookbooks screen. */
  function booksSection() {
    refresh();
    const { joined } = current();
    if (!joined.length) return '';
    // The cookbook's own picture, else one from its recipes (which may be a member's)
    const icon = b => {
      const own = RecipeCore.bookIcon(b);
      const item = own ? null : b.recipes.find(i => (i.recipe.photo_ids || []).length);
      return own ? image(b.ownerId, own, 'thumb', 'recipe-card__img')
        : item ? image(item.owner, item.recipe.photo_ids[0], 'thumb', 'recipe-card__img')
        : el('div', { class: 'recipe-card__img recipe-card__img--none', 'aria-hidden': 'true', text: '📖' });
    };
    return el('div', {}, el('h2', { text: 'Shared with you' }), el('div', { class: 'cards' }, joined.map(b =>
      el('a', { class: 'card recipe-card', href: '#/shared/' + b.ownerId + '~' + b.cookbookId },
        icon(b),
        el('div', { class: 'recipe-card__body' }, el('h2', { text: b.name }),
          el('p', { class: 'muted', text: b.owner + ' · ' + b.recipes.length + (b.recipes.length === 1 ? ' recipe' : ' recipes') }))))));
  }

  const mineFor = cookbookId => current().mine.find(m => m.cookbookId === cookbookId) || { members: [], added: [] };

  /** On your own cookbook: recipes members added, who is in it, and inviting. */
  function ownerCards(book) {
    refresh();
    const { members, added } = mineFor(book.id);
    const redraw = () => RecipeApp.refresh();
    const contribute = el('input', { type: 'checkbox' });
    return [
      added.length ? el('section', { class: 'card' }, el('h3', { text: 'Added by members' }), added.map(item => el('div', { class: 'book-row' }, sharedCard(item),
        button('✕', async () => { await act('remove_item', { cookbook_id: book.id, contributor: item.owner, recipe_id: item.recipe.id }); redraw(); },
          'small', { 'aria-label': 'Remove ' + item.recipe.title })))) : '',
      el('section', { class: 'card' }, el('h3', { text: 'Sharing' }),
        members.map(m => el('div', { class: 'member' },
          el('span', { class: 'member__name' }, el('strong', { text: m.username }),
            m.status === 'pending' ? el('span', { class: 'muted', text: ' invited' }) : ''),
          button('Remove', async () => {
            const ok = await SuiteDialog.confirm('They will no longer see this cookbook. Copies they saved stay theirs.',
              { title: 'Remove ' + m.username + '?', confirmLabel: 'Remove from cookbook', danger: true });
            if (ok) { await act('remove_member', { cookbook_id: book.id, username: m.username }); redraw(); }
          }, 'small', { 'aria-label': 'Remove ' + m.username }),
          el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: m.role === 'contributor', onchange: async e => {
            const box = e.target;
            box.disabled = true;
            const done = await act('invite', { cookbook_id: book.id, username: m.username, role: box.checked ? 'contributor' : 'viewer' });
            if (!done) box.checked = !box.checked;
            box.disabled = false;
            if (done) redraw();
          } }), 'Can add recipes'))),
        el('label', { class: 'check' }, contribute, 'New invitations can add recipes'),
        button('Invite someone', async () => {
          if (!signedIn()) { await SuiteDialog.alert('Sign in under the gear to share cookbooks.'); return; }
          const username = await askUsername('Invite to ' + book.name, 'Send invitation');
          if (!username) return;
          await RecipeSync.syncNow();
          if (await act('invite', { cookbook_id: book.id, username, role: contribute.checked ? 'contributor' : 'viewer' })) redraw();
        }, 'btn--wide'))
    ];
  }

  /** The sections of a shared cookbook, each item carrying what was shared. */
  function sharedSections(book) {
    const items = book.recipes.map(item => ({ id: item.recipe.id, title: item.recipe.title, meal: item.meal || '', item }));
    return RecipeCore.sectionsFor(book.sections, items).filter(s => s.items.length || s.text || s.photo_id);
  }

  async function printShared(book) {
    const url = async (owner, id) => {
      const blob = id ? await photoBlob(owner, id, 'full') : null;
      return blob ? URL.createObjectURL(blob) : '';
    };
    const sections = [];
    for (const s of sharedSections(book)) {
      const recipes = [];
      for (const { item } of s.items) recipes.push({ recipe: item.recipe, image: await url(item.owner, (item.recipe.photo_ids || [])[0]) });
      sections.push({ title: s.title, text: s.text, image: await url(book.ownerId, s.photo_id), recipes });
    }
    const cover = RecipeCore.cleanCover(book.cover);
    const front = cover ? { cover, image: await url(book.ownerId, cover.photo_id) } : null;
    await RecipePrint.cookbook(book.name, sections, data.settings.units, front);
  }

  const split = id => { const at = id.indexOf('~'); return [Number(id.slice(0, at)), id.slice(at + 1)]; };

  function renderShared(view, id) {
    const [ownerId, cookbookId] = split(id);
    const book = current().joined.find(b => b.ownerId === ownerId && b.cookbookId === cookbookId);
    refresh();
    if (!book) { view.append(el('p', { class: 'empty', text: 'This cookbook is not shared with you.' })); return; }
    const me = signedIn().username.toLowerCase();
    const picks = el('section', { class: 'card', hidden: true });

    function drawPicks() {
      const inBook = new Set(book.recipes.filter(i => i.by.toLowerCase() === me).map(i => i.recipe.id));
      const all = RecipeCore.find(data.recipes, data.tags, { sort: 'title' });
      picks.textContent = '';
      picks.append(...(all.length ? all.map(r => el('label', { class: 'check' },
        el('input', { type: 'checkbox', checked: inBook.has(r.id), onchange: async e => {
          await RecipeSync.syncNow();
          if (!(await act('contribute', { owner: ownerId, cookbook_id: cookbookId, recipe_id: r.id, on: e.target.checked }))) e.target.checked = !e.target.checked;
        } }), r.title)) : [el('p', { class: 'muted', text: 'There are no recipes yet.' })]));
    }

    view.append(el('h2', { text: book.name }), el('p', { class: 'muted', text: 'Shared by ' + book.owner }),
      el('div', { class: 'toolbar' },
        book.role === 'contributor' ? button('Add my recipes', () => { picks.hidden = !picks.hidden; if (!picks.hidden) drawPicks(); }, 'btn--primary') : '',
        book.recipes.length ? button('Print cookbook', () => printShared(book)) : ''),
      picks,
      ...(book.recipes.length ? sharedSections(book).map(s => el('div', { class: 'book-section' },
        s.title ? el('h3', { text: s.title }) : '',
        s.photo_id ? image(ownerId, s.photo_id, 'full', 'cover') : '',
        s.text ? el('p', { class: 'pre', text: s.text }) : '',
        el('div', { class: 'cards' }, s.items.map(i => sharedCard(i.item))))) : [el('p', { class: 'empty', text: 'No recipes in this cookbook yet.' })]),
      el('div', { class: 'actions' }, button('Leave cookbook', async () => {
        const ok = await SuiteDialog.confirm('It disappears from your devices. Copies you saved stay yours.',
          { title: 'Leave ' + book.name + '?', confirmLabel: 'Leave cookbook', danger: true });
        if (ok && await act('join', { owner: ownerId, cookbook_id: cookbookId, accept: false })) go('#/books');
      }, 'btn--danger')));
  }

  function renderSharedRecipe(view, id) {
    const [owner, recipeId] = split(id);
    const { joined, mine } = current();
    const item = joined.flatMap(b => b.recipes).concat(mine.flatMap(b => b.added)).find(i => i.owner === owner && i.recipe.id === recipeId);
    if (!item) { view.append(el('p', { class: 'empty', text: 'This recipe is not shared with you.' })); return; }
    const photoId = item.recipe.photo_ids && item.recipe.photo_ids[0];
    RecipeReadonly.render(view, item.recipe, {
      units: data.settings.units,
      image: photoId ? image(owner, photoId, 'full', 'cover', item.recipe.title) : null,
      photoUrl: async () => { const blob = photoId ? await photoBlob(owner, photoId, 'full') : null; return blob ? URL.createObjectURL(blob) : ''; },
      extra: [button('Save a copy to my recipes', async () => {
        const body = await act('save_copy', { owner, recipe_id: recipeId }, true);
        if (body) { await RecipeApp.refresh(); go('#/recipe/' + body.recipeId); }
      }, 'btn--primary btn--wide')]
    });
  }

  async function start() {
    saved = (await RecipeStore.get('shared', 'social')) || null;
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    window.addEventListener('suite-profile-changed', () => { saved = null; fetchedAt = 0; setTimeout(() => refresh(true), 1500); });
    if (current() !== EMPTY && /^(#\/?)?$/.test(location.hash)) await RecipeApp.refresh();
    refresh(true);
  }

  RecipeApp.screens.inbox = { render: renderInbox };
  RecipeApp.screens.shared = { render: renderShared };
  RecipeApp.screens.sharedrecipe = { render: renderSharedRecipe };

  return { start, refresh, banner, send, booksSection, ownerCards };
})();
