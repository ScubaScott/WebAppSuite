// Movies movie screen v1.0: one movie with its watch dates, lists, note and sharing. Every change saves at once.
(function () {
  'use strict';
  const { el, button, save, go } = MovieApp;

  function render(view, id) {
    if (!MovieApp.findMovie(id)) {
      view.append(el('p', { class: 'empty', text: 'This movie is not here any more.' }));
      return null;
    }
    // Always the latest saved copy, so one change never undoes another
    const movie = () => MovieApp.findMovie(id);
    const update = fields => save('movies', Object.assign({}, movie(), fields));
    const head = el('div', {});
    const watchCard = el('section', { class: 'card stack' });
    const shareBox = el('div', {});
    let editing = null;                  // id of the watch date being changed, or 'new'

    function drawHead() {
      const m = movie();
      const info = MovieApp.infoOf(m);
      head.textContent = '';
      head.append(el('div', { class: 'picked picked--large' }, MovieApp.posterOf(m),
        el('div', { class: 'stack' }, el('h2', { text: m.title }),
          el('p', { class: 'muted', text: m.year ? String(m.year) : 'Year unknown' }),
          el('p', { text: MovieCore.castOf(m, info).join(', ') }),
          el('p', { class: 'muted small', text: MovieCore.genresOf(info).join(', ') }),
          m.tmdb_id ? '' : button('Edit details', editDetails))));
    }

    function editDetails() {
      const fields = MovieApp.typedFields(movie());
      head.textContent = '';
      head.append(el('section', { class: 'card stack' }, fields.node, el('div', { class: 'toolbar' },
        button('Save', async () => { const v = fields.value(); if (v) { await update(v); drawHead(); drawShare(); } }, 'btn--primary'),
        button('Cancel', drawHead))));
    }

    /** The date fields for a new watch or one being changed. */
    function dateForm(watch) {
      const field = MovieApp.dateField(watch ? watch.date : undefined);
      return el('div', { class: 'stack' }, field.node, el('div', { class: 'toolbar' },
        button('Save date', async () => {
          const date = field.value();
          if (date === null) return;
          const m = movie();
          editing = null;
          await update(watch ? { watches: m.watches.map(w => (w.id === watch.id ? { id: w.id, date } : w)) }
            : { watches: m.watches.concat({ id: MovieStore.uuid(), date }), want: false });
          drawWatches();
        }, 'btn--primary'),
        button('Cancel', () => { editing = null; drawWatches(); })));
    }

    async function removeWatch(watch) {
      const last = movie().watches.length === 1;
      const ok = await SuiteDialog.confirm(last ? 'It is the only one, so the movie moves to your want-to-watch list.' : 'The other dates stay.',
        { title: 'Remove this watch date?', confirmLabel: 'Remove date', danger: true });
      if (!ok) return;
      await update(Object.assign({ watches: movie().watches.filter(w => w.id !== watch.id) }, last ? { want: true } : {}));
      drawWatches();
    }

    function drawWatches() {
      const m = movie();
      const watched = m.watches.length > 0;
      watchCard.textContent = '';
      watchCard.append(el('h3', { text: watched ? 'Watched' + (m.watches.length > 1 ? ' ' + m.watches.length + ' times' : '') : 'Want to watch' }));
      m.watches.slice().sort((a, b) => b.date.localeCompare(a.date)).forEach(w => watchCard.append(editing === w.id ? dateForm(w)
        : el('div', { class: 'row' }, el('span', { class: 'grow', text: MovieCore.dateText(w.date) }),
          button('Change', () => { editing = w.id; drawWatches(); }), button('Remove', () => removeWatch(w)))));
      watchCard.append(editing === 'new' ? dateForm(null)
        : button(watched ? 'Watched it again' : 'I watched it', () => { editing = 'new'; drawWatches(); }, 'btn--primary'));
      if (watched) {
        watchCard.append(el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: m.want, onchange: e => update({ want: e.target.checked }) }),
          'Want to watch it again'));
      }
    }

    function drawShare() {
      shareBox.textContent = '';
      shareBox.append(MovieShare.card('Share', movie().title, notes => MovieCore.movieText(movie(), MovieApp.infoOf(movie()), { notes }), !!movie().note));
    }

    const listIds = movie().list_ids.slice();
    const note = el('textarea', { rows: 4, maxlength: 2000, 'aria-label': 'Note', value: movie().note,
      placeholder: 'Only you see this unless you choose to share it', onchange: saveNote });

    /** Saves the note when it differs; also called as the screen closes. */
    async function saveNote() {
      const m = movie();
      const text = note.value.trim();
      if (!m || text === m.note) return;
      const had = !!m.note;
      await update({ note: text });
      if (had !== !!text) drawShare();
    }

    view.append(head, watchCard,
      el('section', { class: 'card' }, el('h3', { text: 'Lists' }), MovieApp.listChips(listIds, () => update({ list_ids: listIds.slice() }))),
      el('section', { class: 'card' }, el('h3', { text: 'Note' }), note),
      shareBox,
      button('Delete movie', async () => {
        const ok = await SuiteDialog.confirm('Its watch dates and note are deleted too. This cannot be undone.',
          { title: 'Delete ' + movie().title + '?', confirmLabel: 'Delete movie', danger: true });
        if (ok) { await update({ deleted: true }); MovieApp.back(); }
      }, 'btn--danger'));
    drawHead();
    drawWatches();
    drawShare();
    return { onInfo: () => { if (!head.querySelector('input')) drawHead(); }, leave: saveNote };
  }

  MovieApp.screens.movie = { render };
})();
