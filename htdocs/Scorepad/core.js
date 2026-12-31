// Scorepad scoring and game state: pure functions with no DOM access, so they also run in Node tests.
const SCOREPAD_CORE_VERSION = "1.1";

const ScorepadCore = (() => {
    const MAX_PLAYERS = 20;
    const MAX_ROUNDS = 500;
    const NAME_LENGTH = 20;
    const DECIMALS = 3;                 // finest precision a score keeps
    const MAX_ENTRY = 999999999;        // largest amount one entry can add or remove
    const SCALE = 10 ** DECIMALS;
    // 'auto' shows scores as entered; a number fixes the decimal places shown and accepted
    const DECIMAL_CHOICES = ['auto', 0, 1, 2, 3];
    const COLORS = Object.freeze(['#4da3ff', '#ffb000', '#2ecc9a', '#ff6f91', '#b388ff',
        '#ff7a2f', '#e6e64d', '#4dd8ff', '#9be15d', '#ff5c5c']);

    function uuid() {
        if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
        return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    }

    // Rounds to the kept precision, so sums never show binary fraction noise (0.1 + 0.2 is 0.3)
    function round(value) {
        return (Math.round(value * SCALE) / SCALE) || 0;
    }

    function cleanName(name, fallback) {
        return String(name || '').trim().slice(0, NAME_LENGTH) || fallback;
    }

    function normalizeSettings(s) {
        const src = s || {};
        return {
            trackRounds: src.trackRounds === true,
            lowWins: src.lowWins === true,
            decimals: DECIMAL_CHOICES.includes(src.decimals) ? src.decimals : 'auto',
            // Ranked bars for scores below zero: 'graph' draws them left of a zero marker, 'shade' stripes them
            negatives: src.negatives === 'shade' ? 'shade' : 'graph'
        };
    }

    // The preset color fewest players use, so colors repeat only once every preset is taken
    function nextColor(players) {
        const uses = COLORS.map(c => players.filter(p => p.color === c).length);
        return COLORS[uses.indexOf(Math.min(...uses))];
    }

    // A game is { id, settings, players: [{ id, name, color, joined }], scores: { playerId: { round: points } },
    // round (the current round, from 0), updatedAt }
    function newGame(players, settings) {
        const game = { id: uuid(), settings: normalizeSettings(settings), players: [], scores: {}, round: 0, updatedAt: Date.now() };
        (players || []).forEach(p => addPlayer(game, p.name, p.color));
        return game;
    }

    // Returns a safe copy of saved or synced data, or null when it is not a game
    function normalizeGame(data) {
        if (!data || typeof data !== 'object' || !Array.isArray(data.players)) return null;
        const game = {
            id: typeof data.id === 'string' ? data.id : uuid(),
            settings: normalizeSettings(data.settings),
            players: [],
            scores: {},
            round: Number.isInteger(data.round) ? Math.min(Math.max(0, data.round), MAX_ROUNDS - 1) : 0,
            updatedAt: Number(data.updatedAt) || 0
        };
        data.players.slice(0, MAX_PLAYERS).forEach((p, i) => {
            if (!p || typeof p.id !== 'string') return;
            game.players.push({
                id: p.id,
                name: cleanName(p.name, 'Player ' + (i + 1)),
                color: COLORS.includes(p.color) ? p.color : nextColor(game.players),
                joined: Number.isInteger(p.joined) && p.joined >= 0 ? p.joined : 0
            });
            const saved = (data.scores && data.scores[p.id]) || {};
            const own = {};
            Object.keys(saved).forEach(key => {
                const ri = Number(key);
                const points = Number(saved[key]);
                if (Number.isInteger(ri) && ri >= 0 && ri < MAX_ROUNDS && Number.isFinite(points)) own[ri] = round(points);
            });
            game.scores[p.id] = own;
        });
        return game;
    }

    // Adds a player who joins in the current round; returns the player, or null when the game is full
    function addPlayer(game, name, color) {
        if (game.players.length >= MAX_PLAYERS) return null;
        const player = {
            id: uuid(),
            name: cleanName(name, 'Player ' + (game.players.length + 1)),
            color: COLORS.includes(color) ? color : nextColor(game.players),
            joined: game.round
        };
        game.players.push(player);
        game.scores[player.id] = {};
        return player;
    }

    function removePlayer(game, playerId) {
        game.players = game.players.filter(p => p.id !== playerId);
        delete game.scores[playerId];
    }

    // Adds (or with a negative amount, removes) points for a player in the current round
    function addPoints(game, playerId, amount) {
        const own = game.scores[playerId];
        if (!own) return;
        own[game.round] = round((own[game.round] || 0) + amount);
    }

    function goToRound(game, ri) {
        game.round = Math.min(Math.max(0, ri), MAX_ROUNDS - 1);
    }

    function roundScore(game, playerId, ri) {
        return (game.scores[playerId] || {})[ri] || 0;
    }

    function total(game, playerId) {
        return round(Object.values(game.scores[playerId] || {}).reduce((sum, v) => sum + v, 0));
    }

    function hasScores(game) {
        return game.players.some(p => Object.keys(game.scores[p.id] || {}).length > 0);
    }

    // Rounds the charts cover: through the current round or the last scored one, whichever is later
    function roundCount(game) {
        let last = game.round;
        game.players.forEach(p => Object.keys(game.scores[p.id] || {}).forEach(k => { last = Math.max(last, Number(k)); }));
        return last + 1;
    }

    // One value per round for a player: the running total, or the points of that round.
    // Rounds before the player joined (and has no score in) are null.
    function series(game, playerId, running) {
        const player = game.players.find(p => p.id === playerId);
        const scored = Object.keys(game.scores[playerId] || {}).map(Number);
        const start = Math.min(player ? player.joined : 0, ...scored);
        let sum = 0;
        return Array.from({ length: roundCount(game) }, (_, ri) => {
            if (ri < start) return null;
            sum = round(sum + roundScore(game, playerId, ri));
            return running ? sum : roundScore(game, playerId, ri);
        });
    }

    // Players from first place to last; ties share a rank and keep the order they were added
    function standings(game) {
        const sign = game.settings.lowWins ? 1 : -1;
        const rows = game.players.map(p => ({ player: p, total: total(game, p.id), rank: 0 }));
        rows.sort((a, b) => sign * (a.total - b.total));
        rows.forEach((row, i) => { row.rank = i && row.total === rows[i - 1].total ? rows[i - 1].rank : i + 1; });
        return rows;
    }

    // Where each ranked bar sits on its track, in percent: { zero, bars: [{ left, width }] }.
    // Graphed, one scale runs from the lowest score to the highest, so bars grow left or right from zero.
    // Shaded, every bar starts at the left and its length is the size of the score.
    function barLayout(totals, negatives) {
        if (negatives === 'shade') {
            const widest = Math.max(0, ...totals.map(Math.abs)) || 1;
            return { zero: 0, bars: totals.map(t => ({ left: 0, width: Math.abs(t) / widest * 100 })) };
        }
        const low = Math.min(0, ...totals);
        const span = (Math.max(0, ...totals) - low) || 1;
        const zero = (-low / span * 100) || 0;
        return { zero, bars: totals.map(t => ({ left: zero + Math.min(0, t) / span * 100, width: Math.abs(t) / span * 100 })) };
    }

    // Score text that always carries its sign: +12, -3.5, and plain 0
    function format(value, decimals) {
        const v = round(value);
        const fixed = typeof decimals === 'number' ? decimals : 0;
        // A score with finer precision than the chosen places is still shown in full
        const text = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: fixed, maximumFractionDigits: DECIMALS });
        return (v > 0 ? '+' : v < 0 ? '-' : '') + text;
    }

    // Applies one keypad key ('0'-'9', '.', 'back', 'clear') to the typed amount, honoring the decimal setting
    function typeKey(text, key, decimals) {
        const places = typeof decimals === 'number' ? decimals : DECIMALS;
        if (key === 'clear') return '';
        if (key === 'back') return text.slice(0, -1);
        if (key === '.') {
            if (places === 0 || text.includes('.')) return text;
            return (text || '0') + '.';
        }
        if (!/^\d$/.test(key)) return text;
        const dot = text.indexOf('.');
        if (dot >= 0) return text.length - dot - 1 < places ? text + key : text;
        const next = text === '0' ? key : text + key;
        return Number(next) <= MAX_ENTRY ? next : text;
    }

    // True when replacing 'mine' with 'other' would drop a player or a score held in 'mine'
    function losesScores(mine, other) {
        if (!hasScores(mine)) return false;
        if (mine.id !== other.id) return true;
        return mine.players.some(p => Object.keys(mine.scores[p.id] || {}).some(ri => (other.scores[p.id] || {})[ri] === undefined));
    }

    return {
        VERSION: SCOREPAD_CORE_VERSION,
        MAX_PLAYERS, MAX_ROUNDS, COLORS, DECIMAL_CHOICES,
        uuid, round, normalizeSettings, newGame, normalizeGame, addPlayer, removePlayer, addPoints, goToRound,
        roundScore, total, hasScores, roundCount, series, standings, barLayout, format, typeKey, losesScores
    };
})();

// Export for Node tests; browsers use the global
if (typeof module !== 'undefined' && module.exports) module.exports = ScorepadCore;
