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
    echo json_encode(['milk' => recipesFoodList($load('usda-search-milk'), 'milk'), 'search' => $list, 'sugar' => $sugar, 'egg' => $egg, 'flour' => $flour]);
    exit;
}

$failed = 0;
function check($ok, $name) {
    global $failed;
    echo ($ok ? 'ok   - ' : 'FAIL - ') . $name . "\n";
    if (!$ok) $failed++;
}

$milk = $load('usda-search-milk');
$names = fn($q) => array_column(recipesFoodList($milk, $q), 'name');
check($names('milk')[0] === 'Milk, whole', 'plain milk comes first: ' . implode(' | ', array_slice($names('milk'), 0, 4)));
check(!preg_grep('/yogurt|whey|cheese|candies|crackers|chocolate|buttermilk|sheep/i', array_slice($names('milk'), 0, 4)), 'no look-alikes near the top');
check($names('skim milk')[0] === 'Milk, nonfat' && $names('Fat Free Milk')[0] === 'Milk, nonfat', 'skim means nonfat: ' . implode(' | ', array_slice($names('skim milk'), 0, 4)));
check(stripos($names('buttermilk')[0], 'buttermilk') !== false && stripos($names('chocolate milk')[0], 'chocolate') !== false, 'a named form is found');
check(count($names('milk')) === count(array_unique($names('milk'))) && count($names('milk')) <= 25, 'one entry per short name');
check(recipesFoodShortName('Milk, reduced fat, fluid, 2% milkfat, with added nonfat milk solids and vitamin A and vitamin D') === 'Milk, 2%', 'long names are shortened');
check(recipesFoodQuery('Skim Milk') === 'nonfat milk', 'the question uses USDA words');

check(count($list) === 5 && $list[0]['kcal'] !== null, 'search gives names and calories');
check(recipesFoodList($load('usda-search-sugar'), 'sugar')[0]['name'] === 'Sugars, granulated', 'granulated sugar comes first');
check($sugar['values']['calories'] == 387 && $sugar['values']['sugars'] == 99.8 && $sugar['values']['sodium'] == 1, 'sugar figures per 100 g');
check(in_array(['label' => 'cup', 'grams' => 200.0], $sugar['portions']), 'sugar has a cup weight');
check(in_array(['label' => 'large', 'grams' => 50.0], $egg['portions']), 'egg sizes come through');
check($flour['values']['calories'] > 300, 'Foundation flour has calories');
check(recipesFoodDetail(['foodNutrients' => []]) === null && recipesFoodList(null) === [], 'empty answers are handled');
echo $failed ? "$failed FAILED\n" : "all passed\n";
exit($failed ? 1 : 0);
