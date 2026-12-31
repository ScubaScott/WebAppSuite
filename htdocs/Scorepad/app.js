// Scorepad page controller: state, rendering, dialogs, persistence and cloud sync.
// Scoring rules live in core.js and the line chart in chart.js.
const APP_VERSION = "1.2";

const Core = ScorepadCore;

const SYNC_APP_ID = 'scorepad';
const STORAGE = { game: 'scorepadGame', prefs: 'scorepadPrefs' };
const UNDO_LIMIT = 30;
const CLOUD_TIMEOUT_MS = 3000;

let game;                    // the current game (see ScorepadCore.newGame)
let prefs;                   // { view: 'total' | 'byRound' | 'perRound' }
const undoStack = [];        // game snapshots as JSON strings, most recent last
let entry = null;            // { pid, sign: 1 | -1, text } while the points dialog is open
let storageWarned = false;   // true after the "could not save" message, until a save succeeds again
let wakeLock = null;

const $ = id => document.getElementById(id);

// Builds an element: attrs support class, text, on<event> handlers and plain attributes; null/false are skipped
function h(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(key => {
        const value = attrs[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value === true ? '' : value);
    });
    kids.flat().forEach(kid => { if (kid) node.append(kid); });
    return node;
}

function openDialog(dlg) {
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
}

function closeDialog(dlg) {
    if (typeof dlg.close === 'function') dlg.close();
    else dlg.removeAttribute('open');
}

let toastTimer = null;
function toast(message) {
    const node = $('toast');
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2400);
}

const show = value => Core.format(value, game.settings.decimals);

// ───────────────────────── Persistence and sync ─────────────────────────

function readJSON(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
}

function writeJSON(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch (e) {
        return false;        // storage full or blocked: keep running in memory
    }
}

// A missing game becomes an empty one stamped 0, so any cloud game wins over it
function loadLocal() {
    game = Core.normalizeGame(readJSON(STORAGE.game));
    if (!game) {
        game = Core.newGame();
        game.updatedAt = 0;
    }
    const p = readJSON(STORAGE.prefs) || {};
    prefs = { view: ['total', 'byRound', 'perRound'].includes(p.view) ? p.view : 'total' };
}

function syncToCloud() {
    if (window.SuiteProfile && !SuiteProfile.isGuest()) SuiteProfile.saveAppData(SYNC_APP_ID, { game });
}

// Stamps the game, saves it on this device, then queues the cloud backup
function persist() {
    game.updatedAt = Date.now();
    const saved = writeJSON(STORAGE.game, game);
    syncToCloud();
    if (saved) {
        storageWarned = false;
    } else if (!storageWarned) {
        storageWarned = true;
        SuiteDialog.alert('This device would not save the game, so scores will be lost when the page reloads.\nCheck that its storage is not full or blocked.', { title: 'Game not saved' });
    }
}

// Takes the cloud game when it is newer; if that would drop scores entered here, the user chooses
async function pullFromCloud() {
    if (!window.SuiteProfile || SuiteProfile.isGuest()) return;
    let remote = null;
    try {
        remote = await Promise.race([
            SuiteProfile.loadAppData(SYNC_APP_ID),
            new Promise(resolve => setTimeout(() => resolve(null), CLOUD_TIMEOUT_MS))
        ]);
    } catch (e) {
        remote = null;
    }
    const cloud = remote && Core.normalizeGame(remote.game);
    if (!cloud || cloud.updatedAt <= game.updatedAt) {
        if (game.updatedAt > (cloud ? cloud.updatedAt : 0)) syncToCloud();
        return;
    }
    if (Core.losesScores(game, cloud)) {
        const useCloud = await SuiteDialog.confirm(
            'Your account has a different saved game that does not have all the scores on this device.\nThis device: ' + describe(game) + '\nSaved copy: ' + describe(cloud),
            { title: 'Which game do you want?', confirmLabel: 'Use saved copy', cancelLabel: 'Keep this game', defaultCancel: true });
        if (!useCloud) {
            persist();       // stamped newer than the cloud copy so this game replaces it
            return;
        }
    }
    game = cloud;
    undoStack.length = 0;
    writeJSON(STORAGE.game, game);
    renderAll();
}

// One-line summary of a game for choosing between two copies
function describe(g) {
    return g.players.map(p => p.name + ' ' + Core.format(Core.total(g, p.id), g.settings.decimals)).join(', ') || 'no players';
}

// Reloads the saved game after another tab or a restored page may have changed it
function reloadSavedGame() {
    const before = game.id + ':' + game.updatedAt;
    loadLocal();
    if (game.id + ':' + game.updatedAt !== before) undoStack.length = 0;
    renderAll();
}

// ───────────────────────── Actions ─────────────────────────

// Applies a change to the game with an undo snapshot, saves and redraws
function change(mutate) {
    undoStack.push(JSON.stringify(game));
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    mutate();
    persist();
    renderAll();
}

function undo() {
    const snapshot = undoStack.pop();
    if (!snapshot) return;
    game = Core.normalizeGame(JSON.parse(snapshot));
    persist();
    renderAll();
    toast('Undone');
}

// Moves to another round; not an undo step, since no score changes
function setRound(ri) {
    Core.goToRound(game, ri);
    persist();
    renderAll();
}

function addPlayerFromForm(event) {
    event.preventDefault();
    if (game.players.length >= Core.MAX_PLAYERS) {
        toast('Up to ' + Core.MAX_PLAYERS + ' players');
        return;
    }
    const input = $('newPlayerInput');
    change(() => Core.addPlayer(game, input.value));
    input.value = '';
}

async function renamePlayer() {
    const player = entry && game.players.find(p => p.id === entry.pid);
    if (!player) return;
    closeDialog($('pointsDlg'));
    const name = await SuiteDialog.prompt('', { title: 'Rename player', value: player.name, confirmLabel: 'Save name' });
    if (name === null || !name.trim()) return;
    change(() => {
        const target = game.players.find(p => p.id === player.id);
        if (target) target.name = name.trim().slice(0, 20);
    });
}

async function removePlayer() {
    const player = entry && game.players.find(p => p.id === entry.pid);
    if (!player) return;
    closeDialog($('pointsDlg'));
    if (Object.keys(game.scores[player.id]).length) {
        const ok = await SuiteDialog.confirm('All of their scores in this game are deleted too.', {
            title: 'Remove ' + player.name + '?', confirmLabel: 'Remove player', cancelLabel: 'Keep player', danger: true
        });
        if (!ok) return;
    }
    change(() => Core.removePlayer(game, player.id));
    toast(player.name + ' removed');
}

async function newGame(keepPlayers) {
    const ok = await SuiteDialog.confirm(
        keepPlayers ? 'Every score goes back to 0 and the round goes back to 1.' : 'All players and scores are cleared.',
        {
            title: keepPlayers ? 'Start a new game?' : 'Clear everyone?',
            confirmLabel: keepPlayers ? 'Start new game' : 'Clear all', cancelLabel: 'Keep playing', danger: true
        });
    if (!ok) return;
    closeDialog($('settingsDlg'));
    change(() => { game = Core.newGame(keepPlayers ? game.players : [], game.settings); });
}

// ───────────────────────── Points dialog ─────────────────────────

function openPoints(pid) {
    entry = { pid, sign: 1, text: '' };
    renderPoints();
    openDialog($('pointsDlg'));
    $('pointsBody').focus();   // keeps typed digits and Enter going to the amount
}

function renderPoints() {
    const player = game.players.find(p => p.id === entry.pid);
    if (!player) return;
    const tracking = game.settings.trackRounds;
    const current = tracking ? Core.roundScore(game, player.id, game.round) : Core.total(game, player.id);
    const amount = entry.sign * (Number(entry.text) || 0);
    $('pointsTitle').textContent = player.name;
    $('pointsSub').textContent = tracking
        ? 'Round ' + (game.round + 1) + ': ' + show(current) + ' · Total: ' + show(Core.total(game, player.id))
        : 'Total: ' + show(current);
    $('plusBtn').setAttribute('aria-pressed', String(entry.sign === 1));
    $('minusBtn').setAttribute('aria-pressed', String(entry.sign === -1));
    const display = $('amount');
    display.textContent = (entry.sign === 1 ? '+' : '-') + (entry.text || '0');
    display.classList.toggle('negative', entry.sign === -1);
    $('amountResult').textContent = (tracking ? 'Round ' + (game.round + 1) : 'Total') + ' becomes ' + show(current + amount);
    $('dotKey').disabled = game.settings.decimals === 0;
    $('applyBtn').disabled = !amount;
    $('applyBtn').textContent = entry.sign === 1 ? 'Add points' : 'Remove points';
}

function pressKey(key) {
    entry.text = Core.typeKey(entry.text, key, game.settings.decimals);
    renderPoints();
}

function setSign(sign) {
    entry.sign = sign;
    renderPoints();
}

function applyPoints() {
    const amount = entry.sign * (Number(entry.text) || 0);
    if (!amount) return;
    const pid = entry.pid;
    closeDialog($('pointsDlg'));
    change(() => Core.addPoints(game, pid, amount));
    const player = game.players.find(p => p.id === pid);
    if (player) toast(player.name + ' ' + show(amount));
}

// Physical keyboards type into the amount the same way the on-screen keypad does
function onPointsKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); return; }
    if (/^\d$/.test(e.key) || e.key === '.') pressKey(e.key);
    else if (e.key === 'Backspace') pressKey('back');
    else if (e.key === '+') setSign(1);
    else if (e.key === '-') setSign(-1);
    // Enter applies the amount, also after tapping a sign or keypad button; on Cancel, Rename, Remove and the
    // apply button it keeps its normal click
    else if (e.key === 'Enter' && !e.target.closest('.dlg-actions, .dlg-head')) applyPoints();
    else return;
    e.preventDefault();
}

// ───────────────────────── Rendering ─────────────────────────

function renderAll() {
    renderRound();
    renderChart();
    renderPlayers();
    $('undoBtn').disabled = undoStack.length === 0;
}

function renderRound() {
    const tracking = game.settings.trackRounds;
    $('trackToggle').checked = tracking;
    $('roundNav').hidden = !tracking;
    $('roundTitle').textContent = 'Round ' + (game.round + 1);
    $('prevRoundBtn').disabled = game.round === 0;
    $('nextRoundBtn').disabled = game.round >= Core.MAX_ROUNDS - 1;
}

// The chart card: ranked bars (Total), or a line per player across the rounds
function renderChart() {
    // Without rounds there is nothing to compare across, so only the ranked totals show
    const view = game.settings.trackRounds ? prefs.view : 'total';
    const rows = Core.standings(game);
    $('viewSeg').hidden = !game.settings.trackRounds;
    $('viewSeg').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    $('lowNote').hidden = !game.settings.lowWins;

    const bars = $('bars');
    const chart = $('chart');
    const legend = $('legend');
    bars.hidden = view !== 'total';
    chart.style.display = view === 'total' ? 'none' : '';
    legend.hidden = view === 'total';
    bars.replaceChildren();
    legend.replaceChildren();

    if (!game.players.length) {
        bars.hidden = false;
        chart.style.display = 'none';
        legend.hidden = true;
        bars.append(h('li', { class: 'empty-note', text: 'Add players to see who is leading.' }));
        return;
    }

    if (view === 'total') {
        const anyScores = Core.hasScores(game);
        const graph = game.settings.negatives === 'graph';
        const layout = Core.barLayout(rows.map(r => r.total), game.settings.negatives);
        bars.style.setProperty('--zero', layout.zero + '%');
        // Labels the zero marker above the bars
        if (graph) bars.append(h('li', { class: 'bar-axis', 'aria-hidden': 'true' }, h('span', null, h('b', { text: '0' }))));
        rows.forEach((r, i) => {
            const item = h('li', { class: 'bar-row' + (anyScores && r.rank === 1 ? ' leader' : '') },
                h('span', { class: 'bar-rank', text: anyScores ? String(r.rank) : '-' }),
                h('span', { class: 'bar-name', text: r.player.name }),
                h('span', { class: 'bar-score', text: show(r.total) }),
                h('span', { class: 'bar-track' },
                    h('span', { class: 'bar-fill' + (graph ? '' : r.total < 0 ? ' shaded' : '') }),
                    graph ? h('span', { class: 'bar-zero' }) : null));
            item.style.setProperty('--pc', r.player.color);
            const fill = item.querySelector('.bar-fill');
            fill.style.marginLeft = layout.bars[i].left + '%';
            fill.style.width = layout.bars[i].width + '%';
            bars.append(item);
        });
        return;
    }

    ScorepadChart.render(chart, {
        rounds: Core.roundCount(game),
        series: game.players.map(p => ({ color: p.color, values: Core.series(game, p.id, view === 'byRound') })),
        selected: game.round,
        format: show,
        onRoundClick: setRound
    });
    rows.forEach(r => {
        const value = view === 'byRound' ? r.total : Core.roundScore(game, r.player.id, game.round);
        const chip = h('li', { class: 'legend-item' },
            h('span', { class: 'swatch' }),
            h('span', { text: r.player.name }),
            h('strong', { text: show(value) }));
        chip.style.setProperty('--pc', r.player.color);
        legend.append(chip);
    });
}

// Player list in the order added; each row is a button that opens the points dialog
function renderPlayers() {
    const list = $('playerList');
    list.replaceChildren();
    const rows = Core.standings(game);
    const anyScores = Core.hasScores(game);

    game.players.forEach(p => {
        const row = rows.find(r => r.player === p);
        const leader = anyScores && row.rank === 1;
        const item = h('li', { class: 'player' + (leader ? ' leader' : '') },
            h('button', { type: 'button', class: 'player-btn', onclick: () => openPoints(p.id) },
                h('span', { class: 'swatch' }),
                h('span', { class: 'player-name' },
                    h('strong', { text: p.name }),
                    game.settings.trackRounds ? h('small', { text: 'This round: ' + show(Core.roundScore(game, p.id, game.round)) }) : null),
                h('span', { class: 'player-total', text: show(row.total) })));
        item.style.setProperty('--pc', p.color);
        list.append(item);
    });
}

// ───────────────────────── Settings ─────────────────────────

function openSettings() {
    $('lowWinsInput').checked = game.settings.lowWins;
    $('decimalsSelect').value = String(game.settings.decimals);
    $('negativesSelect').value = game.settings.negatives;
    openDialog($('settingsDlg'));
}

// Settings apply as soon as they are changed
function saveSettings() {
    const chosen = $('decimalsSelect').value;
    change(() => {
        game.settings.lowWins = $('lowWinsInput').checked;
        game.settings.decimals = chosen === 'auto' ? 'auto' : Number(chosen);
        game.settings.negatives = $('negativesSelect').value;
    });
}

// ───────────────────────── Screen wake lock ─────────────────────────

// Keeps the screen on while the page is visible; skipped where unsupported or denied
async function requestWakeLock() {
    try {
        if ('wakeLock' in navigator && document.visibilityState === 'visible' && !wakeLock) {
            wakeLock = await navigator.wakeLock.request('screen');
            wakeLock.addEventListener('release', () => { wakeLock = null; });
        }
    } catch (e) {
        wakeLock = null;
    }
}

// ───────────────────────── Wiring ─────────────────────────

function bindEvents() {
    $('settingsBtn').addEventListener('click', openSettings);
    $('prevRoundBtn').addEventListener('click', () => setRound(game.round - 1));
    $('nextRoundBtn').addEventListener('click', () => setRound(game.round + 1));
    $('trackToggle').addEventListener('change', e => change(() => { game.settings.trackRounds = e.target.checked; }));
    $('undoBtn').addEventListener('click', undo);
    $('addForm').addEventListener('submit', addPlayerFromForm);
    $('viewSeg').addEventListener('click', e => {
        const btn = e.target.closest('button[data-view]');
        if (!btn) return;
        prefs.view = btn.dataset.view;
        writeJSON(STORAGE.prefs, prefs);
        renderChart();
    });

    $('plusBtn').addEventListener('click', () => setSign(1));
    $('minusBtn').addEventListener('click', () => setSign(-1));
    $('keypad').addEventListener('click', e => {
        const btn = e.target.closest('button[data-key]');
        if (btn) pressKey(btn.dataset.key);
    });
    $('applyBtn').addEventListener('click', applyPoints);
    $('pointsCancelBtn').addEventListener('click', () => closeDialog($('pointsDlg')));
    $('renameBtn').addEventListener('click', renamePlayer);
    $('removeBtn').addEventListener('click', removePlayer);
    $('pointsDlg').addEventListener('keydown', onPointsKey);

    $('lowWinsInput').addEventListener('change', saveSettings);
    $('decimalsSelect').addEventListener('change', saveSettings);
    $('negativesSelect').addEventListener('change', saveSettings);
    $('newGameBtn').addEventListener('click', () => newGame(true));
    $('clearAllBtn').addEventListener('click', () => newGame(false));
    $('settingsDoneBtn').addEventListener('click', () => closeDialog($('settingsDlg')));

    // Tapping the dimmed backdrop closes Settings. The points dialog closes only from its buttons, so a stray tap
    // or the Escape key never throws away a typed amount.
    $('settingsDlg').addEventListener('click', e => { if (e.target === $('settingsDlg')) closeDialog($('settingsDlg')); });
    $('pointsDlg').addEventListener('cancel', e => e.preventDefault());

    window.addEventListener('storage', e => { if (e.key === STORAGE.game && e.newValue) reloadSavedGame(); });
    window.addEventListener('pageshow', e => { if (e.persisted) reloadSavedGame(); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') requestWakeLock(); });

    // Sign-in pulls the cloud game; sign-out leaves an empty one because the suite clears the saved keys
    window.addEventListener('suite-profile-changed', e => {
        const action = e.detail && e.detail.action;
        if (action === 'login') {
            pullFromCloud();
        } else if (action === 'logout') {
            loadLocal();
            undoStack.length = 0;
            renderAll();
        }
    });
}

function init() {
    $('appVersion').textContent = APP_VERSION;
    loadLocal();
    bindEvents();
    renderAll();
    if (window.SuiteProfile) SuiteProfile.renderFooterIndicator($('syncSlot'));
    requestWakeLock();
    pullFromCloud();
}

init();
