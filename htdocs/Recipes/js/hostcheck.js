// Recipes host check page v1.0: asks api/recipes-hostcheck.php (Admin only) about recipe sites and database size.
(function () {
  'use strict';
  const APP_VERSION = '1.0';
  const $ = id => document.getElementById(id);
  $('version').textContent = 'v' + APP_VERSION;

  async function ask(query) {
    const user = SuiteProfile.getUser();
    if (!user || !user.token) throw new Error('Sign in as an admin on the launcher first.');
    const res = await fetch('../api/recipes-hostcheck.php?' + query + '&token=' + encodeURIComponent(user.token),
      { headers: { Authorization: 'Bearer ' + user.token }, cache: 'no-store' });
    let body;
    try { body = await res.json(); } catch (e) { throw new Error('The server did not answer with data (status ' + res.status + '). Reload and try again.'); }
    if (!body.success) throw new Error(body.error || 'The check failed.');
    return body;
  }

  const host = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return url; } };
  const summary = r => (r.ok && r.recipeData ? '✅ Readable' : r.ok ? '⚠ Page arrived without recipe data' : '❌ ' + r.error) +
    ' (' + r.kb + ' KB, ' + r.ms + ' ms)';
  const mb = bytes => (bytes / 1048576).toFixed(2) + ' MB';

  function line(parent, text) {
    const li = document.createElement(parent.tagName === 'UL' ? 'li' : 'p');
    li.textContent = text;
    parent.appendChild(li);
    return li;
  }

  async function run() {
    $('runBtn').disabled = true;
    $('sites').textContent = '';
    $('space').textContent = 'Reading…';
    try {
      const space = await ask('action=space');
      $('space').textContent = '';
      line($('space'), 'In use: ' + mb(space.totalBytes) + '. The host does not tell the app its limit; check the hosting control panel.');
      line($('space'), 'Largest single record: ' + mb(space.maxPacket) + '. Upload limit: ' + space.postMax + '. PHP ' + space.php + '.');
      space.tables.forEach(t => line($('space'), t.name + ': ' + mb(Number(t.bytes))));
      const { sites } = await ask('action=sites');
      // One at a time, so a slow site cannot make the whole request time out
      for (let i = 0; i < sites.length; i++) {
        const item = line($('sites'), host(sites[i]) + ': checking…');
        try { item.textContent = host(sites[i]) + ': ' + summary(await ask('action=site&i=' + i)); }
        catch (e) { item.textContent = host(sites[i]) + ': ' + e.message; }
      }
    } catch (e) {
      $('space').textContent = e.message;
    }
    $('runBtn').disabled = false;
  }

  async function own() {
    $('ownResult').textContent = 'Checking…';
    try { $('ownResult').textContent = summary(await ask('action=url&u=' + encodeURIComponent($('ownUrl').value.trim()))); }
    catch (e) { $('ownResult').textContent = e.message; }
  }

  $('runBtn').addEventListener('click', run);
  $('ownBtn').addEventListener('click', own);
})();
