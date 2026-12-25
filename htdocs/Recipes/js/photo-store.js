// Recipes photo store v1.1: shrinks pictures on the device and keeps them in the photos store.
// Each photo has a full copy (about 1280 px, at most 300 KB) and a thumbnail (about 320 px, at most 30 KB).
// Re-encoding on a canvas drops the camera's location data.
const RecipePhotos = (function () {
  'use strict';

  const FULL = { side: 1280, bytes: 300 * 1024 };
  const THUMB = { side: 320, bytes: 30 * 1024 };

  /** Decodes a picture file, upright according to its camera orientation. */
  async function decode(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* use an <img> */ }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function toBlob(canvas, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('The picture could not be saved.'))), 'image/jpeg', quality);
    });
  }

  /** A JPEG no larger than limit.side on its long side and limit.bytes in size. */
  async function shrink(image, limit) {
    let side = limit.side;
    for (;;) {
      const scale = Math.min(1, side / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';                      // transparent pictures get a white background
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.75, 0.65, 0.55]) {
        const blob = await toBlob(canvas, quality);
        if (blob.size <= limit.bytes) return blob;
      }
      side = Math.round(side * 0.8);
    }
  }

  /** Shrinks and stores a picture file; resolves with the photo record. */
  async function add(file) {
    const image = await decode(file);
    const full = await shrink(image, FULL);
    const thumb = await shrink(image, THUMB);
    const now = RecipeStore.now();
    return RecipeStore.put('photos', { id: RecipeStore.uuid(), created_at: now, updated_at: now, deleted: false, full, thumb });
  }

  /** Removes stored photos that are not in the keep list. */
  async function removeExcept(keep) {
    const wanted = new Set(keep);
    for (const photo of await RecipeStore.getAll('photos')) {
      if (!wanted.has(photo.id)) await RecipeStore.remove('photos', photo.id);
    }
  }

  /** Stores a photo from a backup file ({ id, full, thumb } as JPEG data URLs) unless it is already here. */
  async function restore(saved) {
    const jpeg = url => typeof url === 'string' && url.startsWith('data:image/jpeg;base64,');
    if (!saved || !jpeg(saved.full) || !jpeg(saved.thumb)) return false;
    const have = await RecipeStore.get('photos', saved.id);
    if (have && have.full) return false;
    const blob = async url => (await fetch(url)).blob();
    const now = RecipeStore.now();
    await RecipeStore.put('photos', { id: saved.id, created_at: now, updated_at: now, deleted: false,
      full: await blob(saved.full), thumb: await blob(saved.thumb) });
    return true;
  }

  return { add, restore, removeExcept };
})();
