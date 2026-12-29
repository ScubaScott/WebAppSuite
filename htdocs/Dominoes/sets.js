// Domino pattern set editor version identifier
const DOMINO_SETS_VERSION = '1.0';

// The Settings controls for pip pattern sets: the chooser and the editor dialog, where each number's dots are placed on
// a picture of half a tile. Depends on patterns.js (DominoPatterns) and suite-dialog.js.
const DominoSetEditor = (() => {

    const $ = id => document.getElementById(id);
    let draft = null;              // the set being edited (a copy)
    let number = 1;                // the number whose dots are shown
    let onSaved = () => {};        // called after a set is saved or deleted

    // Fills the Settings chooser and enables Edit only for a chosen set
    function fillChooser(selectedId) {
        const select = $('patternSelect');
        select.replaceChildren(new Option('None (symmetry only)', ''));
        DominoPatterns.usable(DominoPatterns.load()).forEach(s => select.add(new Option(s.name, s.id)));
        select.value = selectedId;
        if (select.selectedIndex < 0) select.value = '';
        $('patternEditBtn').disabled = !select.value;
    }

    function render() {
        Array.from($('patternNumbers').children).forEach((button, i) => {
            const n = i + 1;
            button.setAttribute('aria-pressed', String(n === number));
            button.classList.toggle('incomplete', draft.layouts[n].length !== n);
        });
        const list = draft.layouts[number];
        Array.from($('patternGrid').children).forEach(cell => {
            const on = list.some(p => p[0] === Number(cell.dataset.col) && p[1] === Number(cell.dataset.row));
            cell.setAttribute('aria-pressed', String(on));
        });
        $('patternCount').textContent = list.length + ' of ' + number + (number === 1 ? ' dot' : ' dots') + ' placed';
    }

    function toggle(col, row) {
        const list = draft.layouts[number];
        const at = list.findIndex(p => p[0] === col && p[1] === row);
        if (at >= 0) list.splice(at, 1); else list.push([col, row]);
        $('patternError').hidden = true;
        render();
    }

    // Opens the editor on a saved set, or on a new one with the standard layouts when id is empty
    function open(id) {
        const found = id && DominoPatterns.load().find(s => s.id === id && !s.deleted);
        draft = found ? DominoPatterns.normalize([found])[0] : DominoPatterns.newSet('');
        number = 1;
        $('patternTitle').textContent = found ? 'Edit pattern set' : 'New pattern set';
        $('patternName').value = draft.name;
        $('patternDeleteBtn').hidden = !found;
        $('patternError').hidden = true;
        render();
        $('patternDlg').showModal();
    }

    function showError(message) {
        $('patternError').textContent = message;
        $('patternError').hidden = false;
    }

    // Stores the list with this set replaced or added; false when storage refuses
    function store(set) {
        const list = DominoPatterns.load().filter(s => s.id !== set.id);
        list.push(set);
        return DominoPatterns.save(list);
    }

    function submit() {
        const name = $('patternName').value.trim();
        if (!name) { showError('Give the set a name.'); return; }
        const wrong = Object.keys(draft.layouts).filter(n => draft.layouts[n].length !== Number(n));
        if (wrong.length) { showError('Each number needs that many dots. Check ' + wrong.join(', ') + '.'); return; }
        draft.name = name.slice(0, DominoPatterns.NAME_LENGTH);
        draft.updatedAt = Date.now();
        if (!store(draft)) { showError('This device would not save the set. Check that its storage is not full or blocked.'); return; }
        $('patternDlg').close();
        onSaved(draft.id);
    }

    async function remove() {
        const yes = await SuiteDialog.confirm('"' + draft.name + '" will be removed.',
            { title: 'Delete pattern set?', confirmLabel: 'Delete set', cancelLabel: 'Keep it', danger: true, defaultCancel: true });
        if (!yes) return;
        if (!store({ id: draft.id, deleted: true, updatedAt: Date.now() })) { showError('This device would not delete the set.'); return; }
        $('patternDlg').close();
        onSaved('');
    }

    // Builds the number buttons and the dot grid and wires the controls. changed() runs after a save or delete.
    function init(changed) {
        onSaved = id => { fillChooser(id); changed(); };
        for (let n = 1; n <= DominoPatterns.MAX_PIPS; n++) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = String(n);
            button.addEventListener('click', () => { number = n; render(); });
            $('patternNumbers').appendChild(button);
        }
        for (let row = 0; row < DominoPatterns.GRID; row++) {
            for (let col = 0; col < DominoPatterns.GRID; col++) {
                const cell = document.createElement('button');
                cell.type = 'button';
                cell.dataset.col = String(col);
                cell.dataset.row = String(row);
                cell.setAttribute('aria-label', 'Dot at column ' + (col + 1) + ', row ' + (row + 1));
                cell.addEventListener('click', () => toggle(col, row));
                $('patternGrid').appendChild(cell);
            }
        }
        $('patternSelect').addEventListener('change', e => { $('patternEditBtn').disabled = !e.target.value; });
        $('patternNewBtn').addEventListener('click', () => open(''));
        $('patternEditBtn').addEventListener('click', () => open($('patternSelect').value));
        $('patternClearBtn').addEventListener('click', () => { draft.layouts[number] = []; render(); });
        $('patternCancelBtn').addEventListener('click', () => $('patternDlg').close());
        $('patternSaveBtn').addEventListener('click', submit);
        $('patternDeleteBtn').addEventListener('click', remove);
    }

    return { VERSION: DOMINO_SETS_VERSION, init, fillChooser };
})();
