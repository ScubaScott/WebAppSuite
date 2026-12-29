// Dominoes color theme: applies the saved choice to the page. Loaded in <head> by the game and scanner
// pages so the page is painted in the chosen colors from the start.
const DOMINO_THEME_VERSION = "1.0";

const DominoTheme = (() => {
    // Browser toolbar color for each theme
    const BAR_COLORS = { dark: '#0b1220', classic: '#ffffff' };

    // Any value other than 'classic' is the dark theme
    function clean(name) {
        return name === 'classic' ? 'classic' : 'dark';
    }

    function apply(name) {
        const theme = clean(name);
        document.documentElement.dataset.theme = theme;
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', BAR_COLORS[theme]);
    }

    // The theme kept with the other preferences in dominoPrefs
    function saved() {
        try { return clean((JSON.parse(localStorage.getItem('dominoPrefs')) || {}).theme); } catch (e) { return 'dark'; }
    }

    apply(saved());
    return { apply, clean };
})();
