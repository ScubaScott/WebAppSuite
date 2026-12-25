<?php
// Generic (unbranded) food search shared by Recipes (api/recipes-foods.php) and Plate (Plate/api/basic.php):
// pure mappers for USDA FoodData Central responses, with the plain version of a food ranked first and names
// shortened. Foods come from the SR Legacy and Foundation sets; all figures are per 100 g.

require_once __DIR__ . '/../Plate/api/lib/nutrients.php';

// Ids some generic foods use in place of the usual ones
const RECIPES_FOOD_EXTRA_IDS = ['calories' => [2047, 2048], 'sugars' => [1063], 'fiber' => [2033], 'fat' => [1085]];

// Everyday words for what USDA calls something else
const RECIPES_FOOD_SAYS = ['/\bfat[\s-]*free\b/' => 'nonfat', '/\bskim(med)?\b/' => 'nonfat'];
// A processed or unusual form: ranked down unless the search names it
const RECIPES_FOOD_OTHER = ['dry', 'dried', 'powder', 'canned', 'condensed', 'evaporated', 'chocolate', 'buttermilk', 'imitation',
    'substitute', 'frozen', 'cooked', 'babyfood', 'candy', 'dessert', 'sheep', 'goat', 'human', 'buffalo', 'indian', 'filled',
    'producer', 'sodium'];
// The form usually meant when none is named
const RECIPES_FOOD_USUAL = ['whole', 'raw', 'fluid', 'granulated', 'long'];
const RECIPES_FOOD_RESULTS = 25;

/** What to ask USDA for: the typed text with everyday words put into USDA's. */
function recipesFoodQuery($query) {
    $q = strtolower(trim((string) $query));
    foreach (RECIPES_FOOD_SAYS as $pattern => $word) $q = preg_replace($pattern, $word, $q);
    return $q;
}

/** The words of a text, singular, so "eggs" meets "Egg" and "tomato" meets "Tomatoes". */
function recipesFoodWords($text) {
    preg_match_all('/[a-z0-9]+/', recipesFoodQuery($text), $m);
    return array_map(function ($w) {
        if (strlen($w) > 4 && substr($w, -3) === 'ies') return substr($w, 0, -3) . 'y';
        if (strlen($w) > 4 && substr($w, -3) === 'oes') return substr($w, 0, -2);
        if (strlen($w) > 3 && substr($w, -1) === 's' && substr($w, -2) !== 'ss') return substr($w, 0, -1);
        return $w;
    }, $m[0]);
}

/** USDA's name without the fine print: "Milk, whole, 3.25% milkfat, with added vitamin D" becomes "Milk, whole". */
function recipesFoodShortName($name) {
    $text = preg_replace('/\s*\((?:fat free|includes|formerly)[^)]*\)/i', '', (string) $name);
    $parts = array_map('trim', explode(',', $text));
    $kept = [];
    foreach ($parts as $i => $part) {
        if ($i > 0) {
            if (preg_match('/^(with(out)? |vitamin |and vitamin|protein fortified|calcium fortified|fluid$|enriched$|unenriched$|bleached$|unbleached$|fresh$|all commercial varieties$)/i', $part)) continue;
            // "3.25% milkfat" says nothing more once the name says "whole"
            if (preg_match('/^([\d.]+%) (milk)?fat$/i', $part, $m)) {
                if (preg_grep('/^(whole|nonfat)$/i', $kept)) continue;
                $part = $m[1];
            }
        }
        if ($part !== '') $kept[] = $part;
    }
    // "2%" already says "reduced fat", and "1%" says "lowfat"
    if (preg_grep('/^[\d.]+%$/', $kept)) $kept = preg_grep('/^(lowfat|reduced fat)$/i', $kept, PREG_GREP_INVERT);
    return $kept ? implode(', ', $kept) : trim((string) $name);
}

/** How well a food suits what was typed; higher comes first. */
function recipesFoodScore(array $typed, $name) {
    $words = recipesFoodWords($name);
    $head = recipesFoodWords(explode(',', (string) $name)[0]);
    $score = 100 * count(array_intersect($typed, $words)) / max(1, count($typed));
    if ($head && !array_diff($head, $typed)) $score += 60;                  // the food itself is what was typed
    elseif ($head && in_array(end($head), $typed, true)) $score += 15;
    $other = array_map(function ($w) { return recipesFoodWords($w)[0]; }, RECIPES_FOOD_OTHER);
    $score -= 25 * count(array_diff(array_intersect($other, $words), $typed));
    $score += 8 * count(array_intersect(RECIPES_FOOD_USUAL, $words));
    if (in_array('whole', $words, true) && in_array('3', $words, true)) $score += 20;      // ordinary whole milk
    if (in_array('purpose', $words, true)) $score += 40;                                  // ordinary flour is all-purpose
    // "olive oil" is "Oil, olive", ahead of a blend that lists olive among others
    $kind = recipesFoodWords(explode(',', (string) $name . ',')[1]);
    if ($kind && !array_diff($kind, $typed)) $score += 30;
    return $score - 0.8 * count($words);
}

/**
 * Search results as [{ id, name, full, kcal }]: the best match for the typed text first, one per short name.
 * SR Legacy entries, which carry household measures, win over others of the same standing.
 */
function recipesFoodList($json, $query = '') {
    $typed = recipesFoodWords($query);
    $rows = [];
    foreach ((is_array($json) && isset($json['foods']) && is_array($json['foods'])) ? $json['foods'] : [] as $food) {
        if (!isset($food['fdcId'], $food['description'])) continue;
        $kcal = null;
        foreach ((array) ($food['foodNutrients'] ?? []) as $n) {
            if (in_array((int) ($n['nutrientId'] ?? 0), [1008, 2047, 2048], true) && strtolower((string) ($n['unitName'] ?? '')) === 'kcal' && isset($n['value'])) {
                $kcal = fs_clean_num($n['value']);
                break;
            }
        }
        $full = (string) $food['description'];
        $score = ($typed ? recipesFoodScore($typed, $full) : 0) + (($food['dataType'] ?? '') === 'SR Legacy' ? 2 : 0);
        $rows[] = ['score' => $score, 'at' => count($rows), 'id' => (int) $food['fdcId'], 'name' => recipesFoodShortName($full), 'full' => $full, 'kcal' => $kcal];
    }
    usort($rows, function ($a, $b) { return ($b['score'] <=> $a['score']) ?: ($a['at'] <=> $b['at']); });
    $out = [];
    foreach ($rows as $row) {
        $key = strtolower($row['name']);
        if (!isset($out[$key])) $out[$key] = ['id' => $row['id'], 'name' => $row['name'], 'full' => $row['full'], 'kcal' => $row['kcal']];
    }
    return array_slice(array_values($out), 0, RECIPES_FOOD_RESULTS);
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
    return ['name' => recipesFoodShortName($json['description'] ?? ''), 'values' => $values, 'portions' => array_slice($portions, 0, 12)];
}
