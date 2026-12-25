// Recipes shared link page v1.3: shows one recipe read-only to whoever holds the link.
(function () {
  'use strict';
  const APP_VERSION = '1.3';
  document.getElementById('version').textContent = 'v' + APP_VERSION;

  const view = document.getElementById('view');
  const token = new URLSearchParams(location.search).get('t') || '';
  const api = '../api/recipes-public.php?t=' + encodeURIComponent(token);

  function message(text) {
    const node = document.createElement('p');
    node.className = 'empty';
    node.textContent = text;
    view.textContent = '';
    view.appendChild(node);
  }

  async function load() {
    try {
      const res = await fetch(api, { cache: 'no-store' });
      const body = await res.json();
      if (!body.success) throw new Error(body.error);
      let image = null;
      if (body.hasPhoto) {
        image = document.createElement('img');
        image.className = 'cover';
        image.alt = body.recipe.title;
        image.src = api + '&photo=1';
      }
      document.title = body.recipe.title;
      view.textContent = '';
      RecipeReadonly.render(view, body.recipe, { image, photoUrl: () => (body.hasPhoto ? api + '&photo=1' : '') });
    } catch (e) {
      message(e instanceof SyntaxError || e instanceof TypeError ? 'The recipe could not be loaded. Reload the page.' : e.message);
    }
  }

  load();
})();
