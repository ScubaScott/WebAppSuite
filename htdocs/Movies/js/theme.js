// Movies color theme: applies the saved choice. Loaded in <head> so the page is painted in the chosen colors from the start.
const MovieTheme = (() => {
  const KEY = 'moviesTheme';
  const BAR_COLORS = { dark: '#0f0e13', light: '#ffffff' };      // browser toolbar

  // Any value other than 'light' is the dark theme
  const clean = name => (name === 'light' ? 'light' : 'dark');

  function saved() {
    try { return clean(localStorage.getItem(KEY)); } catch (e) { return 'dark'; }
  }

  function apply(name) {
    document.documentElement.dataset.theme = clean(name);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', BAR_COLORS[clean(name)]);
  }

  function choose(name) {
    try { localStorage.setItem(KEY, clean(name)); } catch (e) { /* lives for this page only */ }
    apply(name);
  }

  apply(saved());
  return { choose, saved };
})();
