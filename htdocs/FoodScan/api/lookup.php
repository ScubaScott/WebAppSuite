<?php
// FoodScan lookup endpoint.
// GET api/lookup.php?code=012345678905[&format=upc_a][&refresh=1]
// Queries Open Food Facts and USDA FoodData Central for one barcode and returns each source's result
// separately (never merged). Only code, format and refresh are accepted; no URL is ever taken from the request.

// Safety net registered before anything else is loaded: a PHP fatal error (including a missing or
// damaged include file) is returned as JSON naming the file and line instead of a blank page.
register_shutdown_function(function () {
    $e = error_get_last();
    if ($e === null || !in_array($e['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true)) return;
    if (!headers_sent()) {
        http_response_code(500);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
    }
    $text = str_replace([__DIR__, dirname(__DIR__)], '', (string) $e['message']);   // no server folders in the output
    echo json_encode([
        'ok' => false, 'error' => 'php_fatal', 'http' => 500, 'ms' => 0,
        'summary' => 'PHP fatal error: ' . substr($text, 0, 300) . ' [' . basename($e['file']) . ':' . $e['line'] . ']',
        'snippet' => '',
    ], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
});

require_once __DIR__ . '/lib/common.php';
require_once __DIR__ . '/lib/lookup_core.php';
require_once __DIR__ . '/lib/cache.php';

fs_json_endpoint_setup();

try {
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
        fs_respond(['error' => 'method_not_allowed', 'message' => 'Use GET.'], 405);
    }
    $unknown = array_diff(array_keys($_GET), ['code', 'format', 'refresh']);
    if ($unknown) {
        fs_respond(['error' => 'unexpected_parameter', 'message' => 'Only code, format and refresh are accepted.'], 400);
    }

    $started = microtime(true);
    $now = time();
    if (!fs_rate_limit_allow($_SERVER['REMOTE_ADDR'] ?? 'unknown', $now)) {
        header('Retry-After: 60');
        fs_respond(['error' => 'rate_limited', 'message' => 'Too many lookups. Wait a minute and try again.'], 429);
    }

    $format = isset($_GET['format']) ? strtolower((string) $_GET['format']) : '';
    if ($format !== '' && !in_array($format, ['upc_a', 'upc_e', 'ean_13', 'ean_8', 'gtin_14'], true)) {
        fs_respond(['error' => 'invalid_format', 'message' => 'Unknown format.'], 400);
    }
    $norm = fs_normalize_code(isset($_GET['code']) ? (string) $_GET['code'] : '', $format);
    if (!$norm['ok']) {
        fs_respond(['error' => $norm['error'], 'message' => $norm['message']], 400);
    }
    $gtin14 = $norm['gtin14'];
    $refresh = (isset($_GET['refresh']) && (string) $_GET['refresh'] === '1');

    // Reuse fresh cached sources; only the missing or expired ones are fetched.
    $cached = $refresh ? [] : fs_cache_read($gtin14, $now);
    $want = array_values(array_diff(['off', 'usda'], array_keys($cached)));
    $fresh = $want ? fs_lookup_sources($norm, $want, 'fs_http_multi') : [];
    if ($fresh) fs_cache_write($gtin14, $fresh, $now);

    $sources = [];
    foreach (['off', 'usda'] as $name) {
        if (isset($cached[$name])) {
            $entry = $cached[$name];
            $entry['cached'] = true;
            $entry['age_s'] = max(0, $now - $entry['cached_at']);
            unset($entry['cached_at']);
            $sources[$name] = $entry;
        } else {
            $fresh[$name]['cached'] = false;
            $sources[$name] = $fresh[$name];
        }
    }

    fs_respond([
        'gtin14' => $gtin14,
        'code' => $norm['code'],
        'format' => $norm['format'],
        'cached' => !$want,
        'elapsed_ms' => (int) round((microtime(true) - $started) * 1000),
        'sources' => $sources,
    ]);
} catch (Throwable $e) {
    // Unexpected failure: still JSON, with no paths or key material.
    // The detail is the exception text with the file name only (no folders) and the key removed.
    fs_respond([
        'error' => 'server_error',
        'message' => 'Unexpected server error (' . get_class($e) . ').',
        'detail' => fs_redact($e->getMessage()) . ' [' . basename($e->getFile()) . ':' . $e->getLine() . ']',
    ], 500);
}
