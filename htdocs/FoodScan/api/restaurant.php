<?php
// FoodScan restaurant endpoint (fatsecret Platform data).
//   GET api/restaurant.php?q=mcdonalds quarter pounder[&type=brand|all]   fuzzy menu-item search
//   GET api/restaurant.php?id=12345                                       every serving and field of one item
//   GET api/restaurant.php?check=1                                        connection check (token, search, brand matching)
// Only q, type, id and check are accepted; no URL is ever taken from the request.

// Safety net registered before anything else is loaded: a PHP fatal error is returned as JSON, not a blank page.
register_shutdown_function(function () {
    $e = error_get_last();
    if ($e === null || !in_array($e['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true)) return;
    if (!headers_sent()) {
        http_response_code(500);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
    }
    $text = str_replace([__DIR__, dirname(__DIR__)], '', (string) $e['message']);
    echo json_encode([
        'error' => 'php_fatal', 'message' => 'PHP fatal error.',
        'detail' => substr($text, 0, 300) . ' [' . basename($e['file']) . ':' . $e['line'] . ']',
    ], JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
});

require_once __DIR__ . '/lib/common.php';
require_once __DIR__ . '/lib/cache.php';
require_once __DIR__ . '/lib/restaurant_search.php';
require_once __DIR__ . '/lib/fatsecret.php';

fs_json_endpoint_setup();

/** Connection check: each step reports what fatsecret answered, so a setup problem can be read off directly. */
function fs_restaurant_check() {
    $steps = [];
    $step = function ($name, $ok, $summary) use (&$steps) { $steps[] = ['name' => $name, 'ok' => $ok, 'summary' => $summary]; return $ok; };

    if (!$step('Keys in config.php', fs_fat_configured(), fs_fat_configured() ? 'Client ID and secret are set (scope: ' . fs_fat_scope() . ').' : 'FOODSCAN_FATSECRET_CLIENT_ID / _CLIENT_SECRET are missing in api/config.php.')) return $steps;

    $token = fs_fat_token(true);
    if (!$step('Access token', $token['ok'], $token['ok'] ? 'Token issued in ' . $token['ms'] . ' ms.' : $token['error'])) return $steps;

    // Which API versions will this key's scope allow? Each search version is tried on its own and reported.
    $lines = [];
    $anySearch = false;
    foreach (FS_FAT_SEARCH_VERSIONS as $v) {
        $r = fs_fat_call('/foods/search/' . $v, ['search_expression' => 'big mac', 'max_results' => 5]);
        $anySearch = $anySearch || $r['ok'];
        $lines[] = $v . ': ' . ($r['ok'] ? 'works' : $r['error']);
    }
    $step('Search access by API version', $anySearch, ($anySearch ? '' : 'Search is refused for this key on every version. ') . implode(' | ', $lines));
    if (!$anySearch) {
        // Without search, can an item still be fetched by its id? (food id 1641 is the example in fatsecret's documentation)
        $lines = [];
        $anyFood = false;
        foreach (FS_FAT_FOOD_VERSIONS as $v) {
            $r = fs_fat_call('/food/' . $v, ['food_id' => '1641']);
            $anyFood = $anyFood || $r['ok'];
            $lines[] = $v . ': ' . ($r['ok'] ? 'works' : $r['error']);
        }
        $step('Item lookup by id (food.get)', $anyFood, implode(' | ', $lines));
        return $steps;
    }

    $brand = fs_fat_search('big mac', 'brand', 10);
    if (!$step('Brand search ("big mac")', $brand['ok'] && count($brand['foods']) > 0, $brand['ok']
        ? count($brand['foods']) . ' brand items returned (API ' . ($brand['version'] ?? '?') . ', ' . $brand['ms'] . ' ms).'
        : $brand['error'])) return $steps;

    // Does the search text include the chain name? This decides how much the variants matter.
    $withBrand = fs_fat_search("mcdonald's quarter pounder", 'brand', 10);
    $hits = 0;
    foreach ($withBrand['foods'] as $f) if (stripos(($f['brand_name'] ?? '') . ' ' . ($f['food_name'] ?? ''), 'mcdonald') !== false) $hits++;
    $step('Chain name in search text', $withBrand['ok'], !$withBrand['ok'] ? $withBrand['error']
        : ($hits > 0
            ? $hits . " of " . count($withBrand['foods']) . " items for \"mcdonald's quarter pounder\" are McDonald's: the chain name is part of the searched text."
            : 'No McDonald\'s items came back when the chain name was included, so the chain name is probably not part of the searched text; the "without first word" variant carries the search.'));

    // Does fatsecret's own search forgive a misspelling? (Informational: the local matching only re-ranks what comes back.)
    $typo = fs_fat_search('quater pouder', 'brand', 10);
    $step('Misspelling in search text', $typo['ok'], !$typo['ok'] ? $typo['error']
        : (count($typo['foods']) > 0
            ? 'fatsecret returned ' . count($typo['foods']) . ' items for "quater pouder": its search tolerates some misspelling.'
            : 'fatsecret returned nothing for "quater pouder": misspelled item words are not forgiven upstream (chain names are corrected here).'));
    return $steps;
}

try {
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
        fs_respond(['error' => 'method_not_allowed', 'message' => 'Use GET.'], 405);
    }
    $unknown = array_diff(array_keys($_GET), ['q', 'type', 'id', 'check']);
    if ($unknown) {
        fs_respond(['error' => 'unexpected_parameter', 'message' => 'Only q, type, id and check are accepted.'], 400);
    }

    $started = microtime(true);
    // Own counter (the visitor address plus a suffix) so restaurant searches and barcode lookups do not share a budget
    if (!fs_rate_limit_allow(($_SERVER['REMOTE_ADDR'] ?? 'unknown') . '|restaurant', time(), 20)) {
        header('Retry-After: 60');
        fs_respond(['error' => 'rate_limited', 'message' => 'Too many searches. Wait a minute and try again.'], 429);
    }
    if (!fs_fat_configured() && !isset($_GET['check'])) {
        fs_respond(['error' => 'not_configured', 'message' => 'Restaurant search is not set up yet: add the fatsecret client ID and secret to api/config.php.'], 503);
    }

    if (isset($_GET['check'])) {
        fs_respond(['steps' => fs_restaurant_check(), 'elapsed_ms' => (int) round((microtime(true) - $started) * 1000)]);
    }

    if (isset($_GET['id'])) {
        $id = (string) $_GET['id'];
        if (!preg_match('/^\d{1,12}$/', $id)) fs_respond(['error' => 'invalid_id', 'message' => 'That item id is not valid.'], 400);
        $r = fs_fat_food($id);
        if (!$r['ok']) fs_respond(['error' => 'upstream_error', 'message' => $r['error'], 'tried' => $r['tried'] ?? []], 502);
        fs_respond(['food' => $r['food'], 'api_version' => $r['version'] ?? '', 'elapsed_ms' => (int) round((microtime(true) - $started) * 1000)]);
    }

    $query = fs_rs_clean_query(isset($_GET['q']) ? (string) $_GET['q'] : '');
    if (mb_strlen($query) < 2 || !fs_rs_words($query)) {
        fs_respond(['error' => 'invalid_query', 'message' => 'Type at least two letters, for example "mcdonalds quarter pounder".'], 400);
    }
    $type = (isset($_GET['type']) && $_GET['type'] === 'all') ? 'none' : 'brand';
    $r = fs_fat_restaurant_search($query, $type);
    if (!$r['ok']) fs_respond(['error' => 'upstream_error', 'message' => $r['error'], 'variants' => $r['variants']], 502);
    fs_respond([
        'query' => $query,
        'type' => $type === 'none' ? 'all' : 'brand',
        'variants' => $r['variants'],
        'results' => $r['results'],
        'elapsed_ms' => (int) round((microtime(true) - $started) * 1000),
    ]);
} catch (Throwable $e) {
    // Unexpected failure: still JSON, with file name only (no folders) and every secret removed
    fs_respond([
        'error' => 'server_error',
        'message' => 'Unexpected server error (' . get_class($e) . ').',
        'detail' => fs_redact($e->getMessage()) . ' [' . basename($e->getFile()) . ':' . $e->getLine() . ']',
    ], 500);
}
