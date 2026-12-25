<?php
// WebAppSuite Recipes guarded page fetch
// Fetches a public web page for the Recipes app. Only http and https on their normal ports, only public IPv4
// addresses (the checked address is pinned for the connection), every redirect checked again, size and time capped.

$RECIPES_FETCH_VERSION = '1.1';

const RECIPES_FETCH_MAX_BYTES = 3145728;      // 3 MB per page
const RECIPES_FETCH_MAX_REDIRECTS = 5;
const RECIPES_FETCH_TIMEOUT = 10;             // seconds per request
const RECIPES_FETCH_AGENT = 'Mozilla/5.0 (compatible; RecipeImport/1.0)';

/** True when the address is a public one the server may connect to. */
function recipesPublicIp($ip) {
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4 | FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
        return false;
    }
    $n = ip2long($ip);
    // Ranges the PHP flags let through: carrier-grade NAT, benchmarking, multicast and above
    foreach ([['100.64.0.0', 10], ['198.18.0.0', 15], ['192.0.0.0', 24], ['224.0.0.0', 3]] as $range) {
        $mask = -1 << (32 - $range[1]);
        if (($n & $mask) === (ip2long($range[0]) & $mask)) {
            return false;
        }
    }
    return true;
}

/**
 * Checks a link and resolves its host.
 *
 * @return array ['url', 'host', 'port', 'ip'] or ['error' => message]
 */
function recipesCheckUrl($url, callable $resolver) {
    if (!is_string($url) || strlen($url) > 2000 || preg_match('/[\x00-\x20]/', $url)) {
        return ['error' => 'That is not a web address.'];
    }
    $p = parse_url($url);
    $scheme = strtolower($p['scheme'] ?? '');
    $host = strtolower($p['host'] ?? '');
    if (($scheme !== 'http' && $scheme !== 'https') || $host === '' || isset($p['user']) || isset($p['pass'])
        || !preg_match('/^[a-z0-9]([a-z0-9\-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9\-]*[a-z0-9])?)+$/', $host)) {
        return ['error' => 'That is not a web address.'];
    }
    $port = $p['port'] ?? ($scheme === 'https' ? 443 : 80);
    if ($port !== ($scheme === 'https' ? 443 : 80)) {
        return ['error' => 'Only normal web ports are allowed.'];
    }
    $ips = preg_match('/^[0-9.]+$/', $host) ? [$host] : $resolver($host);
    if (!$ips) {
        return ['error' => 'The site could not be found.'];
    }
    foreach ($ips as $ip) {
        if (!recipesPublicIp($ip)) {
            return ['error' => 'That address is not allowed.'];
        }
    }
    return ['url' => $url, 'host' => $host, 'port' => $port, 'ip' => $ips[0]];
}

/** The absolute form of a Location header. */
function recipesResolveLocation($base, $location) {
    if (preg_match('/^https?:\/\//i', $location)) {
        return $location;
    }
    $p = parse_url($base);
    if (strpos($location, '//') === 0) {
        return $p['scheme'] . ':' . $location;
    }
    $root = $p['scheme'] . '://' . $p['host'];
    if (strpos($location, '/') === 0) {
        return $root . $location;
    }
    $dir = preg_replace('/[^\/]*$/', '', $p['path'] ?? '/');
    return $root . $dir . $location;
}

/** One request without following redirects, connected to the checked address. */
function recipesCurlTransport(array $target) {
    $limit = $target['maxBytes'] ?? RECIPES_FETCH_MAX_BYTES;
    $body = '';
    $location = '';
    $tooBig = false;
    $ch = curl_init($target['url']);
    curl_setopt_array($ch, [
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_RESOLVE => [$target['host'] . ':' . $target['port'] . ':' . $target['ip']],
        CURLOPT_IPRESOLVE => CURL_IPRESOLVE_V4,
        CURLOPT_PROXY => '',
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_TIMEOUT => RECIPES_FETCH_TIMEOUT,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_ENCODING => '',
        CURLOPT_USERAGENT => RECIPES_FETCH_AGENT,
        CURLOPT_HTTPHEADER => ['Accept: text/html,application/xhtml+xml,image/*'],
        CURLOPT_HEADERFUNCTION => function ($ch, $line) use (&$location) {
            if (stripos($line, 'Location:') === 0) {
                $location = trim(substr($line, 9));
            }
            return strlen($line);
        },
        CURLOPT_WRITEFUNCTION => function ($ch, $chunk) use (&$body, &$tooBig, $limit) {
            if (strlen($body) + strlen($chunk) > $limit) {
                $tooBig = true;
                return 0;
            }
            $body .= $chunk;
            return strlen($chunk);
        },
    ]);
    curl_exec($ch);
    $error = $tooBig ? 'The page is too large.' : (curl_errno($ch) ? curl_error($ch) : '');
    $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    return ['status' => $status, 'location' => $location, 'body' => $body, 'error' => $error];
}

/**
 * Fetches a page. $opts may replace 'resolver' (host => IPv4 list) and 'transport' for tests.
 *
 * @return array ['ok', 'status', 'body', 'url', 'error', 'ms']
 */
function recipesFetch($url, array $opts = []) {
    $resolver = $opts['resolver'] ?? function ($host) { return gethostbynamel($host) ?: []; };
    $transport = $opts['transport'] ?? 'recipesCurlTransport';
    $started = microtime(true);
    $done = function ($ok, $status, $body, $error) use (&$url, $started) {
        return ['ok' => $ok, 'status' => $status, 'body' => $body, 'url' => $url, 'error' => $error,
                'ms' => (int) round((microtime(true) - $started) * 1000)];
    };
    for ($hop = 0; $hop <= RECIPES_FETCH_MAX_REDIRECTS; $hop++) {
        $target = recipesCheckUrl($url, $resolver);
        if (isset($target['error'])) {
            return $done(false, 0, '', $target['error']);
        }
        $res = $transport($target + ['maxBytes' => $opts['maxBytes'] ?? RECIPES_FETCH_MAX_BYTES]);
        if ($res['error'] !== '') {
            return $done(false, $res['status'], '', $res['error']);
        }
        if ($res['status'] >= 300 && $res['status'] < 400 && $res['location'] !== '') {
            $url = recipesResolveLocation($url, $res['location']);
            continue;
        }
        $ok = $res['status'] >= 200 && $res['status'] < 300;
        return $done($ok, $res['status'], $res['body'], $ok ? '' : 'The site answered ' . $res['status'] . '.');
    }
    return $done(false, 0, '', 'Too many redirects.');
}
