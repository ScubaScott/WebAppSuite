// Movies list screens v1.2: all lists (also those others share), and one list with its movies and sharing.
(function () {
  'use strict';
  const { el, button, data, save, go } = MovieApp;
  const moviesIn = id => MovieCore.find(data.movies, MovieTmdb.infos, { show: 'all', listId: id, sort: data.settings.sort, dir: data.settings.dir });

  function renderLists(view) {
    const lists = MovieApp.liveLists();
    view.append(el('h2', { text: 'Lists' }),
      lists.length ? el('div', { class: 'stack' }, lists.map(l => {
        const n = moviesIn(l.id).length;
        return el('a', { class: 'card row', href: '#/list/' + l.id }, el('strong', { class: 'grow', text: l.name }),
          el('span', { class: 'muted', text: n + (n === 1 ? ' movie' : ' movies') }));
      })) : el('p', { class: 'empty', text: 'No lists yet. A movie can be in as many lists as you like.' }),
      button('+ New list', async () => { const list = await MovieApp.newList(); if (list) go('#/list/' + list.id); }, 'btn--primary btn--wide'), ...MovieSocial.listsSection());
    MovieSocial.refresh(false);
  }

  function renderList(view, id) {
    const list = MovieApp.liveLists().find(l => l.id === id);
    if (!list) {
      view.append(el('p', { class: 'empty', text: 'This list is not here any more.' }));
      return null;
    }
    const results = el('div', {});
    const shown = moviesIn(id);

    const sharing = MovieSocial.listCards(list);
    const draw = () => MovieApp.drawMovies(results, shown, '', 'No movies in this list yet.');

    view.append(el('h2', { text: list.name }),
      el('div', { class: 'toolbar' }, button('+ Add a movie', () => go('#/add/' + id), 'btn--primary grow'),
        button('Rename', async () => {
          const name = (await SuiteDialog.prompt('', { title: 'Rename list', value: list.name, maxLength: 60, confirmLabel: 'Rename' }) || '').trim();
          if (name && name !== list.name) { await save('lists', Object.assign({}, list, { name })); go('#/list/' + id); }
        })),
      shown.length ? el('div', { class: 'row' }, el('span', { class: 'grow' }), MovieApp.viewSwitch(draw)) : '',
      results,
      shown.length ? MovieShare.card('Share as text', list.name, notes => MovieCore.listText(list.name, shown, { notes }), shown.some(m => m.note)) : '',
      sharing.node,
      button('Delete list', async () => {
        const ok = await SuiteDialog.confirm('The movies in it stay in your collection. Anyone it is shared with no longer sees it.', { title: 'Delete ' + list.name + '?', confirmLabel: 'Delete list', danger: true });
        if (ok) { await save('lists', Object.assign({}, list, { deleted: true })); go('#/lists'); }
      }, 'btn--danger'));
    draw();
    return { onInfo: draw, onSocial: sharing.draw };
  }

  MovieApp.screens.lists = { render: renderLists };
  MovieApp.screens.list = { render: renderList };
})();
