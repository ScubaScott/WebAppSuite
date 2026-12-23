// Plate Summary module v0.5: nutrient totals for today and for this week.
// "Today" is the sum of today's log entries. "This week" is cumulative: each nutrient's bar is the daily target x 7, the fill is
// the week's total so far and a marker shows the daily target x the days elapsed (the week starts on the synced "Week starts on"
// setting, default Sunday, and counts every day from its first through today). Both use the standard nutrient display in fixed mode.
// The ticked nutrients (shownNutrients setting) are on each card and the rest under "See all"; with Goals on, the goals
// are drawn into them; a nutrient without a goal uses the Daily Value as its target.
// A * after a total means some food did not report that mandatory label nutrient; one footnote at the page bottom explains it.
// Needs js/units.js, nutrients.js, food.js, nutrient-view.js, log-core.js, store.js and shell.js. All text uses textContent.

const SUMMARY_VERSION = '0.5';

(function () {
  'use strict';

  var C = PlateLogCore;

  /** Creates an element with optional class and text. */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  /** A day key as "Dec 13" (no weekday or year). */
  function shortDay(key) {
    return new Date(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10))).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  }

  function plural(n, word) { return n + ' ' + (n === 1 ? word : (word === 'entry' ? 'entries' : word + 's')); }

  function render(container, shell) {
    var todayBox = el('div', 'summary-block');
    var weekBox = el('div', 'summary-block');
    var footnote = el('p', 'nv-footnote muted small', PlateNutrientView.footnote);   // bottom of the page; shown when a total has a *
    footnote.hidden = true;
    container.append(todayBox, weekBox, footnote);
    var starred = { today: false, week: false };     // which block has a starred total

    /** Draws one block: the nutrient display, or a short note when nothing is logged. */
    function drawBlock(box, spec, hasEntries, emptyText, id) {
      box.textContent = '';
      starred[id] = false;
      footnote.hidden = !(starred.today || starred.week);
      var head = el('div', 'summary-head');
      head.appendChild(el('h2', null, spec.title));
      head.appendChild(el('span', 'muted', spec.subtitle));
      box.appendChild(head);
      if (!hasEntries) {
        box.appendChild(el('p', 'muted log-empty', emptyText));
        return;
      }
      spec.hideHead = true;                              // the heading above replaces the display's title card
      spec.shown = shell.settings.get('shownNutrients');
      spec.onStars = function (any) { starred[id] = any; footnote.hidden = !(starred.today || starred.week); };
      var view = PlateNutrientView.create(box);
      view.setShowMissing(!!shell.settings.get('showMissing'));
      view.setValues(spec);
    }

    /** Reloads the entries and redraws both blocks. */
    function draw() {
      var prepare = shell.service('goals.prepare');
      return Promise.all([PlateStore.getAll('log_entries'), prepare ? prepare() : null]).then(function (got) {
        var list = got[0], progress = got[1];
        var live = list.filter(function (e) { return !e.deleted; });
        var today = C.dayKey(new Date());

        var dayEntries = C.entriesForDay(live, today);
        var goals = progress ? progress.forDay(today) : [];
        drawBlock(todayBox, {
          title: 'Today', subtitle: C.dayLabel(today, '').replace(/, \d{4}$/, '') + ' · ' + plural(dayEntries.length, 'entry'),
          nutrients: C.totals(dayEntries), compact: true, goals: goals, missing: C.missingCounts(dayEntries)
        }, dayEntries.length > 0 || goals.length > 0, 'Nothing logged today.', 'today');

        var first = C.weekStartKey(today, Number(shell.settings.get('weekStart')) || 0);
        var last = C.shiftDay(first, 6);
        var weekEntries = live.filter(function (e) { return e.date >= first && e.date <= last; });
        var logged = {};
        weekEntries.forEach(function (e) { logged[e.date] = true; });
        var range = shortDay(first) + ' to ' + shortDay(last);
        var elapsed = 1;
        while (elapsed < 7 && C.shiftDay(first, elapsed) <= today) elapsed += 1;
        drawBlock(weekBox, {
          title: 'This week', subtitle: range + ' · day ' + elapsed + ' of 7 · ' + plural(Object.keys(logged).length, 'logged day'),
          nutrients: C.totals(weekEntries), compact: true, week: { days: elapsed },
          notes: ['Each bar is the daily target x 7; the line marks the pace so far (daily target x days elapsed).'],
          goals: progress ? progress.forWeek(weekEntries) : [],
          missing: C.missingCounts(weekEntries)
        }, weekEntries.length > 0, 'Nothing logged this week.', 'week');
      });
    }

    shell.onDataChanged(function () { if (!container.hidden) draw(); });
    shell.settings.onChange(function (key) { if ((key === 'weekStart' || key === 'showMissing' || key === 'shownNutrients') && !container.hidden) draw(); });
    return { onShow: function () { draw(); } };
  }

  PlateShell.register({
    id: 'summary', label: 'Summary', defaultOn: true,
    about: 'Nutrient totals for today and the week so far against a weekly target.',
    render: render
  });
})();
