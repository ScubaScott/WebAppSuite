<?php
// Plate Open Food Facts client and mapper (API v3.5).
// All field access for Open Food Facts lives here. The v3.5 response keeps the structure
// product.nutrition.aggregated_set { per, preparation, nutrients } plus product.nutrition.input_sets[];
// the older /api/v3/ URL returns a flat "nutriments" object instead and must not be used.

require_once __DIR__ . '/nutrients.php';

const FS_OFF_FIELDS = 'code,product_name,brands,quantity,serving_size,serving_quantity,nutrition,ingredients_text,allergens_tags,image_front_small_url,completeness,last_modified_t,categories_tags';

/** True when the category tags say the product is a drink, false when they say otherwise, null when there are no tags. */
function fs_off_is_beverage($tags) {
    if (!is_array($tags) || !$tags) return null;
    return in_array('en:beverages', $tags, true);
}

/** Builds the request for one product code (12 or 13 digits). */
function fs_off_request($offCode) {
    return [
        'url' => 'https://world.openfoodfacts.org/api/v3.5/product/' . rawurlencode($offCode) . '?fields=' . FS_OFF_FIELDS,
        'headers' => ['Accept: application/json', 'User-Agent: ' . fs_off_user_agent()],
    ];
}

/** A source result that carries no product data. */
function fs_off_fail($status, $http, $message, $warnings = []) {
    return ['status' => $status, 'http' => $http, 'message' => $message, 'warnings' => $warnings];
}

/** Reads one nutrient entry as [value, unit, computed, origin, modifier], or null when it has no number. */
function fs_off_entry($entry) {
    if (!is_array($entry)) return null;
    $computed = false;
    $value = $entry['value'] ?? null;
    if (!is_numeric($value)) {
        $value = $entry['value_computed'] ?? null;      // fall back to the computed value
        $computed = is_numeric($value);
    }
    if (!is_numeric($value)) return null;
    return [
        'value' => (float) $value,
        'unit' => (string) ($entry['unit'] ?? ''),
        'computed' => $computed,
        'origin' => isset($entry['source']) ? (string) $entry['source'] : null,
        'modifier' => isset($entry['modifier']) ? (string) $entry['modifier'] : null,
    ];
}

/** Chooses the label (as sold, per serving) input set, ignoring estimates. Returns the set or null. */
function fs_off_label_set($inputSets) {
    if (!is_array($inputSets)) return null;
    $fallback = null;
    foreach ($inputSets as $set) {
        if (!is_array($set) || ($set['per'] ?? '') !== 'serving' || empty($set['nutrients']) || ($set['source'] ?? '') === 'estimate') continue;
        if (($set['preparation'] ?? 'as_sold') === 'as_sold') return $set;
        if ($fallback === null) $fallback = $set;
    }
    return $fallback;
}

/** Finds the serving amount and unit from the label set, then the serving text, then serving_quantity. */
function fs_off_serving($product, $labelSet) {
    $text = (isset($product['serving_size']) && is_string($product['serving_size']) && trim($product['serving_size']) !== '')
        ? trim($product['serving_size']) : null;
    $amount = null;
    $unit = null;
    if ($labelSet && isset($labelSet['per_quantity']) && is_numeric($labelSet['per_quantity'])) {
        $amount = (float) $labelSet['per_quantity'];
        $unit = (string) ($labelSet['per_unit'] ?? 'g');
    }
    if ($amount === null && $text !== null && preg_match_all('/(\d+(?:\.\d+)?)\s*(fl\.?\s*oz|oz|ml|g)\b/i', $text, $m, PREG_SET_ORDER)) {
        $last = end($m);                                   // "1 cup (240 ml)": the bracketed metric amount comes last
        $amount = (float) $last[1];
        $unit = strtolower(preg_replace('/[\s.]+/', ' ', trim($last[2])));
    }
    if ($amount === null && isset($product['serving_quantity']) && is_numeric($product['serving_quantity']) && (float) $product['serving_quantity'] > 0) {
        $amount = (float) $product['serving_quantity'];
        $unit = ($text !== null && stripos($text, 'ml') !== false) ? 'ml' : 'g';
    }
    if ($text === null && $amount !== null) $text = fs_clean_num($amount) . ' ' . $unit;   // built from the data, not guessed
    return ['text' => $text, 'amount' => $amount === null ? null : fs_clean_num($amount), 'unit' => $unit];
}

/**
 * Maps one Open Food Facts response to a source result.
 * Status: found, found_no_nutrition, not_found, rate_limited, timeout or error.
 */
function fs_off_map($http, $body, $err = '', $errno = 0) {
    if ($errno === CURLE_TIMEOUT) return fs_off_fail('timeout', $http, 'Open Food Facts did not answer in time.');
    if ($err !== '' || $http === 0) return fs_off_fail('error', $http, 'Could not reach Open Food Facts: ' . ($err !== '' ? $err : 'no response'));
    if ($http === 429 || $http === 503) return fs_off_fail('rate_limited', $http, 'Open Food Facts rate limit or outage (HTTP ' . $http . ').');

    $json = json_decode($body, true);

    // Not found: HTTP 404, or a failure status without a product. Keep the API's reason as a warning.
    if (is_array($json) && ($http === 404 || (empty($json['product']) && strpos((string) ($json['status'] ?? ''), 'failure') === 0))) {
        $reason = (string) ($json['result']['id'] ?? '');
        $warnings = [];
        if ($reason === 'product_found_with_a_different_product_type') $warnings[] = 'Open Food Facts has this code under a non-food product type.';
        elseif ($reason !== '' && $reason !== 'product_not_found') $warnings[] = 'Open Food Facts reason: ' . $reason;
        return fs_off_fail('not_found', $http, 'Not in Open Food Facts.', $warnings);
    }
    if ($http >= 500) return fs_off_fail('error', $http, 'Open Food Facts server error (HTTP ' . $http . ').');
    if ($http !== 200) return fs_off_fail('error', $http, 'Unexpected HTTP status ' . $http . ' from Open Food Facts.');
    if (!is_array($json)) return fs_off_fail('error', $http, 'Open Food Facts returned something that was not JSON.');
    if (strpos((string) ($json['status'] ?? ''), 'success') !== 0 || empty($json['product']) || !is_array($json['product'])) {
        return fs_off_fail('error', $http, 'Unexpected structure: no product in the Open Food Facts response.');
    }

    $product = $json['product'];
    $result = [
        'status' => 'found',
        'http' => $http,
        'name' => isset($product['product_name']) && $product['product_name'] !== '' ? (string) $product['product_name'] : null,
        'brand' => isset($product['brands']) && $product['brands'] !== '' ? (string) $product['brands'] : null,
        'quantity' => isset($product['quantity']) && $product['quantity'] !== '' ? (string) $product['quantity'] : null,
        'image' => isset($product['image_front_small_url']) ? (string) $product['image_front_small_url'] : null,
        'serving' => ['text' => null, 'amount' => null, 'unit' => null],
        'nutrients' => [],
        'other_nutrients' => [],
        'ingredients' => isset($product['ingredients_text']) ? (string) $product['ingredients_text'] : null,
        'allergens' => (isset($product['allergens_tags']) && is_array($product['allergens_tags'])) ? array_values($product['allergens_tags']) : [],
        'beverage' => fs_off_is_beverage($product['categories_tags'] ?? null),
        'completeness' => isset($product['completeness']) && is_numeric($product['completeness']) ? (float) $product['completeness'] : null,
        'last_updated' => (isset($product['last_modified_t']) && is_numeric($product['last_modified_t'])) ? gmdate('Y-m-d', (int) $product['last_modified_t']) : null,
        'warnings' => [],
        'raw' => $product,
    ];
    foreach (array_keys(FS_CANONICAL) as $key) $result['nutrients'][$key] = null;

    // A missing nutrition block is a structure change; an empty one means the product has no nutrition data.
    if (!array_key_exists('nutrition', $product) || !is_array($product['nutrition'])) {
        return array_merge($result, ['status' => 'error', 'message' => 'Unexpected structure: the nutrition block is missing from the Open Food Facts product.']);
    }
    $nutrition = $product['nutrition'];
    if (!$nutrition) {
        $result['status'] = 'found_no_nutrition';
        $result['message'] = 'Open Food Facts has the product but no nutrition data.';
        return $result;
    }
    $agg = $nutrition['aggregated_set'] ?? null;
    $nutrients = is_array($agg) ? ($agg['nutrients'] ?? null) : null;
    $per = is_array($agg) ? ($agg['per'] ?? null) : null;
    if (!is_array($nutrients) || !in_array($per, ['100g', '100ml', 'serving'], true)) {
        return array_merge($result, ['status' => 'error', 'message' => 'Unexpected structure in nutrition.aggregated_set (nutrients or per missing).']);
    }
    $result['per_basis'] = $per;
    $result['preparation'] = isset($agg['preparation']) ? (string) $agg['preparation'] : null;
    if (($result['preparation'] ?? 'as_sold') !== 'as_sold') $result['warnings'][] = 'Values are for the product "' . $result['preparation'] . '", not as sold.';

    $labelSet = fs_off_label_set($nutrition['input_sets'] ?? []);
    $labelNutrients = $labelSet['nutrients'] ?? [];
    $result['serving'] = fs_off_serving($product, $labelSet);
    $serv = fs_serving_base($result['serving']['amount'], $result['serving']['unit']);
    $basisUnit = $per === '100ml' ? 'ml' : 'g';
    $canScale = ($serv !== null && ($per === 'serving' || $serv[0] === $basisUnit));
    if ($serv !== null && !$canScale) $result['warnings'][] = 'Serving size unit does not match the per-100 basis, so per-serving values are not scaled.';

    // Builds [per_100, per_serving, serving_basis] from the aggregated entry and the label entry, both
    // converted to $target. Scaling by the serving size is used only when the label has no value.
    $values = function ($aggEntry, $labelEntry, $target) use ($per, $serv, $canScale) {
        $p100 = null;
        $pServ = null;
        $basis = null;
        $aggValue = $aggEntry ? fs_convert($aggEntry['value'], $aggEntry['unit'], $target) : null;
        if ($aggValue !== null) {
            if ($per === 'serving') {
                $pServ = $aggValue;
                $basis = 'aggregated';
                if ($canScale) $p100 = fs_clean_num($aggValue * 100 / $serv[1]);
            } else {
                $p100 = $aggValue;
            }
        }
        if ($labelEntry) {
            $labelValue = fs_convert($labelEntry['value'], $labelEntry['unit'], $target);
            if ($labelValue !== null) { $pServ = $labelValue; $basis = 'label'; }
        }
        if ($pServ === null && $p100 !== null && $canScale && $per !== 'serving') {
            $pServ = fs_clean_num($p100 * $serv[1] / 100);
            $basis = 'scaled';
        }
        return [$p100, $pServ, $basis];
    };

    $used = [];
    foreach (FS_CANONICAL as $key => $def) {
        [$unit, $offIds] = $def;
        foreach ($offIds as $id) {
            $aggEntry = fs_off_entry($nutrients[$id] ?? null);
            if ($aggEntry === null) continue;
            [$p100, $pServ, $basis] = $values($aggEntry, fs_off_entry($labelNutrients[$id] ?? null), $unit);
            if ($p100 === null && $pServ === null) continue;
            $entry = [
                'per_serving' => $pServ, 'per_100' => $p100, 'unit' => $unit,
                'computed' => $aggEntry['computed'], 'serving_basis' => $basis,
                'origin' => $aggEntry['origin'], 'modifier' => $aggEntry['modifier'],
            ];
            if ($key === 'carbs_total' && $id === 'carbohydrates') {
                $entry['note'] = 'Open Food Facts "carbohydrates"; may exclude fiber';
                $result['warnings'][] = 'Carbohydrates come from the "carbohydrates" value, which Open Food Facts defines as excluding fiber; compare it with the label.';
            }
            $result['nutrients'][$key] = $entry;
            $used[$id] = true;
            break;
        }
    }

    // Everything else is kept: the id as the source name, weights shown in a readable unit.
    foreach ($nutrients as $id => $raw) {
        if (isset($used[$id])) continue;
        $aggEntry = fs_off_entry($raw);
        if ($aggEntry === null) continue;
        $unit = $aggEntry['unit'];
        $normUnit = fs_unit_name($unit);
        $convertible = isset(FS_MASS_G[$normUnit]) || in_array($normUnit, ['kcal', 'kj', 'iu'], true);
        $labelEntry = fs_off_entry($labelNutrients[$id] ?? null);
        if ($convertible) {
            [$p100, $pServ] = $values($aggEntry, $labelEntry, $unit);
            [$h, $hUnit] = fs_humanize(['p100' => $p100, 'pserv' => $pServ], $unit);
            $p100 = $h['p100'];
            $pServ = $h['pserv'];
            $unit = $hUnit;
        } else {
            // Percent, scores and similar values are kept as given and never scaled.
            $p100 = ($per !== 'serving') ? fs_clean_num($aggEntry['value']) : null;
            $pServ = ($per === 'serving') ? fs_clean_num($aggEntry['value']) : null;
        }
        $result['other_nutrients'][] = [
            'key' => (string) $id, 'name' => (string) $id, 'unit' => $unit,
            'per_serving' => $pServ, 'per_100' => $p100,
            'computed' => $aggEntry['computed'], 'origin' => $aggEntry['origin'], 'modifier' => $aggEntry['modifier'],
        ];
    }

    $count = count(array_filter($result['nutrients'])) + count($result['other_nutrients']);
    if ($count === 0) {
        $result['status'] = 'found_no_nutrition';
        $result['message'] = 'Open Food Facts has the product but no usable nutrition values.';
        return $result;
    }
    $origins = [];
    foreach (array_filter($result['nutrients']) as $n) $origins[$n['origin'] ?? '?'] = true;
    if ($origins && array_keys($origins) === ['estimate']) $result['warnings'][] = 'All values are estimates from the ingredients, not label values.';
    $result['warnings'] = array_values(array_unique($result['warnings']));
    return $result;
}

