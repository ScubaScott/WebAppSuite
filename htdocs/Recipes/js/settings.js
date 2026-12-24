// Recipes settings screens v1.0: Settings, tag groups and recently deleted.
(function () {
  'use strict';
  const { el, button, data, save, go } = RecipeApp;

  const stamp = (record, fields) => Object.assign({}, record, fields, { updated_at: RecipeStore.now() });

  async function askName(title, value, confirmLabel) {
    return (await SuiteDialog.prompt('', { title, value, maxLength: 40, confirmLabel }) || '').trim();
  }

  function renderSettings(view) {
    const space = el('p', { class: 'muted' });
    const isAdmin = typeof SuiteProfile !== 'undefined' && SuiteProfile.isAdmin();
    const gone = data.recipes.filter(r => r.deleted && !r.purged).length;
    const link = (label, hash) => el('a', { class: 'btn btn--wide', href: hash, text: label });
    view.append(
      el('h2', { text: 'Settings' }),
      el('section', { class: 'card' }, link('Tag groups and tags', '#/tags'), link('Recently deleted (' + gone + ')', '#/deleted')),
      el('section', { class: 'card' }, el('h3', { text: 'This device' }),
        el('p', { text: 'Recipes are stored only on this device for now. Sync and backup come next.' }), space),
      isAdmin ? el('section', { class: 'card' }, el('h3', { text: 'Admin' }),
        el('a', { class: 'btn btn--wide', href: 'hostcheck.html', text: 'Host check' })) : '');
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(e => {
        space.textContent = data.recipes.filter(r => !r.deleted).length + ' recipes. About ' +
          (e.usage / 1048576).toFixed(1) + ' MB used on this device.';
      }).catch(() => {});
    }
  }

  function renderTags(view) {
    const box = el('div', {});

    function draw() {
      box.textContent = '';
      RecipeApp.liveGroups().forEach(group => {
        const rename = async () => {
          const name = await askName('Rename group', group.name, 'Rename');
          if (name) { await save('tag_groups', stamp(group, { name })); draw(); }
        };
        const removeGroup = async () => {
          const ok = await SuiteDialog.confirm('Its tags are removed from every recipe. The recipes stay.',
            { title: 'Delete the ' + group.name + ' group?', confirmLabel: 'Delete group', danger: true });
          if (!ok) return;
          for (const t of RecipeApp.liveTags(group.id)) await save('tags', stamp(t, { deleted: true }));
          await save('tag_groups', stamp(group, { deleted: true }));
          draw();
        };
        const tagRow = tag => el('li', { class: 'tag-row' }, el('span', { text: tag.name }),
          button('Rename', async () => {
            const name = await askName('Rename tag', tag.name, 'Rename');
            if (name) { await save('tags', stamp(tag, { name })); draw(); }
          }, 'small'),
          button('Delete', async () => {
            const ok = await SuiteDialog.confirm('It is removed from every recipe. The recipes stay.',
              { title: 'Delete the tag ' + tag.name + '?', confirmLabel: 'Delete tag', danger: true });
            if (ok) { await save('tags', stamp(tag, { deleted: true })); draw(); }
          }, 'small'));
        box.append(el('section', { class: 'card' },
          el('h3', { text: group.name }),
          el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: group.multiple,
            onchange: async e => { await save('tag_groups', stamp(group, { multiple: e.target.checked })); draw(); } }),
          'A recipe can have several of these'),
          el('ul', { class: 'tag-list' }, RecipeApp.liveTags(group.id).map(tagRow)),
          el('div', { class: 'toolbar' },
            button('+ Tag', async () => {
              const name = await askName('New ' + group.name + ' tag', '', 'Add tag');
              if (!name) return;
              const now = RecipeStore.now();
              await save('tags', { id: RecipeStore.uuid(), created_at: now, updated_at: now, deleted: false, group_id: group.id, name });
              draw();
            }),
            button('Rename group', rename), button('Delete group', removeGroup, 'btn--danger'))));
      });
    }

    view.append(el('h2', { text: 'Tag groups' }), box, button('+ New group', async () => {
      const name = await askName('New tag group', '', 'Add group');
      if (!name) return;
      const now = RecipeStore.now();
      const sort = 1 + Math.max(-1, ...data.groups.map(g => g.sort));
      await save('tag_groups', { id: RecipeStore.uuid(), created_at: now, updated_at: now, deleted: false, name, multiple: true, sort });
      draw();
    }, 'btn--primary btn--wide'));
    draw();
  }

  function renderDeleted(view) {
    const box = el('div', {});

    // Keeps only the id and dates, so a later sync can tell other devices the recipe is gone
    async function purge(recipe) {
      const ok = await SuiteDialog.confirm('The recipe and its photos cannot be brought back.',
        { title: 'Delete ' + recipe.title + ' forever?', confirmLabel: 'Delete forever', danger: true });
      if (!ok) return;
      for (const pid of recipe.photo_ids) await RecipeStore.remove('photos', pid);
      await save('recipes', Object.assign(RecipeCore.emptyRecipe(),
        { id: recipe.id, created_at: recipe.created_at, updated_at: RecipeStore.now(), deleted: true, purged: true }));
      draw();
    }

    function draw() {
      box.textContent = '';
      const gone = data.recipes.filter(r => r.deleted && !r.purged).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      if (!gone.length) box.append(el('p', { class: 'empty', text: 'Nothing here.' }));
      gone.forEach(recipe => box.append(el('section', { class: 'card' },
        el('h3', { text: recipe.title }),
        el('p', { class: 'muted', text: 'Deleted ' + new Date(recipe.deleted_at || recipe.updated_at).toLocaleDateString() }),
        el('div', { class: 'toolbar' },
          button('Restore', async () => {
            await save('recipes', stamp(recipe, { deleted: false }));
            go('#/recipe/' + recipe.id);
          }, 'btn--primary'),
          button('Delete forever', () => purge(recipe), 'btn--danger')))));
    }

    view.append(el('h2', { text: 'Recently deleted' }), box);
    draw();
  }

  RecipeApp.screens.settings = { render: renderSettings };
  RecipeApp.screens.tags = { render: renderTags };
  RecipeApp.screens.deleted = { render: renderDeleted };
})();
