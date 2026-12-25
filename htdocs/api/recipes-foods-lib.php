<?php
// WebAppSuite Recipes generic food search: pure mappers for USDA FoodData Central responses.
// Generic foods come from the SR Legacy and Foundation sets; all figures are per 100 g.

require_once __DIR__ . '/../Plate/api/lib/nutrients.php';

// Ids some generic foods use in place of the usual ones
const RECIPES_FOOD_EXTRA_IDS = ['calories' => [2047, 2048], 'sugars' => [1063], 'fiber' => [2033], 'fat' => [1085]];

/** Search results as [{ id, name, kcal }]; the SR Legacy entries, which carry household measures, come first. */
function recipesFoodList($json) {
    $legacy = [];
    $other = [];
    foreach ((is_array($json) && isset($json['foods']) && is_array($json['foods'])) ? $json['foods'] : [] as $food) {
        if (!isset($food['fdcId'], $food['description'])) continue;
        $kcal = null;
        foreach ((array) ($food['foodNutrients'] ?? []) as $n) {
            if (in_array((int) ($n['nutrientId'] ?? 0), [1008, 2047, 2048], true) && strtolower((string) ($n['unitName'] ?? '')) === 'kcal' && isset($n['value'])) {
                $kcal = fs_clean_num($n['value']);
                break;
            }
        }
        $row = ['id' => (int) $food['fdcId'], 'name' => (string) $food['description'], 'kcal' => $kcal];
        if (($food['dataType'] ?? '') === 'SR Legacy') $legacy[] = $row;
        else $other[] = $row;
    }
    return array_merge($legacy, $other);
}

/** One food as { name, values: { key: per 100 g }, portions: [{ label, grams for one }] }, or null without figures. */
function recipesFoodDetail($json) {
    if (!is_array($json) || !isset($json['foodNutrients']) || !is_array($json['foodNutrients'])) return null;
    $byId = [];
    foreach ($json['foodNutrients'] as $n) {
        if (!isset($n['nutrient']['id'], $n['amount']) || !is_numeric($n['amount'])) continue;
        $byId[(int) $n['nutrient']['id']] = [(float) $n['amount'], (string) ($n['nutrient']['unitName'] ?? '')];
    }
    $values = [];
    foreach (FS_CANONICAL as $key => $def) {
        [$unit, , $ids] = $def;
        foreach (array_merge($ids, RECIPES_FOOD_EXTRA_IDS[$key] ?? []) as $id) {
            if (!isset($byId[$id])) continue;
            $value = fs_convert($byId[$id][0], $byId[$id][1], $unit);
            if ($value === null) continue;
            $values[$key] = $value;
            break;
        }
    }
    if (!$values) return null;
    $portions = [];
    foreach ((array) ($json['foodPortions'] ?? []) as $p) {
        $grams = (float) ($p['gramWeight'] ?? 0);
        $amount = (float) ($p['amount'] ?? 1);
        $unit = (string) ($p['measureUnit']['name'] ?? '');
        if ($unit === 'undetermined' || $unit === 'RACC') $unit = '';
        $label = trim($unit . ' ' . (string) ($p['modifier'] ?? ''));
        if ($grams <= 0 || $amount <= 0 || $label === '') continue;
        $portions[] = ['label' => $label, 'grams' => fs_clean_num($grams / $amount)];
    }
    return ['name' => (string) ($json['description'] ?? ''), 'values' => $values, 'portions' => array_slice($portions, 0, 12)];
}
