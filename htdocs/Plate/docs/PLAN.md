# Plate: Project Plan and Working Agreement

**Name:** Plate. The folder is `htdocs/Plate/` (renamed from `FoodScan`); the config constants keep their `FOODSCAN_` prefix so existing `api/config.php` files keep working.

**Status:** draft for owner review (2026-12-17)
**Replaces:** the Phase 3 part of `SPEC.md`. `SPEC.md` stays as the record of the proof of concept (POC) and as the reference for data-source details (its sections 6 to 8).

## 1. Context

The POC is complete and running live. It scans a barcode, looks it up in Open Food Facts (OFF) and USDA FoodData Central, searches restaurant menu items through the fatsecret Platform, and has connection diagnostics. It proved the data sources and the hosting. It is a spike, not an app.

The goal now is one app with several independent modules that share one nutrient display:

| Module | What it does |
| :--- | :--- |
| Lookup | Scan a barcode, or type a product or restaurant item, and see its nutrition. |
| Daily log | Record what I eat and keep daily totals of calories and nutrients. |
| Recipes | Save recipes (ingredients with a serving size) and usual meals, and log them in one tap. |
| Goals | Set daily targets and show how each food affects them. |

A Settings screen turns modules on or off and chooses the home screen, so the app can be only a lookup tool, or a full intake tracker.

## 2. Where we are (the POC)

**Works today**
- Camera and manual barcode lookup against OFF and USDA, shown side by side, never merged.
- Restaurant search and full item detail from fatsecret, with fuzzy matching (chain-name typos, plural and joined words, partial matches).
- Connection diagnostics, a server file cache, and rate limiting.
- Own PWA scope, network-first service worker.

**Known limits**
- fatsecret Basic edition: only search v1 is allowed (text line per item, vitamins and minerals as % daily value), US data, 5,000 calls a day, attribution required. Tokens are issued only to registered IP addresses.
- InfinityFree: an `aes.js` challenge in front of every URL (test from a browser, never curl), no `curl_multi`, and FTP deploys that upload only changed files, so a damaged file on the server is never repaired by a redeploy.

**Code that carries forward**
- `api/lib/*` (mappers, GTIN handling, cache, fatsecret client, restaurant search).
- `js/scanner.js`, `js/upc.js`, and `getJson` in `js/api.js`.
- The canonical nutrient list in `api/lib/nutrients.php`.

## 3. Principles

1. **Independent modules.** Each module works on its own. Modules share data only through the common Food shape and the shared store, never by reaching into each other's screens.
2. **Sources stay the source of truth.** Data from OFF, USDA and fatsecret is never mirrored or kept as a food database. Every lookup is a fresh query. Past meals are never searched.
3. **The point-in-time rule.** Logging "Big Mac for lunch" saves one static entry: the name, what was eaten, and the nutrient numbers already scaled to the portion eaten, plus a short source label for attribution. No id from any source is kept. An entry belongs to my record, is not a food database and is never used as a lookup result; changing its food or amount means a new lookup. Recipe ingredients work the same way.
4. **Only my data is stored.** The database holds only what pertains to me: my log, recipes, goals, settings and keys.
5. **Local first.** The app works offline on data already on the phone. Sync is optional, per signed-in profile, and private to that profile.
6. **Suite rules apply.** Plain HTML, CSS and JS with no frameworks; versions bumped by 0.1 per change and shown in the footer; SuiteDialog instead of browser dialogs; 44 px touch targets; API text inserted with `textContent`; comments describe current behavior only.

## 4. Data model

Records are stored on the phone (IndexedDB) and mirrored to the server as JSON rows. Every record has `id`, `updatedAt` and `deleted` (soft delete).

- **Food** (in memory only, never stored): the shape every source maps to. Fields: `source`, `sourceId`, `name`, `brand`, `servings[]` (each with `label`, `grams` or `ml`, and `nutrients{}`), `fetchedAt`, `attribution`. Nutrient keys and units come from `nutrients.php`.
- **LogEntry**: `date`, `meal` (breakfast, lunch, dinner, snack), `name`, `portion` text, `source` label, `estimate` flag and the scaled `nutrients`. No source ids; barcode items also keep the `upc` they were found by (section 13.1).
- **Recipe** (and saved meal): `kind`, `name`, `servings` (recipes only), `items[]` (each a snapshot with its numbers). Logging a recipe stores one entry with the numbers of the servings eaten; logging a meal stores one entry per item. Later edits never change past logs (section 15).
- **Goal**: `nutrient`, `kind` (limit, minimum or range), `min`, `max`, `origin`, `active_from`, `active_to` (section 14.2).
- **Settings**: enabled modules, home module, units, key nutrients, show or hide "not provided" rows.

## 5. Shared foundation

### 5.1 App shell
One app with a bottom navigation bar for the enabled modules and a Settings sheet opened from the gear in the suite header. A small hash router loads each module (`#/lookup`, `#/log`, `#/recipes`, `#/goals`).

### 5.2 Nutrient display (one component, used everywhere)
Used for lookup results, log entries, recipe totals and daily totals.
- **Key facts first:** calories, protein, carbs, fat, plus any nutrient that has an active goal.
- **Macro split** as a bar or ring with fixed macro colors.
- **Collapsible sections:** Macros, Fats, Carbs and sugars, Vitamins, Minerals, Other. Open and closed state is remembered.
- **Missing data is hidden** by default (a Settings toggle shows "not provided" rows).
- **% daily value bars**, using FDA adult labeling values, and goal impact once Goals exists.
- **Source and attribution badges.**
- A JS port of the canonical nutrient list, with groups, order, units and daily values. A mapper turns each source into the Food shape (the OFF and USDA mappers already produce canonical nutrients; fatsecret detail needs one).

### 5.3 Portion converter (part of the nutrient display)
Every module gets it, so any item can be changed to any unit without doing the math.
- **The control:** an amount field plus a row of unit chips. The chips are the source's own servings ("1 can", "1 serving (28 g)", "100 g"), then g, oz, lb, ml, fl oz, tsp, tbsp and cup. Typing 5 and tapping **oz** rescales every number on screen. The last unit used for a food is remembered with it.
- **Examples this must handle:** adding 1 can (the source's serving) of Coke, and adding 5 oz of Doritos when the source gives grams.
- **How it works:** each item is normalized to nutrients per gram (or per ml for drinks). Result = amount × unit factor × nutrients per base unit. A source serving with a weight ("1 can (355 ml)", "1 oz (28 g)") supplies its own factor.
- **Conversion table:** a pure module, `js/units.js`, with tests. It uses exact US customary constants (oz 28.349523125 g, lb 453.59237 g, fl oz 29.5735295625 ml, cup 236.5882365 ml, tbsp 14.78676478125 ml, tsp 4.92892159375 ml). US labels use a rounded 240 ml cup and 15 ml tablespoon, and the display notes it. It parses unit text from sources ("2 tbsp (32 g)", "1 cup", "1 can (12 fl oz)"). Plain "oz" always means weight; fluid ounces show as "fl oz".
- **Weight to volume** (for example cups of something given in grams) needs a density, taken from the best source available, in this order: (1) the item's own servings ("1 cup (240 g)"); (2) USDA food portions for a matching generic food, shown as "from USDA <food>"; (3) a small table of our own for water-like drinks, oils, sugar and flour, labeled "estimate" with its sources listed. If none applies, the chip is disabled with the reason. The app never guesses silently.
- **Transparency:** the display says how a number was reached ("5 oz = 141.7 g, from the label's 28 g serving"). Log entries store both what was entered and the resolved grams or ml.
- **Recipes** use the same control per ingredient. Yield can be servings or total cooked weight, and a serving can be entered in any unit.
- **Timing:** the math and the mass and volume units ship in M1 with the nutrient display. Densities from USDA portions and our table can come in M1 or M4, whichever comes first.

### 5.4 Source keys (one set, on the server)
There is one set of source keys, owned by the app owner and kept in the git-ignored `api/config.php`. Users never enter or see keys, and there is no Setup screen.
- **Why:** the app is used by the owner and one or two family members, so a shared key stays far below the limits (fatsecret Basic 5,000 calls a day per key, USDA 1,000 requests an hour).
- **Calls stay on the server:** the phone calls `lookup.php` and `restaurant.php`, which call OFF, USDA and fatsecret. fatsecret tokens are issued only to the web host's registered IP address, so these calls cannot move to the phone.
- **Signed-out use:** Lookup keeps working without sign-in. Sign-in is needed only to save data (M3 onward).
- **Deferred:** per-user keys, per-user rate limits and the terms-of-use questions for outside users wait until the app is opened to real users. Today's keys and the fs_secrets()/fs_redact() hygiene are unchanged.

## 6. Milestones

Each milestone ends at a review gate: the owner tests it live before the next one starts.

- **M1 Foundation and Lookup.** App shell, Settings and module switching; one search box for barcode, product name or restaurant item plus the camera scan; results shown in the new nutrient display with the portion converter; the current `index.html` and `restaurant.html` flows merge into Lookup. Settings opens from the header gear (with a Close button); the bottom navigation lists modules only and stays hidden while Lookup is the only one. Developer tools (Compare, classic Restaurant search, Connection checks, and the Debug page with the portion survey) are hidden until the version line in Settings is tapped five times.
- **M2 Storage and accounts.** IndexedDB store with change tracking; suite sign-in using the existing `htdocs/api/auth.php` flow; a sync endpoint `htdocs/api/food.php` with tables in `htdocs/api/schema.sql` and `setup.php`; record-level last-write-wins with a per-user change cursor and soft deletes, modeled on `htdocs/cycle/sync.js`; settings sync. Any signed-in profile can use it and its data stays private. Source keys stay in `config.php` (section 5.4).
- **Summary tab (added after M3).** Today's nutrient totals and this week's daily average (over logged days, with the week's calorie total); "Week starts on" in Settings > Display. Weekly and monthly reports and goal charts are still planned for later.
- **M3 Daily log.** Two ways to log (an Add button on each meal of each day that opens the scanner, or Add to log from a lookup result), plus Quick add; a swipeable day view with all four meals and day totals in the nutrient display, a date picker and a Today button; move, change amount (a new lookup) and delete; CSV and JSON export. Spec in section 13.
- **M4 Saved meals and Recipes.** Save a logged meal and add it again with one tap; build a recipe from ingredients added through Lookup, set the number of servings, and log servings of it. Spec in section 15.
- **M5 Goals.** Daily targets per nutrient that add up over the week, progress on the Log and Summary views, a Goals tab, and the effect of a food on the goals before it is added. Spec in section 14.
- **M5b Goal sources (needs its own planning session).** Goals worked out from the body (gender, height, weight, goal weight) or from a diet (vegetarian, carnivore, Mediterranean, 80/20).
- **Later (not scheduled):** favorites and quick-add, copy a day's meals to another day, weekly charts, side-by-side source comparison as an option.

## 7. How modules integrate

- Modules share data through the shared store and a small event bus (`food:logged`, `recipe:saved`, `goals:changed`).
- Lookup accepts an "on pick" handler, so Log and Recipes reuse it as an ingredient or food picker.
- Goals exposes a read-only `impact(nutrients)` function that the display calls when Goals is enabled. With Goals off, the display works unchanged.

## 8. Working agreement

- Each milestone gets a short spec section in this file before coding starts, then build, tests, and a live check by the owner. The next milestone waits for the owner's go-ahead.
- Tests live in `tools/plate-tests/`: pure-function tests for nutrient math, units and mappers; a sync test with a fake server (like `tools/cycle-sync-test.js`); browser runs at phone width. New files there need `git add -f`.
- Commit, push and deploy only when the owner asks.
- After a deploy that touches `api/lib`, run the connection checks, because deploys upload only changed files (a suite-wide integrity check is a planned follow-up).
- New data sources, dependencies and out-of-scope features need the owner's approval first.
- Never invent nutrition data or fixtures. The density table is reference data, labeled as estimates, and the owner approves its entries.

## 9. Open questions and risks

Resolve each before the milestone named.

| Topic | Question | Before |
| :--- | :--- | :--- |
| Portion data | Partly answered, see section 11 (barcode items done; restaurant items and a weightless "piece" serving still to survey). What do OFF (`serving_size`, `serving_quantity`), USDA (`servingSize`, `servingSizeUnit`, `householdServingFullText`) and fatsecret (`metric_serving_amount`, `measurement_description`) actually return, and how often does a "can", "bag" or "piece" serving come without a weight? | M1 |
| Density table | Which entries, and from what sources? | M1 or M4 |
| Outside users | Per-user keys, per-user limits and the fatsecret and USDA terms for other people using the hosted proxy. Not needed for the owner plus one or two family members. | Before opening to real users |
| fatsecret license | Decided by the owner: entries keep only the name and the numbers scaled to the portion eaten, with no fatsecret ids, and are never reused as lookup data. | done |
| OFF license | ODbL: entries keep a source label so attribution can be shown. USDA data is public domain. | M3 |
| Servings | Cooked versus raw weight for recipes. | M4 |
| Daily values | Use FDA adult labeling values. Confirm. | M1 |
| Privacy | Health data is stored per user; users need export and delete-all. | M2 |
| Name | Decided: Plate, folder renamed to match. | done |

## 10. M1 spec: Foundation and Lookup (draft for owner approval)

**Goal:** one Plate app shell with Settings, a single Lookup module, the standard nutrient display and the portion converter. Still no accounts, no storage and no logging (those start in M2 and M3). The POC's owner-level `config.php` keys keep working unchanged.

**Order of work** (each step is tested before the next):
1. **Rename (done).** Display name Plate in `index.html`, `restaurant.html`, `diag.html` titles and headers, `manifest.webmanifest`, and the launcher card in `htdocs/index.html`. Folder, URL and SW scope unchanged. Bump versions.
2. **Portion survey.** Show the portion fields each source returns (section 9, "Portion data") for a handful of real items, including Coke, Doritos and a restaurant item, using live responses. Result is written into this file before the converter is built. No fixtures are invented; any saved response is a real one.
3. **Pure modules with tests** in `tools/plate-tests/`:
   - `js/units.js`: unit table, text parsing, base-unit conversion, density rules (section 5.3).
   - `js/nutrients.js`: canonical nutrient list, groups, order, units, FDA daily values, scaling.
   - `js/food.js`: maps each source response (OFF, USDA, fatsecret v1 and detail) to the Food shape. Unknown or missing nutrients stay missing, never zero.
4. **Nutrient display component** (`js/nutrient-view.js`, styles in `app.css`): key facts, macro bar, collapsible sections, hidden missing rows, % daily value bars, source badge, portion converter control. Text inserted with `textContent`.
5. **App shell and Settings:** hash router, bottom nav (only Lookup is enabled in M1, so the bar shows Lookup and Settings), Settings sheet with the show-missing toggle, units, and a link to Diagnostics. Module registry so M3 to M5 plug in without changing the shell.
6. **Lookup module:** one input that accepts a barcode or text; the camera scan button; barcode goes to `api/lookup.php`, text goes to `api/restaurant.php`; both end in the same nutrient display. The side-by-side OFF versus USDA comparison stays available as a toggle. Merge `index.html` and `restaurant.html` flows into it, keeping the old URLs working as redirects.
7. ~~Diagnostics file-integrity row~~ Dropped from M1: a damaged upload is a whole-suite deploy problem, not a Plate one. It is tracked as a suite-wide follow-up in the root `AGENTS.md`.
8. **Service worker and shell list** updated; README and `AGENTS.md` updated.

**Acceptance (owner checks live on a phone):**
- Scan a Coke can: pick "1 can" and see the label's numbers; type 12 and tap fl oz and see the same thing.
- Look up Doritos: type 5, tap oz, and numbers scale without any manual gram conversion; the screen says how it converted.
- Search "mcdonalds quarter pounder": all fatsecret items open in the same nutrient display (v1 items show vitamins and minerals as % daily value).
- Sections collapse and stay collapsed after reload; rows a source did not provide are hidden, and shown when the Settings toggle is on.
- Chips that cannot be converted are disabled with a reason, never guessed.
- No console errors, no controls under 44 px, no horizontal scroll at 390 px width.

**Out of scope for M1:** sign-in, IndexedDB, sync, log, recipes, goals, density from USDA portions (unless the survey shows it is needed to meet the acceptance checks).

## 11. Portion survey findings (2026-12-17, live items)

Six barcode items were surveyed (an espresso drink, a sports drink, an energy drink, an orange drink, a coffee creamer, a seed bar). Restaurant items, a Coke can, Doritos and a weightless "piece" serving have not been surveyed yet.

**Facts observed**
- Every item came back with a usable weight or volume (`amount` plus `unit` of g or ml). No item lacked one, so the base conversion (amount x factor x nutrients per base unit) works for all six.
- Household text is present but messy: "1 portion (325 g)", "1 bottle (591 g)", "1 can (473ml)" (no space), "8 OZA (240 ml)" ("OZA" is a garbled fluid ounce), "11 fl oz (325 ml)", "1 BAR (45 g)" (upper case), "15 g" (no household unit at all).
- **Drinks are sometimes stored in grams.** The same espresso is "325 g" in Open Food Facts and "11 fl oz (325 ml)" in USDA, and a 20 fl oz sports drink is "591 g". A drink's grams cannot be assumed to be millilitres without saying so.
- **Sources disagree on the numbers**, not only the format: the espresso is 110 kcal (OFF) versus 169 kcal (USDA) for the same 325 g or ml, an orange drink 50 versus 60, a bar 190 versus 180. Per 100 g values therefore differ between sources as well.
- USDA found 4 of 6 items; Open Food Facts found all 6.
- Creamer: 15 g and nothing else, so a tablespoon chip has no density to work from.

**Decisions for the converter (units.js and the Food mappers)**
1. Parse unit words case-insensitively and with or without a space before the unit, with aliases: `oz`, `fl oz`, `floz`, `fl. oz.`, `oza` (read as fl oz only when a ml amount accompanies it, otherwise treated as unknown), `ml`, `g`, `tbsp`, `tsp`, `cup`.
2. A serving's grams or ml come from the parenthesised metric amount first, then the plain amount and unit, never from the household word ("bottle", "can", "bar", "portion").
3. Volume chips (fl oz, cup, tbsp, tsp, ml) for an item whose serving is only in grams are shown only when the item is known to be a beverage (Open Food Facts `categories_tags` contains `en:beverages`, or a USDA beverage category), and are tagged "estimate: assumes 1 g is about 1 ml". For anything else they stay disabled with the reason. This needs the category added to the OFF and USDA mappers. When any source gives a real ml volume for the same barcode, that volume is used and no estimate tag is shown.
4. Lookup shows one source's numbers at a time (the user picks, defaulting to the source that has a per-serving value and a volume or weight), with the other source one tap away, because the two disagree.
5. The portion converter never mixes sources: a snapshot records which source's numbers it used.

**Still to survey:** a Coke can, Doritos, a candy bar or frozen pizza with a "piece" style serving, and restaurant items (fatsecret servings).

## 12. M2 spec: Storage and accounts (approved, built and accepted by the owner live)

**Goal:** Plate keeps the user's own records in an IndexedDB store on the phone and, when the user is signed in with their suite profile, copies them to MySQL so other devices see the same data. M2 stores and syncs only the user's settings, because nothing else exists to save yet. The store, the sync and the server tables are built generically so M3 (log), M4 (recipes) and M5 (goals) only add record types. Source keys do not change (section 5.4).

### 12.1 Decisions
- **Sign-in:** the suite profile that Cycle and the other apps already use (`media/suite-profile.js`, `api/auth.php` session tokens). No new accounts, passwords or screens of our own.
- **Access:** any signed-in profile. There is no `suite_app_access` row for Plate, so no group restriction and no `setup.php` seeding beyond creating the tables.
- **Signed-out use:** Lookup, Settings and the local store all work signed out. Records made signed out stay on the phone and are adopted by the first profile that signs in on that device.
- **Sync is automatic while signed in** (the owner's "phone first, sync when signed in"), with a Settings switch to turn it off per device. Cycle's opt-in dialog is not copied, but the same honesty is kept: the server copy is readable by the site admin, and Settings says so.
- **Sync code is copied from Cycle, not shared.** `js/sync.js` starts from `cycle/sync.js` with its own state key, store list and endpoint; Cycle is not touched. A shared module can replace both copies later.
- **Endpoint name:** `htdocs/api/plate.php` (replaces the earlier `food.php` name, to match `cycle.php`).

### 12.2 Phone store (`js/store.js`, `PlateStore`)
- IndexedDB database `plate`, one object store per record type: `settings` (M2) and the reserved `log_entries`, `recipes`, `goals` (created now, empty until M3 to M5, so no migration is needed later).
- Every record has `id` (UUID, or the fixed id `settings`), `updated_at` (fixed-format ISO UTC, `YYYY-MM-DDTHH:mm:ss.sssZ`) and `deleted` (soft delete). Hard deletes happen only in "Delete all my data".
- API: `open()`, `getAll(name)`, `put`, `putMany(name, recs, { remote })`, `onChange(fn)`, `clearAll()`. Writes flagged `{ remote: true }` do not mark records dirty. When IndexedDB is unavailable, an in-memory fallback keeps the app working and Settings shows a "this device will not keep your data" note.
- **Synced settings record:** the preferences the shell already has (enabled modules, home module, show-missing-nutrients). **Device-only, stay in `localStorage`:** `devTools`, the open or closed nutrient sections (`plateViewSections`), the last unit used (`plateLastUnit`) and the sync state.
- The shell opens the store before its first render and reads settings from it.

### 12.3 Sync (`js/sync.js`, `PlateSync.create(deps)`)
Same design as `CycleSync`, injected parts so it runs in the browser and in Node tests:
- Record-level last-write-wins by `updated_at`; soft deletes travel as records; a per-user server counter (`change_seq`) is the pull cursor, so device clocks never order changes.
- Flow: pull, merge, push the dirty list, adopt the server's newer copy for anything rejected as stale. Runs about 2 s after a change, on page open, on tab focus, when back online, and every 60 s while the page is visible.
- Device-local state in `localStorage` key `plate_sync_state`: enabled, owning username, cursor, dirty list, last synced time.
- **Profile changes on a device:** signing out keeps the local data and pauses sync. A different profile signing in asks first (SuiteDialog): it names how many records the previous profile has on this device and offers "Remove them and continue" or "Cancel". Records the previous profile had not yet synced are listed in that count. Nothing from one profile is ever pushed under another.
- Statuses shown in Settings: off, idle, syncing, error, signed-out, plus last synced time and the number of waiting changes.

### 12.4 Server (`htdocs/api/plate.php`)
- Requires `config.php` and `auth.php` like `cycle.php`; every action needs a valid session (`authenticateUser`) and nothing else.
- Actions: `status`, `enable`, `push`, `pull`, `reset`, `delete_data`, same contracts as `cycle.php` (409 `notEnabled` when sync is off, 401 when the session is missing, validation of the whole batch before any write, a transaction with the counter row locked).
- Allowed stores: `settings`, `log_entries`, `recipes`, `goals`. Limits: 200 records per push, 500 per pull page, 64 KB per record (recipes carry ingredient snapshots), 512 KB per request body. The client batches to stay under them.
- Per-store record checks (id format, timestamp format, deleted flag) in M2; the field-level checks for log entries, recipes and goals are added with their milestones.
- Tables in `api/schema.sql` (section 6): `plate_sync_state(user_id, enabled_at, last_seq)` and `plate_records(user_id, store, record_id, data_json, client_updated_at, deleted, change_seq)`, same keys and indexes as the Cycle tables, with `ON DELETE CASCADE` from `suite_users`. `api/setup.php` creates them; run it once after deploying and add the two table names to its success message.
- Nothing from OFF, USDA or fatsecret is stored here, and no API key is ever sent through this endpoint (section 3 data rules).

### 12.5 Settings screen additions
- **Account:** who is signed in (or "Not signed in"), with the suite's sign-in and sign-out controls. Exactly how to open the suite sign-in from inside Plate is settled at build time by reading `suite-profile.js`; if it has no reusable dialog, Plate links to the launcher's sign-in.
- **Sync:** the switch, the status line, "Sync now", and the plain note that the copy on the server can be read by the site admin.
- **Your data:** "Delete the server copy" (calls `delete_data`, turns sync off) and "Delete all data on this device" (clears the store and sync state). Both use SuiteDialog with named buttons. Export arrives with the log in M3.

### 12.6 Files
- New: `js/store.js`, `js/sync.js`, `htdocs/api/plate.php`.
- Changed: `js/shell.js` (open store, read and write settings, Account, Sync and Your data sections), `index.html` (suite-profile CSS and JS, new scripts, version), `sw.js` (add the new files to the shell list; never cache `api/plate.php`), `app.css`, `htdocs/api/schema.sql`, `htdocs/api/setup.php`, `Plate/AGENTS.md`, `Plate/README.md`, this plan.
- Versions bump by 0.1 for every file touched, and the footer shows them.

### 12.7 Tests
- `tools/plate-tests/sync.test.js`: `PlateSync` with two simulated devices against an in-memory fake of `plate.php` (modeled on `tools/cycle-sync-test.js`): first sync merges, offline edits wait in the dirty list, newer-wins in both directions, soft deletes reach the other device, a rejected stale record is replaced, a different profile resets sync, a wrong or expired session pauses it.
- `tools/plate-tests/php-tests.php` additions for `plate.php` validation and the push, pull and reset transaction logic, run against a local MySQL if available, otherwise against the validation functions only (stated in the report).
- Browser run at 390 px against a stand-in server: Settings shows the new sections, signed-out Lookup still works, sign-in turns sync on, a settings change on one simulated device appears on the other, no console errors, controls at least 44 px.

### 12.8 Acceptance (owner, live)
1. Signed out, Plate works as in M1 and Settings says "Not signed in".
2. Sign in with your profile, then change a setting (for example the enabled modules). Open Plate on a second device signed in as the same profile: the setting appears within a minute.
3. Turn off the phone's connection, change a setting, reconnect: it reaches the other device.
4. "Delete the server copy" empties the server side and turns sync off; the phone keeps its data. "Delete all data on this device" resets the phone.
5. Signing in as a second profile (your wife's) on the same phone asks before removing the first profile's records, and neither profile ever sees the other's settings.
6. Lookup is unaffected: scans and searches still work signed in and signed out.

### 12.9 Out of scope for M2
Log, recipe and goal screens and their field checks (M3 to M5), data export (M3), per-user source keys and limits (deferred, section 5.4), a shared sync module with Cycle, partner sharing.

### 12.10 Owner decisions (all approved)
- Sync on automatically after sign-in (12.1) rather than an opt-in dialog.
- Copying Cycle's sync code rather than sharing it (12.1).
- On a profile switch, the confirm-then-remove behavior (12.3) rather than keeping each profile's records on the device side by side.

## 13. M3 spec: Daily log (approved; built, awaiting the owner's live check)

**Goal:** a second module, Log, where the user records what they ate each day, in four fixed meals, with daily totals in the standard nutrient display. It is switched on or off in Settings (on by default). Recipes (M4) and Goals (M5) are not part of M3.

### 13.1 Entry rule (point in time)
A log entry is one static record. It holds the name, what was eaten, and the nutrient numbers already scaled to the portion eaten. Example: look up "Subway Italian sub", enter 0.5 of the serving, and only "Subway Italian sub" and the halved numbers are saved.
- **No ids from any source** (Open Food Facts, USDA, fatsecret) are kept, except that an Open Food Facts or USDA entry keeps the product barcode (`upc`, owner decision) so the same lookup can be repeated as a fresh lookup. No per-100 data, servings, fetch time or separate brand field. A short source label (`off`, `usda`, `fatsecret`, `manual`) is kept only so the entry can show attribution.
- An entry is **never used as lookup data**. Changing an entry's food or amount means a new lookup that replaces the entry; repeating a food means searching again. There is no "log again from history".
- Moving an entry to another meal or day and deleting it need no lookup.

Record in the `log_entries` store: `{ id (UUID), created_at (keeps entries in the order they were added), updated_at, deleted, date 'YYYY-MM-DD', meal 'breakfast|lunch|dinner|snack', name, portion (text such as "0.5 x 1 sandwich (6 in)"), source, estimate (true when a weight or volume conversion used a density estimate), nutrients { canonicalKey: number|null } }`. The store, sync list and server list already include `log_entries`.

### 13.2 Two ways to log
1. **From a day:** every meal of every day has a small **Add** button that opens Lookup with the camera scanner started, aimed at that day and meal.
2. **From Lookup:** the same screen either way. The top row holds the target day (date picker) and a meal drop-down, then the search box, then the results. Opened from a meal they are preset to that day and meal; opened directly they default to today and the meal for the time of day. The **Add** button sits beside the amount box and saves straight to the log with no dialog (the name is the brand plus the item name). When changing an entry it reads **Save change**.
- **Quick add** (name, calories, protein, carbs, fat, saturated fat, sugar, fiber, sodium; at least one number) is reachable from the button under the search box, with its sheet starting on the target row's day and meal. It saves one static entry with source `manual`.
- The amount comes from what the user chose in the portion converter; **Add** is disabled with the reason shown when no amount can be resolved.
- After adding, Plate returns to the Log on that day.

### 13.3 The Log screen
- A **day pager**: swipe left or right from day to day (a horizontal scroll-snap strip with three day panels that re-centers after each swipe, so it is endless and light). Prev and next buttons and the arrow keys do the same.
- A toolbar with the date, a **date picker** to jump to any day, and a **Today** button shown whenever another day is on screen. The selected day is kept in the address (`#/log/2026-12-17`).
- Each day shows a **summary area** at the top (the day's totals in the standard nutrient display now; room is kept for goal-progress charts and for week and month reports later), then all four meals, each with its entries (name, portion, kcal) and its Add button.
- The day's totals show the key facts (calories, macro split, protein, carbs, fat, sodium, sugars, fiber) with the rest folded into a closed "All nutrients" block, so the meals stay near the top.
- Tapping an entry opens its detail: the static nutrient display, the source label, an "estimate" note when flagged, and **Move**, **Change amount**, **Copy to…** and **Delete** (confirmation names the action). A Quick-add entry edits its numbers directly instead of Change amount and has no Copy to.
- **Copy to…** and **Change amount** repeat the original lookup: a barcode item (Open Food Facts, USDA) looks up its saved barcode again (no camera); a menu item (fatsecret) is searched again by its name; an older barcode entry saved without a barcode falls back to scanning. Copy to opens the normal Lookup screen with the day and meal defaulting to now, and saves a new entry from the fresh result; no numbers are copied.

### 13.4 Modules and Settings
- Settings gets a **Modules** card: Log on or off (Lookup is always on) and "Open Plate on" when more than one module is on. Both are synced settings (`enabledModules`, `homeModule`). The bottom navigation shows the enabled modules and appears once there are two.
- Modules stay independent: Log registers a service (`log.add`) with the shell, and Lookup shows Add to log and Quick add only when that service exists. The shell passes one-shot context (target day and meal, entry being replaced) between modules.
- Your data gets **Export log (CSV)** and **Export log (JSON)** (non-deleted entries; CSV has one column per canonical nutrient with its unit in the header).

### 13.5 Files
- New: `js/log-core.js` (pure, tested: entry building, quick-add validation, day totals, meal grouping, default meal by hour, day arithmetic, CSV and JSON), `js/log.js` (the module and its sheets), `tools/plate-tests/log-core.test.js`.
- Changed: `js/nutrient-view.js` (a static mode for fixed numbers, and a way to read the current food, amount and unit), `js/shell.js` (modules, services, context, exports), `js/lookup.js` (Add to log, Quick add, banner), `index.html`, `sw.js`, `app.css`, `htdocs/api/plate.php` (field checks for `log_entries`: date format, meal and source sets, name and portion length caps, `nutrients` as an object of at most 80 keys named like `[a-z0-9_]{1,40}` with number-or-null values, `estimate` boolean), the READMEs and `AGENTS.md`.

### 13.6 Tests
- `log-core.test.js`: entries keep only the rule's fields and no ids; the 0.5-serving example; quick-add validation; totals with missing values; meal order and default meal by hour; day arithmetic across month and year ends; CSV quoting and headers; JSON export.
- `plate-sync-api-tests.php` extended with `log_entries` cases; all earlier tests still pass.
- Browser run at 390 px on the stand-in server: swipe, prev and next, date picker, Today, per-meal Add (camera starts, day and meal pre-set), Add to log, Quick add, Move, Change amount (replaces in place), Delete, a second device receiving entries, exports, signed-out use, 44 px targets, no console errors, and a check that stored entries contain no source ids.

### 13.7 Acceptance (owner, live)
1. After the update the bottom navigation shows Log first, then Lookup, and Plate opens on Log; Log can be switched off in Settings and the navigation follows.
2. From a meal's Add button, scan an item, enter half a serving, add it: it appears under that meal and day with halved numbers, and the day totals match.
3. Look up a restaurant item and use Add to log; the JSON export shows only the name, portion, source label and numbers.
4. Quick add an item.
5. Change an entry's amount (it is replaced in place), move another to a different meal and day, delete one.
6. Swipe between days, jump with the date picker, return with Today.
7. The entries appear on a second device within a minute.
8. The CSV and JSON exports open.
9. All of it works signed out, on the phone only.

### 13.8 Out of scope for M3
Recipes, goals and goal impact, week and month reports and goal charts (planned), copying a day, favorites, hand-editing the numbers of a looked-up entry, and any stored lookup data.

## 14. M5 spec: Goals

**Status:** approved by the owner, built, awaiting the owner's live check.

**Goal:** the user sets daily nutrient targets, sees progress per day and across the week, and sees what a food would do before adding it. Goals is a module (on by default) that can be switched off; the other screens then look as before.

### 14.1 Decisions
- Any nutrient can have a goal of any type: **limit** (stay under), **minimum** (reach) or **range**. Plate suggests a type: limit for sodium, saturated fat, trans fat, added and total sugars and cholesterol; range for calories, carbohydrate and fat; minimum for the rest.
- **Daily targets add up over the week.** Each day is judged against its target. The week balance covers the **past days that have entries** (unlogged days are skipped, today is still in progress). When the balance is on the wrong side, a catch-up figure spreads it over the days left, today included. The week starts on the "Week starts on" setting.
- A limit's balance is the total minus the added-up limits (negative means room in hand); a minimum's is the total minus the added-up minimums; a range only counts what falls outside the added-up band.
- **A change applies from today on.** Past days keep the target they had; days before a goal existed are not judged.
- When entries do not report a goal nutrient, its total reads **"at least X"** with how many entries are missing it.
- Progress is drawn into the totals at the top of the Log day and on Summary (today and the week's daily average): the calories figure and the macro tiles carry their own goal bar, so a goal is never listed twice. The week's catch-up line appears only when the daily aim has moved.
- **What shows:** the Goals tab lists every nutrient with a tick (synced `shownNutrients`, default calories, protein, carbohydrate and fat). Ticked nutrients are on the totals card; everything else is under "See all nutrients", closed by default, whose title counts hidden goals that are over. The calories and macro figures themselves always show.
- On Lookup, "Effect on your goals" lists every goal the amount adds to and updates as the amount changes. It highlights a food that takes the day or week past a high end, or uses 25% or more of a daily target. When an entry is being changed, the old entry is left out.
- Goal sources in M5: the user's own numbers and the FDA Daily Values. Others are M5b.

### 14.2 Data
Store `goals`: `{ id, updated_at, deleted, nutrient, kind 'max'|'min'|'range', min, max, origin 'manual'|'fda', active_from, active_to }`. A change closes the old record yesterday and starts a new one today; a record that started today is edited in place. Removing closes it the same way (only a same-day goal is soft-deleted). Progress comes from pure functions that produce per-day records `{ date, nutrient, total, missing, min, max, status }`, so a later sharing feature can sync summaries without food detail.

### 14.3 Files
`js/goal-core.js` (pure, tested), `js/goals.js` (the tab and the `goals.prepare` service), `js/sheet.js` (shared modal sheet), `js/nutrient-view.js` (goal rows, effect card), `js/log.js`, `js/summary.js`, `js/lookup.js`, `api/plate.php` (goal field checks). The JSON export is `{ log, goals }`; the CSV holds the log only.

### 14.4 Acceptance (owner, live)
1. Goals appears as a tab; set a limit, a minimum and a range.
2. Log food and see progress on the Log day and Summary.
3. Go over on one day; on the next day the week line shows the balance and a catch-up figure.
4. Look up a food: the effect card lists the goals and follows the amount.
5. Change a goal; yesterday is judged by the old number.
6. Goals appear on a second device. Deploying `plate.php` is required first.

### 14.5 Out of scope
Body- and diet-based goals (M5b), sharing or roll-up between profiles, different targets per weekday, month reports, recipes.

## 15. M4 spec: Saved meals and Recipes

**Goal:** the owner eats the same things often. A **saved meal** is a group of separate items (the usual three-item lunch) added to the log with one tap. A **recipe** is a set of ingredients with amounts saved as one food with a number of servings, so "Chili, makes 10" is logged as one serving and "Breakfast Burrito, makes 1" as one line. Both are the user's own records.

### 15.1 Decisions (owner)
- **Saved numbers are reused.** A saved meal or recipe keeps each item's name, portion, source label, estimate flag, nutrients (already scaled) and barcode, and picking it logs at once with no lookups. This is an owner-approved exception to "a stored entry is never lookup data", for the user's own saved meals and recipes only; sources are still never mirrored. Editing a recipe or meal never changes a day already logged, because every log entry is its own snapshot.
- **A saved meal logs as separate entries**, one per item, under the chosen day and meal. Each keeps its source and barcode, so Change amount and Copy to work on it as before.
- **A recipe logs as one entry:** the recipe's name, the portion "N x serving", and the per-serving numbers times N. Its source label is `Recipe`. The entry keeps no recipe id; Change amount and Copy to find the recipe by name and say so when it no longer exists.
- **A meal is built from a logged meal** (Log > a meal card's three-dot menu > Create meal, shown when the card has entries; the name defaults to "Lunch, Dec 17"). **A recipe is built on the Recipes screen:** name, ingredients and "Makes N servings".
- **Serving size is a number of servings** (decimals allowed, more than 0 and at most 1000). There is no cooked-weight yield.

### 15.2 Screens
- **Recipes tab** (module `recipes`, on by default, before Lookup): My recipes (name, kcal per serving, servings; New recipe), and Saved meals (name, items, kcal; tapping opens a sheet with the items, Rename and Delete with a confirm).
- **Recipe editor:** name, Makes (servings), the ingredient list (each with a remove button), **Add ingredient** (opens Lookup with the camera started; the Add button reads **Add to recipe**, the day and meal row and the goals card are hidden, and a banner with Cancel says which recipe) and **Quick add ingredient** (typed numbers). It shows one serving in the standard nutrient display, with the whole recipe in a note. Save, Cancel (a confirm when there are unsaved changes) and Delete (a confirm). The unsaved recipe is a draft in localStorage (`plateRecipeDraft`), so it survives the trips to Lookup and leaving the tab; opening Recipes returns to the draft.
- **Lookup:** under Quick add, **My meals** and **My recipes** show only while the Recipes and Log modules are on and the list is not empty. My meals lists the saved meals; a chosen meal lists its items, all ticked (untick one to skip it this time), and **Add N items** adds them to the target day and meal. My recipes lists the recipes; a chosen one opens as a one-serving food in the normal display (amount in servings, weight and volume greyed out), with the Add button and the effect on goals.
- With Recipes off, Lookup and the Log show none of this.

### 15.3 Data
Store `recipes` (already in the store, sync and server lists): `{ id, created_at, updated_at, deleted, kind 'meal'|'recipe', name, servings (recipes only, else null), items[] }`, 1 to 50 items, each `{ name, portion, source, estimate, nutrients, upc? }` (a log entry without id, day and meal). A recipe's per-serving numbers are the items' totals divided by `servings`; a nutrient no ingredient reports stays missing. The JSON export is `{ log, goals, recipes }`; the CSV is unchanged.

### 15.4 Files
`js/recipe-core.js` (pure, tested: validation, per-serving numbers, a recipe as a Food, meal entries), `js/recipes.js` (the tab, editor and services `recipes.list`, `recipes.saveMeal`, `recipes.addIngredient`, `recipes.cancelIngredient`), `js/lookup.js` (recipe context, My meals, My recipes), `js/log.js` (meal menu, service `log.addMany`), `js/log-core.js` (source `recipe`, `QUICK_LABELS`, export), `js/food.js` (a serving's estimate flag), `api/plate.php` v1.4 (`recipe` source and the `recipes` field checks).

### 15.5 Acceptance (owner, live)
1. Log three lunch items, use Create meal in the meal's three-dot menu, then add the meal to another day from Lookup > My meals (unticking one item).
2. Build "Breakfast Burrito" (scan or search each ingredient, set the amounts, makes 1) and log it from My recipes.
3. Build a 10-serving recipe and log 1 serving: the numbers are a tenth of the whole.
4. Edit a recipe: earlier log entries do not change. Change amount on a logged recipe entry works.
5. Recipes and meals appear on a second device. Deploying `plate.php` is required first.

### 15.6 Out of scope
Cooked-weight yields and logging recipes in grams, a recipe inside another recipe, editing a saved meal's items (log it and save again), sharing recipes between profiles, importing recipes from the web, favorites.
