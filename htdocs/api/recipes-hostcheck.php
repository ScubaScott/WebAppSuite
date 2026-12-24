<?php
// WebAppSuite Recipes host check (Admin only)
// Reports whether this server can read popular recipe sites and how large the database is.

$API_VERSION = '1.0';

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/recipes-fetch.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

// One public recipe page per site
const RECIPES_CHECK_SITES = [
    'https://www.allrecipes.com/recipe/10813/best-chocolate-chip-cookies/',
    'https://www.foodnetwork.com/recipes/alton-brown/baked-macaroni-and-cheese-recipe-1939524',
    'https://www.bbcgoodfood.com/recipes/easy-chocolate-cake',
    'https://www.simplyrecipes.com/recipes/homemade_pizza/',
    'https://sallysbakingaddiction.com/chewy-chocolate-chip-cookies/',
    'https://www.budgetbytes.com/basic-chili/',
    'https://www.kingarthurbaking.com/recipes/classic-sandwich-bread-recipe',
    'https://www.recipetineats.com/chicken-stir-fry/',
    'https://www.tasteofhome.com/recipes/favorite-chicken-potpie/',
    'https://pinchofyum.com/the-best-soft-chocolate-chip-cookies',
];

function checkFail($status, $error) {
    http_response_code($status);
    echo json_encode(['success' => false, 'error' => $error]);
    exit;
}

$pdo = getDbConnection();
if (!$pdo) {
    checkFail(503, 'Database service unavailable.');
}
$user = authenticateUser($pdo, getAuthToken());
if (!$user) {
    checkFail(401, 'Sign in on the launcher first.');
}
if (!in_array('admin', getUserGroups($pdo, $user), true)) {
    checkFail(403, 'Admin access required.');
}

/** Summarizes one fetch: did the page arrive and does it carry recipe data. */
function checkSite($url) {
    if (!function_exists('curl_init')) {
        checkFail(500, 'This server has no cURL extension.');
    }
    $r = recipesFetch($url);
    return [
        'success' => true,
        'url' => $url,
        'ok' => $r['ok'],
        'status' => $r['status'],
        'kb' => (int) round(strlen($r['body']) / 1024),
        'ms' => $r['ms'],
        'recipeData' => (bool) preg_match('/"@type"\s*:\s*(\[\s*)?"Recipe"|itemtype=["\']https?:\/\/schema\.org\/Recipe/i', $r['body']),
        'error' => $r['error'],
    ];
}

$action = $_GET['action'] ?? '';

if ($action === 'sites') {
    echo json_encode(['success' => true, 'sites' => RECIPES_CHECK_SITES]);
} elseif ($action === 'site') {
    $i = (int) ($_GET['i'] ?? -1);
    if (!isset(RECIPES_CHECK_SITES[$i])) {
        checkFail(400, 'Unknown site.');
    }
    echo json_encode(checkSite(RECIPES_CHECK_SITES[$i]));
} elseif ($action === 'url') {
    echo json_encode(checkSite((string) ($_GET['u'] ?? '')));
} elseif ($action === 'space') {
    try {
        $tables = $pdo->query('SELECT table_name AS name, COALESCE(data_length + index_length, 0) AS bytes
                               FROM information_schema.tables WHERE table_schema = DATABASE()
                               ORDER BY bytes DESC')->fetchAll();
        $packet = $pdo->query("SHOW VARIABLES LIKE 'max_allowed_packet'")->fetch();
    } catch (PDOException $e) {
        error_log('recipes host check failed: ' . $e->getMessage());
        checkFail(500, 'The database size could not be read.');
    }
    echo json_encode([
        'success' => true,
        'totalBytes' => array_sum(array_column($tables, 'bytes')),
        'tables' => array_slice($tables, 0, 8),
        'maxPacket' => (int) ($packet['Value'] ?? 0),
        'postMax' => ini_get('post_max_size'),
        'memory' => ini_get('memory_limit'),
        'php' => PHP_VERSION,
    ]);
} else {
    checkFail(400, 'Invalid action request.');
}
