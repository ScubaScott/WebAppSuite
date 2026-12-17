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
| Recipes | Combine ingredients and work out what one serving is. |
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
3. **The snapshot rule.** Logging "Big Mac for lunch" saves a log entry that holds a snapshot: name, chosen serving and amount, every nutrient, the source, the source item id and the fetch time. A snapshot belongs to my record. It is not a food database and is never used as a lookup result. Recipe ingredients work the same way.
4. **Only my data is stored.** The database holds only what pertains to me: my log, recipes, goals, settings and keys.
5. **Local first.** The app works offline on data already on the phone. Sync is optional, per signed-in profile, and private to that profile.
6. **Suite rules apply.** Plain HTML, CSS and JS with no frameworks; versions bumped by 0.1 per change and shown in the footer; SuiteDialog instead of browser dialogs; 44 px touch targets; API text inserted with `textContent`; comments describe current behavior only.

## 4. Data model

Records are stored on the phone (IndexedDB) and mirrored to the server as JSON rows. Every record has `id`, `updatedAt` and `deleted` (soft delete).

- **Food** (in memory only, never stored): the shape every source maps to. Fields: `source`, `sourceId`, `name`, `brand`, `servings[]` (each with `label`, `grams` or `ml`, and `nutrients{}`), `fetchedAt`, `attribution`. Nutrient keys and units come from `nutrients.php`.
- **LogEntry**: `date`, `meal` (breakfast, lunch, dinner, snack), `snapshot`, `notes`. The snapshot holds the Food fields plus the entered amount and unit and the grams or ml it resolved to.
- **Recipe**: `name`, `ingredients[]` (each a snapshot with an amount), `yield` (number of servings or total cooked weight), computed per-serving nutrients. Logging a recipe stores a snapshot of one serving, so later recipe edits never change past logs.
- **Goal**: `nutrient`, `target` (minimum, maximum or range), `period` (day), `activeFrom`, `activeTo`.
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

### 5.4 Per-user API keys (Setup screen)
Each user brings their own keys, entered and updated in Settings > Setup.
- **Keys:** USDA FoodData Central key, fatsecret client ID and secret. OFF needs no key, so barcode lookup works for everyone, signed in or not.
- **Each source row shows:** status (not set, saved, last test result), where to get the key, a link to the source's terms, and Test, Save and Remove buttons.
- **Storage:** a server table (for example `food_user_keys`: `user_id`, `provider`, `ciphertext`, `iv`, `last4`, `updated_at`, `last_ok_at`). Keys are encrypted with libsodium or OpenSSL AES-256-GCM using a master secret kept only in git-ignored server config. They are never stored in the browser, so cache clears, PWA timeouts and device changes cannot lose them, and any device signed in to the profile can use them.
- **Write-only:** after saving, the screen shows "Saved" and the last 4 characters. Updating means entering a new value. A key is never returned in a response, logged, cached, or sent through sync.
- **Sign-in is required** to save keys and to use sources that need one. Signed-out use is limited to OFF barcode lookup.
- **Proxies use the caller's keys:** `lookup.php` and `restaurant.php` read the signed-in user's keys instead of `config.php`. Rate limits are keyed on user id, and USDA's hourly limit applies to each user's own key.
- **fatsecret:** tokens are issued only to registered IP addresses, and the token request comes from the web host's outbound IP, not the phone. The Setup screen shows that IP and how to register it. The OAuth token and the working search version are cached per user, since Basic and Premier keys differ.
- **Test button:** one call with the entered or saved key and a readable result. The owner-level connection checks stay on the diagnostics page.
- **Hygiene:** `fs_secrets()` and `fs_redact()` register each user's keys for the request. Remove and delete-account wipe the key rows. A lost master secret means users re-enter keys.
- **Migration:** until M2 the POC keeps using the owner's `config.php` keys. In M2 the owner enters their keys on the Setup screen, then the `config.php` key lookups are removed and there is no fallback.

## 6. Milestones

Each milestone ends at a review gate: the owner tests it live before the next one starts.

- **M1 Foundation and Lookup.** App shell, Settings and module switching; one search box for barcode, product name or restaurant item plus the camera scan; results shown in the new nutrient display with the portion converter; the current `index.html` and `restaurant.html` flows merge into Lookup. Settings opens from the header gear (with a Close button); the bottom navigation lists modules only and stays hidden while Lookup is the only one. Developer tools (Compare, classic Restaurant search, Connection checks, and the Debug page with the portion survey) are hidden until the version line in Settings is tapped five times.
- **M2 Storage, accounts and API keys.** IndexedDB store with change tracking; suite sign-in using the existing `htdocs/api/auth.php` flow; a sync endpoint `htdocs/api/food.php` with tables in `htdocs/api/schema.sql` and `setup.php`; record-level last-write-wins with a per-user change cursor and soft deletes, modeled on `htdocs/cycle/sync.js`; settings sync; the per-user key Setup screen (section 5.4). Any signed-in profile can use it and its data stays private.
- **M3 Daily log.** "Add to log" from a lookup result (meal, serving or unit, amount); day view with meals and daily totals in the nutrient display; date navigation, edit and delete; "log again" from history copies the snapshot without a lookup; CSV and JSON export.
- **M4 Recipes.** Add ingredients through Lookup, set amounts in any unit, set the yield, show per-serving and whole-recipe nutrients, log one serving.
- **M5 Goals.** Daily targets per nutrient, progress on the day view, and the impact of any food on active goals ("+28% of your sodium limit").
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
| Cipher | Does the host have libsodium or OpenSSL for key encryption? | M2 |
| Key storage | Keys sit encrypted in the shared database with the master secret on the same host, so a full server compromise exposes them. Acceptable for free-tier keys; the Setup screen should say so. | M2 |
| Terms of use | May other people use the owner's hosted proxy with their own fatsecret and USDA keys? | M2 |
| fatsecret license | Does Basic allow keeping nutrient values in a user's personal log? If not, log entries for fatsecret items keep the name, id and serving and re-fetch the numbers. | M3 |
| OFF license | ODbL: snapshots must keep attribution. USDA data is public domain. | M3 |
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

**Out of scope for M1:** sign-in, per-user keys, IndexedDB, sync, log, recipes, goals, density from USDA portions (unless the survey shows it is needed to meet the acceptance checks).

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
