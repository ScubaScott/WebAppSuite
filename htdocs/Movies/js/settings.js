// Movies settings screen v1.2: account, theme and the TMDB credit.
(function () {
  'use strict';
  const { el, button, sessionUser } = MovieApp;

  // Signing in and out here is the same as on the launcher: one profile for every suite app
  function accountCard() {
    const user = sessionUser();
    const card = el('section', { class: 'card stack' }, el('h3', { text: 'Account and sync' }));
    const line = el('p', { class: 'muted', id: 'syncLine', role: 'status', text: MovieApp.syncText() });
    if (user && user.token) {
      card.append(el('p', {}, 'Signed in as ', el('strong', { text: user.username })), line,
        button('Sync now', async () => { await MovieApp.reconcile(); await MovieSync.syncNow(); MovieSocial.refresh(true); }, 'btn--primary'),
        button('Sign out', async () => {
          const ok = await SuiteDialog.confirm('This signs you out of all the suite apps. Your movies stay on this device.',
            { title: 'Sign out?', confirmLabel: 'Sign out' });
          if (ok) SuiteProfile.logout();
        }));
      return card;
    }
    const name = el('input', { autocomplete: 'username', autocapitalize: 'off', 'aria-label': 'Profile name', placeholder: 'Profile name' });
    const password = el('input', { type: 'password', autocomplete: 'current-password', 'aria-label': 'Password', placeholder: 'Password, if the profile has one' });
    const error = el('p', { class: 'warn', role: 'alert' });
    const submit = el('button', { type: 'submit', class: 'btn btn--primary btn--wide', text: 'Sign in' });
    card.append(el('p', { class: 'muted', text: 'Sign in to search for movies and to keep yours on the server and your other devices. A new name creates a new profile.' }), line,
      el('form', { class: 'signin stack', onsubmit: async e => {
        e.preventDefault();
        if (!name.value.trim()) return;
        submit.disabled = true;
        error.textContent = '';
        try {
          await SuiteProfile.login(name.value, password.value);
        } catch (err) {
          error.textContent = err instanceof TypeError || err instanceof SyntaxError ? 'The server could not be reached.' : err.message;
          submit.disabled = false;
        }
      } }, name, password, submit), error);
    return card;
  }

  function render(view) {
    view.append(el('h2', { text: 'Settings' }), accountCard(),
      el('section', { class: 'card' }, el('h3', { text: 'Theme' }),
        MovieApp.select('Theme', [['dark', 'Dark'], ['light', 'Light']], MovieTheme.saved(), MovieTheme.choose)),
      el('section', { class: 'card stack' }, el('h3', { text: 'Movie information' }),
        el('a', { href: 'https://www.themoviedb.org/', target: '_blank', rel: 'noopener', class: 'tmdb' }, el('img', { src: 'media/tmdb.svg', alt: 'TMDB' })),
        el('p', { class: 'muted small', text: 'This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.' })));
  }

  MovieApp.screens.settings = { render };
})();
