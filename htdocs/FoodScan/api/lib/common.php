<?php
// FoodScan shared server helpers: configuration, key redaction, JSON output, parallel HTTP.
// Included by diag.php, lookup.php and restaurant.php. Nothing here prints the USDA key or FatSecret credentials.

const FS_VERSION = '0.3';
const FS_CONNECT_TIMEOUT = 4;     // seconds to open a connection
const FS_TOTAL_TIMEOUT = 10;      // seconds for one request in total
const CURLE_TIMEOUT = 28;         // curl error number for "operation timed out"

/** Loads api/config.php once when it exists (the constants stay undefined otherwise). */
function fs_load_config() {
    static $loaded = false;
    if ($loaded) return;
    $loaded = true;
    if (defined('FOODSCAN_USDA_API_KEY')) return;      // already defined (tests): leave the file alone
    $path = dirname(__DIR__) . '/config.php';
    if (is_file($path)) require_once $path;
}

/** Returns the configured USDA key, or '' when it is missing or still the placeholder. */
function fs_usda_key() {
    fs_load_config();
    if (!defined('FOODSCAN_USDA_API_KEY')) return '';
    $key = (string) FOODSCAN_USDA_API_KEY;
    return ($key === '' || $key === 'PASTE_YOUR_USDA_KEY_HERE') ? '' : $key;
}

/** Returns the contact string for the Open Food Facts User-Agent. */
function fs_off_contact() {
    fs_load_config();
    return defined('FOODSCAN_OFF_CONTACT') ? (string) FOODSCAN_OFF_CONTACT : 'OWNER_EMAIL';
}

/** The User-Agent sent to Open Food Facts. */
function fs_off_user_agent() {
    return 'FoodScanPOC/0.1 (' . fs_off_contact() . ')';
}

/**
 * Registers a secret value (FatSecret client secret or access token) so fs_redact removes it from any
 * text. Returns the list of registered secrets when called without an argument.
 */
function fs_secrets($add = null) {
    static $list = [];
    if ($add !== null && (string) $add !== '' && !in_array((string) $add, $list, true)) $list[] = (string) $add;
    return $list;
}

/** Removes every known secret (USDA key, FatSecret secret and token; plain and URL-encoded) from text before it is returned or stored. */
function fs_redact($text) {
    $text = (string) $text;
    $secrets = fs_secrets();
    $key = fs_usda_key();
    if ($key !== '') $secrets[] = $key;
    foreach ($secrets as $secret) {
        $text = str_replace([$secret, rawurlencode($secret), urlencode($secret)], '[key hidden]', $text);
    }
    return $text;
}

/** Encodes a payload as JSON with the key stripped as a last line of defense. */
function fs_json($payload) {
    return fs_redact(json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE | JSON_PARTIAL_OUTPUT_ON_ERROR));
}

/** Sends JSON and ends the request. */
function fs_respond($payload, $status = 200) {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo fs_json($payload);
    exit;
}

/** Sets the common JSON endpoint headers and silences PHP warnings so output stays valid JSON. */
function fs_json_endpoint_setup() {
    ini_set('display_errors', '0');
    error_reporting(0);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
}

/** Rounds to 6 significant digits so unit conversions do not leak float noise (0.07500000000000001). */
function fs_clean_num($value) {
    if ($value === null) return null;
    return (float) sprintf('%.6g', (float) $value);
}

/**
 * Runs the given requests in parallel with curl_multi. $requests is key => ['url'=>, 'headers'=>[]].
 * Returns key => ['http'=>int, 'ms'=>int, 'body'=>string, 'err'=>string, 'errno'=>int, 'retried'=>int].
 * Timeouts and 5xx answers are retried once.
 */
function fs_http_multi(array $requests) {
    $results = fs_http_multi_once($requests);
    $retry = [];
    foreach ($results as $key => $r) {
        if ($r['errno'] === CURLE_TIMEOUT || ($r['http'] >= 500 && $r['http'] < 600)) $retry[$key] = $requests[$key];
    }
    if ($retry) {
        $second = fs_http_multi_once($retry);
        foreach ($second as $key => $r) {
            $r['retried'] = 1;
            $r['ms'] += $results[$key]['ms'];
            $results[$key] = $r;
        }
    }
    return $results;
}

/** Builds one configured cURL handle (TLS verification on). */
function fs_curl_handle(array $req) {
    $ch = curl_init($req['url']);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 3,
        CURLOPT_CONNECTTIMEOUT => FS_CONNECT_TIMEOUT,
        CURLOPT_TIMEOUT => FS_TOTAL_TIMEOUT,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_HTTPHEADER => $req['headers'] ?? [],
        CURLOPT_ENCODING => '',
    ]);
    // Optional POST body (token requests) and HTTP Basic credentials
    if (isset($req['post'])) {
        curl_setopt($ch, CURLOPT_POST, true);
        curl_setopt($ch, CURLOPT_POSTFIELDS, $req['post']);
    }
    if (isset($req['userpwd'])) curl_setopt($ch, CURLOPT_USERPWD, $req['userpwd']);
    return $ch;
}

/** Reads the result fields from a finished handle (and the body, which differs between multi and single use). */
function fs_curl_result($ch, $body) {
    return [
        'http' => (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE),
        'ms' => (int) round(curl_getinfo($ch, CURLINFO_TOTAL_TIME) * 1000),
        'body' => is_string($body) ? $body : '',
        'err' => fs_redact(curl_error($ch)),
        'errno' => curl_errno($ch),
        'retried' => 0,
    ];
}

/** True when this host allows the curl_multi functions (some free hosts disable them). */
function fs_multi_available() {
    return function_exists('curl_multi_init') && function_exists('curl_multi_exec')
        && function_exists('curl_multi_add_handle') && function_exists('curl_multi_select')
        && function_exists('curl_multi_getcontent') && function_exists('curl_multi_remove_handle')
        && function_exists('curl_multi_close');
}

/** One round of requests without retry: in parallel when curl_multi is available, one after another otherwise. */
function fs_http_multi_once(array $requests) {
    if (!fs_multi_available()) return fs_http_sequential($requests);
    $mh = curl_multi_init();
    $handles = [];
    foreach ($requests as $key => $req) {
        $ch = fs_curl_handle($req);
        curl_multi_add_handle($mh, $ch);
        $handles[$key] = $ch;
    }
    $active = 0;
    do {
        $status = curl_multi_exec($mh, $active);
        if ($active) curl_multi_select($mh, 1.0);
    } while ($active && $status === CURLM_OK);

    $results = [];
    foreach ($handles as $key => $ch) {
        $results[$key] = fs_curl_result($ch, curl_multi_getcontent($ch));
        curl_multi_remove_handle($mh, $ch);
        curl_close($ch);
    }
    curl_multi_close($mh);
    return $results;
}

/** Fallback for hosts without curl_multi: the same requests, run one at a time with curl_exec. */
function fs_http_sequential(array $requests) {
    $results = [];
    foreach ($requests as $key => $req) {
        $ch = fs_curl_handle($req);
        $body = curl_exec($ch);
        $results[$key] = fs_curl_result($ch, $body === false ? '' : $body);
        curl_close($ch);
    }
    return $results;
}
