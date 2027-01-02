// Shared by share-api.test.js and share-browser.test.js (dev tool, never deployed): a throwaway copy of the site on the
// real PHP with SQLite. Needs PHP with pdo_sqlite. Each test uses its own port, so they can run at the same time.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execSync } = require('child_process');

const repo = path.join(__dirname, '..', '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function start(port, test) {
  let failed = 0;
  const check = (cond, msg) => { console.log((cond ? 'ok   - ' : 'FAIL - ') + msg); if (!cond) failed++; };
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'cycle-test-'));
  for (const dir of ['cycle', 'media', 'api']) {
    fs.cpSync(path.join(repo, 'htdocs', dir), path.join(site, dir), { recursive: true, filter: f => path.basename(f) !== 'config.php' });
  }
  fs.copyFileSync(path.join(__dirname, 'sqlite-config.php'), path.join(site, 'api/config.php'));
  const php = execSync(process.platform === 'win32' ? 'where php' : 'which php').toString().split(/\r?\n/)[0].trim();
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(php, ['-d', 'extension_dir=' + path.join(path.dirname(php), 'ext'), '-d', 'extension=pdo_sqlite', '-S', '127.0.0.1:' + port, '-t', site], { stdio: 'ignore' });

  /** Calls cycle.php as a profile; resolves { status, text, data }. */
  async function api(user, action, body = {}, method = 'POST') {
    const res = await fetch(`${base}/api/cycle.php?action=${action}${method === 'GET' ? '&token=tok-' + user : ''}`,
      method === 'GET' ? {} : { method, body: JSON.stringify(Object.assign({ token: 'tok-' + user }, body)) });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { /* reported by the checks */ }
    return { status: res.status, text, data, headers: res.headers };
  }
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(base + '/cycle/core.js'); break; } catch (e) { await sleep(100); } }
    await test({ check, api, base, sleep });
  } catch (err) {
    console.error(err);
    failed++;
  }
  server.kill();
  await sleep(300);
  try { fs.rmSync(site, { recursive: true, force: true }); } catch (e) { /* still held by the closing server */ }
  console.log(failed ? failed + ' failed' : 'all passed');
  process.exit(failed ? 1 : 0);
}

/** A record like the app makes, with a fixed id. */
const record = (n, fields, at = '10') => Object.assign({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, created_at: '2027-01-01T00:00:00.000Z', updated_at: `2027-01-01T00:00:${at}.000Z`, deleted: false
}, fields);
const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(v => String(v).padStart(2, '0')).join('-'); };
/** holly's data: three periods, a flagged cycle and day logs, each private part with a recognizable text. */
const sample = () => [
  ['period_entries', record(1, { start_date: daysAgo(66), end_date: daysAgo(62), start_precision: 'exact', end_precision: 'exact', source: 'live', note: 'PERIODNOTE' })],
  ['period_entries', record(2, { start_date: daysAgo(38), end_date: daysAgo(34), start_precision: 'exact', end_precision: 'exact', source: 'live', note: null })],
  ['period_entries', record(3, { start_date: daysAgo(10), end_date: daysAgo(6), start_precision: 'exact', end_precision: 'exact', source: 'live', note: null })],
  ['period_entries', record(4, { start_date: daysAgo(200), end_date: null, start_precision: 'exact', end_precision: 'exact', note: 'DELETEDNOTE', deleted: true })],
  ['cycle_flags', record(5, { period_entry_id: record(1).id, reason: 'miscarriage', note: 'FLAGNOTE', exclude_from_stats: true })],
  ['daily_logs', record(6, { date: daysAgo(1), sex_types: ['oral'], note: 'DAYNOTE', declined: false, declined_by: null, declined_reason: null, mood: 'FUTUREFIELD' })],
  ['daily_logs', record(7, { date: daysAgo(2), sex_types: [], note: null, declined: true, declined_by: 'me', declined_reason: 'OLDREASON' })],
  ['daily_logs', record(8, { date: daysAgo(2), sex_types: [], note: null, declined: true, declined_by: 'partner', declined_reason: 'NEWREASON' }, '20')],
  ['settings', record(0, { id: 'settings', usual_cycle_length: 28, usual_period_length: 5, hormonal_birth_control: 'no', show_ovulation: true, show_fertile_window: true, show_phase_tints: true,
    show_mood_line: true, show_sex_tracking: true, week_starts_on: 0, onboarding_completed_at: '2027-01-01T00:00:00.000Z', schema_version: 1 })]
].map(([store, rec]) => ({ store, record: rec }));

module.exports = { start, sleep, sample, record, daysAgo };
