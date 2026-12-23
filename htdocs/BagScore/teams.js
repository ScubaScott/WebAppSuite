// BagScore team colors and names, shared by the scoreboard and the stats page.
const TEAMS_VERSION = "1.0";

// Basic color presets offered in settings (also the names a custom color can resolve to)
const TEAM_PRESETS = [
    { name: 'Red', hex: '#dc2626' },
    { name: 'Orange', hex: '#ea580c' },
    { name: 'Yellow', hex: '#eab308' },
    { name: 'Green', hex: '#16a34a' },
    { name: 'Teal', hex: '#0d9488' },
    { name: 'Blue', hex: '#2563eb' },
    { name: 'Purple', hex: '#7c3aed' },
    { name: 'Pink', hex: '#ec4899' },
    { name: 'Black', hex: '#111827' },
    { name: 'White', hex: '#f8fafc' }
];

// Starting colors for the two team slots ('red' = first team, 'blue' = second team)
const DEFAULT_TEAMS = {
    red: { color: '#dc2626', name: '' },
    blue: { color: '#2563eb', name: '' }
};

// Largest RGB distance at which a custom color still counts as a named preset color
const NAME_MATCH_DISTANCE = 90;

// Parse "#rrggbb" into [r, g, b]; returns null when the text is not a 6-digit hex color
function hexToRgb(hex) {
    const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Name of the preset closest to a color, or null when nothing is close enough to be identifiable
function colorNameFor(hex) {
    const rgb = hexToRgb(hex);
    if (!rgb) return null;
    let best = null;
    let bestDist = Infinity;
    TEAM_PRESETS.forEach(p => {
        const pr = hexToRgb(p.hex);
        const d = Math.hypot(rgb[0] - pr[0], rgb[1] - pr[1], rgb[2] - pr[2]);
        if (d < bestDist) { bestDist = d; best = p.name; }
    });
    return bestDist <= NAME_MATCH_DISTANCE ? best : null;
}

// Display name for a team slot: the typed name, else the color's name, else "Team 1" / "Team 2"
function teamDisplayName(teams, slot) {
    const team = (teams && teams[slot]) || DEFAULT_TEAMS[slot];
    const typed = (team.name || '').trim();
    if (typed) return typed;
    return colorNameFor(team.color) || (slot === 'red' ? 'Team 1' : 'Team 2');
}

// Black or white text color that stays readable on top of the given background color
function contrastColor(hex) {
    const rgb = hexToRgb(hex) || [0, 0, 0];
    const luminance = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
    return luminance > 0.6 ? '#111827' : '#ffffff';
}

// Merge saved team data over the defaults so missing or malformed entries fall back safely
function normalizeTeams(saved) {
    const out = {};
    ['red', 'blue'].forEach(slot => {
        const s = (saved && saved[slot]) || {};
        out[slot] = {
            color: hexToRgb(s.color) ? s.color.toLowerCase() : DEFAULT_TEAMS[slot].color,
            name: typeof s.name === 'string' ? s.name.slice(0, 20) : ''
        };
    });
    return out;
}

// Put the team colors on <body> as the CSS variables the stylesheets read
function applyTeamColors(teams) {
    const t = normalizeTeams(teams);
    const style = document.body.style;
    style.setProperty('--red-team', t.red.color);
    style.setProperty('--blue-team', t.blue.color);
    style.setProperty('--red-on', contrastColor(t.red.color));
    style.setProperty('--blue-on', contrastColor(t.blue.color));
}
