# Recipes: new sub-app modeled on Recipe Keeper

## Context
The suite needs a personal recipe manager: import recipes from websites, photos and pasted text, organize them with tags and cookbooks, scale them, print them, share them, and have them on every device. This plan covers the original list plus the gaps found while checking the suite (structured ingredients, import review, photo storage limits, account security, sharing rules).

**Owner decisions**
- Photo import: free on-device reader first, built so an AI reader can be added later.
- Sharing: sending a recipe gives the other person their own copy. Cookbooks can also be shared and stay up to date.
- Recipe Keeper: only a few recipes to move, so no dedicated importer.
- Plate: separate app with its own data; leave room for a link later.

**Defaults chosen here (change any of them at approval)**
- Name and folder: **Recipes**, `htdocs/Recipes/`, open to every user. Works signed out on one device; sign-in turns on sync and sharing.
- In a shared cookbook, **only a recipe's owner can edit it**. Members can view it, save a copy, and (if the cookbook owner allows) add their own recipes.
- **Sharing requires a password on the profile.** Profiles without one can be opened by anyone who types the username.
- Print means the browser's print dialog, which also covers Save as PDF.

## Look and layout (owner direction)
- **Light, bright, holiday colors.** This is the default and only theme in M1, and it replaces the suite's usual dark look for this app (recorded in `Recipes/AGENTS.md`).
  - White cards on a warm snow background, dark evergreen-black text.
  - Cranberry red for main buttons and the header accent, evergreen for tags and selected states, gold for ratings and small highlights only (never for text, since it is too pale to read on white).
  - Festive through color and small touches, such as a thin red and green header line. No snow animation or busy backgrounds behind recipes.
  - All colors are CSS tokens in `style.css`, including the `--hdr-*` header tokens and the dialog tokens, so another theme can be added later without changing rules. Text contrast at least 4.5:1.
- **Standard suite layout.** Shared `suite-header`: "Back to Apps" link on the left, "Recipes" title in the center, settings gear on the right. Shared `suite-footer`: version number at the bottom of every page.
  - The gear opens Settings: account and sync, tag groups, default units, backup and restore, recently deleted. Items appear as their milestone ships.
  - Screens inside the app (recipe, editor, import review) have their own back button to the previous screen; the Back to Apps link stays on the main page, per the suite rules.
- Printed pages use black text on white, without the theme colors.

## Milestones
Each ends with the owner testing it live before the next starts.

| | Delivers |
| :-- | :-- |
| **M1 Core** | Add, edit and view recipes; ingredients, sections, steps; scaling; photos; tags; search, filter, sort; favorites and rating; recently deleted. Stored on the device. Includes a small admin-only host check: can our server read about 10 popular recipe sites, and how much database space is available? |
| **M2 Sync** | Server storage, multi-device sync, photo sync, backup and restore file |
| **M3 Import** | Pasted text, website, photo; all open in one review screen |
| **M4 Cookbooks, print, send** | Personal cookbooks (a recipe can be in several), print one recipe or a cookbook, text/email, read-only links |
| **M5 User sharing** | Send a copy to a user, shared cookbooks |
| **M6 Cooking** | Cook mode (screen stays on, large text, check-off steps, timers), "made it" history, US/metric switch |
| **Later** | Shopping lists, meal planner, AI photo reader, send to Plate |

## Data model
Every record has `id, created_at, updated_at, deleted`, as in Plate.

- **recipe**: `title, description, servings {amount, label}, prep_min, cook_min, total_min, ingredients[], steps[], notes, source {name, url}, tag_ids[], photo_ids[] (first = cover), rating, favorite, nutrition_text`
- **ingredient**: `{ id, type: 'item'|'heading', amount, amount_max, unit, item, note, scalable, original }`
  - `original` keeps the imported text, so nothing is lost if a line is misread.
  - `amount_max` holds ranges ("2-3 cloves"). "To taste" has no amount. "1 (14 oz) can" is amount 1, unit "can", with the size in the note.
- **cookbook**: `name, description, cover_photo_id, recipe_ids[]` (ordered). Membership lives only here.
- **tag**: `group_id, name`. **tag_group**: `name, multiple, sort`. Starter groups: Meal, Course, Type, Cuisine, Diet, Family. All can be renamed or added to; all are multiple-select by default.
- **settings**: default units, sort order (a theme choice only if more themes are added).

## Scaling rules (pure, tested module)
- Servings stepper plus ½×, 1×, 2×, 3× buttons. Factor = chosen servings ÷ recipe servings. The saved recipe never changes.
- Show kitchen fractions (⅛, ¼, ⅓, ½, ⅔, ¾) for US units and decimals for metric.
- Step units up or down within one kind (4 tbsp becomes ¼ cup). Never convert volume to weight, because that needs a density per ingredient.
- Ranges scale at both ends. Lines without an amount, or marked not scalable, stay as written.
- When scaled, show a note that times and pan sizes don't scale, and flag steps that contain an amount.

## Import
All three routes produce the same draft and open the **review screen**: every field editable, uncertain lines highlighted, original text alongside, and a duplicate warning (same source URL or title). Nothing is saved until the user confirms.

- **Paste:** `import-text.js` finds the title, ingredients, steps, servings and times.
- **Website:** `api/recipes-import.php` fetches the page and returns its schema.org Recipe data (JSON-LD, then microdata) or else its readable text; parsing happens in tested JS. If a site blocks us, say so and offer paste.
  - Signed-in users only, with a rate limit.
  - http/https only; reject private and reserved addresses, pin the checked IP, and re-check every redirect; cap size and time. The cover photo uses the same guarded fetch.
- **Photo:** one or more pages, crop and rotate, then OCR, then the text importer. The picture can be kept as a recipe photo.
  - `readers/tesseract-text-reader.js` exposes `load / read(images) / dispose`, returning text. A later AI reader implements the same interface.
- **Android share menu:** a GET `share_target` in the app's own manifest accepts links and text. iPhone users paste.

## Photos
- Shrink on the phone: full copy about 1280 px and at most 300 KB, thumbnail about 320 px and at most 30 KB. Re-encoding also removes location data.
- Keep them in IndexedDB on the device and as database rows on the server, as Bingo's training samples do (the host caps file count).
- Sync separately from recipes: thumbnails first, full size when a recipe is opened. Limits: 6 per recipe plus a per-user total, set after the M1 host check. When full, show a clear message and keep saving recipe text.

## Server
New endpoints in `htdocs/api/`: `recipes.php` (sync, photos, sharing), `recipes-import.php`, `recipes-public.php` (read-only links).

Tables added to `schema.sql`, all named `recipes_*`:
- `sync_state`, `records`: same shape as `plate_sync_state` and `plate_records`
- `photos`: owner, sizes, full and thumbnail blobs
- `links`: random 128-bit token, recipe, created, revoked
- `inbox`: sender, recipient, recipe snapshot, status
- `cookbook_members`: cookbook, member, role (viewer or contributor), status
- `cookbook_items`: recipes that members contribute

Rules:
- Every read of another user's recipe or photo is checked on the server against an accepted membership, an inbox item or a live link.
- Shared cookbooks download into a separate read-only store on the device, never mixed with the user's own records. Leaving or being removed clears it at the next sync.
- Sending needs an exact username (no user directory). The recipient accepts or declines, and accepting copies the recipe and its photos.
- Links are read-only, can be turned off, and show no account details. Pages are marked `noindex`.
- The same recipe edited on two devices: the later save wins, as in Plate.

## Text, email and print
- The phone's share menu (`navigator.share`) sends either the full recipe as text or a private link. Fallbacks: `sms:`, `mailto:` and Copy.
- The host's security check will probably stop preview images from appearing in messages; the link itself opens in a browser.
- Print stylesheet: chosen servings, optional photo, no app controls, no ingredient split across pages.

## Files
**New, `htdocs/Recipes/`**
- `index.html`, `share.html`, `style.css`, `print.css`, `manifest.webmanifest`, `AGENTS.md`
- `js/`: `app.js` (hash router and screens), `store.js`, `sync.js`, `photo-store.js`, `editor.js`, `view.js`, `cookbooks.js`, `import-review.js`, `share.js`
- Pure modules: `js/recipe-core.js`, `units.js`, `ingredient-parser.js`, `scaler.js`, `import-text.js`, `import-schema.js`

**Changed**
- `htdocs/sw.js`: add files to `APP_SHELL`, bump version. Recipes uses the root service worker.
- `htdocs/media/suite-profile.js`: add `/Recipes` to `getApiUrl()`, which otherwise resolves to the wrong folder.
- `htdocs/api/schema.sql`, `htdocs/api/setup.php`: new tables and message.
- `htdocs/index.html`: launcher card. Root `AGENTS.md`: directory row.
- `.gitignore`: add `!tools/recipes-tests/`, because `tools/*` is ignored.

## Reuse
- `Plate/js/store.js`, `Plate/js/sync.js`, `api/plate.php`: pattern for local store, sync, and last-write-wins push/pull, including the prompt when a different profile signs in (`plate_data_owner` in `Plate/js/shell.js`).
- `Plate/js/units.js`: adapt a copy and add ⅛-type fractions, pinch, clove, can and similar. Don't load it from Plate: the root service worker skips `/Plate/`, so it would fail offline.
- `Bingo/scan/engine-loader.js`: load as is; it finds its engine folder from its own URL, so the OCR download is shared with Bingo. `tesseract-reader.js` is digits-only, so a new text reader is needed.
- `media/scan/imaging.js`: `downscaleCanvas`, `adaptiveThreshold`, `warpPerspective` for photo cleanup.
- `api/auth.php` (`authenticateUser`), `api/training.php` (size-limited body and blob handling), and `suite-header`, `suite-footer`, `suite-dialog`, `suite-profile`.

Imported and shared text is inserted with `textContent` only. Source links must be http/https.

## Verification
- **Node tests in `tools/recipes-tests/`:** ingredient parsing (fractions, ranges, packages, "to taste", headings), scaling and unit stepping, text and schema.org import from saved samples, and two simulated devices syncing (as in `tools/plate-tests/sync.test.js`).
- **PHP tests:** record validation; permission checks (a non-member, removed member or revoked link gets nothing); import address checks (private IPs, redirects to private IPs, oversized pages).
- **Browser, local:** check the header, gear, back link and footer version, and the color contrast; then at phone width, add, edit, scale, search, print preview, offline reload, and signed-out use.
- **Live, by the owner at each gate:** run `api/setup.php` after deploying M2, M4 and M5. Check two devices, two accounts, real recipe sites, and printed cookbook photos. Test the live API from a browser, since the host blocks curl.

## First step after approval
Build M1 only, save this plan as `htdocs/Recipes/docs/PLAN.md`, and stop for review. Commit or push only when asked.

## Follow-ups to review with the owner

| Item | Status | What to do |
| :-- | :-- | :-- |
| **Sites that fail web import** | Open (flagged after M3) | The owner wants these improved. Web import worked on some sites and not others; Allrecipes, Food Network and Simply Recipes answered 403 to the server in the host check. Collect the failing links, then sort them into refusals (the site says no; do not disguise the request to get past it) and pages that loaded but parsed badly (fix the parser and add a saved sample). For refusals, look at routes where the owner's own browser supplies the page, such as sharing or pasting it. |
| **Photo import on real pictures** | Not yet confirmed | Only tested on a computer-made image. Confirm with a real printed recipe (card or cookbook page) and check amounts, shadows and two-column layouts. |

## Nutrition (information only, no goals)

Built: USDA generic food search, typed label figures, weights, leaving a line out, and matches remembered by ingredient name. Next if wanted: a built-in list of common pantry items for offline and automatic matching; the same generic search in Plate.
