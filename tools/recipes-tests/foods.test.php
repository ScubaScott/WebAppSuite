<?php
// Tests the USDA mappers against saved responses (dev tool, never deployed): php tools/recipes-tests/foods.test.php
// With an argument of "dump" it prints the mapped answers as JSON, for the browser test.
require __DIR__ . '/../../htdocs/Plate/api/lib/common.php';
require __DIR__ . '/../../htdocs/api/recipes-foods-lib.php';

$load = fn($name) => json_decode(file_get_contents(__DIR__ . "/fixtures/$name.json"), true);
$list = recipesFoodList($load('usda-search-sugar'));
$sugar = recipesFoodDetail($load('usda-food-sugar'));
$egg = recipesFoodDetail($load('usda-food-egg'));
$flour = recipesFoodDetail($load('usda-food-flour'));

if (($argv[1] ?? '') === 'dump') {
    echo json_encode(['search' => $list, 'sugar' => $sugar, 'egg' => $egg, 'flour' => $flour]);
    exit;
}

$failed = 0;
function check($ok, $name) {
    global $failed;
    echo ($ok ? 'ok   - ' : 'FAIL - ') . $name . "\n";
    if (!$ok) $failed++;
}

check(count($list) === 6 && $list[0]['kcal'] !== null, 'search gives names and calories');
check($list[0]['name'] === 'Sugar, turbinado' && end($list)['name'] !== '', 'search keeps SR Legacy first');
check($sugar['values']['calories'] == 387 && $sugar['values']['sugars'] == 99.8 && $sugar['values']['sodium'] == 1, 'sugar figures per 100 g');
check(in_array(['label' => 'cup', 'grams' => 200.0], $sugar['portions']), 'sugar has a cup weight');
check(in_array(['label' => 'large', 'grams' => 50.0], $egg['portions']), 'egg sizes come through');
check($flour['values']['calories'] > 300, 'Foundation flour has calories');
check(recipesFoodDetail(['foodNutrients' => []]) === null && recipesFoodList(null) === [], 'empty answers are handled');
echo $failed ? "$failed FAILED\n" : "all passed\n";
exit($failed ? 1 : 0);
