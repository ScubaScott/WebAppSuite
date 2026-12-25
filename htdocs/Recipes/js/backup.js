// Recipes backup v1.2: writes every recipe, tag and photo to one file, and reads such a file back.
// Restoring adds what is missing or deleted here and replaces older copies; it never removes anything.
const RecipeBackup = (function () {
  'use strict';

  const STORES = ['settings', 'tag_groups', 'tags', 'recipes', 'cookbooks'];

  const dataUrl = blob => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

  /** Downloads the backup file. Resolves with { recipes, missing } (photos that are not on this device). */
  async function save() {
    const file = { app: 'recipes', version: 1, exported_at: RecipeStore.now(), photos: [] };
    for (const store of STORES) file[store] = (await RecipeStore.getAll(store)).filter(r => !r.purged);
    file.recipes = file.recipes.filter(r => !r.deleted);
    file.cookbooks = file.cookbooks.filter(c => !c.deleted);
    let missing = 0;
    for (const id of new Set(file.recipes.flatMap(r => r.photo_ids)
      .concat(file.cookbooks.flatMap(c => (c.sections || []).map(s => s.photo_id).filter(Boolean))))) {
      const full = await RecipeSync.fullPhoto(id);
      const photo = await RecipeStore.get('photos', id);
      if (full && photo) file.photos.push({ id, full: await dataUrl(full), thumb: await dataUrl(photo.thumb) });
      else missing++;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
    link.download = 'recipes-backup-' + file.exported_at.slice(0, 10) + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    return { recipes: file.recipes.length, missing };
  }

  /** Restores from a chosen file. Resolves with the number of recipes written; throws when it is not a backup. */
  async function restore(chosen) {
    let file;
    try { file = JSON.parse(await chosen.text()); } catch (e) { file = null; }
    if (!file || file.app !== 'recipes' || !Array.isArray(file.recipes)) throw new Error('That is not a Recipes backup file.');
    // Photos first, so a recipe never appears before its pictures
    for (const photo of Array.isArray(file.photos) ? file.photos : []) await RecipePhotos.restore(photo);
    const now = RecipeStore.now();
    let recipes = 0;
    for (const store of STORES) {
      const writes = RecipeCore.restorePlan(store, await RecipeStore.getAll(store), file[store], now);
      for (const record of writes) await RecipeStore.put(store, record);
      if (store === 'recipes') recipes = writes.length;
    }
    return recipes;
  }

  return { save, restore };
})();
