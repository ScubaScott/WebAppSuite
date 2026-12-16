<?php
// FoodScan Phase 0 diagnostics endpoint.
// GET api/diag.php?check=env|off|usda  ->  JSON result for one server-side connection check.
// The USDA key is read from config.php and is never written to any output; every string that
// leaves this script passes through fs_redact().

const FS_DIAG_VERSION = '0.1';
const FS_DIAG_OFF_CODE = '3017620422003';    // Test code for Open Food Facts
const FS_DIAG_USDA_CODE = '019022128593';    // Test code for the USDA search
const FS_DIAG_SNIPPET_LEN = 500;             // Characters of response body shown on the diagnostics page

// Warnings and notices must never reach the output; this endpoint always answers with JSON.
ini_set('display_errors', '0');
error_reporting(0);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

// Load the real configuration when it exists; check "env" still works without it.
$configPath = __DIR__ . '/config.php';
$hasConfig = is_file($configPath);
if ($hasConfig) {
    require_once $configPath;
}

/** Returns the configured USDA key, or '' when it is missing or still the placeholder. */
function fs_usda_key() {
    if (!defined('FOODSCAN_USDA_API_KEY')) return '';
    $key = (string) FOODSCAN_USDA_API_KEY;
    return ($key === '' || $key === 'PASTE_YOUR_USDA_KEY_HERE') ? '' : $key;
}

/** Returns the contact string for the Open Food Facts User-Agent. */
function fs_off_contact() {
    return defined('FOODSCAN_OFF_CONTACT') ? (string) FOODSCAN_OFF_CONTACT : 'OWNER_EMAIL';
}

/** Removes the USDA key (plain and URL-encoded) from any text before it is returned. */
function fs_redact($text) {
    $key = fs_usda_key();
    $text = (string) $text;
    if ($key !== '') {
        $text = str_replace([$key, rawurlencode($key), urlencode($key)], '[key hidden]', $text);
    }
    return $text;
}

/** Sends the result as JSON and ends the request. */
function fs_respond($payload, $status = 200) {
    http_response_code($status);
    echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

/**
 * Performs one GET request with TLS verification on, 4 s connect and 10 s total timeouts.
 * Returns [http status, elapsed ms, body, curl error text].
 */
function fs_http_get($url, array $headers) {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 3,
        CURLOPT_CONNECTTIMEOUT => 4,
        CURLOPT_TIMEOUT => 10,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_ENCODING => '',
    ]);
    $start = microtime(true);
    $body = curl_exec($ch);
    $ms = (int) round((microtime(true) - $start) * 1000);
    $http = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $err = ($body === false) ? curl_error($ch) : '';
    curl_close($ch);
    return [$http, $ms, ($body === false ? '' : $body), $err];
}

/** Returns the first FS_DIAG_SNIPPET_LEN characters of a body, safe for JSON output. */
function fs_snippet($body) {
    $text = function_exists('mb_substr')
        ? mb_substr($body, 0, FS_DIAG_SNIPPET_LEN, 'UTF-8')
        : substr($body, 0, FS_DIAG_SNIPPET_LEN);
    return fs_redact($text);
}

/** Check 1: PHP version, cURL extension, and a writable cache/ folder. */
function fs_check_env() {
    $start = microtime(true);
    $cacheDir = dirname(__DIR__) . '/cache';
    $curlLoaded = extension_loaded('curl') && function_exists('curl_init');
    $curlInfo = $curlLoaded ? curl_version() : [];

    // Write and delete a probe file, which tests real write access rather than only permission bits.
    $writable = false;
    if (is_dir($cacheDir)) {
        $probe = $cacheDir . '/.write-test-' . bin2hex(random_bytes(4));
        $writable = (@file_put_contents($probe, 'ok') !== false);
        if ($writable) @unlink($probe);
    }

    $detail = [
        'php_version' => PHP_VERSION,
        'curl_loaded' => $curlLoaded,
        'curl_version' => $curlLoaded ? ($curlInfo['version'] ?? '') : null,
        'curl_ssl' => $curlLoaded ? ($curlInfo['ssl_version'] ?? '') : null,
        'cache_dir_exists' => is_dir($cacheDir),
        'cache_dir_writable' => $writable,
        'config_present' => is_file(__DIR__ . '/config.php'),
        'usda_key_set' => fs_usda_key() !== '',
        'off_contact_set' => fs_off_contact() !== 'OWNER_EMAIL',
        'multi_curl' => function_exists('curl_multi_init'),
    ];
    $ok = $curlLoaded && $writable;
    $problems = [];
    if (!$curlLoaded) $problems[] = 'cURL extension missing';
    if (!$detail['cache_dir_exists']) $problems[] = 'cache/ folder missing';
    elseif (!$writable) $problems[] = 'cache/ not writable';
    $summary = 'PHP ' . PHP_VERSION . ($curlLoaded ? ', cURL ' . $detail['curl_version'] : '')
        . ($problems ? ' - ' . implode('; ', $problems) : '');

    return [
        'check' => 'env', 'ok' => $ok, 'http' => 200,
        'ms' => (int) round((microtime(true) - $start) * 1000),
        'summary' => $summary, 'detail' => $detail,
        'snippet' => json_encode($detail, JSON_UNESCAPED_SLASHES),
    ];
}

/** Check 2: PHP to Open Food Facts API v3. */
function fs_check_off() {
    if (!function_exists('curl_init')) {
        return ['check' => 'off', 'ok' => false, 'http' => 0, 'ms' => 0, 'summary' => 'cURL extension missing', 'snippet' => ''];
    }
    // API v3.5 is required: /api/v3/ answers with the old flat "nutriments" object and no "nutrition" block.
    $url = 'https://world.openfoodfacts.org/api/v3.5/product/' . FS_DIAG_OFF_CODE
         . '?fields=code,product_name,brands,quantity,serving_size,nutrition';
    $ua = 'FoodScanPOC/' . FS_DIAG_VERSION . ' (' . fs_off_contact() . ')';
    [$http, $ms, $body, $err] = fs_http_get($url, ['Accept: application/json', 'User-Agent: ' . $ua]);

    $json = json_decode($body, true);
    $found = is_array($json) && !empty($json['product']) && strpos((string) ($json['status'] ?? ''), 'success') === 0;
    $set = $found ? ($json['product']['nutrition']['aggregated_set'] ?? null) : null;
    $hasNutrition = is_array($set) && isset($set['nutrients']) && is_array($set['nutrients']);
    $ok = ($http === 200 && $found && $hasNutrition);

    if ($err !== '') $summary = 'Request failed: ' . fs_redact($err);
    elseif ($http === 429 || $http === 503) $summary = 'Rate limited or unavailable (HTTP ' . $http . ')';
    elseif ($http !== 200) $summary = 'HTTP ' . $http;
    elseif (!is_array($json)) $summary = 'Response was not JSON';
    elseif (!$found) $summary = 'Reachable, but the test product was not found';
    elseif ($hasNutrition) $summary = 'Found "' . ($json['product']['product_name'] ?? '?') . '", nutrition per ' . ($set['per'] ?? '?') . ', ' . count($set['nutrients']) . ' nutrients';
    else $summary = 'Found "' . ($json['product']['product_name'] ?? '?') . '", but unexpected structure (no nutrition.aggregated_set)';

    return [
        'check' => 'off', 'ok' => $ok, 'http' => $http, 'ms' => $ms,
        'summary' => fs_redact($summary), 'rate_limited' => ($http === 429 || $http === 503),
        'snippet' => fs_snippet($body),
    ];
}

/** Check 3: PHP to USDA FoodData Central branded search. */
function fs_check_usda() {
    $key = fs_usda_key();
    if ($key === '') {
        return ['check' => 'usda', 'ok' => false, 'http' => 0, 'ms' => 0,
            'summary' => 'No USDA key: create api/config.php from config.sample.php', 'snippet' => ''];
    }
    if (!function_exists('curl_init')) {
        return ['check' => 'usda', 'ok' => false, 'http' => 0, 'ms' => 0, 'summary' => 'cURL extension missing', 'snippet' => ''];
    }
    $url = 'https://api.nal.usda.gov/fdc/v1/foods/search?query=' . rawurlencode(FS_DIAG_USDA_CODE)
         . '&dataType=Branded&pageSize=10&api_key=' . rawurlencode($key);
    [$http, $ms, $body, $err] = fs_http_get($url, ['Accept: application/json', 'User-Agent: FoodScanPOC/' . FS_DIAG_VERSION]);

    $json = json_decode($body, true);
    $foods = (is_array($json) && isset($json['foods']) && is_array($json['foods'])) ? $json['foods'] : null;
    $ok = ($http === 200 && $foods !== null);

    // Count exact UPC matches (gtinUpc padded to 14 digits) so the page shows whether the lookup rule can work.
    $exact = 0;
    if ($foods !== null) {
        $want = str_pad(FS_DIAG_USDA_CODE, 14, '0', STR_PAD_LEFT);
        foreach ($foods as $f) {
            $gtin = preg_replace('/\D/', '', (string) ($f['gtinUpc'] ?? ''));
            if ($gtin !== '' && str_pad($gtin, 14, '0', STR_PAD_LEFT) === $want) $exact++;
        }
    }

    if ($err !== '') $summary = 'Request failed: ' . fs_redact($err);
    elseif ($http === 429) $summary = 'Rate limited (HTTP 429)';
    elseif ($http === 403 || $http === 401) $summary = 'Key rejected (HTTP ' . $http . ')';
    elseif ($http !== 200) $summary = 'HTTP ' . $http;
    elseif ($foods === null) $summary = 'Response was not the expected JSON';
    else $summary = count($foods) . ' search result(s), ' . $exact . ' exact UPC match(es)';

    return [
        'check' => 'usda', 'ok' => $ok, 'http' => $http, 'ms' => $ms,
        'summary' => fs_redact($summary), 'rate_limited' => ($http === 429),
        'exact_matches' => $exact, 'snippet' => fs_snippet($body),
    ];
}

try {
    $check = isset($_GET['check']) ? (string) $_GET['check'] : '';
    switch ($check) {
        case 'env':  fs_respond(fs_check_env());
        case 'off':  fs_respond(fs_check_off());
        case 'usda': fs_respond(fs_check_usda());
        default:     fs_respond(['ok' => false, 'summary' => 'Unknown check. Use check=env, off or usda.'], 400);
    }
} catch (Throwable $e) {
    // Any unexpected failure still returns JSON, with no file paths or key material.
    fs_respond(['ok' => false, 'http' => 0, 'ms' => 0, 'summary' => 'Server error: ' . fs_redact(get_class($e)), 'snippet' => ''], 500);
}
