// Farkle application version identifier
const VERSION = '1.7';

// ─── Storage keys ────────────────────────────────────────────────────────────
const STORAGE_KEYS = {
  players:  'farkle-players',
  settings: 'farkle-settings',
  game:     'farkle-game'
};

// Per-session view choices (which tab and which standings view are showing)
const SESSION_KEYS = {
  tab:       'farkle-tab',
  chartMode: 'farkle-chart-mode'
};

// ─── Defaults ────────────────────────────────────────────────────────────────
const defaultSettings = {
  single1:          100,
  single5:           50,
  threeKind:        100,   // multiplied by face value
  threeOnes:       1000,
  fourKind:        1000,
  fiveKind:        2000,
  sixKind:         3000,
  straight:        1500,
  threePairs:      1500,
  winningScore:   10000,
  openingThreshold: 500
};

const defaultPlayers = ['Player 1', 'Player 2', 'Player 3', 'Player 4'];

// How long a roll must be held on the field before its editor opens (ms), and how far the finger may drift (px)
const LONG_PRESS_MS   = 500;
const LONG_PRESS_MOVE = 10;

// ─── State ───────────────────────────────────────────────────────────────────
let players  = [];
let settings = { ...defaultSettings };

/*
  game.field: Array of "roll rows". Each row:
    { dice: number[], locked: boolean }
    - dice: the values entered for this roll
    - the last row is the current roll; earlier rows are locked to taps but can be
      changed through the roll editor (hold a roll on the field)

  game.hotDiceBase: Points accumulated before a hot-dice reset. These are
    preserved across field clears so recalcTurnScore() can add them back.

  game.playerOpened: array of booleans, whether each player has passed opening threshold

  game.undo: a copy of the game taken just before the last Bank or Farkle (without its own
    undo), so Back can return to that player's turn with their rolls intact. Cleared as soon
    as the next player enters a die, rolls, or the roster changes.
*/
let game = freshGame();

function freshGame() {
  return {
    started:              false,
    currentPlayerIndex:   0,
    scores:               [],
    turnScore:            0,
    hotDiceBase:          0,   // accumulated points from previous hot-dice cycles
    field:                [],   // array of roll rows
    turnActive:           false,
    lastRoundTriggered:   false,
    lastRoundStartIndex:  -1,
    gameOver:             false,
    playerOpened:         [],
    history:              [],   // per player: points scored each turn (0 for a farkle), in turn order
    undo:                 null  // snapshot for the Back button (see above)
  };
}

// ─── View state ──────────────────────────────────────────────────────────────
let activeTab = readSession(SESSION_KEYS.tab, 'game');
// Standings view: 'standings' (ranked list), 'cumulative' (running total chart) or 'perRound' (points each turn)
let chartMode = readSession(SESSION_KEYS.chartMode, 'standings');
let eventsBound = false;

// Matches the short landscape screen of a phone turned sideways; the standings chart then fills the screen
const landscapeQuery = window.matchMedia('(orientation: landscape) and (max-height: 520px)');

// ─── Boot ────────────────────────────────────────────────────────────────────
function init() {
  loadState();
  if (!eventsBound) {
    bindEvents();
    eventsBound = true;
  }
  const versionEl = document.getElementById('appVersion');
  if (versionEl) versionEl.textContent = VERSION;
  showTab(activeTab);
}

// ─── Persistence ─────────────────────────────────────────────────────────────
function loadState() {
  try {
    const sp = JSON.parse(localStorage.getItem(STORAGE_KEYS.players));
    const ss = JSON.parse(localStorage.getItem(STORAGE_KEYS.settings));
    const sg = JSON.parse(localStorage.getItem(STORAGE_KEYS.game));

    players  = Array.isArray(sp) && sp.length ? sp : defaultPlayers.slice();
    settings = { ...defaultSettings, ...(ss || {}) };

    if (sg && sg.started) {
      game = { ...freshGame(), ...sg };
      if (!Array.isArray(game.field))         game.field         = [];
      if (!Array.isArray(game.scores))        game.scores        = players.map(() => 0);
      if (!Array.isArray(game.playerOpened))  game.playerOpened  = players.map(() => false);
      if (typeof game.hotDiceBase !== 'number') game.hotDiceBase = 0;
      if (!Array.isArray(game.history))       game.history       = [];
      if (!game.undo || typeof game.undo !== 'object') game.undo = null;
      while (game.history.length < players.length) game.history.push([]);
    } else {
      game = freshGame();
      game.scores       = players.map(() => 0);
      game.playerOpened = players.map(() => false);
    }
  } catch (e) {
    players  = defaultPlayers.slice();
    settings = { ...defaultSettings };
    game     = freshGame();
    game.scores       = players.map(() => 0);
    game.playerOpened = players.map(() => false);
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEYS.players,  JSON.stringify(players));
  localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(settings));
  localStorage.setItem(STORAGE_KEYS.game,     JSON.stringify(game));
  // Sync player roster and scoring settings to cloud profile if logged in
  if (window.SuiteProfile && !SuiteProfile.isGuest()) {
    SuiteProfile.saveAppData('farkle', {
      players,
      settings,
      updatedAt: Date.now()
    });
  }
}

// Reads a sessionStorage value, falling back when storage is unavailable
function readSession(key, fallback) {
  try { return sessionStorage.getItem(key) || fallback; } catch (e) { return fallback; }
}

function writeSession(key, value) {
  try { sessionStorage.setItem(key, value); } catch (e) { /* private mode: choice is not remembered */ }
}

// ─── Event binding ───────────────────────────────────────────────────────────
function bindEvents() {
  // Tabs
  document.querySelectorAll('.tabs [role="tab"]').forEach(tab => {
    tab.addEventListener('click', () => showTab(tab.dataset.tab));
  });

  // Game panel
  document.getElementById('rollButton').addEventListener('click',   handleRoll);
  document.getElementById('bankButton').addEventListener('click',   handleBank);
  document.getElementById('farkleButton').addEventListener('click', handleFarkle);
  document.getElementById('backButton').addEventListener('click',   handleBack);
  document.querySelectorAll('.die-input-btn').forEach(btn => {
    btn.addEventListener('click', () => addDieToCurrentRoll(Number(btn.dataset.value)));
  });

  // Players panel
  document.getElementById('addPlayerButton').addEventListener('click',    addPlayer);
  document.getElementById('startNewGameButton').addEventListener('click', startNewGame);

  // Standings panel
  document.getElementById('chartModeSeg').addEventListener('click', e => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    setChartMode(btn.dataset.mode);
  });
  document.getElementById('rotateBtn').addEventListener('click', toggleLandscape);
  document.addEventListener('fullscreenchange', () => {
    const on = !!document.fullscreenElement;
    document.getElementById('rotateBtn').setAttribute('aria-pressed', on ? 'true' : 'false');
    if (!on) unlockOrientation();
  });
  // Redraw the chart at its new size when the window resizes or the phone turns
  window.addEventListener('resize', () => { if (activeTab === 'standings') renderStandings(); });

  // Settings dialog
  document.getElementById('settingsBtn').addEventListener('click', openSettings);
  document.getElementById('saveSettingsButton').addEventListener('click',  saveSettings);
  document.getElementById('resetSettingsButton').addEventListener('click', resetSettings);
  document.getElementById('closeSettingsButton').addEventListener('click', () => closeDialog(document.getElementById('settingsDlg')));

  // Roll editor dialog
  document.getElementById('rollEditCancel').addEventListener('click', closeRollEditor);
  document.getElementById('rollEditSave').addEventListener('click',   saveRollEdit);
}

// ─── Render dispatcher ───────────────────────────────────────────────────────
// Renders every panel; hidden panels are cheap and stay current for the next tab switch
function render() {
  renderGame();
  renderPlayers();
  populateSettingsForm();
  if (activeTab === 'standings') renderStandings();
}

// ─── Tabs ────────────────────────────────────────────────────────────────────
// Shows one panel (game, players or standings), marks its tab selected and renders it
function showTab(name) {
  if (!['game', 'players', 'standings'].includes(name)) name = 'game';
  activeTab = name;
  writeSession(SESSION_KEYS.tab, name);
  document.body.dataset.tab = name;

  document.querySelectorAll('.tabs [role="tab"]').forEach(tab => {
    tab.setAttribute('aria-selected', String(tab.dataset.tab === name));
  });
  document.querySelectorAll('.tab-panel').forEach(panel => {
    panel.hidden = panel.id !== `panel-${name}`;
  });

  // The game panel is always rendered so turn state (and the saved game) stays current
  renderGame();
  if (name === 'players')   renderPlayers();
  if (name === 'standings') renderStandings();
}

// ─── Dialog helpers ──────────────────────────────────────────────────────────
// Opens a dialog, falling back to the open attribute where showModal is unsupported
function openDialog(dlg) {
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');
}

function closeDialog(dlg) {
  if (typeof dlg.close === 'function' && dlg.open) dlg.close();
  else dlg.removeAttribute('open');
}

// Themed confirmation; resolves true when the user confirms
async function confirmAction(message, options) {
  if (typeof SuiteDialog !== 'undefined') return SuiteDialog.confirm(message, options);
  return true;
}

// ═══════════════════════════════════════════════════════════════════════════
//  GAME PANEL
// ═══════════════════════════════════════════════════════════════════════════

function renderGame() {
  const nameEl = document.getElementById('playerName');
  const statusEl = document.getElementById('statusLine');

  if (!players.length) {
    nameEl.textContent = 'No players';
    statusEl.textContent = 'Add players on the Players tab to begin.';
    statusEl.className = 'status-line status-warn';
    return;
  }

  if (!game.started) {
    game.started      = true;
    game.scores       = players.map(() => 0);
    game.playerOpened = players.map(() => false);
    saveState();
  }

  if (!game.turnActive && !game.gameOver) {
    beginTurn();
  }
  // Keep the turn total in step with the field (and with any scoring settings change)
  if (game.turnActive) recalcTurnScore();

  const idx           = game.currentPlayerIndex;
  const currentPlayer = players[idx] || players[0];
  const currentScore  = game.scores[idx] || 0;
  const rankings      = getRankings();
  const place         = rankings.findIndex(e => e.index === idx) + 1;

  // Row 1: name (sized by length, ellipsis past that), place and total
  nameEl.textContent = currentPlayer;
  nameEl.title       = currentPlayer;
  nameEl.className   = `player-name ${nameSizeClass(currentPlayer)}`;
  document.getElementById('playerScore').textContent = currentScore.toLocaleString();
  document.getElementById('playerPlace').textContent = place ? `${place}${ordinal(place)}` : '--';

  // Row 2: the most relevant status message
  const status = getStatusMessage(idx);
  statusEl.textContent = status.text;
  statusEl.className   = `status-line status-${status.tone}`;

  // Running turn total in the field heading
  document.getElementById('turnScore').textContent = game.turnScore.toLocaleString();

  renderField();
  renderDiceButtons();
  renderValidation();
  renderActionButtons();
  saveState();
}

// Picks a font-size class so longer names shrink before they are cut off with an ellipsis
function nameSizeClass(name) {
  const len = String(name).length;
  if (len <= 10) return 'name-lg';
  if (len <= 16) return 'name-md';
  return 'name-sm';
}

// Status line for the current player, most important first:
// game over → last-round target → opening requirement → distance to the winning score.
// Returns { text, tone } where tone is one of 'over', 'last', 'warn', 'ok'.
function getStatusMessage(idx) {
  if (game.gameOver) {
    const winner = getRankings()[0];
    return { text: winner ? `Game over · ${winner.name} wins with ${winner.score.toLocaleString()}` : 'Game over', tone: 'over' };
  }
  if (game.lastRoundTriggered) {
    const msg = getLastRoundTargetMessage(idx);
    if (msg) return { text: msg, tone: 'last' };
  }
  if (!game.playerOpened[idx]) {
    return { text: `Needs ${settings.openingThreshold.toLocaleString()} this turn to get on the board`, tone: 'warn' };
  }
  const toWin = Math.max(0, settings.winningScore - (game.scores[idx] || 0));
  return { text: `${toWin.toLocaleString()} to reach ${settings.winningScore.toLocaleString()}`, tone: 'ok' };
}

// ─── Field rendering ─────────────────────────────────────────────────────────
// Rolls are listed newest first. The current roll's dice can be tapped to remove them;
// holding any roll opens the roll editor.
function renderField() {
  const container = document.getElementById('fieldArea');
  if (!container) return;

  if (!game.field.length) {
    container.innerHTML = '<p class="field-empty">No dice yet. Tap a die to start the roll.</p>';
    return;
  }

  const lastIndex = game.field.length - 1;
  const rowsHtml = game.field.map((row, rowIndex) => {
    const isCurrentRow = rowIndex === lastIndex;
    const rowScore     = scoreForSelection(row.dice);
    const valid        = rowScore > 0 || row.dice.length === 0;

    const diceHtml = row.dice.length
      ? row.dice.map((val, dieIndex) => isCurrentRow
          ? `<button type="button" class="field-die field-die-removable" data-die="${dieIndex}" aria-label="Remove ${val}">${dieSVG(val)}</button>`
          : `<span class="field-die field-die-locked" aria-label="${val}">${dieSVG(val)}</span>`
        ).join('')
      : '<span class="no-dice-yet">Tap dice below</span>';

    return `
      <div class="roll-row ${isCurrentRow ? 'roll-row-active' : 'roll-row-locked'}" data-row="${rowIndex}">
        <div class="roll-row-label">
          <span>Roll ${rowIndex + 1}</span>
          ${row.dice.length ? `<span class="row-score ${valid ? '' : 'row-score-invalid'}">${valid ? '+' + rowScore.toLocaleString() : 'No score'}</span>` : ''}
        </div>
        <div class="roll-row-dice">${diceHtml}</div>
      </div>
    `;
  }).reverse();

  // Points carried from earlier hot-dice cycles this turn
  if (game.hotDiceBase > 0) {
    rowsHtml.push(`
      <div class="roll-row roll-row-carry">
        <span>&#128293; Hot dice carried</span>
        <span class="row-score">+${game.hotDiceBase.toLocaleString()}</span>
      </div>
    `);
  }

  container.innerHTML = rowsHtml.join('');

  container.querySelectorAll('.field-die-removable').forEach(btn => {
    btn.addEventListener('click', () => {
      if (Date.now() < suppressDieClickUntil) return;
      removeDieFromCurrentRoll(Number(btn.dataset.die));
    });
  });
  container.querySelectorAll('.roll-row[data-row]').forEach(rowEl => {
    bindLongPress(rowEl, Number(rowEl.dataset.row));
  });
}

// ─── Long press on a roll ────────────────────────────────────────────────────
// A tap that ends a long press must not also remove a die
let suppressDieClickUntil = 0;

// Opens the roll editor when the row is held still for LONG_PRESS_MS
function bindLongPress(rowEl, rowIndex) {
  let timer = null;
  let startX = 0;
  let startY = 0;

  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    rowEl.classList.remove('roll-row-pressing');
  };

  rowEl.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!game.turnActive || game.gameOver) return;
    startX = e.clientX;
    startY = e.clientY;
    cancel();
    rowEl.classList.add('roll-row-pressing');
    timer = setTimeout(() => {
      timer = null;
      rowEl.classList.remove('roll-row-pressing');
      suppressDieClickUntil = Date.now() + 700;
      if (navigator.vibrate) navigator.vibrate(15);
      openRollEditor(rowIndex);
    }, LONG_PRESS_MS);
  });
  rowEl.addEventListener('pointermove', e => {
    if (timer && Math.hypot(e.clientX - startX, e.clientY - startY) > LONG_PRESS_MOVE) cancel();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(type => rowEl.addEventListener(type, cancel));
  // Stops the browser's own long-press menu from appearing over the editor
  rowEl.addEventListener('contextmenu', e => e.preventDefault());
}

// ─── Roll editor ─────────────────────────────────────────────────────────────
// rollEdit: { rowIndex, dice } while the editor is open; dice is a working copy saved on "Save roll"
let rollEdit = null;

function openRollEditor(rowIndex) {
  const row = game.field[rowIndex];
  if (!row) return;
  rollEdit = { rowIndex, dice: row.dice.slice() };

  // Add buttons are built once; their enabled state follows the dice limit
  const addBox = document.getElementById('rollEditAdd');
  if (!addBox.children.length) {
    addBox.innerHTML = [1, 2, 3, 4, 5, 6].map(v =>
      `<button type="button" class="field-die roll-edit-add-btn" data-value="${v}" aria-label="Add a ${v}">${dieSVG(v)}</button>`
    ).join('');
    addBox.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!rollEdit || rollEditFull()) return;
        rollEdit.dice.push(Number(btn.dataset.value));
        renderRollEditor();
      });
    });
  }

  renderRollEditor();
  openDialog(document.getElementById('rollEditDlg'));
}

// True when the working copy plus every other roll on the field already uses all 6 dice
function rollEditFull() {
  const otherDice = game.field.reduce((sum, row, i) => i === rollEdit.rowIndex ? sum : sum + row.dice.length, 0);
  return otherDice + rollEdit.dice.length >= 6;
}

function renderRollEditor() {
  if (!rollEdit) return;
  const isCurrentRow = rollEdit.rowIndex === game.field.length - 1;
  const score        = scoreForSelection(rollEdit.dice);

  document.getElementById('rollEditTitle').textContent = `Edit roll ${rollEdit.rowIndex + 1}`;
  document.getElementById('rollEditScore').textContent = rollEdit.dice.length
    ? (score > 0 ? `Scores +${score.toLocaleString()}` : 'These dice do not score')
    : 'No dice';

  const diceBox = document.getElementById('rollEditDice');
  diceBox.innerHTML = rollEdit.dice.length
    ? rollEdit.dice.map((val, i) =>
        `<button type="button" class="field-die field-die-removable" data-die="${i}" aria-label="Remove ${val}">${dieSVG(val)}</button>`
      ).join('')
    : '<span class="no-dice-yet">No dice in this roll.</span>';
  diceBox.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => {
      rollEdit.dice.splice(Number(btn.dataset.die), 1);
      renderRollEditor();
    });
  });

  const full = rollEditFull();
  document.querySelectorAll('#rollEditAdd button').forEach(btn => { btn.disabled = full; });

  // Earlier rolls must still score; the current roll may be left empty or incomplete
  document.getElementById('rollEditSave').disabled = !isCurrentRow && score === 0;
}

function saveRollEdit() {
  if (!rollEdit) return;
  const row = game.field[rollEdit.rowIndex];
  const isCurrentRow = rollEdit.rowIndex === game.field.length - 1;
  if (row && (isCurrentRow || scoreForSelection(rollEdit.dice) > 0)) {
    row.dice = rollEdit.dice.slice();
    clearUndo();
    recalcTurnScore();
  }
  closeRollEditor();
  renderGame();
}

function closeRollEditor() {
  rollEdit = null;
  closeDialog(document.getElementById('rollEditDlg'));
}

// ─── Dice input buttons ───────────────────────────────────────────────────────
function renderDiceButtons() {
  const lockedDice       = game.field.slice(0, -1).reduce((sum, row) => sum + row.dice.length, 0);
  const currentRowDice   = currentRow() ? currentRow().dice.length : 0;
  const maxForCurrentRow = 6 - lockedDice;

  document.querySelectorAll('.die-input-btn').forEach(btn => {
    const disabled = !game.turnActive || game.gameOver || currentRowDice >= maxForCurrentRow;
    btn.disabled = disabled;
    btn.classList.toggle('die-btn-disabled', disabled);
  });
}

// ─── Validation message ───────────────────────────────────────────────────────
function renderValidation() {
  const el = document.getElementById('rollValidation');
  if (!el) return;

  const row = currentRow();
  if (!row || !row.dice.length) { el.classList.add('hidden'); return; }

  const score = scoreForSelection(row.dice);
  if (score > 0) {
    el.classList.add('hidden');
  } else {
    el.textContent = `⚠ Those dice don't score. Remove non-scoring dice or press Farkle.`;
    el.classList.remove('hidden');
  }
}

// ─── Action button state ──────────────────────────────────────────────────────
function renderActionButtons() {
  const rollBtn   = document.getElementById('rollButton');
  const bankBtn   = document.getElementById('bankButton');
  const farkleBtn = document.getElementById('farkleButton');
  const backBtn   = document.getElementById('backButton');

  const row            = currentRow();
  const rowDice        = row ? row.dice : [];
  const rowScore       = scoreForSelection(rowDice);
  const rowIsValid     = rowDice.length === 0 || rowScore > 0;
  const lockedDice     = game.field.slice(0, -1).reduce((s, r) => s + r.dice.length, 0);

  const idx            = game.currentPlayerIndex;
  const opened         = game.playerOpened[idx] || false;
  const meetsOpening   = opened || game.turnScore >= settings.openingThreshold;

  // Roll: the current roll has scoring dice, or earlier rolls (after an edit) already use all 6 dice (hot dice)
  const canRoll = game.turnActive && rowIsValid &&
    ((rowDice.length > 0 && lockedDice < 6) || (rowDice.length === 0 && lockedDice === 6));
  rollBtn.disabled = game.gameOver || !canRoll;

  // Bank: must have a score and meet opening threshold
  bankBtn.disabled = !game.turnActive || game.turnScore === 0 || !meetsOpening || !rowIsValid;

  // Farkle: always available while turn active
  farkleBtn.disabled = !game.turnActive;

  // Back: only right after a Bank or Farkle, before the next player starts
  backBtn.disabled = !game.undo;
}

// ─── Die manipulation ─────────────────────────────────────────────────────────

function addDieToCurrentRoll(value) {
  if (!game.turnActive || game.gameOver) return;
  if (!game.field.length) return;

  const row        = currentRow();
  const lockedDice = game.field.slice(0, -1).reduce((s, r) => s + r.dice.length, 0);
  if (lockedDice + row.dice.length >= 6) return;

  row.dice.push(value);
  clearUndo();
  recalcTurnScore();
  renderGame();
}

function removeDieFromCurrentRoll(dieIndex) {
  if (!game.turnActive || game.gameOver) return;
  const row = currentRow();
  if (!row) return;
  row.dice.splice(dieIndex, 1);
  clearUndo();
  recalcTurnScore();
  renderGame();
}

function currentRow() {
  return game.field.length ? game.field[game.field.length - 1] : null;
}

// ─── Turn score ───────────────────────────────────────────────────────────────
//
// turnScore = hotDiceBase + sum of scores from all rows in the current field.
// hotDiceBase carries forward points earned before a hot-dice reset so they
// aren't lost when game.field is cleared.
//
function recalcTurnScore() {
  const fieldScore  = game.field.reduce((sum, row) => sum + scoreForSelection(row.dice), 0);
  game.turnScore    = game.hotDiceBase + fieldScore;
}

// ─── Roll button ──────────────────────────────────────────────────────────────

function handleRoll() {
  if (game.gameOver) return;

  if (!game.turnActive) {
    startTurn();
    return;
  }

  const row        = currentRow();
  const rowDice    = row ? row.dice : [];
  const rowScore   = scoreForSelection(rowDice);
  const lockedDice = game.field.slice(0, -1).reduce((s, r) => s + r.dice.length, 0);

  // An empty current roll is only allowed when the earlier rolls already use all 6 dice
  if (rowDice.length && rowScore === 0) return;
  if (!rowDice.length && lockedDice !== 6) return;

  const totalDiceUsed = lockedDice + rowDice.length;
  clearUndo();

  if (totalDiceUsed === 6) {
    // ── Hot dice! All 6 dice scored — bank the field score into hotDiceBase
    //    and reset the field so the player can roll all 6 again.
    const fieldScore    = game.field.reduce((sum, r) => sum + scoreForSelection(r.dice), 0);
    game.hotDiceBase   += fieldScore;
    game.turnScore      = game.hotDiceBase;   // keep display correct immediately
    game.field          = [{ dice: [], locked: false }];
    showToast('🔥 Hot dice! Roll all 6 again!');
    renderGame();
    return;
  }

  // Normal re-roll: lock current row, open a new empty one
  row.locked = true;
  game.field.push({ dice: [], locked: false });
  recalcTurnScore();
  renderGame();
}

function beginTurn() {
  game.turnActive  = true;
  game.turnScore   = 0;
  game.hotDiceBase = 0;
  game.field       = [{ dice: [], locked: false }];
}

function startTurn() {
  beginTurn();
  renderGame();
}

// ─── Bank ─────────────────────────────────────────────────────────────────────

function handleBank() {
  if (!game.turnActive || game.gameOver) return;

  const row = currentRow();
  if (row && row.dice.length > 0 && scoreForSelection(row.dice) === 0) return;

  // turnScore = hot-dice carry + every roll on the field, including the current one
  recalcTurnScore();
  const totalToBank = game.turnScore;
  if (totalToBank === 0) return;

  const idx = game.currentPlayerIndex;
  if (!game.playerOpened[idx] && totalToBank < settings.openingThreshold) return;

  const snapshot = snapshotGame();
  game.playerOpened[idx] = true;
  game.scores[idx] = (game.scores[idx] || 0) + totalToBank;
  completeTurn(totalToBank, snapshot);
}

// ─── Farkle ───────────────────────────────────────────────────────────────────

function handleFarkle() {
  if (!game.turnActive || game.gameOver) return;
  completeTurn(0, snapshotGame());
}

// ─── Back (undo the last Bank or Farkle) ─────────────────────────────────────

// Deep copy of the game for the Back button, without the previous snapshot inside it
function snapshotGame() {
  const copy = JSON.parse(JSON.stringify(game));
  copy.undo = null;
  return copy;
}

function clearUndo() {
  game.undo = null;
}

// Returns to the previous player's turn exactly as it was before Bank/Farkle:
// their rolls are back on the field and scores, history and round state are restored
function handleBack() {
  if (!game.undo) return;
  game = { ...freshGame(), ...game.undo, undo: null };

  closeSummary();
  const banner = document.getElementById('lastRoundBanner');
  if (banner) banner.classList.add('hidden');

  saveState();
  if (activeTab !== 'game') showTab('game');
  else renderGame();
  showToast(`Back to ${players[game.currentPlayerIndex] || 'the last player'}'s turn`);
}

// ─── End of turn ─────────────────────────────────────────────────────────────

// points: what the player banked this turn (0 for a farkle); recorded for the standings chart
// snapshot: the game as it was before the Bank/Farkle, kept for the Back button
function completeTurn(points, snapshot) {
  game.undo = snapshot || null;

  const who = game.currentPlayerIndex;
  if (!Array.isArray(game.history[who])) game.history[who] = [];
  game.history[who].push(points || 0);

  game.turnActive  = false;
  game.turnScore   = 0;
  game.hotDiceBase = 0;
  game.field       = [];

  const prevIndex = game.currentPlayerIndex;
  game.currentPlayerIndex = (game.currentPlayerIndex + 1) % players.length;

  if (!game.lastRoundTriggered) {
    const winners = game.scores.map((s, i) => ({ score: s, index: i })).filter(e => e.score >= settings.winningScore);
    if (winners.length) {
      game.lastRoundTriggered  = true;
      game.lastRoundStartIndex = game.currentPlayerIndex;
      showLastRoundBanner(players[prevIndex]);
    }
  } else {
    if (game.currentPlayerIndex === game.lastRoundStartIndex) {
      game.gameOver = true;
      showGameOverSummary();
    }
  }

  if (!game.gameOver && game.currentPlayerIndex === 0 && !game.lastRoundTriggered) {
    showRoundSummary();
  }

  saveState();
  renderGame();
}

// ─── Round / game-over summaries ─────────────────────────────────────────────

// Ranked list markup shared by the round and game-over summaries
function summaryListHtml(rankings) {
  return `
    <ol class="summary-list">
      ${rankings.map(e => `
        <li>
          <span class="summary-name">${escHtml(e.name)}</span>
          <span class="summary-score">${e.score.toLocaleString()}</span>
        </li>
      `).join('')}
    </ol>
  `;
}

function showRoundSummary() {
  const overlay = document.getElementById('summaryOverlay');
  if (!overlay) return;

  overlay.innerHTML = `
    <div class="summary-card">
      <h2>Round complete</h2>
      ${summaryListHtml(getRankings())}
      <div class="button-row centered">
        <button type="button" class="btn btn-ghost" data-summary="back">&#8630; Back</button>
        <button type="button" class="btn btn-primary" data-summary="continue">Continue</button>
      </div>
    </div>
  `;
  bindSummaryButtons(overlay);
  overlay.classList.remove('hidden');
}

function showLastRoundBanner(triggerName) {
  const banner = document.getElementById('lastRoundBanner');
  if (!banner) return;
  banner.textContent = `🎲 ${triggerName} hit ${settings.winningScore.toLocaleString()}! Last round — everyone gets one more turn.`;
  banner.classList.remove('hidden');
  setTimeout(() => banner.classList.add('hidden'), 6000);
}

// Plain-text last-round message for the status line (shown with textContent)
function getLastRoundTargetMessage(playerIndex) {
  if (!game.lastRoundTriggered) return '';

  const leader = players.reduce((best, _, index) => {
    const score = game.scores[index] || 0;
    if (score > best.score || (score === best.score && index < best.index)) {
      return { score, index };
    }
    return best;
  }, { score: -Infinity, index: -1 });

  if (leader.index < 0) return '';

  const playerScore = game.scores[playerIndex] || 0;
  const leaderScore = leader.score || 0;
  const leaderName = players[leader.index] || 'the leader';

  if (leader.index === playerIndex) {
    return `Last round · leading with ${leaderScore.toLocaleString()}`;
  }

  const needed = Math.max(0, leaderScore - playerScore);
  if (needed === 0) {
    return `Last round · tied with ${leaderName}`;
  }

  return `Last round · ${needed.toLocaleString()} to tie ${leaderName}`;
}

function showGameOverSummary() {
  const overlay  = document.getElementById('summaryOverlay');
  if (!overlay) return;
  const rankings = getRankings();
  const winner   = rankings[0];

  overlay.innerHTML = `
    <div class="summary-card">
      <h2>🏆 Game over!</h2>
      <p class="summary-winner">${escHtml(winner.name)} wins with ${winner.score.toLocaleString()} points!</p>
      ${summaryListHtml(rankings)}
      <div class="button-row centered">
        <button type="button" class="btn btn-ghost" data-summary="back">&#8630; Back</button>
        <button type="button" class="btn btn-ghost" data-summary="continue">Close</button>
        <button type="button" class="btn btn-primary" data-summary="newgame">New game</button>
      </div>
    </div>
  `;
  bindSummaryButtons(overlay);
  overlay.classList.remove('hidden');
}

// Wires the summary buttons: Back undoes the last turn, Continue/Close dismisses, New game opens Players
function bindSummaryButtons(overlay) {
  overlay.querySelectorAll('button[data-summary]').forEach(btn => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.summary;
      if (action === 'back') { handleBack(); return; }
      closeSummary();
      if (action === 'newgame') showTab('players');
    });
  });
}

function closeSummary() {
  const overlay = document.getElementById('summaryOverlay');
  if (overlay) overlay.classList.add('hidden');
}

// ═══════════════════════════════════════════════════════════════════════════
//  PLAYERS PANEL
// ═══════════════════════════════════════════════════════════════════════════

function renderPlayers() {
  const list = document.getElementById('playersList');
  if (!list) return;

  if (!players.length) {
    list.innerHTML = '<p class="subtle">No players yet. Add one above.</p>';
    return;
  }

  list.innerHTML = players.map((name, i) => `
    <div class="player-row">
      <input type="text" value="${escHtml(name)}" data-index="${i}" aria-label="Player ${i+1} name" />
      <div class="player-actions">
        <button type="button" class="btn icon-btn" data-action="up"     data-index="${i}" aria-label="Move up"    ${i === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="btn icon-btn" data-action="down"   data-index="${i}" aria-label="Move down"  ${i === players.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="btn icon-btn btn-danger" data-action="remove" data-index="${i}" aria-label="Remove player">×</button>
      </div>
    </div>
  `).join('');

  list.querySelectorAll('input').forEach(inp => {
    inp.addEventListener('change', () => updatePlayerName(Number(inp.dataset.index), inp.value));
  });
  list.querySelectorAll('button[data-action]').forEach(btn => {
    btn.addEventListener('click', () => handlePlayerAction(btn.dataset.action, Number(btn.dataset.index)));
  });
}

function addPlayer() {
  players.push(`Player ${players.length + 1}`);
  game.scores.push(0);
  game.playerOpened.push(false);
  if (Array.isArray(game.history)) game.history.push([]);
  clearUndo();
  saveState();
  renderPlayers();
}

function updatePlayerName(index, value) {
  players[index] = value.trim() || `Player ${index + 1}`;
  saveState();
  renderPlayers();
}

// Swaps two seats in every per-player array of the game
function swapSeats(a, b) {
  [players[a], players[b]] = [players[b], players[a]];
  [game.scores[a], game.scores[b]] = [game.scores[b], game.scores[a]];
  if (Array.isArray(game.playerOpened)) [game.playerOpened[a], game.playerOpened[b]] = [game.playerOpened[b], game.playerOpened[a]];
  if (Array.isArray(game.history))      [game.history[a], game.history[b]] = [game.history[b], game.history[a]];
}

async function handlePlayerAction(action, i) {
  if (action === 'remove') {
    const ok = await confirmAction('Their score in this game is removed too.', {
      title: `Remove ${players[i]}?`,
      confirmLabel: 'Remove player',
      danger: true,
      defaultCancel: true
    });
    if (!ok) return;
    players.splice(i, 1);
    game.scores.splice(i, 1);
    if (Array.isArray(game.playerOpened)) game.playerOpened.splice(i, 1);
    if (Array.isArray(game.history)) game.history.splice(i, 1);
    if (game.currentPlayerIndex >= players.length) game.currentPlayerIndex = 0;
    clearUndo();
    saveState();
    renderPlayers();
    return;
  }
  if (action === 'up' && i > 0) {
    swapSeats(i - 1, i);
    clearUndo();
    saveState(); renderPlayers();
  }
  if (action === 'down' && i < players.length - 1) {
    swapSeats(i, i + 1);
    clearUndo();
    saveState(); renderPlayers();
  }
}

async function startNewGame() {
  const ok = await confirmAction('All scores in the current game are cleared.', {
    title: 'Start a new game?',
    confirmLabel: 'Start new game',
    danger: true,
    defaultCancel: true
  });
  if (!ok) return;

  game = freshGame();
  game.scores       = players.map(() => 0);
  game.playerOpened = players.map(() => false);
  game.history      = players.map(() => []);
  game.started      = true;
  closeSummary();
  saveState();
  showTab('game');
}

// ═══════════════════════════════════════════════════════════════════════════
//  SETTINGS DIALOG
// ═══════════════════════════════════════════════════════════════════════════

function openSettings() {
  populateSettingsForm();
  openDialog(document.getElementById('settingsDlg'));
}

function populateSettingsForm() {
  const form = document.getElementById('settingsForm');
  if (!form) return;
  Object.entries(settings).forEach(([key, val]) => {
    const inp = form.querySelector(`[name="${key}"]`);
    if (inp) inp.value = val;
  });
}

function saveSettings() {
  const form = document.getElementById('settingsForm');
  if (!form) return;
  Object.keys(defaultSettings).forEach(key => {
    const inp = form.querySelector(`[name="${key}"]`);
    if (inp) settings[key] = Number(inp.value) || 0;
  });
  // Scores of the rolls already on the field follow the new values
  recalcTurnScore();
  saveState();
  closeDialog(document.getElementById('settingsDlg'));
  render();
  showToast('Settings saved.');
}

// Fills the form with the default values; they apply once Save is pressed
function resetSettings() {
  const form = document.getElementById('settingsForm');
  if (!form) return;
  Object.entries(defaultSettings).forEach(([key, val]) => {
    const inp = form.querySelector(`[name="${key}"]`);
    if (inp) inp.value = val;
  });
  showToast('Defaults filled in. Press Save to apply.');
}

// ═══════════════════════════════════════════════════════════════════════════
//  STANDINGS PANEL
// ═══════════════════════════════════════════════════════════════════════════

function setChartMode(mode) {
  if (!['standings', 'cumulative', 'perRound'].includes(mode)) mode = 'standings';
  chartMode = mode;
  writeSession(SESSION_KEYS.chartMode, mode);
  renderStandings();
}

// Draws the standings card: the ranked list, or the chart with its legend
function renderStandings() {
  if (!['standings', 'cumulative', 'perRound'].includes(chartMode)) chartMode = 'standings';
  const showList = chartMode === 'standings';

  document.querySelectorAll('#chartModeSeg button').forEach(b => {
    b.setAttribute('aria-pressed', String(b.dataset.mode === chartMode));
  });
  document.getElementById('standingsList').hidden = !showList;
  document.getElementById('chartWrap').hidden     = showList;
  document.getElementById('legend').hidden        = showList;

  if (showList) renderStandingsList();
  else renderStandingsChart();
}

function renderStandingsList() {
  const list = document.getElementById('standingsList');
  if (!list) return;
  const rankings = getRankings();
  const winning  = settings.winningScore;

  if (!rankings.length) {
    list.innerHTML = '<p class="subtle">No players yet.</p>';
    return;
  }

  list.innerHTML = rankings.map((entry, i) => {
    const pct = Math.min(100, winning > 0 ? (entry.score / winning) * 100 : 0);
    return `
      <div class="standing-row">
        <span class="standing-place">${i+1}${ordinal(i+1)}</span>
        <div class="standing-info">
          <span class="standing-name" title="${escHtml(entry.name)}">${escHtml(entry.name)}</span>
          <div class="progress-bar"><span style="width:${pct.toFixed(1)}%"></span></div>
        </div>
        <span class="standing-score">${entry.score.toLocaleString()}</span>
      </div>
    `;
  }).join('');
}

// Builds the per-player series for the chart from game.history and draws it with the legend
function renderStandingsChart() {
  const svg  = document.getElementById('chart');
  const wrap = document.getElementById('chartWrap');
  if (!svg || typeof FarkleChart === 'undefined') return;

  const history = players.map((_, i) => (game.history && game.history[i]) || []);
  const rounds  = Math.max(0, ...history.map(h => h.length));

  const series = players.map((name, i) => {
    let running = 0;
    const values = history[i].map(pts => {
      running += pts;
      return chartMode === 'cumulative' ? running : pts;
    });
    while (values.length < rounds) values.push(null);   // players yet to take that round
    return { name, color: FarkleChart.COLORS[i % FarkleChart.COLORS.length], values };
  });

  // Draw at the box's real size: filling the screen in landscape, a fixed proportion otherwise
  const width = wrap.clientWidth || 640;
  const height = landscapeQuery.matches && wrap.clientHeight
    ? wrap.clientHeight
    : Math.round(Math.min(340, Math.max(200, width * 0.6)));
  FarkleChart.render(svg, { rounds, series }, { width, height });

  // Legend shows each player's color with their current total
  const legend = document.getElementById('legend');
  legend.innerHTML = series.map((s, i) => `
    <li class="legend-item">
      <span class="legend-swatch" style="background:${s.color}"></span>
      <span class="legend-name">${escHtml(s.name)}</span> <strong>${(game.scores[i] || 0).toLocaleString()}</strong>
    </li>`).join('');
}

// ─── Landscape (fullscreen + orientation lock) ───────────────────────────────

// Releases the orientation lock when it exists
function unlockOrientation() {
  try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) { /* not locked */ }
}

// Turns the standings chart to landscape: fullscreen plus an orientation lock where the browser
// allows it, otherwise a tip to turn the phone. A second tap leaves fullscreen.
async function toggleLandscape() {
  if (chartMode === 'standings') setChartMode('cumulative');
  try {
    if (document.fullscreenElement) {
      unlockOrientation();
      await document.exitFullscreen();
      return;
    }
    if (!document.documentElement.requestFullscreen) throw new Error('Fullscreen unsupported');
    await document.documentElement.requestFullscreen();
    await screen.orientation.lock('landscape');
  } catch (e) {
    // Fullscreen or the lock is unsupported or refused: leave fullscreen and explain how to rotate
    try { if (document.fullscreenElement) await document.exitFullscreen(); } catch (err) { /* already out */ }
    if (!landscapeQuery.matches && typeof SuiteDialog !== 'undefined') {
      SuiteDialog.alert('Turn your phone sideways to see the wide graph.', { title: 'Landscape view' });
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
//  SCORING ENGINE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Score a set of dice values for a single roll row.
 * Returns 0 if any dice present don't form a valid scoring combination
 * (i.e. every die in the selection must contribute to a score).
 */
function scoreForSelection(dice) {
  if (!dice || !dice.length) return 0;

  const values = dice.slice().sort((a, b) => a - b);
  const counts = {};
  values.forEach(v => { counts[v] = (counts[v] || 0) + 1; });

  // ── 6-dice combos (must use all 6) ───────────────────────────────────────
  if (values.length === 6) {
    // Straight 1-2-3-4-5-6
    if (values.every((v, i) => v === i + 1)) return settings.straight;

    // Three pairs (3 distinct pairs, or two sets of 3)
    const countVals = Object.values(counts);
    if (countVals.length === 3 && countVals.every(c => c === 2)) return settings.threePairs;
    if (countVals.length === 2 && countVals.every(c => c === 3)) return settings.threePairs;
  }

  return scoreAllDice(values, counts);
}

/**
 * Try to score every die in `values`. Returns total score or 0 if any
 * die cannot be scored.
 */
function scoreAllDice(values, counts) {
  let score       = 0;
  const remaining = { ...counts };

  // Score three-or-more-of-a-kind first
  const faces = Object.keys(remaining).map(Number).sort((a, b) => b - a);

  for (const face of faces) {
    const count = remaining[face] || 0;
    if (count >= 6) { score += settings.sixKind;  remaining[face] = 0; continue; }
    if (count >= 5) { score += settings.fiveKind; remaining[face] -= 5; continue; }
    if (count >= 4) { score += settings.fourKind; remaining[face] -= 4; continue; }
    if (count >= 3) {
      score += face === 1 ? settings.threeOnes : settings.threeKind * face;
      remaining[face] -= 3;
    }
  }

  // Singles: only 1s and 5s score alone
  for (const face of Object.keys(remaining).map(Number)) {
    const leftover = remaining[face] || 0;
    if (leftover === 0) continue;
    if (face === 1)      { score += leftover * settings.single1; remaining[face] = 0; }
    else if (face === 5) { score += leftover * settings.single5; remaining[face] = 0; }
    else {
      return 0; // non-scoring die left — whole selection invalid
    }
  }

  return score;
}

// ═══════════════════════════════════════════════════════════════════════════
//  HELPERS
// ═══════════════════════════════════════════════════════════════════════════

function getRankings() {
  return players
    .map((name, index) => ({ name, score: game.scores[index] || 0, index }))
    .sort((a, b) => b.score - a.score);
}

function ordinal(n) {
  const s = ['th','st','nd','rd'];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let toastTimer = null;
function showToast(msg) {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.classList.add('toast-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('toast-show'), 2500);
}

// ─── Pip SVG for dice ─────────────────────────────────────────────────────────

function dieSVG(value) {
  const pipPositions = {
    1: [[20,20]],
    2: [[11,11],[29,29]],
    3: [[11,11],[20,20],[29,29]],
    4: [[11,11],[29,11],[11,29],[29,29]],
    5: [[11,11],[29,11],[20,20],[11,29],[29,29]],
    6: [[11,10],[29,10],[11,20],[29,20],[11,30],[29,30]]
  };
  const pips = (pipPositions[value] || []).map(([cx,cy]) => `<circle cx="${cx}" cy="${cy}" r="4"/>`).join('');
  return `<svg viewBox="0 0 40 40" class="pip-svg" aria-hidden="true">${pips}</svg>`;
}

// ─── Boot ─────────────────────────────────────────────────────────────────────

// Initializes the app with cloud sync: loads players and settings from cloud
// profile if logged in, falls back to localStorage if offline or guest
async function initWithCloud() {
  // Render footer profile/sync indicator
  if (window.SuiteProfile) {
    const footerP = document.querySelector('.app-footer p');
    if (footerP) SuiteProfile.renderFooterIndicator(footerP);
  }

  // Try to load cloud data if user is logged in (3-second timeout)
  let cloudData = null;
  if (window.SuiteProfile && !SuiteProfile.isGuest()) {
    try {
      cloudData = await Promise.race([
        SuiteProfile.loadAppData('farkle'),
        new Promise(resolve => setTimeout(() => resolve(null), 3000))
      ]);
    } catch (err) {
      console.warn('Could not load cloud Farkle data, using local:', err);
    }
  }

  // When logged in: cloud data strictly overwrites local state.
  // If logged in and cloud data exists, apply it. If logged in but user has no cloud record, apply clean defaults.
  if (window.SuiteProfile && !SuiteProfile.isGuest()) {
    if (cloudData) {
      if (Array.isArray(cloudData.players) && cloudData.players.length) {
        localStorage.setItem(STORAGE_KEYS.players, JSON.stringify(cloudData.players));
      }
      if (cloudData.settings && typeof cloudData.settings === 'object') {
        localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(cloudData.settings));
      }
    } else {
      localStorage.setItem(STORAGE_KEYS.players, JSON.stringify(defaultPlayers));
      localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(defaultSettings));
    }
  }

  // Run standard initialization (reads localStorage, binds events once, renders the active tab)
  init();
}

// React to user profile authentication lifecycle events
window.addEventListener('suite-profile-changed', (e) => {
  const detail = e.detail || {};
  if (detail.action === 'logout') {
    players = defaultPlayers.slice();
    settings = { ...defaultSettings };
    game = freshGame();
    saveState();
    render();
  } else if (detail.action === 'login') {
    initWithCloud();
  }
});

initWithCloud();
