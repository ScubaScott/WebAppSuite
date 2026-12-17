<?php
// FoodScan fatsecret Platform client: OAuth 2.0 token (cached in FoodScan/cache/), food search and food detail.
// Requires common.php and cache.php. The client secret and access token are registered with fs_secrets()
// so fs_redact() removes them from every message that leaves the server.

// Service addresses; defined here unless a test harness defined them first.
defined('FS_FAT_TOKEN_URL') or define('FS_FAT_TOKEN_URL', 'https://oauth.fatsecret.com/connect/token');
defined('FS_FAT_API') or define('FS_FAT_API', 'https://platform.fatsecret.com/rest');
const FS_FAT_SEARCH_VERSIONS = ['v6', 'v4'];     // newest first; the next one is tried when a version is refused
const FS_FAT_FOOD_VERSIONS = ['v6', 'v5'];
const FS_FAT_TOKEN_MARGIN = 300;                 // renew a token this many seconds before it expires

function fs_fat_id() {
    fs_load_config();
    $v = defined('FOODSCAN_FATSECRET_CLIENT_ID') ? (string) FOODSCAN_FATSECRET_CLIENT_ID : '';
    return $v === 'PASTE_FATSECRET_CLIENT_ID_HERE' ? '' : $v;
}

function fs_fat_secret() {
    fs_load_config();
    $v = defined('FOODSCAN_FATSECRET_CLIENT_SECRET') ? (string) FOODSCAN_FATSECRET_CLIENT_SECRET : '';
    $v = $v === 'PASTE_FATSECRET_CLIENT_SECRET_HERE' ? '' : $v;
    fs_secrets($v);                              // from now on every message is scrubbed of it
    return $v;
}

/** Token scope from the config ('basic' when not set). Only letters, spaces and digits are kept. */
function fs_fat_scope() {
    fs_load_config();
    $scope = defined('FOODSCAN_FATSECRET_SCOPE') ? (string) FOODSCAN_FATSECRET_SCOPE : 'basic';
    $scope = trim((string) preg_replace('/[^a-z ]+/', '', strtolower($scope)));
    return $scope === '' ? 'basic' : $scope;
}

function fs_fat_configured() {
    return fs_fat_id() !== '' && fs_fat_secret() !== '';
}

/** Wraps one HTTP exchange; returns the fs_http_multi result for it. */
function fs_fat_http(array $req) {
    $r = fs_http_multi(['x' => $req]);
    return $r['x'];
}

/** The person-readable reason found in an error answer, or a short description of the HTTP failure. */
function fs_fat_error_text(array $http, $data) {
    if ($http['errno'] !== 0) return $http['errno'] === CURLE_TIMEOUT ? 'fatsecret did not answer in time.' : ('Network error: ' . $http['err']);
    if (is_array($data)) {
        // API error: {"error":{"code":21,"message":"..."}}; token error: {"error":"invalid_client", "error_description":"..."}
        if (isset($data['error']['message'])) return 'fatsecret error ' . ($data['error']['code'] ?? '') . ': ' . $data['error']['message'];
        if (isset($data['error']) && is_string($data['error'])) return 'fatsecret error: ' . $data['error'] . (isset($data['error_description']) ? ' - ' . $data['error_description'] : '');
    }
    return 'fatsecret answered HTTP ' . $http['http'] . ' with an unexpected body: ' . substr(trim(strip_tags($http['body'])), 0, 160);
}

function fs_fat_token_path() {
    return fs_cache_dir() . '/fatsecret-token.json';
}

/**
 * Returns a valid access token, from the cache file or newly requested.
 * Result: ['ok' => bool, 'token' => string, 'cached' => bool, 'error' => string, 'http' => int, 'ms' => int].
 */
function fs_fat_token($forceNew = false) {
    $id = fs_fat_id();
    $secret = fs_fat_secret();
    $scope = fs_fat_scope();
    if ($id === '' || $secret === '') return ['ok' => false, 'token' => '', 'cached' => false, 'error' => 'fatsecret keys are not set in api/config.php.', 'http' => 0, 'ms' => 0];
    $stamp = sha1($id . '|' . $scope);           // a cached token is only reused for the same key and scope
    $path = fs_fat_token_path();
    if (!$forceNew && is_file($path)) {
        $saved = json_decode((string) @file_get_contents($path), true);
        if (is_array($saved) && ($saved['stamp'] ?? '') === $stamp && ($saved['expires_at'] ?? 0) - FS_FAT_TOKEN_MARGIN > time() && !empty($saved['token'])) {
            fs_secrets($saved['token']);
            return ['ok' => true, 'token' => $saved['token'], 'cached' => true, 'error' => '', 'http' => 0, 'ms' => 0];
        }
    }
    $http = fs_fat_http([
        'url' => FS_FAT_TOKEN_URL,
        'headers' => ['Accept: application/json'],
        'post' => http_build_query(['grant_type' => 'client_credentials', 'scope' => $scope]),
        'userpwd' => $id . ':' . $secret,
    ]);
    $data = json_decode($http['body'], true);
    if ($http['errno'] !== 0 || $http['http'] !== 200 || !is_array($data) || empty($data['access_token'])) {
        return ['ok' => false, 'token' => '', 'cached' => false, 'error' => 'Token request failed. ' . fs_fat_error_text($http, $data), 'http' => $http['http'], 'ms' => $http['ms']];
    }
    $token = (string) $data['access_token'];
    fs_secrets($token);
    $expires = time() + (int) ($data['expires_in'] ?? 3600);
    if (is_dir(fs_cache_dir())) {
        $tmp = $path . '.' . bin2hex(random_bytes(4)) . '.tmp';
        if (@file_put_contents($tmp, json_encode(['stamp' => $stamp, 'token' => $token, 'expires_at' => $expires])) !== false && !@rename($tmp, $path)) @unlink($tmp);
    }
    return ['ok' => true, 'token' => $token, 'cached' => false, 'error' => '', 'http' => $http['http'], 'ms' => $http['ms']];
}

/**
 * Calls one fatsecret REST method with a bearer token. A rejected token is renewed once.
 * Result: ['ok' => bool, 'http' => int, 'ms' => int, 'data' => array|null, 'error' => string, 'retryable' => bool];
 * 'retryable' is false for errors another API version cannot fix (token, address, rate, network).
 */
function fs_fat_call($path, array $params) {
    $params['format'] = 'json';
    $url = FS_FAT_API . $path . '?' . http_build_query($params, '', '&', PHP_QUERY_RFC3986);
    $ms = 0;
    for ($attempt = 0; $attempt < 2; $attempt++) {
        $token = fs_fat_token($attempt === 1);
        $ms += $token['ms'];
        if (!$token['ok']) return ['ok' => false, 'http' => $token['http'], 'ms' => $ms, 'data' => null, 'error' => $token['error'], 'retryable' => false];
        $http = fs_fat_http(['url' => $url, 'headers' => ['Accept: application/json', 'Authorization: Bearer ' . $token['token']]]);
        $ms += $http['ms'];
        $data = json_decode($http['body'], true);
        $code = (int) ($data['error']['code'] ?? 0);
        if ($attempt === 0 && ($http['http'] === 401 || $code === 13)) continue;     // token expired or revoked: get a new one and retry
        $failed = $http['errno'] !== 0 || $http['http'] !== 200 || !is_array($data) || isset($data['error']);
        if ($failed) {
            $final = in_array($code, [13, 21, 14], true) || $http['http'] === 401 || $http['http'] === 429 || $http['errno'] !== 0 || $http['http'] >= 500;
            return ['ok' => false, 'http' => $http['http'], 'ms' => $ms, 'data' => is_array($data) ? $data : null, 'error' => fs_fat_error_text($http, $data), 'retryable' => !$final];
        }
        return ['ok' => true, 'http' => $http['http'], 'ms' => $ms, 'data' => $data, 'error' => '', 'retryable' => false];
    }
    return ['ok' => false, 'http' => 401, 'ms' => $ms, 'data' => null, 'error' => 'fatsecret rejected the access token twice.', 'retryable' => false];
}

/** fatsecret returns a single object where a list of one is expected; always give back a list. */
function fs_fat_list($value) {
    if ($value === null || $value === '' || $value === []) return [];
    if (is_array($value) && array_keys($value) !== range(0, count($value) - 1)) return [$value];
    return is_array($value) ? $value : [$value];
}

/** Calls a versioned method, trying older versions only when a version is refused. Adds 'version' and 'tried' to the result. */
function fs_fat_call_versions($pathBase, array $versions, array $params) {
    $tried = [];
    $result = null;
    foreach ($versions as $v) {
        $result = fs_fat_call($pathBase . '/' . $v, $params);
        $tried[] = $v . ($result['ok'] ? ' ok' : ' failed');
        if ($result['ok'] || !$result['retryable']) { $result['version'] = $v; break; }
        $result['version'] = $v;
    }
    $result['tried'] = $tried;
    return $result;
}

/** Search: ['ok','error','ms','http','version','foods' => list of raw food objects,'total' => int]. $type is 'brand', 'generic' or 'none'. */
function fs_fat_search($expression, $type = 'brand', $max = 50, $page = 0) {
    $params = ['search_expression' => $expression, 'max_results' => $max, 'page_number' => $page];
    if ($type === 'brand' || $type === 'generic') $params['food_type'] = $type;
    $r = fs_fat_call_versions('/foods/search', FS_FAT_SEARCH_VERSIONS, $params);
    $r['foods'] = [];
    $r['total'] = 0;
    if ($r['ok']) {
        $d = $r['data'];
        // v4 and v6 answer {foods_search: {results: {food}}}; older versions {foods: {food}}
        $list = $d['foods_search']['results']['food'] ?? $d['foods']['food'] ?? [];
        $r['foods'] = fs_fat_list($list);
        $r['total'] = (int) ($d['foods_search']['total_results'] ?? $d['foods']['total_results'] ?? count($r['foods']));
        unset($r['data']);
    }
    return $r;
}

/** One food with every serving: ['ok','error','ms','version','food' => the food as returned, with 'servings' as a plain list]. */
function fs_fat_food($foodId) {
    $params = ['food_id' => $foodId];
    // Optional extras exist only for Premier scopes; the Basic scope would refuse them
    if (strpos(fs_fat_scope(), 'premier') !== false) {
        $params += ['include_food_images' => 'true', 'include_food_attributes' => 'true', 'include_sub_categories' => 'true', 'flag_default_serving' => 'true'];
    }
    $r = fs_fat_call_versions('/food', FS_FAT_FOOD_VERSIONS, $params);
    $r['food'] = null;
    if ($r['ok']) {
        $food = $r['data']['food'] ?? null;
        if (!is_array($food)) {
            $r['ok'] = false;
            $r['error'] = 'fatsecret answered without a food object.';
        } else {
            $food['servings'] = fs_fat_list($food['servings']['serving'] ?? $food['servings'] ?? []);
            $r['food'] = $food;
        }
        unset($r['data']);
    }
    return $r;
}

/** The list-row summary of a food: names, link and its default serving's headline numbers. */
function fs_fat_summary(array $food) {
    $servings = fs_fat_list($food['servings']['serving'] ?? $food['servings'] ?? []);
    $pick = null;
    foreach ($servings as $s) if (($s['is_default'] ?? '') === '1') { $pick = $s; break; }
    if ($pick === null) foreach ($servings as $s) if (($s['serving_id'] ?? '') !== '0') { $pick = $s; break; }
    if ($pick === null && $servings) $pick = $servings[0];
    return [
        'food_id' => (string) ($food['food_id'] ?? ''),
        'food_name' => (string) ($food['food_name'] ?? ''),
        'brand_name' => (string) ($food['brand_name'] ?? ''),
        'food_type' => (string) ($food['food_type'] ?? ''),
        'food_url' => (string) ($food['food_url'] ?? ''),
        'serving' => $pick === null ? null : [
            'description' => (string) ($pick['serving_description'] ?? ''),
            'calories' => $pick['calories'] ?? null,
            'fat' => $pick['fat'] ?? null,
            'carbohydrate' => $pick['carbohydrate'] ?? null,
            'protein' => $pick['protein'] ?? null,
        ],
        'serving_count' => count($servings),
    ];
}

/**
 * Runs the typed text through the search variants, scores every returned item against it and returns
 * ['ok','error','variants' => per-variant report,'results' => ranked summaries].
 * Stops early once enough full matches are found; at most four searches are made.
 */
function fs_fat_restaurant_search($query, $type) {
    $variants = fs_rs_variants($query);
    $wordCount = fs_rs_word_count($query);
    $found = [];                     // food_id => summary with score
    $report = [];
    $started = microtime(true);
    $firstError = '';
    $okCount = 0;
    foreach ($variants as $i => $variant) {
        if ((microtime(true) - $started) > 20) { $report[] = ['expr' => $variant['expr'], 'why' => $variant['why'], 'skipped' => 'time budget used']; continue; }
        $r = fs_fat_search($variant['expr'], $type);
        $row = ['expr' => $variant['expr'], 'why' => $variant['why'], 'http' => $r['http'], 'ms' => $r['ms'], 'version' => $r['version'] ?? '', 'returned' => count($r['foods']), 'total' => $r['total']];
        if (!$r['ok']) {
            $row['error'] = $r['error'];
            $firstError = $firstError ?: $r['error'];
            $report[] = $row;
            if (!$r['retryable']) break;               // token, address or rate problem: the next variant would fail the same way
            continue;
        }
        $okCount++;
        $kept = 0;
        foreach ($r['foods'] as $food) {
            if (!is_array($food)) continue;
            $summary = fs_fat_summary($food);
            if ($summary['food_id'] === '') continue;
            $m = fs_rs_score($query, $summary['brand_name'], $summary['food_name']);
            if (!fs_rs_keep($m['coverage'], $wordCount)) continue;
            $kept++;
            $summary['score'] = $m['score'];
            $summary['exact'] = $m['exact'];
            $summary['found_by'] = $variant['why'];
            if (!isset($found[$summary['food_id']]) || $found[$summary['food_id']]['score'] < $summary['score']) $found[$summary['food_id']] = $summary;
        }
        $row['kept'] = $kept;
        $report[] = $row;
        $exact = 0;
        foreach ($found as $f) if ($f['exact']) $exact++;
        if ($exact >= 8) break;                        // enough close matches: skip the broader searches
    }
    $results = array_values($found);
    usort($results, function ($a, $b) {
        return [$b['score'], $a['brand_name'], $a['food_name']] <=> [$a['score'], $b['brand_name'], $b['food_name']];
    });
    return [
        'ok' => $okCount > 0 || !$variants,
        'error' => $okCount > 0 ? '' : ($firstError ?: 'Nothing to search for.'),
        'variants' => $report,
        'results' => array_slice($results, 0, 60),
    ];
}
