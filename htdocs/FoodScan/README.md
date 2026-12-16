# FoodScan POC

Scans a food UPC and compares Open Food Facts (OFF) with USDA FoodData Central. Requirements are in [docs/SPEC.md](docs/SPEC.md). **Current build: Phase 2**: connection checks (`diag.html`), camera scanning, manual barcode lookup and the two-source result view (`index.html`). The test log, coverage report and CSV export come in the next phase.

## Deploy to InfinityFree

1. Turn on SSL for the site. Camera access and the service worker need HTTPS.
2. Get a free USDA key at https://fdc.nal.usda.gov/api-key-signup.
3. Copy `api/config.sample.php` to `api/config.php` on your computer, paste the USDA key, and put a contact email in `FOODSCAN_OFF_CONTACT` (it goes in the OFF User-Agent). `config.php` is git-ignored, so the GitHub deploy never uploads it. Upload it by hand with the file manager into `FoodScan/api/`.
4. The GitHub workflow uploads everything else under `htdocs/`, including `cache/.htaccess` (denies web access to cache files) and `.htaccess` (serves `.wasm` as `application/wasm`). Check that `FoodScan/cache/` exists on the server and is writable.
5. In a **browser** open `https://<your-site>/FoodScan/diag.html` and tap **Run all checks**. curl and Postman cannot test the live API because the host puts a JavaScript cookie challenge (`aes.js`) in front of every URL.
6. Tap **Copy report** and send it back. The decision card applies the spec's table:

| Result | Action |
|---|---|
| Check 2 passes | OFF goes through the PHP proxy |
| Check 2 fails or 429/503, check 4 passes | OFF is called from the browser, USDA stays in PHP |
| Checks 2 and 4 fail | Stop and report. No third-party CORS proxy |
| Check 3 fails | Stop and report. The USDA key never moves to browser code |

Branch pushes other than `main` deploy to `/dev/`, so the same page can be tried at `/dev/FoodScan/diag.html` (the key file must be uploaded there too).

## How a lookup works (Phase 1)

`index.html` validates the typed code with `js/upc.js` (check digit, UPC-E expansion, GTIN-14) and calls `api/lookup.php?code=...&format=...[&refresh=1]`. The server re-validates, then queries **both** sources every time, in parallel, and returns each source's result separately (never merged):

- **Open Food Facts:** `api/v3.5/product/{12 or 13 digit code}`. Not found is HTTP 404 (also `invalid_code` and `product_found_with_a_different_product_type` for non-food items). A missing `nutrition` block is reported as `error` ("unexpected structure"), an empty one as `found_no_nutrition`.
- **USDA:** text search for the 12-, 13-, 14-digit code and the code without leading zeros, one after another, until a result whose `gtinUpc` (padded to 14 digits) equals the scanned GTIN-14. Near matches are rejected. Then the detail record is fetched. Per serving is `amount x servingSize / 100`, checked against `labelNutrients` (more than 10% apart, allowing for label rounding, adds a warning).
- Source `status` is `found`, `found_no_nutrition`, `not_found`, `rate_limited`, `timeout` or `error`. One source failing never hides the other.
- Per nutrient the response carries `per_serving`, `per_100`, `unit`, `computed`, `serving_basis` (`label`, `scaled` or `aggregated`), `origin` (for example `packaging` or `estimate`) and an optional `modifier` (`<`, `~`). Missing is `null`, never 0. Everything that is not one of the 15 canonical nutrients is in `other_nutrients` with the source's own name.
- **Cache:** one file per GTIN-14 in `cache/`, holding each source separately. `found` is kept 30 days; `not_found` and `found_no_nutrition` 1 day (nutrition may be added later); errors, timeouts and rate limits are never stored. `refresh=1` skips the cache.
- **Limits:** 30 lookups a minute per visitor IP (tiny counter file in `cache/`), HTTP 429 beyond that. Requests time out after 4 s to connect and 10 s in total, with one retry for timeouts and 5xx answers.
- The USDA key stays in `config.php`; every outgoing string is passed through a redaction step, and `lookup.php` accepts only `code`, `format` and `refresh`.

Open questions to settle with the real 50-item test: Open Food Facts calls its `carbohydrates` value "excluding fiber", but the US label fixtures here look like total carbohydrate (the page tags those rows "check fiber"); and per-serving values from Open Food Facts come from the label's own per-serving set when it exists, otherwise they are scaled from per-100 and tagged "scaled".

## Camera scanning (Phase 2)

`js/scanner.js` runs the camera and decoder. Tap **Scan barcode** (the camera never starts on its own), point the rear camera at the code, and it is accepted after **two identical reads in a row** with a valid check digit; then the camera stops, the phone vibrates if it can, and the lookup runs. The result shows how long the scan took.

- Decoder: the `barcode-detector` ponyfill (ZXing-C++ WebAssembly) on every device, with `vendor/zxing_reader.wasm` loaded from this site (no CDN). Formats: UPC-A, UPC-E, EAN-13, EAN-8. About 7 decode attempts a second.
- Camera: rear camera preferred, about 1280x720, continuous autofocus when the phone supports it. A **Light on** button appears only when the camera reports a torch.
- The camera is released when you cancel, after a scan, when the page goes into the background, and when you start a typed lookup.
- If permission is denied, no camera exists, or the camera is busy, the card says how to fix it and typing the number keeps working.
- A UPC-A barcode is often read as a 13-digit EAN-13 with a leading zero (and a UPC-E may come back expanded); the page treats those as the same product and shows the 12-digit UPC-A.
- Tested with a fake camera in headless Chrome (all four formats, permission denied, no camera, camera busy, page hidden, cancel, scan next, torch). Real phones are the remaining test: scan a UPC-A and an EAN-13 on each phone.

## Versions

- `barcode-detector` **3.2.6** (ponyfill, IIFE build) in `vendor/barcode-detector-ponyfill.iife.js`, MIT licence in `vendor/LICENSE-barcode-detector.txt`. It bundles `zxing-wasm` 3.1.9.
- `vendor/zxing_reader.wasm` is `zxing-wasm` 3.1.9, `dist/reader/zxing_reader.wasm`, the file this ponyfill version loads. Phase 2 points `prepareZXingModule` / `locateFile` at it, so there is no CDN at runtime.

## Findings that differ from the spec

- **OFF endpoint:** `https://world.openfoodfacts.org/api/v3/product/{code}` returns the old flat `nutriments` object and no `nutrition` block (checked 2026-12-16). `https://world.openfoodfacts.org/api/v3.5/product/{code}?fields=...nutrition` returns `nutrition.aggregated_set` (`per`, `preparation`, `nutrients`) and `nutrition.input_sets`, as the spec describes. The checks and the later mapper use **v3.5**.

## Run it locally

PHP 8 with the `curl`, `openssl` and `mbstring` extensions, then from the repo root:

```
php -S localhost:8080 -t htdocs
```

Open `http://localhost:8080/FoodScan/diag.html`. Serve `htdocs/` (not `FoodScan/`) so `../media/` resolves. A local `api/config.php` with a USDA key is needed for check 3.

## Troubleshooting

- "Hosting security check, please reload": the host's challenge cookie expired. The page reloads once by itself, then asks you to reload.
- Check 6 fails with a wrong MIME type: `.htaccess` was not uploaded or the host ignores `AddType`.
- Check 1 fails on `cache/`: create the folder and make it writable (755 or 775).
