# FoodScan POC: Technical Spec

> **POC complete** (Phases 0 to 2 plus restaurant search). Phase 3 is superseded by [PLAN.md](PLAN.md), which governs future work. This file remains the reference for data-source details (sections 6 to 8). The app was called FoodScan and lived in `htdocs/FoodScan/` when this spec was written; it is now Plate in `htdocs/Plate/`, and paths below use the old names.

**Version:** 0.1 (2026-12-16)
**Audience:** AI coding agent (Antigravity), reviewed by the project owner
**Deploys to:** `htdocs/FoodScan/` on InfinityFree free hosting

## 1. Goal

Build a small PWA that scans a food UPC, looks it up in two free databases, and shows everything that comes back. It must answer two questions:

1. **Reliability:** what share of our real groceries return usable nutrition data?
2. **Coverage:** which fields are actually available (calories, macros, vitamins, minerals), and from which source?

This is a measuring tool, not a food tracker. Success is a clear go/no-go result (section 10).

### Out of scope

Do not build: daily intake logging, meal plans, user accounts, food search by name, photo or label OCR, a MySQL database, offline lookups, push notifications, or writing data back to Open Food Facts.

## 2. Hard constraints

| Constraint | Consequence |
|---|---|
| InfinityFree free hosting: PHP and static files only | No Node server, SSH, Composer step or background jobs. The deployed folder must run as uploaded. |
| Owner deploys by file manager upload | Vanilla HTML, CSS, JS and PHP. No framework, bundler or build step. Keep the file count low. |
| InfinityFree puts a JavaScript cookie challenge (`aes.js`) in front of every URL | curl, Postman and other non-browser clients cannot test the deployed API. Test it from a browser. See section 8. |
| Outbound calls from PHP to external APIs are allowed | The PHP proxy design works in principle. Phase 0 confirms it. |
| Camera access needs HTTPS | SSL must be active before testing on a phone. `localhost` also works for development. |
| iPhone Safari has no dependable native `BarcodeDetector` | Use the ponyfill in section 5 on all devices, so behavior is consistent. |

Target current iPhone Safari and Android Chrome, both as a browser tab and installed to the Home Screen. A desktop browser must work with manual UPC entry.

## 3. Architecture

```
Phone browser (PWA)
  camera -> barcode decoder -> validate + normalize UPC
      |
      |  GET api/lookup.php?code=...
      v
PHP on InfinityFree -> cache hit? return it
      |-- Open Food Facts API v3   (no key)
      |-- USDA FoodData Central    (key stays in config.php)
      v
  raw responses + normalized result -> browser -> display + local test log
```

**Always query both sources in the POC**, in parallel with `curl_multi`, even when the first one succeeds. Comparing them is the point. One source failing must never hide the other's result.

### Files

```
FoodScan/
  index.html             scan and result screen
  log.html               test log, coverage report, CSV export
  diag.html              Phase 0 checks
  app.css
  js/scanner.js          camera and decoding
  js/upc.js              validation and normalization (pure functions)
  js/app.js
  js/log.js
  vendor/                self-hosted barcode library and .wasm file
  api/lookup.php
  api/diag.php
  api/lib/off.php        Open Food Facts client and mapper
  api/lib/usda.php       USDA client and mapper
  api/lib/nutrients.php  canonical nutrient list and unit conversion
  api/config.sample.php  committed
  api/config.php         real key, git-ignored
  cache/.htaccess        denies all web access
  .htaccess              adds the MIME type: AddType application/wasm .wasm
  manifest.webmanifest
  sw.js
  icons/
  tests/                 unit tests and saved API fixtures (not deployed)
  README.md              setup and upload steps
```

## 4. Phase 0: prove the connections first

**Build and deploy this before anything else. Stop and report the results to the owner.** Nobody has yet tested these calls from InfinityFree.

`diag.html` runs each check and shows pass/fail, HTTP status, time taken and the first 500 characters of the response:

1. PHP version, cURL extension present, `cache/` writable
2. PHP to Open Food Facts, code `3017620422003`
3. PHP to USDA, search for `019022128593`
4. **Browser directly** to Open Food Facts, same code (tests CORS)
5. Page is a secure context and `getUserMedia` exists
6. `.wasm` file loads with the correct MIME type

Check 4 matters because Open Food Facts limits product reads to 15 per minute **per IP**, and InfinityFree sites share outbound IPs. Other people's sites could use up that limit.

| Result | Action |
|---|---|
| 2 passes | Use the PHP proxy for Open Food Facts |
| 2 fails or returns 429/503, and 4 passes | Call Open Food Facts from the browser. Keep USDA in PHP |
| 2 and 4 both fail | Stop and report. Do not add a third-party CORS proxy |
| 3 fails | Stop and report. Do not move the USDA key into browser code |

`diag.php` must never print the API key.

## 5. Barcode scanning

- **Library:** npm `barcode-detector`, v3.x ponyfill (ZXing-C++ WebAssembly). Pin an exact version and record it in the README.
- Download the library and its matching `zxing_reader.wasm` into `vendor/`. Set the wasm path with `prepareZXingModule` / `locateFile`. No CDN at runtime.
- Formats: `upc_a`, `upc_e`, `ean_13`, `ean_8` only.
- Camera: `facingMode: { ideal: "environment" }`, ideal 1280x720, `playsinline` and `muted` on the video element.
- Start the camera from a button tap. Decode about 5 to 8 frames per second, not every frame.
- Accept a code after **two identical reads in a row** with a valid check digit. Then stop the camera, vibrate if supported, and look it up.
- Stop all camera tracks when the page is hidden.
- Show a torch button only when the track reports the capability.
- **Manual entry is always visible** and uses the same lookup path.
- On denied or missing camera, explain how to fix it and leave manual entry usable.

## 6. UPC handling

Barcode formatting mismatches cause false "not found" results, so treat this as core logic with unit tests.

1. Strip spaces and dashes. Accept digits only.
2. Expand UPC-E to UPC-A. An 8-digit code is ambiguous (UPC-E or EAN-8): trust the scanner's reported format. For manual entry, offer a choice when both readings pass the check digit.
3. Verify the GTIN check digit. Reject bad codes without calling an API.
4. Use a **GTIN-14** (left-padded with zeros) as the internal key for caching, logging and comparison.

| Source | Code to send |
|---|---|
| Open Food Facts | The 12- or 13-digit code. Its API normalizes leading zeros itself |
| USDA | Try 12-digit, then 13-digit, then 14-digit, then the code without leading zeros. Stop at the first exact match |

Test vectors, all with valid check digits:

| Input | Expected |
|---|---|
| `034000470693` | valid UPC-A, GTIN-14 `00034000470693` |
| `3017620422003` | valid EAN-13, GTIN-14 `03017620422003` |
| UPC-E `04252614` | UPC-A `042100005264` |
| `034000470694` | rejected, bad check digit |

## 7. Data sources

### 7.1 Open Food Facts (API v3)

```
GET https://world.openfoodfacts.org/api/v3/product/{code}
    ?fields=code,product_name,brands,quantity,serving_size,serving_quantity,
            nutrition,ingredients_text,allergens_tags,image_front_small_url,
            completeness,last_modified_t
User-Agent: FoodScanPOC/0.1 (OWNER_EMAIL)
```

> **Use v3, not v2.** Most tutorials and AI training data show `/api/v2/` and a flat `nutriments` object with keys such as `sugars_100g`. v2 is deprecated, and the nutrition structure changed in API v3.5.

- Values are at `product.nutrition.aggregated_set.nutrients.<id>`, each with `value`, `value_computed`, `unit`, `modifier` and `source`.
- Use `value`, then `value_computed`. Mark a computed value as computed.
- **Read `aggregated_set.per`.** It can be `100g`, `100ml` or `serving`. Never assume 100g.
- **Aggregated weights are normalized to grams.** Vitamin D may arrive as `0.000002`. Convert to the display unit in section 7.3.
- Original label values are in `nutrition.input_sets[]`. Prefer an `as_sold` set with `per: "serving"` for per-serving figures.
- `carbohydrates` **excludes** fiber; `carbohydrates-total` includes it, which matches US labels. Prefer `carbohydrates-total`. Otherwise show `carbohydrates` labeled "excludes fiber".
- Found: `product` is present and `status` starts with `success`. Not found: HTTP 404 or `status: "failure"`. Confirm with a real unknown code and save it as a fixture.
- v3 is still changing. Put all field access in `off.php`, and if `nutrition` is missing, report "unexpected structure", not "no data".

Docs: https://openfoodfacts.github.io/documentation/docs/Product-Opener/api/

### 7.2 USDA FoodData Central

```
GET https://api.nal.usda.gov/fdc/v1/foods/search
    ?query={code}&dataType=Branded&pageSize=10&api_key=KEY
GET https://api.nal.usda.gov/fdc/v1/food/{fdcId}?api_key=KEY
```

- There is no documented UPC endpoint. This is a text search, so **accept a result only when its `gtinUpc`, padded to 14 digits, equals the scanned GTIN-14.** Never take the first result blindly.
- If several match exactly, use the latest `publishedDate` and record how many matched.
- Then fetch the detail record. `foodNutrients` holds the full list. `labelNutrients` holds per-serving label values.
- Branded `foodNutrients` amounts are expected to be per 100 g or 100 ml. Per serving = `amount * servingSize / 100`. Check this against `labelNutrients` and flag a difference over 10%, allowing for label rounding.
- Search and detail responses use different shapes (`nutrientId`/`value` versus `nutrient.id`/`amount`).
- Limit: 1,000 requests per hour. On HTTP 429, show "rate limited", never "not found".
- Free key: https://fdc.nal.usda.gov/api-key-signup

### 7.3 Canonical nutrients

USDA IDs below are a starting point. **Verify each against a live response by name and unit before relying on it.**

| Key | Display | Open Food Facts ID | USDA ID |
|---|---|---|---|
| calories | kcal | energy-kcal | 1008 |
| fat | g | fat | 1004 |
| saturated_fat | g | saturated-fat | 1258 |
| trans_fat | g | trans-fat | 1257 |
| cholesterol | mg | cholesterol | 1253 |
| sodium | mg | sodium | 1093 |
| carbs_total | g | carbohydrates-total | 1005 |
| fiber | g | fiber | 1079 |
| sugars | g | sugars | 2000 |
| added_sugars | g | added-sugars | 1235 |
| protein | g | proteins | 1003 |
| vitamin_d | mcg | vitamin-d | 1114 (mcg), 1110 (IU) |
| calcium | mg | calcium | 1087 |
| iron | mg | iron | 1089 |
| potassium | mg | potassium | 1092 |

- Vitamin D: 40 IU = 1 mcg.
- **Do not drop anything else.** Put every other nutrient returned (vitamins A, C, B6, B12, magnesium, caffeine and so on) in `other_nutrients` with its source name, value and unit. Finding out what exists is a main goal.
- **Missing is not zero.** Missing is `null` and shows as "not provided". A reported `0` shows as 0.

### 7.4 API response

`GET api/lookup.php?code=012345678905&format=upc_a[&refresh=1]`

```json
{
  "gtin14": "00012345678905",
  "cached": false,
  "sources": {
    "off": {
      "status": "found",
      "http": 200,
      "ms": 412,
      "name": "Example Cereal",
      "brand": "Example",
      "serving": { "text": "1 cup (40 g)", "amount": 40, "unit": "g" },
      "nutrients": {
        "calories": { "per_serving": 150, "per_100": 375, "unit": "kcal", "computed": false },
        "iron": null
      },
      "other_nutrients": [],
      "ingredients": "...",
      "last_updated": "2026-05-01",
      "warnings": [],
      "raw": {}
    },
    "usda": { "status": "not_found", "http": 200, "ms": 388 }
  }
}
```

- `status` is one of: `found`, `found_no_nutrition`, `not_found`, `rate_limited`, `timeout`, `error`.
- Always return JSON with the right content type, including on errors. No PHP warnings in output.
- Timeouts: 4 s connect, 10 s total per request. At most one retry, only for timeouts or 5xx.
- If there is no serving size, `per_serving` is `null`. Never guess one.

**Cache:** one JSON file per GTIN-14 in `cache/`. Keep `found` for 30 days and `not_found` for 1 day. Never cache errors, timeouts or rate limits. Build the filename only from validated digits.

## 8. InfinityFree challenge and PWA handling

Same-origin `fetch` works once the challenge cookie is set, but an expired cookie returns an HTML page where JSON was expected.

- Check `Content-Type` before parsing. If it is HTML containing `aes.js`, reload the page **once** (guard with `sessionStorage`), then show "Hosting security check, please reload".
- The service worker caches **only** the static app shell. Requests to `api/` are always network-only.
- Never cache a response containing `aes.js`, or an HTML response to a request for a script, style or wasm file.
- Version the cache name and delete old caches on activate.
- Manifest: `display: standalone`, relative `start_url` and `scope` inside `FoodScan/`, 192 and 512 px icons, plus an `apple-touch-icon`.
- Offline, show "Lookup needs a connection".

## 9. Screens

Every page has a **Back** link at the top that returns to the page that opened it, and a **version footer** at the bottom. Mobile first, usable one-handed, with text of at least 16 px.

**Scan (`index.html`)**
- Large Scan button, manual entry field, link to Log
- Result: product name, brand, image, serving size
- Nutrient table: one row per nutrient, columns for Open Food Facts and USDA, with a per serving / per 100 switch
- Highlight rows where the sources differ by more than 10%
- Everything else returned, under "Other nutrients"
- Collapsible raw JSON per source with a Copy button
- A clear status per source: found, found without nutrition, not found, or failed
- "Matches the package?" buttons: **Yes / No / Not checked**, plus a short note
- "Scan next"

**Log (`log.html`)**
- Every attempt, stored in `localStorage` (without raw JSON): time, GTIN, input method, seconds to decode, status and response time per source, nutrient keys present, label check, note
- Repeat scans update the product's row and increase its scan count, so percentages count unique products
- "Barcode wouldn't scan" button, so failed scans are counted too
- Summary: the section 10 metrics, plus the percentage of products that have each nutrient, by source and combined
- Export CSV, and Clear log with confirmation

## 10. Proof-of-concept test and go/no-go

Scan **at least 50 different packaged items** from home. Include name brands, store brands (Target, Aldi, Costco or similar), drinks, frozen food, snacks and canned goods. Compare at least 15 with the package label.

"Usable" means calories, fat, total carbs and protein are all present with a serving size, from at least one source.

| Metric | Go | Rethink |
|---|---|---|
| Barcode scans successfully | 95% or more | below 85% |
| Usable data from either source | 85% or more | below 70% |
| Calories and macros match the label (within 5%, or label rounding) | 90% of checked items | below 75% |
| Median time from scan to result, uncached | under 3 s | over 6 s |
| Lookups ending in timeout, error or rate limit | under 3% | over 10% |

Between the two columns: workable, with manual label entry as a planned fallback.

**Expected limit on vitamins:** US labels must list only vitamin D, calcium, iron and potassium. Other vitamins will often be missing because the package does not state them. Report this as a finding, not a bug.

## 11. Security

- The USDA key lives only in `config.php`. Never in JS, responses, logs or git.
- Strip the key from any error text or URL before returning it.
- `lookup.php` accepts only `code`, `format` and `refresh`. It must never accept a URL.
- TLS certificate verification stays on.
- Insert API text with `textContent`, never `innerHTML`. Open Food Facts text is written by the public.
- Limit to 30 lookups per minute per visitor IP with a small file counter.

## 12. Build order

| Phase | Deliver | Done when |
|---|---|---|
| 0 | `diag.html`, `api/diag.php`, config, README deploy steps | Owner runs it on the live site. **Stop for review** |
| 1 | `upc.js`, `lookup.php`, mappers, cache, manual entry, result view | Tests pass and 5 typed UPCs return data on the live site. **Stop for review** |
| 2 | Camera scanning | Scans a UPC-A and an EAN-13 on the owner's phones |
| 3 | Log, coverage report, CSV, PWA install | Installed app completes 10 scans and exports a CSV |
| 4 | Owner runs the 50-item test | Section 10 table filled in |

## 13. Tests

- Unit: all section 6 vectors, unit conversions, null versus zero, per-serving math
- Mapper tests against **saved real responses** in `tests/fixtures/`. Do not invent fixtures. Capture: found in both, found in one, found in neither, and found without nutrition
- Simulated: one source down, both down, 429, HTML instead of JSON, malformed JSON
- USDA near-match whose `gtinUpc` differs must be rejected

## 14. Rules for the coding agent

1. If a live API response differs from this spec, trust the response, update the mapper, and note it in the README.
2. Never use made-up nutrition data to fill a gap or pass a test.
3. Ask before adding a dependency, another data source or anything marked out of scope.
4. Stop at the review points in section 12.

## 15. Owner provides

- [ ] USDA API key (free) in `config.php`
- [ ] Contact email for the Open Food Facts User-Agent
- [ ] InfinityFree site URL with SSL active
- [ ] Phones to test on (models and OS versions)

## 16. Attribution

Footer text: "Data from Open Food Facts (ODbL) and USDA FoodData Central." Link to both. Keep each source's data separate in the cache and log, not merged into one record.
