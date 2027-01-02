// Movies details screen v1.4: a form with a movie's watch dates, lists and note, saved with the Save button, then sharing.
(function () {
  'use strict';
  const { el, button, save } = MovieApp;

  function render(view, id) {
    const movie = () => MovieApp.findMovie(id);          // the latest saved copy
    const start = movie();
    if (!start) {
      view.append(el('p', { class: 'empty', text: 'This movie is not here any more.' }));
      return null;
    }
    const head = el('div', {});
    const segments = el('div', { class: 'segments', role: 'group', 'aria-label': 'Watched or want to watch' });
    const dates = el('div', { class: 'stack' });
    const again = el('input', { type: 'checkbox', checked: start.want && start.watches.length > 0 });
    const listIds = start.list_ids.slice();
    const note = el('textarea', { rows: 4, maxlength: 2000, 'aria-label': 'Note', value: start.note, placeholder: 'Only you see this unless you choose to share it' });
    const typed = start.tmdb_id ? null : MovieAdd.typedFields(start);
    const row = watch => ({ id: watch ? watch.id : MovieStore.uuid(), field: MovieApp.dateField(watch ? watch.date : undefined) });
    let rows = start.watches.slice().sort((a, b) => b.date.localeCompare(a.date)).map(row);
    let want = !rows.length;
    let closing = false;                 // saved, deleted or cancelled: leave without asking

    function drawHead() {
      const info = MovieApp.infoOf(start);
      head.textContent = '';
      head.append(el('div', { class: 'picked' }, MovieApp.posterOf(start),
        el('div', { class: 'stack' }, el('h2', { text: MovieCore.titleYear(start) }),
          el('p', { text: MovieCore.castOf(start, info).join(', ') }),
          el('p', { class: 'muted small', text: MovieCore.genresOf(info).join(', ') }))));
    }

    function drawDates() {
      segments.textContent = '';
      segments.append(...[[false, 'Watched'], [true, 'Want to watch']].map(([v, text]) => button(text, () => {
        want = v;
        if (!want && !rows.length) rows = [row()];
        drawDates();
      }, 'segment', { 'aria-pressed': String(want === v) })));
      dates.hidden = want;
      dates.textContent = '';
      dates.append(el('h3', { text: rows.length > 1 ? 'Watched ' + rows.length + ' times' : 'When did you watch it?' }),
        ...rows.map(r => el('div', { class: 'watch' }, r.field.node,
          rows.length > 1 ? button('Remove', () => { rows = rows.filter(x => x !== r); drawDates(); }) : '')),
        button('+ Watched it again', () => { rows = [row(), ...rows]; drawDates(); }),
        el('label', { class: 'check' }, again, 'Want to watch it again'));
    }

    /** Everything in the form, to tell whether something was changed. */
    const snapshot = () => JSON.stringify([want, listIds, rows.map(r => r.id),
      [...form.querySelectorAll('input, select, textarea')].map(f => (f.type === 'checkbox' ? f.checked : f.value))]);

    function close() {
      closing = true;
      MovieApp.back();
    }

    async function done() {
      const fields = { list_ids: listIds.slice(), note: note.value.trim() };
      if (typed) {
        const details = typed.value();
        if (!details) return;
        Object.assign(fields, details);
      }
      if (want) {
        const n = (movie() || start).watches.length;
        if (n > 1 && !await SuiteDialog.confirm('Its ' + n + ' watch dates are removed. To keep them, choose Watched and tick "Want to watch it again".',
          { title: 'Move to want to watch?', confirmLabel: 'Remove dates', danger: true })) return;
        Object.assign(fields, { want: true, watches: [] });
      } else {
        const values = rows.map(r => r.field.value());
        if (values.includes(null)) return;
        Object.assign(fields, { want: again.checked, watches: rows.map((r, i) => ({ id: r.id, date: values[i] })) });
      }
      await save('movies', Object.assign({}, movie() || start, fields));   // deleted on another device meanwhile: saving keeps it
      close();
    }

    const form = el('div', { class: 'stack' },
      el('section', { class: 'card stack' }, segments, dates,
        el('div', {}, el('h3', { text: 'Lists' }), MovieApp.listChips(listIds)),
        el('div', {}, el('h3', { text: 'Note' }), note)),
      typed ? el('section', { class: 'card' }, el('h3', { text: 'Movie' }), typed.node) : '');

    view.append(head, form,
      el('div', { class: 'toolbar' }, button('Save', done, 'btn--primary grow'), button('Cancel', close)),
      MovieShare.card('Share', start.title, notes => MovieCore.movieText(movie() || start, MovieApp.infoOf(start), { notes }), !!start.note,
        (notes, status) => MovieSocial.sendMovie(id, notes, status)),
      button('Delete movie', async () => {
        const ok = await SuiteDialog.confirm('Its watch dates and note are deleted too. This cannot be undone.',
          { title: 'Delete ' + start.title + '?', confirmLabel: 'Delete movie', danger: true });
        if (ok) { await save('movies', Object.assign({}, movie() || start, { deleted: true })); close(); }
      }, 'btn--danger'));
    drawHead();
    drawDates();
    const before = snapshot();
    return {
      onInfo: drawHead,
      canLeave: () => closing || snapshot() === before || SuiteDialog.confirm('What you changed for ' + start.title + ' has not been saved.',
        { title: 'Discard your changes?', confirmLabel: 'Discard changes', cancelLabel: 'Keep editing', danger: true })
    };
  }

  MovieApp.screens.movie = { render };
})();
