# Recipes - Sub-Application AI Agent Guidelines

A recipe keeper in `htdocs/Recipes/`. Follow this together with the root `AGENTS.md`. The governing plan is `docs/PLAN.md` (milestones, data model, server rules). Each milestone ends with the owner testing it live; do not start the next without their go-ahead.

## Look
- **Light, bright, holiday colors** (this replaces the suite's usual dark look for this app). Warm snow background, white cards, evergreen-black text, cranberry red for main actions, evergreen for chosen tags, gold only for stars and small marks. A red and green ribbon under the header. No animation behind recipes.
- Every colour is a token on `:root` in `style.css`; a new colour needs a token. Keep text contrast at least 4.5:1.
- Standard suite header (Back to Apps and settings gear on the list; a Back button on every other screen) and footer version.

## Files
- `index.html` + `js/app.js`: shared helpers (`RecipeApp.el`), records in memory, hash router, recipe list.
- `js/view.js`, `js/editor.js`, `js/settings.js`: one recipe with scaling; add and edit (draft in localStorage `recipesDraft`); Settings, tag groups, recently deleted.
- `js/store.js` (IndexedDB `recipes`), `js/photo-store.js` (shrinks photos; full and thumbnail blobs).
- `js/sync.js` + `../api/recipes.php` (rules in `../api/recipes-lib.php`, tables `recipes_*`): per-profile record sync (later `updated_at` wins), then photos (thumbnails first, full size when opened; 100 MB per profile). `recipes_owner` in localStorage names the profile whose records are on the device; another profile is asked before they are removed.
- `js/import.js` (screen `#/import`), `js/import-text.js`, `js/import-schema.js`, `js/ocr-check.js` (pure: repairs and flags text read from a photo), `js/ocr-layout.js` (pure: puts a photo's lines in order, column by column), `js/readers/tesseract-text-reader.js`: import from a link (`../api/recipes-import.php`, signed in, rate limited), pasted text or photos. Every import becomes an editor draft with a review card; nothing saves by itself. The OCR engine is Bingo's (`../Bingo/scan/engine/`). `manifest.webmanifest` adds the share menu target.
- `js/cookbooks.js` (`#/books`, `#/book/<id>`; store `cookbooks`: name, `recipe_ids`, and `sections` or null. `icon_photo_id` is the picture chosen for the list, used when the cover page has none. Null sections read by Meal tag, else Course tag; sections carry title, text, `photo_id` and ordered recipe ids), `js/print.js` + `print.css` (a hidden sheet is the only thing on paper), `js/share.js` (text, email, copy, read-only link), `share.html` + `js/share-page.js` + `../api/recipes-public.php` (what a link shows; table `recipes_links`; a link needs a password on the profile).
- `js/social.js` + `../api/recipes-social-lib.php`: sending a copy to a user (accept or decline) and shared cookbooks (invite by exact username; viewer or contributor). Tables `recipes_inbox`, `recipes_cookbook_members`, `recipes_cookbook_items`. What others share is cached read-only in the `shared` and `shared_photos` stores. `js/readonly.js` draws someone else's recipe.
- `js/cook.js` (`#/cook/<id>`: wake lock, large text, check-off, "made it" history in `recipe.made`), `js/timers.js` (timers bar on every screen; rings only while the app is open). US or metric display is in `js/scaler.js`; the default is `settings.units`.
- `js/cover.js` (`#/cover/<book>`): the optional page before the contents (`cookbook.cover`: title, words, its own picture, positions in percent). `RecipePrint.coverPage` draws both the preview and the paper.
- `js/nutrition-core.js` / `js/nutrition.js` / `../api/recipes-foods.php`: nutrition estimates, information only (no goals or targets). Each ingredient line may carry `food` (USDA generic food or typed label figures, a weight for one unit, or "leave out"), so sync, backup and sharing carry it; matches are remembered by ingredient name from the user's other recipes. The server search (SR Legacy and Foundation, signed in only, rate limited) uses Plate's USDA key from `../Plate/api/config.php`, which must never reach JS, responses or logs.
- `js/backup.js`: one JSON file with records and photos; restore only adds or replaces older copies.
- Pure modules, tested in Node: `js/units.js`, `js/ingredient-parser.js`, `js/scaler.js`, `js/recipe-core.js`.
- `hostcheck.html` + `js/hostcheck.js` + `../api/recipes-hostcheck.php`: admin-only check of recipe site access and database size. `../api/recipes-fetch.php` is the guarded page fetch (public addresses only) that website import will reuse.

## Rules
- Only a recipe's owner edits it. Every read of another profile's recipe or photo is checked on the server. Sending, inviting, joining and contributing need a password on the profile.
- Scaling never changes the saved recipe, and never converts volume to weight.
- Insert all user and imported text with `textContent`. Source links are http or https only.
- Open follow-ups are listed at the end of `docs/PLAN.md`.
- Records are soft-deleted; "Delete forever" leaves an empty tombstone (`purged`).
- Tests: `node tools/recipes-tests/core.test.js`, `node tools/recipes-tests/import.test.js`, `php tools/recipes-tests/fetch.test.php`, `node tools/recipes-tests/sync.test.js` (two devices against the real PHP on a SQLite stand-in), `node tools/recipes-tests/browser.test.js` (see its header).
