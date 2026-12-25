<?php
// WebAppSuite Recipes generic food search
// Looks up plain ingredients ("sugar") in USDA FoodData Central for a signed-in profile, with Plate's USDA key.
// Actions: search (GET q) -> { foods }, food (GET id) -> { food }. Limited to RECIPES_FOODS_PER_HOUR requests.

$API_VERSION = '1.1';

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/../Plate/api/lib/common.php';
require_once __DIR__ . '/recipes-foods-lib.php';

const RECIPES_FOODS_PER_HOUR = 200;

fs_json_endpoint_setup();

function foodsFail($status, $error) {
    fs_respond(['success' => false, 'error' => $error], $status);
}

$pdo = getDbConnection();
if (!$pdo) {
    foodsFail(503, 'Database service unavailable.');
}
$user = authenticateUser($pdo, getAuthToken());
if (!$user) {
    foodsFail(401, 'Sign in to search for foods.');
}
$key = fs_usda_key();
if ($key === '' || !function_exists('curl_init')) {
    foodsFail(500, 'Food search is not set up on this server.');
}

$action = (string) ($_GET['action'] ?? '');
$query = trim((string) ($_GET['q'] ?? ''));
$id = (string) ($_GET['id'] ?? '');
if ($action === 'search' && ($query === '' || strlen($query) > 100)) {
    foodsFail(400, 'Type a food to search for.');
}
if ($action === 'food' && !preg_match('/^\d{1,10}$/', $id)) {
    foodsFail(400, 'Invalid food.');
}
if ($action !== 'search' && $action !== 'food') {
    foodsFail(400, 'Invalid action request.');
}

try {
    $pdo->exec('CREATE TABLE IF NOT EXISTS recipes_food_log (user_id INT UNSIGNED NOT NULL, fetched_at INT UNSIGNED NOT NULL)');
    $pdo->prepare('DELETE FROM recipes_food_log WHERE fetched_at < ?')->execute([time() - 3600]);
    $count = $pdo->prepare('SELECT COUNT(*) FROM recipes_food_log WHERE user_id = ?');
    $count->execute([(int) $user['id']]);
    if ((int) $count->fetchColumn() >= RECIPES_FOODS_PER_HOUR) {
        foodsFail(429, 'Too many food searches in the last hour. Try again later, or type the values.');
    }
    $pdo->prepare('INSERT INTO recipes_food_log (user_id, fetched_at) VALUES (?, ?)')->execute([(int) $user['id'], time()]);
} catch (PDOException $e) {
    error_log('recipes food limit failed: ' . $e->getMessage());
    foodsFail(500, 'The server could not complete that.');
}

$url = $action === 'search'
    ? 'https://api.nal.usda.gov/fdc/v1/foods/search?query=' . rawurlencode(recipesFoodQuery($query)) . '&dataType=Foundation,SR%20Legacy&pageSize=200&api_key=' . rawurlencode($key)
    : 'https://api.nal.usda.gov/fdc/v1/food/' . $id . '?api_key=' . rawurlencode($key);
$r = fs_http_multi(['usda' => ['url' => $url, 'headers' => ['Accept: application/json', 'User-Agent: Recipes/1.0']]])['usda'];
if ($r['http'] === 429) {
    foodsFail(429, 'USDA is busy. Try again later, or type the values.');
}
if ($r['http'] !== 200) {
    foodsFail(502, 'USDA could not be reached. Try again, or type the values.');
}
$json = json_decode($r['body'], true);
if ($action === 'search') {
    fs_respond(['success' => true, 'foods' => recipesFoodList($json, $query)]);
}
$food = recipesFoodDetail($json);
if ($food === null) {
    foodsFail(502, 'USDA has no figures for that food. Pick another.');
}
fs_respond(['success' => true, 'food' => $food]);
