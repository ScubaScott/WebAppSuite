/**
 * ScoreBoard games list: Active Games (public) and My Games (signed-in users).
 * Rules: AGENTS.md section 9.
 */

import { deriveStatusPill, formatStartDate, normalizeRowViewModel, applySavedThemeReadOnly } from './shared.js';

// Application version constant (follows suite 2-part decimal convention)
const APP_VERSION = '2.1';

// Pagination page size for My Games archive
const PAGE_LIMIT = 20;

// Active tab tracking ('active' | 'mine' | 'all'); 'all' is for admins
let currentTab = 'active';

// Polling timer for active games feed
let activePollTimer = null;

// Pagination state for user matches
let mineOffset = 0;
let mineTotal = 0;
// Increases with each My Games request so a slower, older response cannot overwrite a newer filter's
let mineRequestId = 0;

// Pagination state for the admin All Games tab
let allOffset = 0;
let allTotal = 0;
// Increases with each All Games request so a slower, older response cannot overwrite a newer filter's
let allRequestId = 0;

// Currently selected game in the My Games action sheet
let selectedMenuGame = null;
let selectedMenuTab = 'mine';

/** Reads a remembered filter choice; '' (no filter) when storage is unavailable. */
function readStoredFilter(key) {
    try {
        return localStorage.getItem(key) || '';
    } catch (error) {
        return '';
    }
}

/** Remembers a filter choice on this device; without storage the choice just is not remembered. */
function writeStoredFilter(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch (error) {
        // Storage unavailable
    }
}

// My Games team filter: '' shows every team. The choice is remembered on this device.
const TEAM_FILTER_KEY = 'scoreboardMyGamesTeam';
let currentTeam = readStoredFilter(TEAM_FILTER_KEY);

// All Games filters, remembered on this device. Owner: '' (everyone), 'guest' or an owner id.
// Team: '' (every home team) or a home team name. Both apply together.
const ALL_OWNER_FILTER_KEY = 'scoreboardAllGamesOwner';
const ALL_TEAM_FILTER_KEY = 'scoreboardAllGamesTeam';
let allOwner = readStoredFilter(ALL_OWNER_FILTER_KEY);
let allTeam = readStoredFilter(ALL_TEAM_FILTER_KEY);

// DOM references
const tabBtnActive = document.getElementById('tab-btn-active');
const tabBtnMine = document.getElementById('tab-btn-mine');
const panelActive = document.getElementById('panel-active');
const panelMine = document.getElementById('panel-mine');
const activeListEl = document.getElementById('active-games-list');
const activeEmptyEl = document.getElementById('active-empty-state');
const mineListEl = document.getElementById('mine-games-list');
const mineEmptyEl = document.getElementById('mine-empty-state');
const minePaginationEl = document.getElementById('mine-pagination');
const mineFiltersEl = document.getElementById('mine-filters');
const mineTeamFilterEl = document.getElementById('mine-team-filter');
const tabBtnAll = document.getElementById('tab-btn-all');
const panelAll = document.getElementById('panel-all');
const allListEl = document.getElementById('all-games-list');
const allEmptyEl = document.getElementById('all-empty-state');
const allPaginationEl = document.getElementById('all-pagination');
const allFiltersEl = document.getElementById('all-filters');
const allOwnerFilterEl = document.getElementById('all-owner-filter');
const allTeamFilterEl = document.getElementById('all-team-filter');
const mineRecordEl = document.getElementById('mine-record');
const allRecordEl = document.getElementById('all-record');
const allPaginationStatus = document.getElementById('all-pagination-status');
const btnAllPrev = document.getElementById('btn-all-prev');
const btnAllNext = document.getElementById('btn-all-next');
const btnPagePrev = document.getElementById('btn-page-prev');
const btnPageNext = document.getElementById('btn-page-next');
const paginationStatus = document.getElementById('pagination-status');

// Action sheet DOM references
const actionSheetModal = document.getElementById('action-sheet-modal');
const sheetTitleEl = document.getElementById('sheet-title');
const sheetMetaEl = document.getElementById('sheet-meta');
const btnSheetView = document.getElementById('btn-sheet-view');
const btnSheetVisibility = document.getElementById('btn-sheet-visibility');
const btnSheetVisText = document.getElementById('btn-sheet-vis-text');
const btnSheetDelete = document.getElementById('btn-sheet-delete');
const btnSheetEnd = document.getElementById('btn-sheet-end');
const btnSheetCancel = document.getElementById('btn-sheet-cancel');

/**
 * Parses current tab parameter from URL query string.
 *
 * @returns {'active'|'mine'|'all'}
 */
function getInitialTabFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const tabParam = (params.get('tab') || '').toLowerCase();
    return (tabParam === 'mine' || tabParam === 'all') ? tabParam : 'active';
}

/** True when the signed-in user is an admin (the All Games tab is theirs only). */
function isAdminUser() {
    return !!(window.SuiteProfile && window.SuiteProfile.isAdmin());
}

/**
 * Switches the active tab view, updating URL query parameter via replaceState.
 *
 * @param {'active'|'mine'|'all'} tab
 */
function switchTab(tab) {
    // Guard: Guests attempting to access My Games are redirected to apps launcher
    if (tab === 'mine') {
        if (!window.SuiteProfile || window.SuiteProfile.isGuest()) {
            window.location.replace('../index.html');
            return;
        }
    }

    // Non-admins cannot open the All Games tab
    if (tab === 'all' && !isAdminUser()) {
        window.location.replace('ScoreBoardGames.html?tab=active');
        return;
    }

    currentTab = tab;

    // Update URL without adding browser history stack entry
    const url = new URL(window.location);
    url.searchParams.set('tab', tab);
    window.history.replaceState(null, '', url.pathname + url.search);

    // Show only the selected tab and panel
    [['active', tabBtnActive, panelActive], ['mine', tabBtnMine, panelMine], ['all', tabBtnAll, panelAll]]
        .forEach(([name, button, panel]) => {
            button.classList.toggle('active', name === tab);
            button.setAttribute('aria-selected', name === tab ? 'true' : 'false');
            panel.classList.toggle('hidden', name !== tab);
        });

    if (tab === 'active') {
        fetchActiveGames();
        startActivePolling();
    } else if (tab === 'mine') {
        stopActivePolling();
        loadMyGames();
    } else {
        stopActivePolling();
        loadAllGames();
    }
}

/**
 * Loads the team dropdown first (so a remembered team that no longer exists is dropped), then the games.
 */
async function loadMyGames() {
    await fetchMyTeams();
    fetchMyGames();
}

/**
 * Fetches the user's teams and fills the team dropdown. With fewer than two teams there is nothing to
 * choose between, so the dropdown is hidden and every game is shown.
 */
async function fetchMyTeams() {
    let teams = [];
    try {
        const res = await window.SuiteProfile.games.listMyTeams();
        if (res && res.success && Array.isArray(res.teams)) teams = res.teams;
    } catch (error) {
        // Without the team list the page still shows every game
    }
    const known = teams.some((team) => team.name.toLowerCase() === currentTeam.toLowerCase());
    if (!known || teams.length < 2) setCurrentTeam('');
    const shown = fillFilterSelect(mineTeamFilterEl,
        teams.map((team) => ({ key: team.name, label: team.name, games: team.games })), currentTeam);
    mineFiltersEl.classList.toggle('hidden', !shown);
}

function setCurrentTeam(name) {
    currentTeam = name;
    writeStoredFilter(TEAM_FILTER_KEY, name);
}

/**
 * Fills a filter dropdown: "All" (value '') first, then one option per choice with its game count.
 * The dropdown is hidden when there are fewer than two choices (nothing to pick between).
 * The selected key is matched ignoring case, the same way the server compares team names.
 *
 * @param {HTMLSelectElement} select
 * @param {Array<{key: string, label: string, games: number}>} choices
 * @param {string} selectedKey
 * @returns {boolean} True when the dropdown is shown
 */
function fillFilterSelect(select, choices, selectedKey) {
    select.textContent = '';
    const shown = choices.length >= 2;
    select.classList.toggle('hidden', !shown);
    if (!shown) return false;

    select.appendChild(new Option('All', ''));
    choices.forEach((choice) => {
        select.appendChild(new Option(`${choice.label} (${choice.games})`, choice.key));
    });
    const match = choices.find((choice) => choice.key.toLowerCase() === selectedKey.toLowerCase());
    select.value = match ? match.key : '';
    return true;
}

/**
 * Shows the win - loss - tie record of the filtered games (for example "5 - 1 - 0"), counted on the
 * server over every matching game, not just the loaded page. Hidden when nothing matches or the
 * response has no record.
 *
 * @param {HTMLElement} el
 * @param {{wins: number, losses: number, ties: number}|undefined} record
 * @param {number} total - Number of matching games
 */
function renderRecord(el, record, total) {
    el.classList.remove('is-loading');
    if (!record || total === 0) {
        el.textContent = '';
        el.classList.add('hidden');
        return;
    }
    const wins = Number(record.wins) || 0;
    const losses = Number(record.losses) || 0;
    const ties = Number(record.ties) || 0;
    el.textContent = `${wins} - ${losses} - ${ties}`;
    el.setAttribute('aria-label', `Record: ${wins} won, ${losses} lost, ${ties} tied`);
    el.title = 'Won - Lost - Tied (finished games)';
    el.classList.remove('hidden');
}

// My Games: picking a team shows only that team's games and record, from the first page
mineTeamFilterEl.addEventListener('change', () => {
    setCurrentTeam(mineTeamFilterEl.value);
    mineOffset = 0;
    mineRecordEl.classList.add('is-loading');
    fetchMyGames();
});

// All Games: a new owner may not have the selected team, so the team filter starts over and the
// team list is reloaded for that owner
allOwnerFilterEl.addEventListener('change', () => {
    setAllOwner(allOwnerFilterEl.value);
    setAllTeam('');
    allOffset = 0;
    allRecordEl.classList.add('is-loading');
    loadAllGames();
});

// All Games: picking a team narrows the list and record within the selected owner, from the first page
allTeamFilterEl.addEventListener('change', () => {
    setAllTeam(allTeamFilterEl.value);
    allOffset = 0;
    allRecordEl.classList.add('is-loading');
    fetchAllGames();
});

/**
 * Loads the All Games filter dropdowns first (so remembered choices that no longer exist are dropped),
 * then the games.
 */
async function loadAllGames() {
    await fetchAllFilters();
    fetchAllGames();
}

function setAllOwner(key) {
    allOwner = key;
    writeStoredFilter(ALL_OWNER_FILTER_KEY, key);
}

function setAllTeam(name) {
    allTeam = name;
    writeStoredFilter(ALL_TEAM_FILTER_KEY, name);
}

/**
 * Fetches the owners and the selected owner's home teams, then fills the two All Games dropdowns.
 * If the request fails the dropdowns are hidden and the list loads without filters.
 */
async function fetchAllFilters() {
    let owners = [];
    let teams = [];
    try {
        let res = await window.SuiteProfile.games.listAllFilters(allOwner);
        // A remembered owner with no games left: drop it and fetch every owner's teams instead
        if (res && res.success && allOwner && !(res.owners || []).some((owner) => owner.key === allOwner)) {
            setAllOwner('');
            res = await window.SuiteProfile.games.listAllFilters('');
        }
        if (res && res.success) {
            owners = Array.isArray(res.owners) ? res.owners : [];
            teams = Array.isArray(res.teams) ? res.teams : [];
        }
    } catch (error) {
        // Without the filter lists the page still shows every game
    }

    if (!owners.some((owner) => owner.key === allOwner)) setAllOwner('');
    if (!teams.some((team) => team.name.toLowerCase() === allTeam.toLowerCase()) || teams.length < 2) setAllTeam('');

    const ownerShown = fillFilterSelect(allOwnerFilterEl,
        owners.map((owner) => ({ key: owner.key, label: owner.name, games: owner.games })), allOwner);
    const teamShown = fillFilterSelect(allTeamFilterEl,
        teams.map((team) => ({ key: team.name, label: team.name, games: team.games })), allTeam);
    allFiltersEl.classList.toggle('hidden', !ownerShown && !teamShown);
}

/**
 * Creates an identical row element for a game matching the specification.
 * Safe against XSS: all variable text is inserted through DOM text nodes.
 *
 * @param {Object} game - Normalized view model
 * @param {'active'|'mine'|'all'} originTab
 * @returns {HTMLElement}
 */
function createGameRowElement(game, originTab) {
    const card = document.createElement('div');
    card.className = 'game-card-row';
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');

    // Top section: Title, Date, and Badges
    const topRow = document.createElement('div');
    topRow.className = 'game-row-top';

    const titleBlock = document.createElement('div');
    titleBlock.className = 'game-row-title-block';

    const titleEl = document.createElement('div');
    titleEl.className = 'game-row-title';
    titleEl.textContent = `${game.homeName} vs ${game.awayName}`;
    titleBlock.appendChild(titleEl);

    const dateEl = document.createElement('div');
    dateEl.className = 'game-row-date';
    dateEl.textContent = formatStartDate(game.startedAt);
    titleBlock.appendChild(dateEl);

    // Admins see who owns each game on the Active and All tabs (never on My Games: it is always their own)
    if (game.ownerName && originTab !== 'mine') {
        const ownerEl = document.createElement('div');
        ownerEl.className = 'game-row-owner';
        ownerEl.textContent = `owner:${game.ownerName}`;
        titleBlock.appendChild(ownerEl);
    }

    const badgesBlock = document.createElement('div');
    badgesBlock.className = 'game-row-badges';

    // Status Pill (Live / Paused / Stalled / Final)
    const pillData = deriveStatusPill(game);
    const statusPill = document.createElement('span');
    statusPill.className = `status-pill ${pillData.className}`;
    if (pillData.type === 'live') {
        const dot = document.createElement('span');
        dot.className = 'pill-live-dot';
        statusPill.appendChild(dot);
    }
    const statusText = document.createTextNode(pillData.text);
    statusPill.appendChild(statusText);
    badgesBlock.appendChild(statusPill);

    // Visibility Flag (Public / Private)
    const isPublic = (game.visibility === 'public');
    const visPill = document.createElement('span');
    visPill.className = isPublic ? 'status-pill pill-public' : 'status-pill pill-private';
    visPill.textContent = isPublic ? 'Public' : 'Private';
    badgesBlock.appendChild(visPill);

    topRow.appendChild(titleBlock);
    topRow.appendChild(badgesBlock);

    // Center section: Score display
    const scoreWrap = document.createElement('div');
    scoreWrap.className = 'game-row-score-wrap';

    const scoreEl = document.createElement('div');
    scoreEl.className = 'game-row-score';
    scoreEl.textContent = `${game.homeScore} – ${game.awayScore}`;
    scoreWrap.appendChild(scoreEl);

    card.appendChild(topRow);
    card.appendChild(scoreWrap);

    // Row click interaction
    if (originTab === 'active') {
        // Active tab tap: navigates directly to spectator Viewer
        const targetUrl = `ScoreBoardViewer.html?id=${encodeURIComponent(game.id)}&from=active`;
        card.addEventListener('click', () => {
            window.location.href = targetUrl;
        });
        card.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                window.location.href = targetUrl;
            }
        });
    } else {
        // My Games and All Games tab tap: opens row action menu
        card.addEventListener('click', () => {
            openActionSheet(game, originTab);
        });
        card.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openActionSheet(game, originTab);
            }
        });
    }

    return card;
}

/**
 * Fetches public games list and updates the Active Games feed.
 */
async function fetchActiveGames() {
    try {
        let res = null;
        if (window.SuiteProfile && window.SuiteProfile.games) {
            res = await window.SuiteProfile.games.listPublic();
        } else {
            const fetchRes = await fetch('../api/games.php?action=list_public');
            res = await fetchRes.json();
        }

        if (res && res.success && Array.isArray(res.games)) {
            renderActiveGames(res.games);
        } else {
            if (activeListEl.children.length === 0) {
                activeEmptyEl.classList.remove('hidden');
            }
        }
    } catch (err) {
        if (activeListEl.children.length === 0) {
            activeEmptyEl.classList.remove('hidden');
        }
    }
}

/**
 * Renders public games into the Active tab feed.
 *
 * @param {Array<Object>} games
 */
function renderActiveGames(games) {
    activeListEl.innerHTML = '';
    if (!games || games.length === 0) {
        activeEmptyEl.classList.remove('hidden');
        return;
    }

    activeEmptyEl.classList.add('hidden');
    games.forEach(rawGame => {
        const normalized = normalizeRowViewModel(rawGame, 'public');
        const rowEl = createGameRowElement(normalized, 'active');
        activeListEl.appendChild(rowEl);
    });
}

/**
 * Fetches paginated user matches and updates the My Games list.
 */
async function fetchMyGames() {
    if (!window.SuiteProfile || window.SuiteProfile.isGuest()) {
        window.location.replace('../index.html');
        return;
    }

    const requestId = ++mineRequestId;
    try {
        const res = await window.SuiteProfile.games.listMine(PAGE_LIMIT, mineOffset, currentTeam);
        if (requestId !== mineRequestId) return;
        if (res && res.success && Array.isArray(res.games)) {
            mineTotal = res.total || 0;
            renderRecord(mineRecordEl, res.record, mineTotal);
            renderMyGames(res.games);
            updateMinePagination();
        } else {
            renderRecord(mineRecordEl, null, 0);
            mineListEl.innerHTML = '';
            mineEmptyEl.classList.remove('hidden');
            minePaginationEl.classList.add('hidden');
        }
    } catch (err) {
        if (requestId !== mineRequestId) return;
        // Section 6: Redirect to apps page upon session expiration
        if (err && (err.message && err.message.toLowerCase().includes('session expired'))) {
            window.location.replace('../index.html');
            return;
        }
        renderRecord(mineRecordEl, null, 0);
        mineListEl.innerHTML = '';
        mineEmptyEl.textContent = 'Unable to load matches. Please check connection.';
        mineEmptyEl.classList.remove('hidden');
        minePaginationEl.classList.add('hidden');
    }
}

/**
 * Renders user matches into the My Games list.
 *
 * @param {Array<Object>} games
 */
function renderMyGames(games) {
    mineListEl.innerHTML = '';
    if (!games || games.length === 0) {
        mineEmptyEl.classList.remove('hidden');
        minePaginationEl.classList.add('hidden');
        return;
    }

    mineEmptyEl.classList.add('hidden');
    games.forEach(rawGame => {
        const normalized = normalizeRowViewModel(rawGame, 'mine');
        const rowEl = createGameRowElement(normalized, 'mine');
        mineListEl.appendChild(rowEl);
    });
}

/**
 * Fetches a page of every game on the server (admins only) and updates the All Games list.
 */
async function fetchAllGames() {
    if (!isAdminUser()) {
        window.location.replace('ScoreBoardGames.html?tab=active');
        return;
    }

    const requestId = ++allRequestId;
    try {
        const res = await window.SuiteProfile.games.listAll(PAGE_LIMIT, allOffset, { owner: allOwner, team: allTeam });
        if (requestId !== allRequestId) return;
        if (res && res.success && Array.isArray(res.games)) {
            allTotal = res.total || 0;
            renderRecord(allRecordEl, res.record, allTotal);
            renderAllGames(res.games);
            updateAllPagination();
        } else {
            renderRecord(allRecordEl, null, 0);
            renderAllGames([]);
        }
    } catch (err) {
        if (requestId !== allRequestId) return;
        if (err && err.message && err.message.toLowerCase().includes('session expired')) {
            window.location.replace('../index.html');
            return;
        }
        renderRecord(allRecordEl, null, 0);
        allListEl.innerHTML = '';
        allEmptyEl.textContent = 'Unable to load games. Please check connection.';
        allEmptyEl.classList.remove('hidden');
        allPaginationEl.classList.add('hidden');
    }
}

/**
 * Renders every game, with its owner tag, into the All Games list.
 *
 * @param {Array<Object>} games
 */
function renderAllGames(games) {
    allListEl.innerHTML = '';
    if (!games || games.length === 0) {
        allEmptyEl.textContent = (allOwner || allTeam) ? 'No games match this filter.' : 'There are no games on the server.';
        allEmptyEl.classList.remove('hidden');
        allPaginationEl.classList.add('hidden');
        return;
    }

    allEmptyEl.classList.add('hidden');
    games.forEach(rawGame => {
        allListEl.appendChild(createGameRowElement(normalizeRowViewModel(rawGame, 'all'), 'all'));
    });
}

/**
 * Updates pagination UI controls for All Games.
 */
function updateAllPagination() {
    if (allTotal <= PAGE_LIMIT) {
        allPaginationEl.classList.add('hidden');
        return;
    }
    allPaginationEl.classList.remove('hidden');
    const currentPage = Math.floor(allOffset / PAGE_LIMIT) + 1;
    const totalPages = Math.max(1, Math.ceil(allTotal / PAGE_LIMIT));

    allPaginationStatus.textContent = `Page ${currentPage} of ${totalPages} (${allTotal} games)`;
    btnAllPrev.disabled = (allOffset <= 0);
    btnAllNext.disabled = (allOffset + PAGE_LIMIT >= allTotal);
}

btnAllPrev.addEventListener('click', () => {
    if (allOffset > 0) {
        allOffset = Math.max(0, allOffset - PAGE_LIMIT);
        fetchAllGames();
    }
});

btnAllNext.addEventListener('click', () => {
    if (allOffset + PAGE_LIMIT < allTotal) {
        allOffset += PAGE_LIMIT;
        fetchAllGames();
    }
});

/**
 * Updates pagination UI controls for My Games.
 */
function updateMinePagination() {
    if (mineTotal <= PAGE_LIMIT) {
        minePaginationEl.classList.add('hidden');
        return;
    }
    minePaginationEl.classList.remove('hidden');
    const currentPage = Math.floor(mineOffset / PAGE_LIMIT) + 1;
    const totalPages = Math.max(1, Math.ceil(mineTotal / PAGE_LIMIT));

    paginationStatus.textContent = `Page ${currentPage} of ${totalPages} (${mineTotal} matches)`;
    btnPagePrev.disabled = (mineOffset <= 0);
    btnPageNext.disabled = (mineOffset + PAGE_LIMIT >= mineTotal);
}

btnPagePrev.addEventListener('click', () => {
    if (mineOffset > 0) {
        mineOffset = Math.max(0, mineOffset - PAGE_LIMIT);
        fetchMyGames();
    }
});

btnPageNext.addEventListener('click', () => {
    if (mineOffset + PAGE_LIMIT < mineTotal) {
        mineOffset += PAGE_LIMIT;
        fetchMyGames();
    }
});

/**
 * Opens the bottom action sheet for a selected game on the My Games or All Games tab.
 * On All Games the admin can view and delete, but not change visibility (that belongs to the owner).
 *
 * @param {Object} game
 * @param {'mine'|'all'} originTab
 */
function openActionSheet(game, originTab) {
    selectedMenuGame = game;
    selectedMenuTab = originTab;
    btnSheetVisibility.classList.toggle('hidden', originTab === 'all');
    sheetTitleEl.textContent = `${game.homeName} vs ${game.awayName}`;
    sheetMetaEl.textContent = `${game.homeScore} – ${game.awayScore} • ${formatStartDate(game.startedAt)}`;

    // Configure View button
    btnSheetView.href = `ScoreBoardViewer.html?id=${encodeURIComponent(game.id)}&from=${originTab}`;

    // Configure Visibility button
    const isPublic = (game.visibility === 'public');
    btnSheetVisText.textContent = isPublic ? 'Make Private' : 'Make Public';
    btnSheetVisibility.disabled = false;

    // A live match can be ended here; Delete is offered only once the match is final
    const isFinal = (game.status === 'final');
    btnSheetEnd.classList.toggle('hidden', isFinal);
    btnSheetEnd.disabled = false;
    btnSheetEnd.textContent = 'End Game';
    btnSheetDelete.classList.toggle('hidden', !isFinal);
    btnSheetDelete.disabled = false;
    btnSheetDelete.textContent = 'Delete Match';
    btnSheetDelete.title = 'Permanently delete this completed match';

    actionSheetModal.classList.remove('hidden');
}

/**
 * Closes the row action sheet.
 */
function closeActionSheet() {
    actionSheetModal.classList.add('hidden');
    selectedMenuGame = null;
}

btnSheetCancel.addEventListener('click', closeActionSheet);
actionSheetModal.addEventListener('click', (e) => {
    if (e.target === actionSheetModal) {
        closeActionSheet();
    }
});

// Toggle visibility handler from action sheet
btnSheetVisibility.addEventListener('click', async () => {
    if (!selectedMenuGame) return;
    const targetGame = selectedMenuGame;
    const nextVis = (targetGame.visibility === 'public') ? 'private' : 'public';

    btnSheetVisibility.disabled = true;
    btnSheetVisText.textContent = 'Updating…';

    try {
        const res = await window.SuiteProfile.games.setVisibility(targetGame.id, nextVis);
        if (res && res.success) {
            targetGame.visibility = nextVis;
            closeActionSheet();
            fetchMyGames();
        } else {
            await SuiteDialog.alert('Unable to update game visibility.');
            btnSheetVisibility.disabled = false;
            btnSheetVisText.textContent = (targetGame.visibility === 'public') ? 'Make Private' : 'Make Public';
        }
    } catch (err) {
        await SuiteDialog.alert('Network error updating game visibility.');
        btnSheetVisibility.disabled = false;
        btnSheetVisText.textContent = (targetGame.visibility === 'public') ? 'Make Private' : 'Make Public';
    }
});

// End game handler from action sheet: finalizes a live match that no device is running any more
btnSheetEnd.addEventListener('click', async () => {
    if (!selectedMenuGame) return;
    const targetGame = selectedMenuGame;
    if (targetGame.status === 'final') return;

    const confirmMsg = `End this match now?\n\n${targetGame.homeName} vs ${targetGame.awayName}\nScore: ${targetGame.homeScore} – ${targetGame.awayScore}\n\nIt becomes Final and cannot be resumed.`;
    if (!(await SuiteDialog.confirm(confirmMsg, { title: 'End match?', confirmLabel: 'End match', danger: true, defaultCancel: true }))) return;

    btnSheetEnd.disabled = true;
    btnSheetEnd.textContent = 'Ending…';

    try {
        const res = await window.SuiteProfile.games.finalize(targetGame.id);
        if (res && res.success) {
            closeActionSheet();
            if (selectedMenuTab === 'all') {
                loadAllGames();
            } else {
                loadMyGames();
            }
        } else {
            await SuiteDialog.alert('Unable to end match.');
            btnSheetEnd.disabled = false;
            btnSheetEnd.textContent = 'End Game';
        }
    } catch (err) {
        await SuiteDialog.alert('Network error ending match.');
        btnSheetEnd.disabled = false;
        btnSheetEnd.textContent = 'End Game';
    }
});

// Delete game handler from action sheet
btnSheetDelete.addEventListener('click', async () => {
    if (!selectedMenuGame) return;
    const targetGame = selectedMenuGame;
    if (targetGame.status !== 'final') {
        await SuiteDialog.alert('This match is still active. Please finalize it before deleting.');
        return;
    }

    const confirmMsg = `Permanently delete this match record?\n\n${targetGame.homeName} vs ${targetGame.awayName}\nScore: ${targetGame.homeScore} – ${targetGame.awayScore}\nDate: ${formatStartDate(targetGame.startedAt)}`;
    if (!(await SuiteDialog.confirm(confirmMsg, { title: 'Delete match?', confirmLabel: 'Delete match', danger: true, defaultCancel: true }))) return;

    btnSheetDelete.disabled = true;
    btnSheetDelete.textContent = 'Deleting…';

    try {
        const res = await window.SuiteProfile.games.remove(targetGame.id);
        if (res && res.success) {
            closeActionSheet();
            if (selectedMenuTab === 'all') {
                loadAllGames();
            } else {
                loadMyGames();
            }
        } else {
            await SuiteDialog.alert('Unable to delete match record.');
            btnSheetDelete.disabled = false;
            btnSheetDelete.textContent = 'Delete Match';
        }
    } catch (err) {
        if (err && (err.error_code === 'game_live' || (err.message && err.message.toLowerCase().includes('live')))) {
            await SuiteDialog.alert('Game is still active on server. End it before deleting.');
        } else {
            await SuiteDialog.alert('Network error deleting match record.');
        }
        btnSheetDelete.disabled = false;
        btnSheetDelete.textContent = 'Delete Match';
    }
});

/**
 * Starts periodic polling for active matches.
 */
function startActivePolling() {
    stopActivePolling();
    activePollTimer = setInterval(() => {
        if (!document.hidden && currentTab === 'active') {
            fetchActiveGames();
        }
    }, 4000);
}

/**
 * Stops active matches polling.
 */
function stopActivePolling() {
    if (activePollTimer) {
        clearInterval(activePollTimer);
        activePollTimer = null;
    }
}

// Handle tab button click events
tabBtnActive.addEventListener('click', () => switchTab('active'));
tabBtnMine.addEventListener('click', () => switchTab('mine'));
tabBtnAll.addEventListener('click', () => switchTab('all'));

// Mobile lifecycle: pause polling on hidden, resume and fetch immediately on visible
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        stopActivePolling();
    } else {
        if (currentTab === 'active') {
            fetchActiveGames();
            startActivePolling();
        } else if (currentTab === 'mine') {
            loadMyGames();
        } else if (currentTab === 'all') {
            loadAllGames();
        }
    }
});

/**
 * Initializes page view and authentication-dependent elements.
 */
function initPage() {
    // Apply viewer's read-only theme
    applySavedThemeReadOnly();

    const isUserGuest = (!window.SuiteProfile || window.SuiteProfile.isGuest());

    // Section 4.5: Render My Games tab control only for authenticated users
    if (isUserGuest) {
        tabBtnMine.classList.add('hidden');
    } else {
        tabBtnMine.classList.remove('hidden');
    }

    // The All Games tab is for admins only
    tabBtnAll.classList.toggle('hidden', !isAdminUser());

    const initialTab = getInitialTabFromUrl();
    if (initialTab === 'mine' && isUserGuest) {
        // Section 6: Guest opening ?tab=mine redirects to root apps launcher
        window.location.replace('../index.html');
        return;
    }

    switchTab(initialTab);
}

window.addEventListener('DOMContentLoaded', () => {
    const versionEl = document.getElementById('appVersion');
    if (versionEl) versionEl.textContent = APP_VERSION;

    if (window.SuiteProfile) {
        window.SuiteProfile.renderFooterIndicator(document.querySelector('.app-footer p'));
    }

    initPage();
});

// Handle profile changes dynamically
window.addEventListener('suite-profile-changed', () => {
    initPage();
});
