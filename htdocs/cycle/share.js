/**
 * Cycle partner sharing (share_* actions of api/cycle.php).
 *
 * Owner side: the Settings "Partner sharing" section, where one partner is invited by username and the owner picks
 * what they see. Partner side: the invite card, the switch between "My cycle" and the shared one, and a read-only
 * summary and calendar. The server sends only what the owner allows. Shared data stays in memory: it is never written
 * to CycleStore, localStorage or the sync queue, so it disappears when the page closes or sharing ends.
 *
 * create(ui) takes the helpers app.js already has (see init in app.js) plus:
 *   session()    { username, token } or null        canUse()    the profile may open Cycle
 *   backupOn()   server backup is on here           ownReady()  first-run setup is finished on this device
 *   sexOn()      the owner's sex tracking is shown   onMode()    called when the partner view opens or closes
 */
const CycleShare = (function () {
  'use strict';

  const C = CycleCore;
  const API = '../api/cycle.php?action=';
  const POLL_MS = 60000;      // how soon a change or the end of sharing reaches an open partner view

  // The owner's switches, in display order. Period dates and predictions are always shared.
  const SWITCHES = [
    { key: 'phases', label: 'Phases, ovulation and fertile window' },
    { key: 'intimacy', label: 'Intimacy' },
    { key: 'declines', label: 'Declined days and who declined' },
    { key: 'decline_reasons', label: 'Decline reasons' },
    { key: 'notes', label: 'Day and period notes' }
  ];

  function create(ui) {
    const el = ui.el;
    let status = null;        // { hasPassword, sharing, incoming } from the server; null until loaded
    let statusError = null;
    let viewing = null;       // username whose calendar is open, or null for the user's own
    let choseOwn = false;     // the user picked "My cycle", so a shared calendar no longer opens by itself
    let shared = null;        // { raw, todayStr, model, shows, types, notes, declines } for the open calendar
    let viewError = null;
    let month = null;         // { year, month } shown in the partner calendar
    let settingsBox = null;
    let who = null;           // username the state above belongs to
    let seq = 0;              // increases with every request, so late answers are ignored

    /* ---------------------------------------------------------- network */

    // Calls one share action; a failure throws an Error carrying status and the parsed body
    async function request(action, body) {
      const session = ui.session();
      if (!session) throw Object.assign(new Error('Sign in to use partner sharing.'), { status: 401 });
      let res;
      let data = null;
      try {
        res = await fetch(API + action, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + session.token },
          body: JSON.stringify(Object.assign({ token: session.token }, body))
        });
      } catch (e) {
        throw new Error('You appear to be offline.');
      }
      try { data = await res.json(); } catch (e) { /* non-JSON error page */ }
      if (!res.ok || !data || !data.success) {
        throw Object.assign(new Error((data && data.error) || 'Server error (' + res.status + ').'), { status: res.status, data: data });
      }
      return data;
    }

    const active = () => (status ? status.incoming.filter(i => i.status === 'active') : []);
    const pending = () => (status ? status.incoming.filter(i => i.status === 'pending') : []);

    // Forgets everything from the server, including an open partner view
    function reset() {
      seq++;
      status = null;
      statusError = null;
      choseOwn = false;
      setViewing(null);
    }

    function setViewing(owner) {
      viewing = owner;
      shared = null;
      viewError = null;
      month = null;
      ui.onMode();
    }

    // Takes a fresh status from the server and closes the partner view when that share has ended
    function applyStatus(s) {
      status = { hasPassword: s.hasPassword, sharing: s.sharing, incoming: s.incoming };
      statusError = null;
      if (viewing && !active().some(i => i.owner === viewing)) {
        ui.showToast(viewing + ' is no longer sharing with you');
        setViewing(null);
      }
      // Someone who only views a partner's calendar goes straight to it instead of first-run setup
      if (!viewing && !choseOwn && !ui.ownReady() && active().length) setViewing(active()[0].owner);
    }

    // Loads the sharing status, and the open partner calendar with it
    async function refresh() {
      const session = ui.session();
      const name = session && ui.canUse() ? session.username : null;
      if (name !== who) { who = name; reset(); }
      if (!name) { render(); return; }
      const mine = ++seq;
      try {
        const s = await request('share_status');
        if (mine !== seq) return;
        applyStatus(s);
      } catch (err) {
        if (mine !== seq) return;
        if (err.status === 401 || err.status === 403) reset();
        statusError = err.message;
      }
      render();
      if (viewing) await loadView();
    }

    // Loads the open partner calendar. Offline, the copy already on screen stays until the next successful check.
    async function loadView() {
      const owner = viewing;
      const mine = ++seq;
      try {
        const v = await request('share_view', { owner: owner });
        if (mine !== seq) return;
        const raw = JSON.stringify(v);
        if (shared && !viewError && shared.raw === raw && shared.todayStr === C.localToday()) return;
        shared = derive(v, raw);
        viewError = null;
      } catch (err) {
        if (mine !== seq) return;
        if (err.data && err.data.notShared) {
          ui.showToast(owner + ' is no longer sharing with you');
          if (status) status.incoming = status.incoming.filter(i => i.owner !== owner);
          setViewing(null);
        } else {
          // Refused: what was shown goes away. Unreachable: it stays, marked as not refreshed.
          if (err.status === 401 || err.status === 403) shared = null;
          viewError = err.message;
        }
      }
      render();
    }

    // Runs a change, adopts the status it returns and redraws; throws when the server refuses it
    async function change(action, body) {
      const mine = ++seq;
      const s = await request(action, body);
      if (mine === seq) applyStatus(s);
      render();
      if (viewing && !shared) loadView();
    }

    // The same for a button outside a sheet: a refusal is shown in a dialog
    async function tryChange(action, body, done) {
      try {
        await change(action, body);
        if (done) ui.showToast(done);
        return true;
      } catch (err) {
        await SuiteDialog.alert(err.message, { title: 'Couldn’t do that' });
        refresh();
        return false;
      }
    }

    /* ---------------------------------------------------- shared model */

    // Model and per-day lookups from a share_view answer, computed here like the owner's own are
    function derive(v, raw) {
      const todayStr = C.localToday();
      const types = {};
      const notes = {};
      v.logs.forEach(l => {
        const dn = C.toDn(l.date);
        if (l.sex_types && l.date <= todayStr) types[dn] = (types[dn] || []).concat(l.sex_types);
        if (l.note) notes[dn] = (notes[dn] || []).concat(l.note);
      });
      return {
        raw: raw,
        todayStr: todayStr,
        shows: v.shows,
        types: types,
        notes: notes,
        declines: C.mergeDayLogs(v.logs, C.toDn(todayStr)),
        model: C.buildModel({
          entries: v.entries,
          flags: v.excluded.map(id => ({ period_entry_id: id, exclude_from_stats: true })),
          settings: v.settings
        }, todayStr)
      };
    }

    const kindsOn = dn => ui.sexKinds.filter(k => (shared.types[dn] || []).indexOf(k.type) >= 0);
    const declinedOn = dn => !!(shared.declines[dn] && shared.declines[dn].declined);

    /* ------------------------------------------------- partner screens */

    function render() {
      renderBar();
      renderView();
      renderSettings(settingsBox);
    }

    // Waiting invites, then the switch between the user's own calendar and the shared ones
    function renderBar() {
      const box = ui.clear(document.getElementById('shareBar'));
      pending().forEach(inv => box.append(el('div', { class: 'card notice' },
        el('h3', { class: 'share-name', text: inv.owner + ' wants to share their cycle with you' }),
        el('p', { class: 'muted', text: 'You’ll be able to look at it here but not change it. They choose what you see and can stop at any time.' }),
        el('div', { class: 'row' },
          el('button', { type: 'button', class: 'btn btn--primary', text: 'Accept', onclick: () => accept(inv.owner) }),
          el('button', { type: 'button', class: 'btn', text: 'Decline', onclick: () => tryChange('share_answer', { owner: inv.owner, accept: false }, 'Invite declined') })))));
      if (!active().length) return;
      const seg = (label, owner) => el('button', {
        type: 'button', class: 'seg share-name' + (viewing === owner ? ' is-on' : ''), text: label,
        'aria-pressed': String(viewing === owner), onclick: () => open(owner)
      });
      box.append(el('div', { class: 'segmented', role: 'group', 'aria-label': 'Whose cycle' },
        seg('My cycle', null), active().map(i => seg(i.owner + '’s cycle', i.owner))));
    }

    function open(owner) {
      if (owner === viewing) return;
      choseOwn = owner === null;
      setViewing(owner);
      render();
      if (owner) loadView();
    }

    async function accept(owner) {
      if (await tryChange('share_answer', { owner: owner, accept: true }) && active().some(i => i.owner === owner)) {
        choseOwn = false;
        setViewing(owner);
        render();
        loadView();
      }
    }

    async function leave(owner) {
      const ok = await SuiteDialog.confirm('You’ll no longer see ' + owner + '’s cycle. They would have to invite you again.', {
        title: 'Stop viewing?', confirmLabel: 'Stop viewing', danger: true, defaultCancel: true
      });
      if (!ok) return;
      // Closed first, so the end of sharing is not announced as the owner's doing
      setViewing(null);
      choseOwn = true;
      await tryChange('share_answer', { owner: owner, accept: false }, 'You stopped viewing ' + owner + '’s cycle');
    }

    function renderView() {
      const root = ui.clear(document.getElementById('partnerRoot'));
      if (!viewing) return;
      const owner = viewing;
      if (viewError) root.append(el('div', { class: 'card card--warn', role: 'status', text: (shared ? 'Couldn’t refresh: ' : '') + viewError }));
      if (!shared && !viewError) root.append(el('div', { class: 'card muted', text: 'Loading…' }));
      if (shared) root.append(summaryCard(), calendarCard());
      root.append(
        el('p', { class: 'muted', text: 'Shared by ' + owner + '. You can look but not change anything. ' + ui.disclaimer }),
        el('button', { type: 'button', class: 'link-btn', text: 'Stop viewing ' + owner + '’s cycle', onclick: () => leave(owner) }));
    }

    function summaryCard() {
      const m = shared.model;
      const card = el('div', { class: 'card summary' });
      if (!m.last) {
        card.append(el('div', { class: 'cycle-line', text: 'No periods logged yet' }));
        return card;
      }
      if (m.today >= m.L) {
        const phase = shared.shows.phases ? C.dayInfo(m, m.today).phase : null;
        card.append(el('div', { class: 'cycle-line', text: 'Day ' + (m.today - m.L + 1) + (phase ? ' · ' + ui.phaseLabels[phase] : '') }));
      }
      if (m.ongoing) card.append(el('div', { class: 'muted', text: 'Period in progress · day ' + m.ongoingDay }));
      if (m.lateDays > 0) card.append(el('div', { class: 'late-notice', text: 'Period is ' + ui.pluralDays(m.lateDays) + ' late' }));
      card.append(
        el('div', { class: 'next-line', text: 'Next period likely ' + ui.fmtRange(m.next.from, m.next.to) + ', most likely ' + ui.fmtShort(m.next.mostLikely) + '.' }),
        el('span', { class: 'confidence-label', text: m.confidence.label }));
      return card;
    }

    function calendarCard() {
      if (!month) {
        const t = C.localToday();
        month = { year: Number(t.slice(0, 4)), month: Number(t.slice(5, 7)) - 1 };
      }
      const first = new Date(Date.UTC(month.year, month.month, 1));
      const go = delta => {
        const d = new Date(Date.UTC(month.year, month.month + delta, 1));
        month = { year: d.getUTCFullYear(), month: d.getUTCMonth() };
        renderView();
      };
      return el('div', { class: 'card calendar-card' },
        el('div', { class: 'cal-nav' },
          el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Previous month', text: '‹', onclick: () => go(-1) }),
          el('div', { class: 'cal-title-wrap' },
            el('h2', { class: 'cal-title', text: first.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }) }),
            el('button', { type: 'button', class: 'link-btn', text: 'Today', onclick: () => { month = null; renderView(); } })),
          el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Next month', text: '›', onclick: () => go(1) })),
        el('div', { class: 'cal-grid-wrap' + (shared.shows.phases ? '' : ' no-tints') }, ui.monthGrid(month.year, month.month, dayCell)),
        legend());
    }

    // What one shared day shows, as text for its sheet and its accessible name
    function dayLines(dn) {
      const info = C.dayInfo(shared.model, dn);
      const lines = [];
      if (info.cycleDay) {
        const phase = shared.shows.phases && info.phase ? ' · ' + ui.phaseLabels[info.phase] + (info.phaseKind === 'predicted' ? ' (predicted)' : '') : '';
        lines.push('Cycle day ' + info.cycleDay + phase);
      }
      if (info.logged) lines.push('Period logged');
      else if (info.predictedEnd) lines.push('Period expected to still be going');
      else if (info.likely) lines.push('Period predicted (most likely)');
      else if (info.band) lines.push('Period possible (' + Math.round(info.prob * 100) + '% chance)');
      if (info.ovulation) lines.push((info.ovulation === 'pov' ? 'Predicted' : 'Estimated') + ' ovulation');
      if (info.fertile) lines.push('In the estimated fertile window');
      const kinds = kindsOn(dn);
      if (kinds.length) lines.push('Intimacy: ' + kinds.map(k => k.label).join(', '));
      if (declinedOn(dn)) {
        // 'me' in the record is the owner
        const d = shared.declines[dn];
        lines.push('Declined' + (d.by ? ' (' + (d.by === 'me' ? viewing : 'partner') + ')' : '') + (d.reason ? ': ' + d.reason : ''));
      }
      return lines;
    }

    function dayCell(dn, d) {
      const info = C.dayInfo(shared.model, dn);
      const cls = ['day'];
      if (info.isToday) cls.push('today');
      if (info.logged) cls.push('logged');
      else if (info.predictedEnd) cls.push('pp-end');
      else if (info.likely) cls.push('pp-likely');
      else if (info.band) cls.push('pp-band');
      if (shared.shows.phases && info.phase) cls.push('ph-' + info.phase, info.phaseKind === 'predicted' ? 'pred' : '');
      if (info.fertile) cls.push('fertile');
      const note = shared.notes[dn];
      const btn = el('button', {
        type: 'button', class: cls.join(' '), onclick: () => openDay(dn),
        'aria-label': [ui.fmtLong(dn)].concat(dayLines(dn), note ? 'Note' : []).join(', ')
      }, el('span', { class: 'num', text: d }));
      if (info.band || info.likely) btn.style.setProperty('--p', info.prob.toFixed(2));
      if (info.ovulation) btn.append(el('i', { class: 'mk ' + (info.ovulation === 'pov' ? 'mk-pov' : 'mk-ov') }));
      const icons = kindsOn(dn).map(k => k.type).concat(declinedOn(dn) ? 'declined' : []);
      if (icons.length) btn.append(el('span', { class: 'sex-icons' + (icons.length > 3 ? ' sex-icons--many' : '') }, icons.map(ui.sexIcon)));
      if (note) btn.append(el('i', { class: 'mk-note' }));
      return btn;
    }

    // Only what is shared, so the legend does not hint at the rest
    function legend() {
      const swatch = (cls, mark) => el('span', { class: 'day ' + cls }, el('span', { class: 'num', text: '1' }), mark ? el('i', { class: mark }) : null);
      const item = (sw, text) => el('div', { class: 'legend-item' }, sw, el('span', { text: text }));
      const on = shared.shows;
      const s = shared.model.settings;
      return el('div', { class: 'legend' },
        item(swatch('logged'), 'Logged period'),
        item(swatch('pp-likely'), 'Period likely'),
        item(swatch('pp-band'), 'Period possible'),
        on.phases ? Object.keys(ui.phaseLabels).map(p => item(swatch('ph-' + p), ui.phaseLabels[p] + ' phase')) : null,
        s.show_ovulation ? item(swatch('', 'mk mk-ov'), 'Estimated ovulation') : null,
        s.show_fertile_window ? item(swatch('fertile'), 'Fertile window (an estimate, not “safe” or “unsafe” days)') : null,
        on.intimacy ? item(el('span', { class: 'sex-legend' }, ui.sexKinds.map(k => ui.sexIcon(k.type))), 'Intimacy') : null,
        on.declines ? item(el('span', { class: 'sex-legend' }, ui.sexIcon('declined')), 'Declined') : null,
        on.notes ? item(swatch('', 'mk-note'), 'Day note') : null);
    }

    function openDay(dn) {
      const info = C.dayInfo(shared.model, dn);
      const lines = dayLines(dn);
      const notes = (shared.notes[dn] || []).filter((n, i, all) => all.indexOf(n) === i);
      const body = lines.map(t => el('p', { class: 'note-text', text: t }));
      notes.forEach(n => body.push(el('p', { class: 'note-text' }, el('strong', { text: 'Note: ' }), n)));
      if (info.entry && info.entry.note) body.push(el('p', { class: 'note-text' }, el('strong', { text: 'Period note: ' }), info.entry.note));
      if (!body.length) body.push(el('p', { class: 'muted', text: 'Nothing logged or predicted for this day.' }));
      ui.openSheet({ title: ui.fmtLong(dn), body: body, buttons: [{ label: 'Close' }] });
    }

    /* -------------------------------------------------- owner settings */

    // Draws the Settings "Partner sharing" section into box and keeps it current while it is on screen
    function renderSettings(box) {
      settingsBox = box;
      if (!box || !box.isConnected) return;
      ui.clear(box).append(el('p', { class: 'muted', text: 'Optional. Let one other person see your cycle without being able to change it. You choose what they see and can stop at any time.' }));
      const say = text => box.append(el('p', { text: text }));
      if (!ui.session()) { say('Sign in from the app launcher (top right) to use this.'); return; }
      if (!ui.canUse()) { say('Your profile does not have access to partner sharing.'); return; }
      if (!status) {
        if (statusError) {
          box.append(el('p', { class: 'error-text', text: statusError }),
            el('button', { type: 'button', class: 'btn', text: 'Try again', onclick: refresh }));
        } else say('Checking…');
        return;
      }
      const sh = status.sharing;
      if (!sh) {
        if (!status.hasPassword) { say('Set a password on your profile first, from the app launcher. Without one, anyone could open your profile.'); return; }
        if (!ui.backupOn()) { say('Turn on server backup first. Your partner sees the copy on the server.'); return; }
        box.append(el('button', { type: 'button', class: 'btn btn--block', text: 'Share with a partner', onclick: openInvite }));
        return;
      }
      const on = SWITCHES.filter(s => sh.shows[s.key]).map(s => s.label.toLowerCase());
      const waiting = sh.status === 'pending';
      box.append(
        el('p', { class: 'share-name', text: waiting ? 'Waiting for ' + sh.partner + ' to accept. The invite is in their Cycle app.' : 'Sharing with ' + sh.partner + '.' }),
        el('p', { class: 'muted', text: 'They ' + (waiting ? 'will ' : '') + 'see: period dates and predictions' + on.map(t => ', ' + t).join('') + '.' }));
      if (!ui.backupOn()) box.append(el('p', { class: 'muted', text: 'Backup is off on this device, so changes you make here don’t reach them.' }));
      box.append(
        el('div', { class: 'btn-stack' },
          el('button', { type: 'button', class: 'btn', text: 'Change what they see', onclick: openChange }),
          el('button', { type: 'button', class: 'btn btn--danger', text: waiting ? 'Cancel invite' : 'Stop sharing', onclick: stop })));
    }

    async function stop() {
      const sh = status.sharing;
      const waiting = sh.status === 'pending';
      const ok = await SuiteDialog.confirm(waiting
        ? sh.partner + ' will no longer be able to accept.'
        : sh.partner + ' loses access right away. If they have your calendar open, it closes within about a minute, or when they’re next online.', {
        title: waiting ? 'Cancel invite?' : 'Stop sharing?', confirmLabel: waiting ? 'Cancel invite' : 'Stop sharing',
        cancelLabel: 'Keep', danger: true, defaultCancel: true
      });
      if (ok) await tryChange('share_stop', {}, waiting ? 'Invite canceled' : 'Sharing stopped');
    }

    // The switches as check boxes. Decline reasons can only be on together with declined days.
    function switchBoxes(shows) {
      const inputs = {};
      const rows = SWITCHES.map(s => {
        const input = el('input', { type: 'checkbox', 'data-share': s.key });
        input.checked = !!shows[s.key];
        inputs[s.key] = input;
        return el('label', { class: 'check' }, input, el('span', { text: s.label }));
      });
      const link = () => {
        inputs.decline_reasons.disabled = !inputs.declines.checked;
        if (!inputs.declines.checked) inputs.decline_reasons.checked = false;
      };
      inputs.declines.addEventListener('change', link);
      link();
      const always = el('input', { type: 'checkbox', disabled: true });
      always.checked = true;
      return {
        node: el('div', { class: 'sheet-section' },
          el('h3', { text: 'What they see' }),
          el('label', { class: 'check' }, always, el('span', { text: 'Period dates and predictions (always)' })),
          rows,
          el('p', { class: 'muted', text: 'This covers everything you’ve already logged, not just new entries. Without phases, someone could still work them out from your period dates. Why you marked a cycle unusual is never shared.' }),
          ui.sexOn() ? null : el('p', { class: 'muted', text: 'Intimacy and declined days are only shared while “Show sex tracking” is on.' })),
        get: () => SWITCHES.reduce((o, s) => { o[s.key] = inputs[s.key].checked; return o; }, {})
      };
    }

    // A sheet with the switches whose main button sends a change and shows a refusal in place
    function switchSheet(title, intro, shows, label, send) {
      const boxes = switchBoxes(shows);
      const error = el('div', { class: 'error-text', role: 'alert' });
      let busy = false;
      ui.openSheet({
        title: title,
        body: [intro, boxes.node, error],
        buttons: [{ label: 'Cancel' }, {
          label: label, kind: 'primary', onClick: async () => {
            if (busy) return false;
            busy = true;
            error.textContent = '';
            try {
              await send(boxes.get());
            } catch (err) {
              error.textContent = err.message;
              busy = false;
              return false;
            }
          }
        }]
      });
    }

    function openInvite() {
      const name = el('input', { type: 'text', maxlength: 64, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
      switchSheet('Share with a partner', ui.field('Their username', name), {}, 'Send invite', async shows => {
        await change('share_invite', { username: name.value.trim(), shows: shows });
        ui.showToast('Invite sent');
      });
    }

    function openChange() {
      switchSheet('Change what they see', null, status.sharing.shows, 'Save', async shows => {
        await change('share_update', { shows: shows });
        ui.showToast('Saved');
      });
    }

    /* ------------------------------------------------------- lifecycle */

    // Checks now, when the page is shown again, and every minute while a partner calendar or the settings are open
    function start() {
      document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
      window.addEventListener('online', refresh);
      setInterval(() => {
        if (!document.hidden && (viewing || (settingsBox && settingsBox.isConnected))) refresh();
      }, POLL_MS);
      return refresh();
    }

    return {
      start: start, refresh: refresh, renderSettings: renderSettings,
      redrawSettings: () => renderSettings(settingsBox),
      isViewing: () => viewing !== null,
      // Username this profile shares with (or has invited), or null
      partner: () => (status && status.sharing ? status.sharing.partner : null)
    };
  }

  return { create: create };
})();
