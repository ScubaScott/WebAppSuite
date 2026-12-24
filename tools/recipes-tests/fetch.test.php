<?php
// Tests for api/recipes-fetch.php with a fake resolver and transport (dev tool, never deployed).
//   php tools/recipes-tests/fetch.test.php
require __DIR__ . '/../../htdocs/api/recipes-fetch.php';

$passed = 0;
$failed = 0;
function check($cond, $msg) {
    global $passed, $failed;
    if ($cond) { $passed++; } else { $failed++; echo "FAIL - $msg\n"; }
}

$dns = ['good.example' => ['93.184.216.34'], 'inside.example' => ['10.0.0.5'], 'mixed.example' => ['93.184.216.34', '127.0.0.1']];
$resolver = function ($host) use ($dns) { return $dns[$host] ?? []; };
$run = function ($url, array $pages = []) use ($resolver) {
    return recipesFetch($url, ['resolver' => $resolver, 'transport' => function ($t) use ($pages) {
        return ($pages[$t['url']] ?? []) + ['status' => 200, 'location' => '', 'body' => 'page', 'error' => ''];
    }]);
};

foreach (['127.0.0.1', '10.1.1.1', '192.168.1.1', '172.16.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1'] as $ip) {
    check(!recipesPublicIp($ip), "$ip is refused");
}
check(recipesPublicIp('8.8.8.8'), 'a public address is allowed');
check($run('https://good.example/a')['ok'], 'a public page is fetched');
foreach (['ftp://good.example/', 'file:///etc/passwd', 'https://user:pw@good.example/', 'https://good.example:8080/',
          'https://inside.example/', 'https://mixed.example/', 'http://127.0.0.1/', 'http://2130706433/', 'http://[::1]/',
          'https://nowhere.example/', "https://good.example/\r\nX: 1"] as $url) {
    check(!$run($url)['ok'], 'refused: ' . json_encode($url));
}
$r = $run('https://good.example/a', ['https://good.example/a' => ['status' => 302, 'location' => '/b']]);
check($r['ok'] && $r['url'] === 'https://good.example/b', 'a relative redirect is followed');
$r = $run('https://good.example/a', ['https://good.example/a' => ['status' => 301, 'location' => 'http://inside.example/x']]);
check(!$r['ok'] && $r['body'] === '', 'a redirect to a private address is refused');
$r = $run('https://good.example/a', ['https://good.example/a' => ['status' => 302, 'location' => 'https://good.example/a']]);
check($r['error'] === 'Too many redirects.', 'a redirect loop stops');
check($run('https://good.example/a', ['https://good.example/a' => ['status' => 403]])['status'] === 403, 'a blocked page reports its status');

echo "$passed passed, $failed failed\n";
exit($failed ? 1 : 0);
