<?php
// FoodScan lookup orchestration. Queries Open Food Facts and USDA (in parallel where possible) through
// an injected HTTP function, so tests can supply saved responses instead of calling the network.

require_once __DIR__ . '/common.php';
require_once __DIR__ . '/gtin.php';
require_once __DIR__ . '/off.php';
require_once __DIR__ . '/usda.php';

const FS_LOOKUP_BUDGET = 18;       // seconds; no new USDA request starts after this (the host stops scripts at 30 s)

/** Adds timing fields to a finished source result. */
function fs_finish_source(array $result, $ms, $retried, $queries = null) {
    $result['ms'] = (int) $ms;
    $result['retried'] = (int) $retried;
    if ($queries !== null) $result['queries'] = $queries;
    return $result;
}

/**
 * Runs the USDA lookup: tries each candidate code until a search has an exact UPC match, then fetches the
 * detail record. $first is the already-completed first search response.
 */
function fs_usda_run($gtin14, array $candidates, $key, array $first, callable $multi, $startedAt) {
    $ms = $first['ms'];
    $retried = $first['retried'];
    $queries = 1;
    $cur = $first;
    $index = 0;
    while (true) {
        $problem = fs_usda_transport_problem($cur['http'], $cur['err'], $cur['errno']);
        if ($problem) return fs_finish_source($problem, $ms, $retried, $queries);
        $pick = fs_usda_pick_match($cur['http'], $cur['body'], $gtin14);
        if (isset($pick['error'])) return fs_finish_source($pick['error'], $ms, $retried, $queries);
        if ($pick['record'] !== null) break;
        $index++;
        if ($index >= count($candidates)) {
            $nf = ['status' => 'not_found', 'http' => $cur['http'], 'message' => 'No exact UPC match in USDA FoodData Central.', 'warnings' => []];
            return fs_finish_source($nf, $ms, $retried, $queries);
        }
        if (microtime(true) - $startedAt > FS_LOOKUP_BUDGET) {
            return fs_finish_source(fs_usda_fail('timeout', $cur['http'], 'USDA lookup ran out of time before every code format was tried.'), $ms, $retried, $queries);
        }
        $res = $multi(['usda' => fs_usda_search_request($candidates[$index], $key)]);
        $cur = $res['usda'];
        $ms += $cur['ms'];
        $retried += $cur['retried'];
        $queries++;
    }

    $res = $multi(['detail' => fs_usda_detail_request($pick['record']['fdcId'] ?? '', $key)]);
    $detail = $res['detail'];
    $ms += $detail['ms'];
    $retried += $detail['retried'];
    $queries++;
    $problem = fs_usda_transport_problem($detail['http'], $detail['err'], $detail['errno']);
    if ($problem) return fs_finish_source($problem, $ms, $retried, $queries);
    $mapped = fs_usda_map_detail($detail['http'], $detail['body'], $pick['record'], $pick['matches']);
    return fs_finish_source($mapped, $ms, $retried, $queries);
}

/**
 * Looks one normalized code up in the wanted sources ('off', 'usda'). $multi is the HTTP function
 * (fs_http_multi in production): it takes key => request and returns key => response.
 * One source failing never hides the other. Returns source key => source result.
 */
function fs_lookup_sources(array $norm, array $want, callable $multi) {
    $startedAt = microtime(true);
    $out = [];
    $requests = [];
    $gtin14 = $norm['gtin14'];
    $candidates = fs_usda_candidates($gtin14);
    $key = fs_usda_key();

    if (in_array('off', $want, true)) $requests['off'] = fs_off_request(fs_off_code($gtin14));
    if (in_array('usda', $want, true)) {
        if ($key === '') {
            $out['usda'] = fs_finish_source(fs_usda_fail('error', 0, 'The USDA API key is not set on the server (api/config.php).'), 0, 0, 0);
        } else {
            $requests['usda'] = fs_usda_search_request($candidates[0], $key);
        }
    }

    $responses = $requests ? $multi($requests) : [];
    if (isset($responses['off'])) {
        $r = $responses['off'];
        $out['off'] = fs_finish_source(fs_off_map($r['http'], $r['body'], $r['err'], $r['errno']), $r['ms'], $r['retried']);
    }
    if (isset($responses['usda'])) {
        $out['usda'] = fs_usda_run($gtin14, $candidates, $key, $responses['usda'], $multi, $startedAt);
    }
    return $out;
}
