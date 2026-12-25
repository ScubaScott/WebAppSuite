<?php
// WebAppSuite Recipes website import
// Fetches a recipe page or its picture for a signed-in profile; the phone reads the recipe out of it.
// Actions: page (GET u) -> { url, html }, image (GET u) -> the picture. Limited to RECIPES_IMPORT_PER_HOUR fetches.

$API_VERSION = '1.0';

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/recipes-fetch.php';

const RECIPES_IMPORT_PER_HOUR = 80;
const RECIPES_IMAGE_MAX_BYTES = 8388608;      // 8 MB; the phone shrinks it

ini_set('display_errors', '0');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function importSend($status, $body) {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($body, JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function importFail($status, $error) {
    importSend($status, ['success' => false, 'error' => $error]);
}

$pdo = getDbConnection();
if (!$pdo) {
    importFail(503, 'Database service unavailable.');
}
$user = authenticateUser($pdo, getAuthToken());
if (!$user) {
    importFail(401, 'Sign in to import from a link.');
}
if (!function_exists('curl_init')) {
    importFail(500, 'This server cannot fetch pages.');
}

$action = (string) ($_GET['action'] ?? '');
if ($action !== 'page' && $action !== 'image') {
    importFail(400, 'Invalid action request.');
}

try {
    $pdo->exec('CREATE TABLE IF NOT EXISTS recipes_fetch_log (user_id INT UNSIGNED NOT NULL, fetched_at INT UNSIGNED NOT NULL)');
    $pdo->prepare('DELETE FROM recipes_fetch_log WHERE fetched_at < ?')->execute([time() - 3600]);
    $count = $pdo->prepare('SELECT COUNT(*) FROM recipes_fetch_log WHERE user_id = ?');
    $count->execute([(int) $user['id']]);
    if ((int) $count->fetchColumn() >= RECIPES_IMPORT_PER_HOUR) {
        importFail(429, 'Too many imports in the last hour. Try again later, or use Paste text.');
    }
    $pdo->prepare('INSERT INTO recipes_fetch_log (user_id, fetched_at) VALUES (?, ?)')->execute([(int) $user['id'], time()]);
} catch (PDOException $e) {
    error_log('recipes import limit failed: ' . $e->getMessage());
    importFail(500, 'The server could not complete that.');
}

$r = recipesFetch((string) ($_GET['u'] ?? ''), $action === 'image' ? ['maxBytes' => RECIPES_IMAGE_MAX_BYTES] : []);
if (!$r['ok']) {
    $blocked = in_array($r['status'], [401, 403, 429, 503], true);
    importFail(502, $blocked ? 'That site does not allow the app to read it. Copy the recipe text and use Paste text.' : $r['error']);
}

if ($action === 'image') {
    // Pass on only real pictures, judged by their first bytes
    $head = substr($r['body'], 0, 12);
    $type = strncmp($head, "\xFF\xD8\xFF", 3) === 0 ? 'jpeg'
        : (strncmp($head, "\x89PNG", 4) === 0 ? 'png'
        : (strncmp($head, 'GIF8', 4) === 0 ? 'gif'
        : (strncmp($head, 'RIFF', 4) === 0 && substr($head, 8, 4) === 'WEBP' ? 'webp' : '')));
    if ($type === '') {
        importFail(415, 'That is not a picture.');
    }
    header('Content-Type: image/' . $type);
    echo $r['body'];
    exit;
}

// Drop what the phone does not read (scripts other than recipe data, styles, drawings) to keep the answer small
$html = preg_replace_callback('#<(script|style|svg|noscript|iframe)\b([^>]*)>.*?</\1\s*>#is', function ($m) {
    return stripos($m[2], 'ld+json') !== false ? $m[0] : '';
}, $r['body']);
$html = $html === null ? $r['body'] : $html;
if (function_exists('mb_check_encoding') && !mb_check_encoding($html, 'UTF-8')) {
    $html = mb_convert_encoding($html, 'UTF-8', 'Windows-1252');
}
importSend(200, ['success' => true, 'url' => $r['url'], 'html' => $html]);
