// Recipes sending v1.2: a recipe as a text message or email, as a read-only link that can be turned off, or to another user.
const RecipeShare = (function () {
  'use strict';
  const { el, button } = RecipeApp;

  /** The buttons that pass on some text: the phone's share menu, text message, email or copy. */
  function sendButtons(title, text, status) {
    const open = href => { const a = el('a', { href }); document.body.appendChild(a); a.click(); a.remove(); };
    return el('div', { class: 'toolbar' },
      navigator.share ? button('Share…', () => navigator.share({ title, text }).catch(() => {}), 'btn--primary') : '',
      button('Text message', () => open('sms:?&body=' + encodeURIComponent(text))),
      button('Email', () => open('mailto:?subject=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(text))),
      button('Copy', async () => {
        try { await navigator.clipboard.writeText(text); status('Copied.'); } catch (e) { status('This browser would not copy it.'); }
      }));
  }

  async function api(action, recipeId, post) {
    const user = RecipeApp.sessionUser();
    let res;
    try {
      res = await fetch('../api/recipes.php?action=' + action + (post ? '' : '&recipe_id=' + encodeURIComponent(recipeId) + '&token=' + encodeURIComponent(user.token)),
        post ? { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + user.token }, body: JSON.stringify({ token: user.token, recipe_id: recipeId }) }
          : { headers: { Authorization: 'Bearer ' + user.token }, cache: 'no-store' });
    } catch (e) {
      throw new Error('You appear to be offline.');
    }
    let body = null;
    try { body = await res.json(); } catch (e) { /* the host's security check or an error page */ }
    if (!body || !body.success) throw new Error((body && body.error) || 'The server did not answer properly. Reload and try again.');
    return body;
  }

  /** The "Send" card of a recipe. factor() and units(): the scale and units on screen. */
  function card(recipe, factor, units) {
    const box = el('section', { class: 'card' });
    const panel = el('div', {});
    const note = el('p', { class: 'muted', role: 'status' });
    const status = text => { note.textContent = text; };

    function showText() {
      panel.textContent = '';
      status('');
      panel.append(sendButtons(recipe.title, RecipeCore.asText(recipe, factor(), RecipeScaler, units()), status));
    }

    function showLink(token) {
      panel.textContent = '';
      if (!token) {
        panel.append(button('Create a link', () => run(async () => {
          await RecipeSync.syncNow();                       // the server needs the latest copy and its picture
          showLink((await api('link_create', recipe.id, true)).token);
        }), 'btn--primary'));
        return;
      }
      const url = new URL('share.html?t=' + token, location.href.split('#')[0]).href;
      panel.append(
        el('input', { readonly: true, value: url, 'aria-label': 'Link to this recipe', onfocus: e => e.target.select() }),
        sendButtons(recipe.title, recipe.title + '\n' + url, status),
        el('div', { class: 'toolbar' }, button('Turn off this link', async () => {
          const ok = await SuiteDialog.confirm('Anyone who has it will no longer see the recipe.',
            { title: 'Turn off the link?', confirmLabel: 'Turn off link', danger: true });
          if (ok) run(async () => { await api('link_revoke', recipe.id, true); showLink(''); status('The link is off.'); });
        }, 'btn--danger')));
    }

    async function run(work) {
      status('Working…');
      try { status(''); await work(); } catch (err) { status(err.message); }
    }

    function openLink() {
      panel.textContent = '';
      const user = RecipeApp.sessionUser();
      if (!user || !user.token) { status('Sign in under the gear to make a link. Sending as text works without it.'); return; }
      status('');
      run(async () => {
        const found = await api('link_get', recipe.id, false);
        showLink(found.token);
        status('Anyone with the link can see this recipe, its notes and its photo. It shows your later edits.');
      });
    }

    box.append(el('h3', { text: 'Send' }), el('div', { class: 'toolbar' }, button('As text', showText), button('As a link', openLink), button('To a user', () => RecipeSocial.send(recipe))), panel, note);
    return box;
  }

  return { card };
})();
