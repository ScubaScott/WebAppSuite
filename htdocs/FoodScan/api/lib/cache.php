<?php
// FoodScan file cache and request counter. Everything lives in FoodScan/cache/ (web access denied by .htaccess).
// One JSON file per GTIN-14 holds each source's result separately, so a failed source is simply
// fetched again while the other source's good result is reused. File names come only from validated digits.

const FS_TTL_FOUND = 2592000;        // 30 days: found
const FS_TTL_SHORT = 86400;          // 1 day: not found, and found without nutrition (data may be added)
const FS_RATE_LIMIT = 30;            // lookups per minute per visitor IP

/** The cache folder (FoodScan/cache). */
function fs_cache_dir() {
    return dirname(__DIR__, 2) . '/cache';
}

/** Path of the cache file for a GTIN-14, or null when the value is not exactly 14 digits. */
function fs_cache_path($gtin14) {
    return preg_match('/^\d{14}$/', (string) $gtin14) ? fs_cache_dir() . '/' . $gtin14 . '.json' : null;
}

/** How long a source result may be cached, in seconds. Errors, timeouts and rate limits are never cached. */
function fs_cache_ttl($status) {
    if ($status === 'found') return FS_TTL_FOUND;
    if ($status === 'not_found' || $status === 'found_no_nutrition') return FS_TTL_SHORT;
    return 0;
}

/** Reads the cache file and returns its decoded content, or an empty structure. */
function fs_cache_load($gtin14) {
    $path = fs_cache_path($gtin14);
    if ($path === null || !is_file($path)) return ['gtin14' => $gtin14, 'sources' => []];
    $data = json_decode((string) @file_get_contents($path), true);
    return (is_array($data) && isset($data['sources']) && is_array($data['sources'])) ? $data : ['gtin14' => $gtin14, 'sources' => []];
}

/**
 * Returns the still-valid cached source results as key => result (with 'cached_at' added).
 */
function fs_cache_read($gtin14, $now) {
    $data = fs_cache_load($gtin14);
    $valid = [];
    foreach ($data['sources'] as $name => $entry) {
        if (!isset($entry['cached_at'], $entry['result']['status'])) continue;
        $ttl = fs_cache_ttl($entry['result']['status']);
        if ($ttl > 0 && ($entry['cached_at'] + $ttl) > $now) {
            $result = $entry['result'];
            $result['cached_at'] = (int) $entry['cached_at'];
            $valid[$name] = $result;
        }
    }
    return $valid;
}

/**
 * Stores the cacheable results from $sources (key => result) into the GTIN-14 file, keeping other
 * sources already stored. The write is atomic (temporary file, then rename). Failures are ignored:
 * a broken cache must never break a lookup.
 */
function fs_cache_write($gtin14, array $sources, $now) {
    $path = fs_cache_path($gtin14);
    if ($path === null || !is_dir(fs_cache_dir())) return false;
    $data = fs_cache_load($gtin14);
    $changed = false;
    foreach ($sources as $name => $result) {
        if (fs_cache_ttl($result['status'] ?? '') > 0) {
            $data['sources'][$name] = ['cached_at' => (int) $now, 'result' => $result];
            $changed = true;
        }
    }
    if (!$changed) return false;
    $data['gtin14'] = $gtin14;
    $json = fs_json($data);
    $tmp = $path . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (@file_put_contents($tmp, $json) === false) return false;
    if (!@rename($tmp, $path)) {
        @unlink($tmp);
        return false;
    }
    return true;
}

/**
 * Counts one lookup for this visitor in the current minute. Returns true while the visitor is within
 * FS_RATE_LIMIT, false once over. The counter is a tiny file per visitor, locked while it is updated.
 */
function fs_rate_limit_allow($ip, $now, $limit = FS_RATE_LIMIT) {
    $dir = fs_cache_dir();
    if (!is_dir($dir)) return true;                       // no writable place to count: do not block
    $file = $dir . '/rl-' . sha1((string) $ip) . '.json';
    $handle = @fopen($file, 'c+');
    if ($handle === false) return true;
    $allowed = true;
    if (flock($handle, LOCK_EX)) {
        $state = json_decode((string) stream_get_contents($handle), true);
        $window = (int) floor($now / 60);
        if (!is_array($state) || ($state['w'] ?? null) !== $window) $state = ['w' => $window, 'n' => 0];
        $state['n']++;
        $allowed = $state['n'] <= $limit;
        ftruncate($handle, 0);
        rewind($handle);
        fwrite($handle, json_encode($state));
        fflush($handle);
        flock($handle, LOCK_UN);
    }
    fclose($handle);
    // Occasionally remove counters from earlier hours so the folder stays small.
    if (random_int(1, 50) === 1) {
        foreach (glob($dir . '/rl-*.json') ?: [] as $old) {
            if (@filemtime($old) < $now - 3600) @unlink($old);
        }
    }
    return $allowed;
}
