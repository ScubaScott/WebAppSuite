<?php
// FoodScan host check: needs no other file, so it works even when the rest of api/ is broken.
// GET api/ping.php -> JSON with the PHP version, disabled functions, whether the key is set (never its value),
// and the size and checksum of every file in api/ and api/lib/ so a damaged or partial upload shows up.
ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

$files = [];
foreach (['', 'lib/'] as $sub) {
    foreach (glob(__DIR__ . '/' . $sub . '*.php') ?: [] as $path) {
        $name = $sub . basename($path);
        if ($name === 'config.php') continue;                       // never read the real configuration
        $files[$name] = ['bytes' => filesize($path), 'md5' => md5_file($path)];
    }
}
ksort($files);

$configPath = __DIR__ . '/config.php';
echo json_encode([
    'ok' => true,
    'php_version' => PHP_VERSION,
    'sapi' => PHP_SAPI,
    'curl' => extension_loaded('curl'),
    'curl_multi_functions' => function_exists('curl_multi_init'),
    'disabled_functions' => array_values(array_filter(array_map('trim', explode(',', (string) ini_get('disable_functions'))))),
    'config_file_present' => is_file($configPath),
    'cache_dir_writable' => is_dir(dirname(__DIR__) . '/cache') && is_writable(dirname(__DIR__) . '/cache'),
    'files' => $files,
], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
