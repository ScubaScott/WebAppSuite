// Recipes kitchen timers v1.0: several can run at once, shown in a bar at the bottom of every screen.
// They are kept as end times, so they survive a reload. A web app can only ring while it is open.
const RecipeTimers = (function () {
  'use strict';

  const KEY = 'recipesTimers';
  let timers = [];                       // { id, label, end }
  let audio = null;
  let ringing = false;

  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(timers)); } catch (e) { /* lives for this session */ }
  }

  // Sound may only be started from a tap, so it is made ready when a timer is started
  function unlock() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      audio = audio || new Ctx();
      if (audio.state === 'suspended') audio.resume();
    } catch (e) { audio = null; }
  }

  function beep() {
    if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
    if (!audio) return;
    [0, 0.25, 0.5].forEach(at => {
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      tone.frequency.value = 880;
      gain.gain.value = 0.25;
      tone.connect(gain).connect(audio.destination);
      tone.start(audio.currentTime + at);
      tone.stop(audio.currentTime + at + 0.18);
    });
  }

  /** "1:05:09" or "4:30" */
  function clock(seconds) {
    const s = Math.max(0, Math.ceil(seconds));
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    const two = n => String(n).padStart(2, '0');
    return (h ? h + ':' + two(m) : m) + ':' + two(s % 60);
  }

  function stop(id) {
    timers = timers.filter(t => t.id !== id);
    persist();
    draw();
  }

  async function ring(timer) {
    ringing = true;
    beep();
    const again = setInterval(beep, 2000);
    await SuiteDialog.alert(timer.label, { title: 'Time is up', okLabel: 'Stop the alarm' });
    clearInterval(again);
    ringing = false;
    stop(timer.id);
  }

  function draw() {
    const bar = document.getElementById('timers');
    if (!bar) return;
    bar.hidden = !timers.length;
    // Rows are kept and only their time rewritten, so a tap is never lost to a redraw
    Array.from(bar.children).forEach(row => { if (!timers.some(t => t.id === row.dataset.id)) row.remove(); });
    timers.forEach(timer => {
      let row = bar.querySelector('[data-id="' + timer.id + '"]');
      if (!row) {
        row = document.createElement('div');
        row.className = 'timer';
        row.dataset.id = timer.id;
        const label = document.createElement('span');
        label.className = 'timer__label';
        label.textContent = timer.label;
        const time = document.createElement('strong');
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn small';
        cancel.textContent = '✕';
        cancel.setAttribute('aria-label', 'Cancel timer: ' + timer.label);
        cancel.addEventListener('click', () => stop(timer.id));
        row.append(label, time, cancel);
        bar.appendChild(row);
      }
      const left = (timer.end - Date.now()) / 1000;
      row.querySelector('strong').textContent = left > 0 ? clock(left) : 'Done';
      row.classList.toggle('timer--done', left <= 0);
    });
  }

  function tick() {
    draw();
    const done = timers.find(t => t.end <= Date.now());
    if (done && !ringing) ring(done);
  }

  function start(label, seconds) {
    unlock();
    timers.push({ id: String(Date.now()) + Math.floor(Math.random() * 1000), label: String(label).slice(0, 80), end: Date.now() + seconds * 1000 });
    persist();
    draw();
  }

  document.addEventListener('DOMContentLoaded', () => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      // One that ran out over an hour ago is of no use any more
      if (Array.isArray(saved)) timers = saved.filter(t => t && t.end > Date.now() - 3600000);
    } catch (e) { /* none */ }
    setInterval(tick, 500);
    tick();
  });

  return { start, clock };
})();
