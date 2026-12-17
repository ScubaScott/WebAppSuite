<?php
// Plate USDA FoodData Central client and mapper.
// Search is a text query, so a result is accepted only when its gtinUpc, padded to 14 digits, equals the
// scanned GTIN-14. Search and detail responses use different shapes (nutrientId/value versus
// nutrient.id/amount); the mapper reads the detail record.

require_once __DIR__ . '/nutrients.php';

/** USDA labelNutrients keys => canonical keys, used to cross-check the per-serving math. */
const FS_USDA_LABEL_KEYS = [
    'calories' => 'calories', 'fat' => 'fat', 'saturatedFat' => 'saturated_fat', 'transFat' => 'trans_fat',
    'cholesterol' => 'cholesterol', 'sodium' => 'sodium', 'carbohydrates' => 'carbs_total', 'fiber' => 'fiber',
    'sugars' => 'sugars', 'addedSugar' => 'added_sugars', 'protein' => 'protein', 'vitaminD' => 'vitamin_d',
    'calcium' => 'calcium', 'iron' => 'iron', 'potassium' => 'potassium',
];

/** Absolute tolerance (in the display unit) added to the 10% check to allow for label rounding. */
const FS_LABEL_ROUNDING = ['g' => 0.5, 'mg' => 5.0, 'mcg' => 0.5, 'kcal' => 5.0];

/** Builds the search request for one candidate code. */
function fs_usda_search_request($code, $key) {
    return [
        'url' => 'https://api.nal.usda.gov/fdc/v1/foods/search?query=' . rawurlencode($code)
               . '&dataType=Branded&pageSize=10&api_key=' . rawurlencode($key),
        'headers' => ['Accept: application/json', 'User-Agent: Plate/0.1'],
    ];
}

/** Builds the detail request for one fdcId. */
function fs_usda_detail_request($fdcId, $key) {
    return [
        'url' => 'https://api.nal.usda.gov/fdc/v1/food/' . rawurlencode((string) $fdcId) . '?api_key=' . rawurlencode($key),
        'headers' => ['Accept: application/json', 'User-Agent: Plate/0.1'],
    ];
}

/** A source result that carries no product data. */
function fs_usda_fail($status, $http, $message) {
    return ['status' => $status, 'http' => $http, 'message' => $message, 'warnings' => []];
}

/** Classifies a transport-level problem. Returns a failure result, or null when the response can be parsed. */
function fs_usda_transport_problem($http, $err, $errno) {
    if ($errno === CURLE_TIMEOUT) return fs_usda_fail('timeout', $http, 'USDA did not answer in time.');
    if ($err !== '' || $http === 0) return fs_usda_fail('error', $http, 'Could not reach USDA: ' . ($err !== '' ? $err : 'no response'));
    if ($http === 429) return fs_usda_fail('rate_limited', $http, 'USDA rate limit reached (1,000 requests per hour).');
    if ($http === 401 || $http === 403) return fs_usda_fail('error', $http, 'USDA rejected the API key (HTTP ' . $http . ').');
    if ($http >= 500) return fs_usda_fail('error', $http, 'USDA server error (HTTP ' . $http . ').');
    if ($http !== 200) return fs_usda_fail('error', $http, 'Unexpected HTTP status ' . $http . ' from USDA.');
    return null;
}

/**
 * Picks the exact UPC match from a search response.
 * Returns ['matches' => count, 'record' => the newest exact match or null], or ['error' => failure result].
 */
function fs_usda_pick_match($http, $body, $gtin14) {
    $json = json_decode($body, true);
    if (!is_array($json) || !isset($json['foods']) || !is_array($json['foods'])) {
        return ['error' => fs_usda_fail('error', $http, 'Unexpected structure in the USDA search response.')];
    }
    $exact = [];
    foreach ($json['foods'] as $food) {
        if (!is_array($food)) continue;
        $digits = preg_replace('/\D/', '', (string) ($food['gtinUpc'] ?? ''));
        if ($digits !== '' && str_pad($digits, 14, '0', STR_PAD_LEFT) === $gtin14) $exact[] = $food;
    }
    if (!$exact) return ['matches' => 0, 'record' => null];
    usort($exact, function ($a, $b) {
        $cmp = strcmp((string) ($b['publishedDate'] ?? ''), (string) ($a['publishedDate'] ?? ''));
        return $cmp !== 0 ? $cmp : ((int) ($b['fdcId'] ?? 0) <=> (int) ($a['fdcId'] ?? 0));
    });
    return ['matches' => count($exact), 'record' => $exact[0]];
}

/** True when a USDA branded food category names a liquid drink, false for other categories, null when there is none. Powders and mixes are not drinks. */
function fs_usda_is_beverage($category) {
    $c = trim((string) $category);
    if ($c === '') return null;
    if (preg_match('/powder|mix|concentrate/i', $c)) return false;
    return preg_match('/\b(drinks?|beverages?|juices?|soda|water|coffee|tea|kombucha|smoothies?)\b|plant based milk/i', $c) === 1;
}

/** Converts a USDA m/d/Y or Y-m-d date to Y-m-d; other values return null. */
function fs_usda_date($text) {
    if (is_string($text) && preg_match('#^(\d{1,2})/(\d{1,2})/(\d{4})$#', $text, $m)) {
        return sprintf('%04d-%02d-%02d', $m[3], $m[1], $m[2]);
    }
    return (is_string($text) && preg_match('/^\d{4}-\d{2}-\d{2}/', $text)) ? substr($text, 0, 10) : null;
}

/**
 * Maps a USDA detail response to a source result.
 * $searchRecord is the matched search record (kept in raw, and the source of publishedDate); $matches is how many matched.
 */
function fs_usda_map_detail($http, $body, $searchRecord, $matches) {
    $detail = json_decode($body, true);
    if (!is_array($detail) || !isset($detail['foodNutrients']) || !is_array($detail['foodNutrients'])) {
        return fs_usda_fail('error', $http, 'Unexpected structure in the USDA detail response.');
    }
    $servingAmount = (isset($detail['servingSize']) && is_numeric($detail['servingSize'])) ? (float) $detail['servingSize'] : null;
    $servingUnit = isset($detail['servingSizeUnit']) ? fs_unit_name($detail['servingSizeUnit']) : null;
    $serv = fs_serving_base($servingAmount, $servingUnit);       // grams or millilitres, or null
    $household = (isset($detail['householdServingFullText']) && trim((string) $detail['householdServingFullText']) !== '')
        ? trim((string) $detail['householdServingFullText']) : null;
    $servingText = null;
    if ($servingAmount !== null && $servingUnit) {
        $metric = fs_clean_num($servingAmount) . ' ' . $servingUnit;
        $servingText = $household !== null ? $household . ' (' . $metric . ')' : $metric;
    } elseif ($household !== null) {
        $servingText = $household;
    }

    $result = [
        'status' => 'found',
        'http' => $http,
        'fdc_id' => $detail['fdcId'] ?? null,
        'name' => isset($detail['description']) ? (string) $detail['description'] : null,
        'brand' => !empty($detail['brandName']) ? (string) $detail['brandName'] : (!empty($detail['brandOwner']) ? (string) $detail['brandOwner'] : null),
        'quantity' => isset($detail['packageWeight']) ? (string) $detail['packageWeight'] : null,
        'image' => null,
        'category' => !empty($detail['brandedFoodCategory']) ? (string) $detail['brandedFoodCategory'] : null,
        'beverage' => fs_usda_is_beverage($detail['brandedFoodCategory'] ?? ''),
        'serving' => ['text' => $servingText, 'amount' => $servingAmount === null ? null : fs_clean_num($servingAmount), 'unit' => $servingUnit],
        'nutrients' => [],
        'other_nutrients' => [],
        'ingredients' => isset($detail['ingredients']) ? (string) $detail['ingredients'] : null,
        'allergens' => [],
        'matches' => $matches,
        'last_updated' => fs_usda_date($searchRecord['publishedDate'] ?? null) ?? fs_usda_date($detail['modifiedDate'] ?? null),
        'warnings' => [],
        'raw' => ['search_match' => $searchRecord, 'detail' => $detail],
    ];
    foreach (array_keys(FS_CANONICAL) as $key) $result['nutrients'][$key] = null;
    if ($matches > 1) $result['warnings'][] = $matches . ' USDA records matched this UPC; the most recently published one is shown.';
    if ($serv === null) $result['warnings'][] = 'USDA gives no usable serving size, so per-serving values are not calculated.';

    // Index the nutrient list by id; an entry without an amount is treated as not provided.
    $byId = [];
    foreach ($detail['foodNutrients'] as $fn) {
        if (!is_array($fn) || !isset($fn['nutrient']['id']) || !isset($fn['amount']) || !is_numeric($fn['amount'])) continue;
        $byId[(int) $fn['nutrient']['id']] = [
            'amount' => (float) $fn['amount'],
            'unit' => (string) ($fn['nutrient']['unitName'] ?? ''),
            'name' => (string) ($fn['nutrient']['name'] ?? ''),
        ];
    }
    if (!$byId) {
        $result['status'] = 'found_no_nutrition';
        $result['message'] = 'USDA has the product but no nutrition values.';
        return $result;
    }

    $perServing = function ($per100) use ($serv) {
        return ($per100 !== null && $serv !== null) ? fs_clean_num($per100 * $serv[1] / 100) : null;
    };

    $used = [];
    foreach (FS_CANONICAL as $key => $def) {
        [$unit, , $usdaIds] = $def;
        foreach ($usdaIds as $id) {
            if (!isset($byId[$id])) continue;
            $per100 = fs_convert($byId[$id]['amount'], $byId[$id]['unit'], $unit);
            if ($per100 === null) {
                $result['warnings'][] = 'Could not convert ' . $byId[$id]['name'] . ' from ' . $byId[$id]['unit'] . ' to ' . $unit . '.';
                continue;
            }
            $result['nutrients'][$key] = [
                'per_serving' => $perServing($per100), 'per_100' => $per100, 'unit' => $unit,
                'computed' => false, 'serving_basis' => $serv !== null ? 'scaled' : null,
                'origin' => 'usda', 'modifier' => null,
            ];
            // Both vitamin D ids are one nutrient; once one is used the other is not listed as "other".
            foreach ($usdaIds as $alias) $used[$alias] = true;
            break;
        }
    }

    // Cross-check the scaled per-serving values against the label values, allowing for label rounding.
    $label = (isset($detail['labelNutrients']) && is_array($detail['labelNutrients'])) ? $detail['labelNutrients'] : [];
    foreach (FS_USDA_LABEL_KEYS as $labelKey => $key) {
        $entry = $result['nutrients'][$key] ?? null;
        if ($entry === null || !isset($label[$labelKey]['value']) || !is_numeric($label[$labelKey]['value'])) continue;
        $labelValue = (float) $label[$labelKey]['value'];
        $result['nutrients'][$key]['label_serving'] = $labelValue;
        if ($entry['per_serving'] === null) continue;
        $diff = abs($entry['per_serving'] - $labelValue);
        $tolerance = max(0.10 * max(abs($entry['per_serving']), abs($labelValue)), FS_LABEL_ROUNDING[$entry['unit']] ?? 0.5);
        if ($diff > $tolerance) {
            $result['warnings'][] = sprintf('%s: %s %s per serving calculated from per-100 data, but the label says %s %s.',
                $key, $entry['per_serving'], $entry['unit'], $labelValue, $entry['unit']);
        }
    }

    // Every other nutrient is kept with its USDA name, id, value and unit.
    foreach ($byId as $id => $n) {
        if (isset($used[$id])) continue;
        $per100 = fs_clean_num($n['amount']);
        $result['other_nutrients'][] = [
            'key' => (string) $id, 'name' => $n['name'], 'unit' => fs_unit_name($n['unit']),
            'per_serving' => $perServing($per100), 'per_100' => $per100,
            'computed' => false, 'origin' => 'usda', 'modifier' => null,
        ];
    }
    $result['warnings'] = array_values(array_unique($result['warnings']));
    return $result;
}
