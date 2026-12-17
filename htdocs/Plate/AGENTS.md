# Plate - Sub-Application AI Agent Guidelines

This document defines the agent parameters specific to **Plate**, which lives in `htdocs/Plate/`. The app grew out of the FoodScan proof of concept and the code is still mostly that POC. Follow it together with the root `AGENTS.md`. The governing plan is `docs/PLAN.md` (modules, data model, milestones, working agreement); `docs/SPEC.md` is the record of the completed POC and the reference for data-source details. If a live API response differs from the spec, trust the response, update the mapper, and note it in `README.md`.

---

## 1. Sub-App Overview

A measuring tool, not a tracker: scan a food UPC, query Open Food Facts (API v3) and USDA FoodData Central in parallel, show both results side by side and log what came back. No stored nutrition data beyond a server file cache and a browser test log.

### Primary Files
- `index.html` / `js/shell.js` / `js/lookup.js`: the app shell (hash router, bottom navigation, Settings, module registry) and the Lookup module (one search box for barcodes and menu items, camera scan).
- `js/units.js` / `js/nutrients.js` / `js/food.js` / `js/nutrient-view.js`: unit parsing and conversion, the canonical nutrient list, the Food shape with the portion converter, and the standard nutrient display. Pure modules are tested in `tools/plate-tests/`.
- `debug.html` / `js/survey.js` / `js/survey-list.js`: hidden developer tools (portion survey); reached by tapping the version line in Settings five times.
- `compare.html` / `js/app.js` / `js/api.js`: the POC two-source side-by-side view and the API client; `js/upc.js` holds the pure validation functions; `js/scanner.js` runs the camera and barcode decoder.
- `api/lookup.php` and `api/lib/` (`gtin`, `nutrients`, `off`, `usda`, `lookup_core`, `cache`, `common`): the lookup endpoint, mappers and file cache.
- `restaurant.html` / `js/restaurant.js` / `api/restaurant.php`: restaurant menu search and full item detail from the fatsecret Platform API (owner-approved third data source). `api/lib/fatsecret.php` is the client (cached OAuth token), `api/lib/restaurant_search.php` the pure fuzzy matching (search variants, scoring).
- `diag.html` / `js/diag.js` / `api/diag.php`: Phase 0 connection checks and the routing decision.
- `app.css`: all styling via CSS custom properties.
- `sw.js` / `manifest.webmanifest` / `js/pwa.js`: Plate's own PWA (scope `Plate/`). The root `sw.js` ignores `/Plate/` paths.
- `api/config.php`: real USDA key and fatsecret client ID/secret, git-ignored, uploaded by hand. `api/config.sample.php` is the committed template.
- `vendor/`: self-hosted `barcode-detector` ponyfill and `zxing_reader.wasm` (version recorded in `README.md`).
- Tests and saved API fixtures live in `tools/plate-tests/` (never deployed).

---

## 2. Rules

- Milestones and review stops follow `docs/PLAN.md` section 6. Do not continue past a review point without the owner's go-ahead.
- Data rules: never mirror or store source data (OFF, USDA, fatsecret) as a food database; every lookup is fresh. A log entry or recipe ingredient stores a snapshot of what the user chose (name, amount, all nutrients, source, source id, fetch time), and snapshots are never used as lookup results. Store only the user's own data.
- Per-user API keys (from M2) live encrypted on the server, are write-only in the browser, and are never kept in browser storage.
- Never put the USDA key or the fatsecret client secret/token in JS, responses, logs or git. Strip them from any error text (`fs_secrets()` / `fs_redact()`). fatsecret tokens are issued only to registered IP addresses; do not add a third-party proxy to get around that.
- Do not store fatsecret search or item data on the server; only the access token is cached.
- Never invent nutrition data or fixtures; fixtures are saved real responses.
- Ask before adding a dependency, another data source, or anything the spec marks out of scope.
- InfinityFree puts a JavaScript challenge (`aes.js`) in front of every URL: test the deployed API from a browser, never curl. The service worker must never cache a response containing `aes.js`.
- Insert API-provided text with `textContent`, never `innerHTML`.
- Footer carries the version and the Open Food Facts / USDA attribution line.
