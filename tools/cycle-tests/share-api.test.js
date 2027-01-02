// Partner sharing rules on the real cycle.php (dev tool, never deployed): who may see what. See harness.js for needs.
//   node tools/cycle-tests/share-api.test.js
const { start, sample, record } = require('./harness.js');

start(8091, async ({ check, api }) => {
  const NONE = { phases: false, intimacy: false, declines: false, decline_reasons: false, notes: false };
  const ALL = { phases: true, intimacy: true, declines: true, decline_reasons: true, notes: true };
  const view = (user = 'sam') => api(user, 'share_view', { owner: 'holly' });
  const invite = (user, username, shows = {}) => api(user, 'share_invite', { username, shows });
  const shows = s => api('holly', 'share_update', { shows: s });
  let setTime = 20;
  const settings = patch => api('holly', 'push', { records: [{ store: 'settings', record: Object.assign({}, sample().pop().record, patch, { updated_at: `2027-01-01T00:00:${++setTime}.000Z` }) }] });

  check((await invite('holly', 'sam')).status === 409, 'no invite before backup is on');
  await api('holly', 'enable');
  check((await api('holly', 'push', { records: sample() })).data.accepted === sample().length, 'sample data stored');
  check((await invite('holly', 'nobody')).status === 404, 'unknown username refused');
  check((await invite('holly', 'Holly')).status === 400, 'own username refused, whatever the case');
  check((await invite('holly', ['x'])).status === 400, 'a username that is not text is refused');
  check((await invite('holly', 'general')).status === 403, 'someone without Cycle access cannot be invited');
  check((await invite('holly', 'open')).status === 403, 'someone without a password cannot be invited');
  await api('open', 'enable');
  check((await invite('open', 'sam')).data.passwordRequired === true, 'an owner without a password cannot invite');
  check((await api('nobody', 'share_status')).status === 401 && (await api('general', 'share_status')).status === 403, 'sign-in and Cycle access are required');
  check((await api('holly', 'share_stop', {}, 'GET')).status === 405, 'GET is refused');

  let r = await invite('holly', 'SAM', { phases: 'yes', decline_reasons: true });
  check(r.status === 200 && r.data.sharing.partner === 'sam' && r.data.sharing.status === 'pending', 'invite waits');
  check(JSON.stringify(r.data.sharing.shows) === JSON.stringify(NONE), 'switches are off unless exactly true, and reasons need declines');
  check((await invite('holly', 'eve')).status === 409, 'one partner at a time');
  check((await view()).status === 404, 'nothing is visible before accepting');
  check((await api('eve', 'share_answer', { owner: 'holly', accept: true })).status === 404, 'nobody else can accept');
  r = await api('sam', 'share_status');
  check(JSON.stringify(r.data.incoming) === '[{"owner":"holly","status":"pending"}]' && r.data.sharing === null, 'the partner sees the invite');
  check((await api('sam', 'share_answer', { owner: 'holly', accept: true })).data.incoming[0].status === 'active', 'accepted');

  r = await view();
  check(r.status === 200 && r.data.entries.length === 3 && r.headers.get('cache-control') === 'no-store', 'partner gets the live periods, uncached');
  check(JSON.stringify(r.data.excluded) === JSON.stringify([record(1).id]), 'a flagged cycle is only marked as left out');
  check(r.data.logs.length === 0 && !r.data.settings.show_ovulation && !r.data.settings.show_fertile_window, 'no logs or ovulation by default');
  check(!/NOTE|REASON|miscarriage|FUTURE|sex|birth|declined/.test(r.text.replace(/"shows":\{[^}]*\}/, '')), 'nothing private is in the answer');
  check((await view('eve')).status === 404, 'another profile sees nothing');
  check((await api('sam', 'pull', {}, 'GET')).status === 409, 'the partner cannot pull the records');
  check((await api('sam', 'share_update', { shows: ALL })).status === 404, 'the partner cannot widen the share');
  await api('sam', 'share_stop');
  check((await view()).status === 200, 'nor does their own stop touch it');

  const expect = { intimacy: ['oral'], declines: ['declined_by'], notes: ['DAYNOTE', 'PERIODNOTE'] };
  for (const key of Object.keys(expect)) {
    await shows(Object.assign({}, NONE, { [key]: true }));
    const text = (await view()).text.replace(/"shows":\{[^}]*\}/, '');
    const others = Object.keys(expect).filter(k => k !== key).flatMap(k => expect[k]);
    check(expect[key].every(t => text.includes(t)) && !others.concat('REASON', 'FLAGNOTE', 'DELETEDNOTE').some(t => text.includes(t)), key + ' alone shares only that');
  }
  await shows(ALL);
  r = await view();
  check(r.data.settings.show_ovulation && r.text.includes('NEWREASON') && !/FLAGNOTE|DELETEDNOTE|miscarriage|FUTUREFIELD|updated_at/.test(r.text), 'everything on still leaves out flags, deleted records and unknown fields');
  check(r.data.logs.filter(l => l.declined)[0].declined_reason === 'NEWREASON', 'the newest of two records for a day comes first');
  await settings({ show_sex_tracking: false });
  r = await view();
  check(!/"oral"|declined_by|REASON/.test(r.text) && r.data.shows.intimacy === false && r.text.includes('DAYNOTE'), 'hiding sex tracking hides it from the partner');
  await settings({ hormonal_birth_control: 'yes' });
  r = await view();
  check(!r.data.shows.phases && !r.data.settings.show_ovulation && !r.text.includes('birth'), 'hormonal birth control hides phases without saying why');
  await settings({ show_fertile_window: false });
  r = await view();
  check(r.data.shows.phases && r.data.settings.show_ovulation && !r.data.settings.show_fertile_window, 'a hidden fertile window stays hidden');

  await api('holly', 'share_stop');
  check((await view()).data.notShared === true && (await api('sam', 'share_status')).data.incoming.length === 0, 'stopping cuts the partner off at once');
  await invite('holly', 'sam');
  check((await api('sam', 'share_answer', { owner: 'holly', accept: false })).data.incoming.length === 0 && (await api('holly', 'share_status')).data.sharing === null, 'a declined invite is gone for both');
  await invite('holly', 'sam');
  await api('sam', 'share_answer', { owner: 'holly', accept: true });
  check((await api('holly', 'delete_data')).status === 200 && (await view()).status === 404, 'deleting the server copy ends sharing');
  await api('holly', 'enable');
  check((await view()).status === 404, 'and turning backup on again does not bring it back');
});
