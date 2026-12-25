// Launcher tiles v1.0: the order of the app tiles on the main page and which are hidden, chosen under the gear.
// Kept on this device per profile and, when signed in, with the profile so other devices match (the later change wins).
// Group-restricted tiles (data-app-id) still need access; hiding only ever takes a tile away.
(function () {
    'use strict';

    const APP_ID = 'launcher';
    const grid = document.querySelector('.app-grid');
    const dialog = document.getElementById('tilesDialog');
    const list = document.getElementById('tilesList');
    const emptyNote = document.getElementById('tilesEmpty');
    // A tile is known by its folder, read before anything changes the links
    const tiles = Array.from(grid.querySelectorAll('.app-card')).map(card => ({
        key: card.getAttribute('href').replace(/[./]/g, '').toLowerCase(),
        name: card.querySelector('h2').textContent.trim(),
        card
    }));

    const profile = () => window.SuiteProfile || null;
    const storageKey = () => {
        const user = profile() && profile().getUser();
        return 'suite_tiles:' + (user && user.username ? user.username.toLowerCase() : 'guest');
    };
    const clean = value => ({
        order: value && Array.isArray(value.order) ? value.order.filter(k => typeof k === 'string') : [],
        hidden: value && Array.isArray(value.hidden) ? value.hidden.filter(k => typeof k === 'string') : [],
        updatedAt: (value && Number(value.updatedAt)) || 0
    });

    function read() {
        try { return clean(JSON.parse(localStorage.getItem(storageKey()))); } catch (e) { return clean(null); }
    }

    function write(prefs) {
        try { localStorage.setItem(storageKey(), JSON.stringify(prefs)); } catch (e) { /* this visit only */ }
    }

    /** The tiles in the chosen order; ones not placed yet keep their page order, at the end. */
    function ordered(prefs) {
        const rank = tile => {
            const at = prefs.order.indexOf(tile.key);
            return at < 0 ? prefs.order.length + tiles.indexOf(tile) : at;
        };
        return tiles.slice().sort((a, b) => rank(a) - rank(b));
    }

    /** Whether this user may see the tile at all. */
    function allowed(tile) {
        const id = tile.card.dataset.appId;
        if (!id) return true;
        return !!(profile() && profile().getShowSpecialApps() && profile().canSeeApp(id));
    }

    function apply() {
        const prefs = read();
        ordered(prefs).forEach(tile => {
            grid.appendChild(tile.card);
            tile.card.hidden = !allowed(tile) || prefs.hidden.includes(tile.key);
        });
        emptyNote.hidden = tiles.some(tile => !tile.card.hidden);
    }

    function change(prefs) {
        prefs.updatedAt = Date.now();
        write(prefs);
        if (profile()) profile().saveAppData(APP_ID, prefs);
        apply();
        draw();
    }

    function draw() {
        const prefs = read();
        const all = ordered(prefs);
        const shown = all.filter(allowed);
        list.textContent = '';
        shown.forEach((tile, index) => {
            const row = document.createElement('li');
            const label = document.createElement('label');
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = !prefs.hidden.includes(tile.key);
            box.addEventListener('change', () => {
                const hidden = prefs.hidden.filter(k => k !== tile.key);
                if (!box.checked) hidden.push(tile.key);
                change(Object.assign(prefs, { hidden }));
            });
            const name = document.createElement('span');
            name.textContent = tile.name;
            label.append(box, name);
            row.appendChild(label);
            [['↑', -1, 'up'], ['↓', 1, 'down']].forEach(([arrow, step, word]) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'tiles-btn';
                button.textContent = arrow;
                button.setAttribute('aria-label', 'Move ' + tile.name + ' ' + word);
                button.dataset.move = tile.key + step;
                button.disabled = !shown[index + step];
                button.addEventListener('click', () => {
                    // Swap with the neighbor in the list; tiles this user cannot see keep their places
                    const keys = all.map(t => t.key);
                    const a = keys.indexOf(tile.key);
                    const b = keys.indexOf(shown[index + step].key);
                    [keys[a], keys[b]] = [keys[b], keys[a]];
                    change(Object.assign(prefs, { order: keys }));
                    // Keep the focus on the tile that moved
                    const again = list.querySelector('[data-move="' + tile.key + step + '"]');
                    if (again && !again.disabled) again.focus();
                });
                row.appendChild(button);
            });
            list.appendChild(row);
        });
    }

    /** Takes the profile's saved choice when it is newer than this device's, or sends ours when the profile's is older. */
    async function pull() {
        if (!profile()) return;
        const key = storageKey();
        const data = await profile().loadAppData(APP_ID);
        if (key !== storageKey()) return;                    // another profile signed in meanwhile
        const remote = clean(data);
        const local = read();
        if (remote.updatedAt > local.updatedAt) {
            write(remote);
            apply();
            if (dialog.open) draw();
        } else if (local.updatedAt > remote.updatedAt) {
            profile().saveAppData(APP_ID, local);
        }
    }

    document.getElementById('tilesBtn').addEventListener('click', () => {
        draw();
        dialog.showModal();
    });
    document.getElementById('tilesDone').addEventListener('click', () => dialog.close());
    document.getElementById('tilesReset').addEventListener('click', () => change({ order: [], hidden: [] }));
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });

    window.addEventListener('suite-access-changed', () => { apply(); if (dialog.open) draw(); });
    window.addEventListener('suite-profile-changed', () => { apply(); pull(); });
    apply();
    pull();
})();
