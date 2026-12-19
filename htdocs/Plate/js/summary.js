// Plate Summary module v0.2: nutrient totals for today and for this week.
// "Today" is the sum of today's log entries; "This week" is the per-day average over the days of the current week that have
// entries (so the Daily Value bars stay meaningful), with the week's calorie total in a note. The week runs from the
// "Week starts on" setting (synced, default Sunday) for seven days. Both use the standard nutrient display in fixed mode.
// With Goals on, Today shows the goal rows and the week lists each goal's balance and catch-up figure.
// Needs js/units.js, nutrients.js, food.js, nutrient-view.js, log-core.js, store.js and shell.js. All text uses textContent.

const SUMMARY_VERSION = '0.2';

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
    container.append(todayBox, weekBox);

    /** Draws one block: the nutrient display, or a short note when nothing is logged. */
    function drawBlock(box, spec, hasEntries, emptyText) {
      box.textContent = '';
      var head = el('div', 'summary-head');
      head.appendChild(el('h2', null, spec.title));
      head.appendChild(el('span', 'muted', spec.subtitle));
      box.appendChild(head);
      if (!hasEntries) {
        box.appendChild(el('p', 'muted log-empty', emptyText));
        return;
      }
      spec.hideHead = true;                              // the heading above replaces the display's title card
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
          nutrients: C.totals(dayEntries), compact: true, goals: goals
        }, dayEntries.length > 0 || goals.length > 0, 'Nothing logged today.');

        var first = C.weekStartKey(today, Number(shell.settings.get('weekStart')) || 0);
        var last = C.shiftDay(first, 6);
        var weekEntries = live.filter(function (e) { return e.date >= first && e.date <= last; });
        var stats = C.dailyAverage(weekEntries);
        var range = shortDay(first) + ' to ' + shortDay(last);
        var notes = [];
        if (typeof stats.total.calories === 'number') notes.push('Week total: ' + Math.round(stats.total.calories).toLocaleString('en-US') + ' calories over ' + plural(stats.days, 'logged day') + '.');
        drawBlock(weekBox, {
          title: 'This week: daily average', subtitle: range + ' · ' + plural(stats.days, 'logged day'),
          nutrients: stats.average, compact: true, notes: notes
        }, stats.days > 0, 'Nothing logged this week.');

        var weekGoals = progress ? progress.week() : [];
        if (weekGoals.length) {
          var card = el('section', 'card summary-goals');
          card.appendChild(el('h3', null, 'Goals this week'));
          weekGoals.forEach(function (g) {
            var item = el('div', 'summary-goals__item');
            item.append(el('strong', null, g.label), el('p', 'muted small', g.text));
            card.appendChild(item);
          });
          weekBox.appendChild(card);
        }
      });
    }

    shell.onDataChanged(function () { if (!container.hidden) draw(); });
    shell.settings.onChange(function (key) { if ((key === 'weekStart' || key === 'showMissing') && !container.hidden) draw(); });
    return { onShow: function () { draw(); } };
  }

  PlateShell.register({
    id: 'summary', label: 'Summary', defaultOn: true,
    about: 'Nutrient totals for today and a daily average for this week.',
    render: render
  });
})();
