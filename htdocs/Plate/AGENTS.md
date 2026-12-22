# Plate - Sub-Application AI Agent Guidelines

This document defines the agent parameters specific to **Plate**, which lives in `htdocs/Plate/`. The app grew out of the FoodScan proof of concept and the code is still mostly that POC. Follow it together with the root `AGENTS.md`. The governing plan is `docs/PLAN.md` (modules, data model, milestones, working agreement); `docs/SPEC.md` is the record of the completed POC and the reference for data-source details. If a live API response differs from the spec, trust the response, update the mapper, and note it in `README.md`.

---

## 1. Sub-App Overview

A measuring tool, not a tracker: scan a food UPC, query Open Food Facts (API v3) and USDA FoodData Central in parallel, show both results side by side and log what came back. No stored nutrition data beyond a server file cache and a browser test log.

### Primary Files
- `index.html` / `js/shell.js` / `js/lookup.js`: the app shell (hash router, bottom navigation, Settings with Account, Sync and Your data, module registry) and the Lookup module (one search box for barcodes and menu items, camera scan).
- `js/log-core.js` / `js/log.js`: the Log module. `PlateLogCore` is pure and tested (entry building, quick-add validation, day totals, meal grouping, day arithmetic, CSV and JSON); `log.js` is the day pager, meal cards, entry sheets and the `log.add` and `log.quick` services Lookup calls through the shell. Entries are point-in-time records (no source ids, never used as lookup data).
- `js/summary.js`: the Summary module (on by default, between Log and Lookup): today's nutrient totals and this week's daily average from the log; the week starts on the synced `weekStart` setting (Settings > Display, default Sunday); `PlateLogCore.weekStartKey` and `dailyAverage` do the date and averaging work.
- `js/goal-core.js` / `js/goals.js` / `js/sheet.js`: the Goals module (spec: `docs/PLAN.md` section 14). `PlateGoalCore` is pure and tested (`node tools/plate-tests/goal-core.test.js`): effective-dated daily targets, day status, week balance and catch-up, and a food's impact. Day and week totals show the nutrients ticked on the Goals tab (synced `shownNutrients`, default in `PlateNutrients.DEFAULT_SHOWN`) with goals drawn into them; the rest sit under "See all nutrients". `goals.js` is the tab and offers the `goals.prepare` service that Log, Summary and Lookup use; with Goals off they show no goals. A change to a goal applies from today on and never rewrites past days. `sheet.js` is the modal sheet shared by modules.
- `js/recipe-core.js` / `js/recipes.js`: the Recipes module (spec: `docs/PLAN.md` section 15). `PlateRecipeCore` is pure and tested (`node tools/plate-tests/recipe-core.test.js`): saved meals (separate items, saved from a logged meal) and recipes (ingredients with a number of servings, logged as one food through `toFood`). `recipes.js` is the tab and editor and offers `recipes.list`, `recipes.saveMeal`, `recipes.addIngredient` and `recipes.cancelIngredient`; Lookup (My meals, My recipes, Add to recipe) and the Log (Create meal in the meal menu, `log.addMany`) reach them through the shell.
- Log meal cards have a + button and a three-dot menu (Copy to, Create meal, Delete all), a closed Nutrients graph (each meal's share of the day for the nutrients ticked on the Goals tab) and a "which foods" sheet: tapping a nutrient in the day totals or a graph row ranks that day's entries by it (`openFoods` in `log.js`; `onPick` in `nutrient-view.js`).
- `js/store.js` / `js/sync.js` / `../api/plate.php`: the user's own records. `PlateStore` is the IndexedDB store (settings, log_entries, goals and recipes). `PlateSync.create(deps)` copies it to the server for the signed-in suite profile (record-level last-write-wins, per-user `change_seq` cursor, soft deletes; modeled on `cycle/sync.js`, runs in Node for tests). `plate.php` needs any signed-in profile (no group restriction); tables `plate_sync_state` and `plate_records` are in `api/schema.sql` (run `api/setup.php` after deploying).
- `js/units.js` / `js/nutrients.js` / `js/food.js` / `js/nutrient-view.js`: unit parsing and conversion, the canonical nutrient list, the Food shape with the portion converter, and the standard nutrient display. Pure modules are tested in `tools/plate-tests/`.
- `debug.html` / `js/survey.js` / `js/survey-list.js`: hidden developer tools (portion survey); reached by tapping the version line in Settings five times.
- `compare.html` / `js/app.js` / `js/api.js`: the POC two-source side-by-side view and the API client; `js/upc.js` holds the pure validation functions; `js/scanner.js` runs the camera and barcode decoder.
- `api/lookup.php` and `api/lib/` (`gtin`, `nutrients`, `off`, `usda`, `lookup_core`, `cache`, `common`): the lookup endpoint, mappers and file cache.
- `restaurant.html` / `js/restaurant.js` / `api/restaurant.php`: restaurant menu search and full item detail from the fatsecret Platform API (owner-approved third data source). `api/lib/fatsecret.php` is the client (cached OAuth token), `api/lib/restaurant_search.php` the pure fuzzy matching (search variants, scoring).
- `diag.html` / `js/diag.js` / `api/diag.php`: Phase 0 connection checks and the routing decision.
- `app.css`: all styling via CSS custom properties. Themes are `[data-theme]` blocks (Dark blue is the `:root` default, Picnic overrides it); `js/theme.js` loads in `<head>` of every page, applies the device-only choice from localStorage (`plateTheme`) before paint and feeds the picker in Settings > Display. A new colour needs a token, not a hex value in a rule.
- `sw.js` / `manifest.webmanifest` / `js/pwa.js`: Plate's own PWA (scope `Plate/`). The root `sw.js` ignores `/Plate/` paths.
- `api/config.php`: real USDA key and fatsecret client ID/secret, git-ignored, uploaded by hand. `api/config.sample.php` is the committed template.
- `vendor/`: self-hosted `barcode-detector` ponyfill and `zxing_reader.wasm` (version recorded in `README.md`).
- Tests and saved API fixtures live in `tools/plate-tests/` (never deployed).

---

## 2. Rules

- Milestones and review stops follow `docs/PLAN.md` section 6. Do not continue past a review point without the owner's go-ahead.
- Data rules: never mirror or store source data (OFF, USDA, fatsecret) as a food database; every lookup is fresh. A log entry or recipe ingredient is one static point-in-time record: the name, what was eaten and the nutrient numbers already scaled to the portion eaten, plus a short source label for attribution. Never store a source id, per-100 data or fetch time, and never use a stored entry as lookup data (changing or copying an entry means a new lookup). The one exception is the product barcode (`upc`, Open Food Facts and USDA entries only), kept so the same lookup can be repeated by Copy to and Change amount; fatsecret entries keep nothing and are searched again by name. Saved meals and recipes are the owner-approved second exception: they keep their items' numbers so they can be logged with no lookup, and an edit never changes entries already logged. Store only the user's own data.
- Source keys are one shared set in `api/config.php` (see `docs/PLAN.md` section 5.4); there are no per-user keys.
- Synced settings live in the `settings` record of `PlateStore` (`SYNCED_KEYS` in `shell.js`); device-only settings stay in localStorage. Sync starts automatically when a suite profile is signed in unless the device switch (`plate_sync_on`) is off. `plate_data_owner` names the profile whose records are on the device; a different profile signing in is asked first (SuiteDialog) before those records are removed. Nothing is ever pushed under another profile. New record types add their name to `STORES` in `store.js`, `SYNC_STORES` in `sync.js` and `PLATE_STORES` in `plate.php`, plus field checks in `plateValidateRecord`.
- `plate.php` never stores source data and no API key passes through it. Tests: `node tools/plate-tests/log-core.test.js` (entries and exports), `node tools/plate-tests/sync.test.js` (two simulated devices against a fake of the `plate.php` contract; keep the fake in step with the PHP) and `php tools/plate-tests/plate-sync-api-tests.php` (validation helpers).
- Never put the USDA key or the fatsecret client secret/token in JS, responses, logs or git. Strip them from any error text (`fs_secrets()` / `fs_redact()`). fatsecret tokens are issued only to registered IP addresses; do not add a third-party proxy to get around that.
- Do not store fatsecret search or item data on the server; only the access token is cached.
- Never invent nutrition data or fixtures; fixtures are saved real responses.
- Ask before adding a dependency, another data source, or anything the spec marks out of scope.
- InfinityFree puts a JavaScript challenge (`aes.js`) in front of every URL: test the deployed API from a browser, never curl. The service worker must never cache a response containing `aes.js`.
- Insert API-provided text with `textContent`, never `innerHTML`.
- Footer carries the version and the Open Food Facts / USDA attribution line.
