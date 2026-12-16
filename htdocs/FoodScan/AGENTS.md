# FoodScan - Sub-Application AI Agent Guidelines

This document defines the agent parameters specific to the **FoodScan** proof of concept under `htdocs/FoodScan/`. Follow it together with the root `AGENTS.md`. The full requirements are in `docs/SPEC.md`; if a live API response differs from the spec, trust the response, update the mapper, and note it in `README.md`.

---

## 1. Sub-App Overview

A measuring tool, not a tracker: scan a food UPC, query Open Food Facts (API v3) and USDA FoodData Central in parallel, show both results side by side and log what came back. No stored nutrition data beyond a server file cache and a browser test log.

### Primary Files
- `index.html` / `js/app.js` / `js/api.js`: manual barcode entry and the two-source result view; `js/upc.js` holds the pure validation functions; `js/scanner.js` runs the camera and barcode decoder.
- `api/lookup.php` and `api/lib/` (`gtin`, `nutrients`, `off`, `usda`, `lookup_core`, `cache`, `common`): the lookup endpoint, mappers and file cache.
- `diag.html` / `js/diag.js` / `api/diag.php`: Phase 0 connection checks and the routing decision.
- `app.css`: all styling via CSS custom properties.
- `sw.js` / `manifest.webmanifest` / `js/pwa.js`: FoodScan's own PWA (scope `FoodScan/`). The root `sw.js` ignores `/FoodScan/` paths.
- `api/config.php`: real USDA key, git-ignored, uploaded by hand. `api/config.sample.php` is the committed template.
- `vendor/`: self-hosted `barcode-detector` ponyfill and `zxing_reader.wasm` (version recorded in `README.md`).
- Tests and saved API fixtures live in `tools/foodscan-tests/` (never deployed).

---

## 2. Rules

- Build phases and review stops follow `docs/SPEC.md` section 12. Do not continue past a review point without the owner's results.
- Never put the USDA key in JS, responses, logs or git. Strip it from any error text.
- Never invent nutrition data or fixtures; fixtures are saved real responses.
- Ask before adding a dependency, another data source, or anything the spec marks out of scope.
- InfinityFree puts a JavaScript challenge (`aes.js`) in front of every URL: test the deployed API from a browser, never curl. The service worker must never cache a response containing `aes.js`.
- Insert API-provided text with `textContent`, never `innerHTML`.
- Footer carries the version and the Open Food Facts / USDA attribution line.
