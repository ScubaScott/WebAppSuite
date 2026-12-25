<?php
// Plate basic-food endpoint: plain unbranded foods ("skim milk") from USDA FoodData Central.
// GET api/basic.php?q=milk  -> { foods: [{ id, name, full, kcal }] }, the plain version first
// GET api/basic.php?id=171269 -> { food: { name, values per 100 g, portions } }
// The ranking and mapping are shared with Recipes (../../api/recipes-foods-lib.php). Nothing is stored.

require_once __DIR__ . '/lib/common.php';
require_once __DIR__ . '/lib/cache.php';
require_once __DIR__ . '/../../api/recipes-foods-lib.php';

fs_json_endpoint_setup();

try {
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
        fs_respond(['error' => 'method_not_allowed', 'message' => 'Use GET.'], 405);
    }
    $query = trim((string) ($_GET['q'] ?? ''));
    $id = (string) ($_GET['id'] ?? '');
    if ($id !== '' ? !preg_match('/^\d{1,10}$/', $id) : (strlen($query) < 2 || strlen($query) > 100)) {
        fs_respond(['error' => 'invalid_query', 'message' => 'Type at least two letters.'], 400);
    }
    if (!fs_rate_limit_allow($_SERVER['REMOTE_ADDR'] ?? 'unknown', time())) {
        header('Retry-After: 60');
        fs_respond(['error' => 'rate_limited', 'message' => 'Too many searches. Wait a minute and try again.'], 429);
    }
    $key = fs_usda_key();
    if ($key === '') {
        fs_respond(['error' => 'not_configured', 'message' => 'Basic food search is not set up on this server.'], 503);
    }
    $url = $id !== ''
        ? 'https://api.nal.usda.gov/fdc/v1/food/' . $id . '?api_key=' . rawurlencode($key)
        : 'https://api.nal.usda.gov/fdc/v1/foods/search?query=' . rawurlencode(recipesFoodQuery($query))
            . '&dataType=Foundation,SR%20Legacy&pageSize=200&api_key=' . rawurlencode($key);
    $r = fs_http_multi(['usda' => ['url' => $url, 'headers' => ['Accept: application/json', 'User-Agent: Plate/0.1']]])['usda'];
    if ($r['http'] !== 200) {
        fs_respond(['error' => 'upstream_error', 'message' => 'USDA could not be reached. Try again.'], 502);
    }
    $json = json_decode($r['body'], true);
    if ($id === '') {
        fs_respond(['foods' => recipesFoodList($json, $query)]);
    }
    $food = recipesFoodDetail($json);
    if ($food === null) {
        fs_respond(['error' => 'no_figures', 'message' => 'USDA has no figures for that food. Pick another.'], 502);
    }
    fs_respond(['food' => $food]);
} catch (Throwable $e) {
    fs_respond(['error' => 'server_error', 'message' => 'Unexpected server error (' . get_class($e) . ').'], 500);
}
