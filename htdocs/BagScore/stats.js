// BagScore round stats page: reads the saved game and shows every finished round.
const APP_VERSION = "1.1";
document.getElementById('appVersion').textContent = APP_VERSION;

// Team display name for a slot ('red' = first team, 'blue' = second team), set once the saved game is loaded
let savedTeams = null;
function teamName(slot) {
    return teamDisplayName(savedTeams, slot);
}

// Load the saved BagScore game; returns { theme, rounds } with safe defaults
function loadSavedGame() {
    try {
        const parsed = JSON.parse(localStorage.getItem('beanBagScoreState') || '{}');
        return {
            theme: parsed.theme || 'grass',
            teams: normalizeTeams(parsed.teams),
            rounds: Array.isArray(parsed.rounds) ? parsed.rounds : []
        };
    } catch (e) {
        return { theme: 'grass', teams: normalizeTeams(null), rounds: [] };
    }
}

// Turn the round list into rows with winner, margin and running game totals
// (subtractive scoring: only the round winner scores, by the difference)
function buildRows(rounds) {
    let redTotal = 0;
    let blueTotal = 0;
    return rounds.map((r, i) => {
        const diff = (r.red || 0) - (r.blue || 0);
        if (diff > 0) redTotal += diff;
        else if (diff < 0) blueTotal += -diff;
        return {
            n: i + 1,
            red: r.red || 0,
            blue: r.blue || 0,
            winner: diff > 0 ? 'red' : (diff < 0 ? 'blue' : 'tied'),
            margin: Math.abs(diff),
            redTotal,
            blueTotal
        };
    });
}

// Create an element with a class and text
function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
}

// Four summary tiles: rounds played, red wins, blue wins, tied rounds
function renderSummary(rows) {
    const box = document.getElementById('stats-summary');
    box.innerHTML = '';
    const tiles = [
        ['', rows.length, 'Rounds'],
        ['red', rows.filter(r => r.winner === 'red').length, teamName('red') + ' won'],
        ['blue', rows.filter(r => r.winner === 'blue').length, teamName('blue') + ' won'],
        ['', rows.filter(r => r.winner === 'tied').length, 'Tied']
    ];
    tiles.forEach(([cls, value, label]) => {
        const tile = el('div', 'stats-tile ' + cls);
        tile.appendChild(el('span', 'stats-tile-value', value));
        tile.appendChild(el('span', 'stats-tile-label', label));
        box.appendChild(tile);
    });
}

// Line chart of both teams' running game score after each round (round 0 starts at 0)
function renderChart(rows) {
    const svg = document.getElementById('stats-chart');
    svg.innerHTML = '';
    const NS = 'http://www.w3.org/2000/svg';
    const W = 400, H = 220, L = 28, R = 12, T = 12, B = 24;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    if (!rows.length) {
        svg.style.display = 'none';
        return;
    }
    svg.style.display = '';

    const maxScore = Math.max(1, ...rows.map(r => Math.max(r.redTotal, r.blueTotal)));
    const x = i => L + (rows.length === 0 ? 0 : (i / rows.length) * (W - L - R));
    const y = v => H - B - (v / maxScore) * (H - T - B);

    // Draws one SVG element with attributes
    const add = (tag, attrs, text) => {
        const n = document.createElementNS(NS, tag);
        Object.keys(attrs).forEach(k => n.setAttribute(k, attrs[k]));
        if (text !== undefined) n.textContent = text;
        svg.appendChild(n);
        return n;
    };

    // Axes with the top score and round numbers labelled
    add('line', { class: 'axis', x1: L, y1: H - B, x2: W - R, y2: H - B });
    add('line', { class: 'axis', x1: L, y1: T, x2: L, y2: H - B });
    add('text', { class: 'axis-text', x: L - 4, y: y(maxScore) + 4, 'text-anchor': 'end' }, maxScore);
    add('text', { class: 'axis-text', x: L - 4, y: y(0) + 4, 'text-anchor': 'end' }, 0);
    rows.forEach((r, i) => {
        add('text', { class: 'axis-text', x: x(i + 1), y: H - 8, 'text-anchor': 'middle' }, r.n);
    });

    // One line plus dots per team
    ['red', 'blue'].forEach(team => {
        const key = team + 'Total';
        const pts = [[x(0), y(0)]].concat(rows.map((r, i) => [x(i + 1), y(r[key])]));
        add('polyline', { class: `line line-${team}`, points: pts.map(p => p.join(',')).join(' ') });
        pts.slice(1).forEach(p => add('circle', { class: `dot-${team}`, cx: p[0], cy: p[1], r: 4 }));
    });
}

// Table with one row per finished round, newest first
function renderTable(rows) {
    const wrap = document.getElementById('stats-table-wrap');
    wrap.innerHTML = '';
    if (!rows.length) {
        wrap.appendChild(el('p', 'stats-empty', 'No finished rounds yet. Tap End Round on the scoreboard to record one.'));
        return;
    }
    const table = el('table', 'stats-table');
    const head = table.createTHead().insertRow();
    ['Round', teamName('red'), teamName('blue'), 'Result', 'Game'].forEach(h => head.appendChild(el('th', '', h)));
    const body = table.createTBody();
    rows.slice().reverse().forEach(r => {
        const tr = body.insertRow();
        tr.appendChild(el('td', '', r.n));
        tr.appendChild(el('td', 'result-red', r.red));
        tr.appendChild(el('td', 'result-blue', r.blue));
        const result = r.winner === 'tied' ? 'Tied' : `${teamName(r.winner)} +${r.margin}`;
        tr.appendChild(el('td', 'result-' + r.winner, result));
        tr.appendChild(el('td', '', `${r.redTotal} - ${r.blueTotal}`));
    });
    wrap.appendChild(table);
}

const saved = loadSavedGame();
savedTeams = saved.teams;
document.body.setAttribute('data-theme', saved.theme);
applyTeamColors(saved.teams);
const rows = buildRows(saved.rounds);
renderSummary(rows);
renderChart(rows);
renderTable(rows);
