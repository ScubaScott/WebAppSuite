<?php
// FoodScan canonical nutrient list and unit conversion.
// Canonical keys map to an Open Food Facts nutrient id and USDA nutrient ids (verified against live
// responses by name and unit; see tools/foodscan-tests/fixtures). Everything else a source returns
// is kept as "other nutrients".

/** key => [display unit, OFF ids in order of preference, USDA nutrient ids in order of preference]. */
const FS_CANONICAL = [
    'calories'      => ['kcal', ['energy-kcal'], [1008]],
    'fat'           => ['g',    ['fat'], [1004]],
    'saturated_fat' => ['g',    ['saturated-fat'], [1258]],
    'trans_fat'     => ['g',    ['trans-fat'], [1257]],
    'cholesterol'   => ['mg',   ['cholesterol'], [1253]],
    'sodium'        => ['mg',   ['sodium'], [1093]],
    'carbs_total'   => ['g',    ['carbohydrates-total', 'carbohydrates'], [1005]],
    'fiber'         => ['g',    ['fiber'], [1079]],
    'sugars'        => ['g',    ['sugars'], [2000]],
    'added_sugars'  => ['g',    ['added-sugars'], [1235]],
    'protein'       => ['g',    ['proteins'], [1003]],
    'vitamin_d'     => ['mcg',  ['vitamin-d'], [1114, 1110]],
    'calcium'       => ['mg',   ['calcium'], [1087]],
    'iron'          => ['mg',   ['iron'], [1089]],
    'potassium'     => ['mg',   ['potassium'], [1092]],
];

/** Grams per unit for weight units. */
const FS_MASS_G = ['kg' => 1000.0, 'g' => 1.0, 'mg' => 0.001, 'mcg' => 0.000001];

/** Normalizes a unit label to g, mg, mcg, kcal, kj, iu, ml, or the lowercase text. */
function fs_unit_name($unit) {
    $u = strtolower(trim((string) $unit));
    $u = str_replace(['µ', 'μ'], 'u', $u);
    $map = ['ug' => 'mcg', 'grm' => 'g', 'mlt' => 'ml', 'kcal' => 'kcal', 'kj' => 'kj', 'gram' => 'g', 'grams' => 'g'];
    return $map[$u] ?? $u;
}

/**
 * Converts a value between units. Weights convert among kg/g/mg/mcg, energy between kcal and kJ,
 * and vitamin D from IU to mcg (40 IU = 1 mcg). Returns null when the units are not convertible.
 */
function fs_convert($value, $from, $to) {
    if ($value === null) return null;
    $from = fs_unit_name($from);
    $to = fs_unit_name($to);
    if ($from === $to) return fs_clean_num($value);
    if (isset(FS_MASS_G[$from], FS_MASS_G[$to])) return fs_clean_num($value * FS_MASS_G[$from] / FS_MASS_G[$to]);
    if ($from === 'iu' && $to === 'mcg') return fs_clean_num($value / 40.0);
    if ($from === 'kj' && $to === 'kcal') return fs_clean_num($value / 4.184);
    if ($from === 'kcal' && $to === 'kj') return fs_clean_num($value * 4.184);
    return null;
}

/**
 * Picks a readable weight unit (g, mg or mcg) for a group of values that share one unit, and converts
 * them together. Non-weight units and all-zero groups are returned unchanged.
 * Returns [converted values (same keys), unit].
 */
function fs_humanize(array $values, $unit) {
    $u = fs_unit_name($unit);
    if (!isset(FS_MASS_G[$u]) || $u === 'kg') return [$values, $u];
    $max = 0.0;
    foreach ($values as $v) {
        if ($v !== null) $max = max($max, abs($v) * FS_MASS_G[$u]);
    }
    if ($max <= 0) return [$values, $u];
    $target = $max >= 1 ? 'g' : ($max >= 0.001 ? 'mg' : 'mcg');
    $out = [];
    foreach ($values as $k => $v) $out[$k] = fs_convert($v, $u, $target);
    return [$out, $target];
}

/**
 * Turns a serving amount and unit into the base amount used by per-100 data: ['g'|'ml', amount] or null.
 * Ounces convert to grams and fluid ounces to millilitres.
 */
function fs_serving_base($amount, $unit) {
    if ($amount === null || !is_numeric($amount) || (float) $amount <= 0) return null;
    $u = fs_unit_name($unit);
    $a = (float) $amount;
    if ($u === 'g') return ['g', $a];
    if ($u === 'ml') return ['ml', $a];
    if ($u === 'mg') return ['g', $a / 1000];
    if ($u === 'oz') return ['g', $a * 28.349523];
    if ($u === 'fl oz' || $u === 'floz') return ['ml', $a * 29.573530];
    if ($u === 'l') return ['ml', $a * 1000];
    return null;
}
