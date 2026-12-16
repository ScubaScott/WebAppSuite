# FoodScan POC

Scans a food UPC and compares Open Food Facts (OFF) with USDA FoodData Central. Requirements are in [docs/SPEC.md](docs/SPEC.md). **Current build: Phase 0, connection checks only** (`diag.html`).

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
