// Domino pip patterns version identifier
const DOMINO_PATTERNS_VERSION = '1.0';

// Named pip pattern sets: where the pips sit on a half for every number, for one physical domino set. The game page edits
// them (sets.js) and the scanner matches the counted pips against the set chosen for the game (scan/pips.js). No DOM
// access.
//
// A set is { id, name, layouts, updatedAt, deleted? }. layouts[n] lists n spots as [column, row] on a 7x7 grid over one
// half, seen with the tile lying sideways (columns run along the tile). A deleted set stays as a marker so that cloud
// sync does not bring it back.
const DominoPatterns = (() => {

    const STORAGE_KEY = 'dominoSets';
    const GRID = 7;
    const MAX_PIPS = 15;
    const NAME_LENGTH = 30;

    const spots = (cols, rows) => cols.flatMap(c => rows.map(r => [c, r]));
    const corners = spots([0, 6], [0, 6]);
    const six = spots([0, 3, 6], [0, 6]);
    const eight = six.concat([[0, 3], [6, 3]]);
    const tenBase = spots([0, 2, 4, 6], [0, 6]);
    const twelve = spots([0, 2, 4, 6], [0, 3, 6]);
    const fiveWide = [0, 1, 3, 5, 6];

    // The common layouts, used as the starting point of a new set
    const STANDARD = {
        1: [[3, 3]],
        2: [[0, 0], [6, 6]],
        3: [[0, 0], [3, 3], [6, 6]],
        4: corners,
        5: corners.concat([[3, 3]]),
        6: six,
        7: six.concat([[3, 3]]),
        8: eight,
        9: spots([0, 3, 6], [0, 3, 6]),
        10: tenBase.concat([[0, 3], [6, 3]]),
        11: tenBase.concat([[0, 3], [3, 3], [6, 3]]),
        12: twelve,
        13: spots(fiveWide, [0, 6]).concat([[0, 3], [3, 3], [6, 3]]),
        14: spots(fiveWide, [0, 3, 6]).filter(([c, r]) => !(c === 3 && r === 3)),
        15: spots(fiveWide, [0, 3, 6])
    };

    const copyLayouts = layouts => {
        const out = {};
        for (let n = 1; n <= MAX_PIPS; n++) {
            const list = layouts && Array.isArray(layouts[n]) ? layouts[n] : STANDARD[n];
            out[n] = list
                .filter(p => Array.isArray(p) && [p[0], p[1]].every(v => Number.isInteger(v) && v >= 0 && v < GRID))
                .map(p => [p[0], p[1]]);
        }
        return out;
    };

    function newSet(name) {
        return {
            id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
            name: name || '', layouts: copyLayouts(null), updatedAt: 0
        };
    }

    // Keeps well-formed sets only
    function normalize(list) {
        if (!Array.isArray(list)) return [];
        return list.filter(s => s && typeof s.id === 'string').map(s => (s.deleted
            ? { id: s.id, deleted: true, updatedAt: Number(s.updatedAt) || 0 }
            : {
                id: s.id, name: String(s.name || 'Unnamed set').slice(0, NAME_LENGTH),
                layouts: copyLayouts(s.layouts), updatedAt: Number(s.updatedAt) || 0
            }));
    }

    // Union of two lists by id; the more recently changed copy of a set wins
    function merge(local, remote) {
        const byId = new Map();
        normalize(local).concat(normalize(remote)).forEach(s => {
            const held = byId.get(s.id);
            if (!held || s.updatedAt > held.updatedAt) byId.set(s.id, s);
        });
        return Array.from(byId.values());
    }

    function load() {
        try { return normalize(JSON.parse(localStorage.getItem(STORAGE_KEY))); } catch (err) { return []; }
    }

    // Returns false when storage refuses the write
    function save(list) {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); return true; } catch (err) { return false; }
    }

    // The sets a player can choose, by name
    const usable = list => list.filter(s => !s.deleted).sort((a, b) => a.name.localeCompare(b.name));

    // A set's layouts as offsets from the middle of a half, -1 to 1 on both axes (the form DominoPips takes)
    function offsets(set) {
        const half = (GRID - 1) / 2;
        const out = {};
        Object.keys(set.layouts).forEach(n => { out[n] = set.layouts[n].map(([c, r]) => [(c - half) / half, (r - half) / half]); });
        return out;
    }

    return {
        VERSION: DOMINO_PATTERNS_VERSION,
        STORAGE_KEY, GRID, MAX_PIPS, NAME_LENGTH, STANDARD,
        newSet, normalize, merge, load, save, usable, offsets
    };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DominoPatterns;
