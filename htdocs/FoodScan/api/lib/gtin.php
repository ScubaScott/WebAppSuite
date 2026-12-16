<?php
// FoodScan GTIN rules for the server: the same logic as js/upc.js, tested against the same vectors.

/** Returns true when the last digit is the correct GTIN check digit (8, 12, 13 or 14 digits). */
function fs_check_digit_valid($code) {
    if (!preg_match('/^\d{2,}$/', $code)) return false;
    $sum = 0;
    $weight = 3;
    for ($i = strlen($code) - 2; $i >= 0; $i--) {
        $sum += (int) $code[$i] * $weight;
        $weight = 4 - $weight;
    }
    return ((10 - ($sum % 10)) % 10) === (int) $code[strlen($code) - 1];
}

/** Expands an 8-digit UPC-E code to 12-digit UPC-A, or null when it cannot be expanded. */
function fs_expand_upce($code) {
    if (!preg_match('/^[01]\d{7}$/', $code)) return null;
    $ns = $code[0];
    $d = str_split(substr($code, 1, 6));
    $check = $code[7];
    $last = $d[5];
    if ($last === '0' || $last === '1' || $last === '2') $body = $d[0] . $d[1] . $last . '0000' . $d[2] . $d[3] . $d[4];
    elseif ($last === '3') $body = $d[0] . $d[1] . $d[2] . '00000' . $d[3] . $d[4];
    elseif ($last === '4') $body = $d[0] . $d[1] . $d[2] . $d[3] . '00000' . $d[4];
    else $body = $d[0] . $d[1] . $d[2] . $d[3] . $d[4] . '0000' . $last;
    return $ns . $body . $check;
}

/** Left-pads a code with zeros to 14 digits. */
function fs_to_gtin14($code) {
    return str_pad($code, 14, '0', STR_PAD_LEFT);
}

/**
 * Validates a code from the request. $format is the optional hint (upc_a, upc_e, ean_13, ean_8, gtin_14).
 * Returns ['ok'=>true, 'code'=>, 'format'=>, 'gtin14'=>] or ['ok'=>false, 'error'=>, 'message'=>].
 */
function fs_normalize_code($raw, $format = '') {
    $code = (string) $raw;
    if (!preg_match('/^\d+$/', $code)) {
        return ['ok' => false, 'error' => 'invalid_code', 'message' => 'The code must be digits only.'];
    }
    if (strlen($code) === 8) {
        $expanded = fs_expand_upce($code);
        $upcE = $expanded !== null && fs_check_digit_valid($expanded);
        $ean8 = fs_check_digit_valid($code);
        if ($format === 'upc_e') {
            return $upcE ? ['ok' => true, 'code' => $expanded, 'format' => 'upc_a', 'gtin14' => fs_to_gtin14($expanded)]
                         : ['ok' => false, 'error' => 'bad_check_digit', 'message' => 'Bad check digit for a UPC-E code.'];
        }
        if ($format === 'ean_8' || ($format === '' && !$upcE)) {
            return $ean8 ? ['ok' => true, 'code' => $code, 'format' => 'ean_8', 'gtin14' => fs_to_gtin14($code)]
                         : ['ok' => false, 'error' => 'bad_check_digit', 'message' => 'Bad check digit.'];
        }
        if ($format === '' && $upcE && $ean8) {
            return ['ok' => false, 'error' => 'ambiguous_code', 'message' => 'The 8-digit code is valid as both UPC-E and EAN-8; send format=upc_e or format=ean_8.'];
        }
        if ($format === '' && $upcE) {
            return ['ok' => true, 'code' => $expanded, 'format' => 'upc_a', 'gtin14' => fs_to_gtin14($expanded)];
        }
        return ['ok' => false, 'error' => 'invalid_code', 'message' => 'Unsupported format for an 8-digit code.'];
    }
    $formats = [12 => 'upc_a', 13 => 'ean_13', 14 => 'gtin_14'];
    if (!isset($formats[strlen($code)])) {
        return ['ok' => false, 'error' => 'invalid_code', 'message' => 'A barcode has 8, 12, 13 or 14 digits.'];
    }
    if (!fs_check_digit_valid($code)) {
        return ['ok' => false, 'error' => 'bad_check_digit', 'message' => 'Bad check digit.'];
    }
    return ['ok' => true, 'code' => $code, 'format' => $formats[strlen($code)], 'gtin14' => fs_to_gtin14($code)];
}

/** The code to send to Open Food Facts: 12 or 13 digits (its API normalizes leading zeros). */
function fs_off_code($gtin14) {
    if (substr($gtin14, 0, 2) === '00') return substr($gtin14, 2);
    if ($gtin14[0] === '0') return substr($gtin14, 1);
    return $gtin14;
}

/** USDA search codes in the order to try: 12, 13, 14 digits, then without leading zeros. No duplicates. */
function fs_usda_candidates($gtin14) {
    $list = [];
    $options = [
        [substr($gtin14, 0, 2) === '00', substr($gtin14, 2)],
        [$gtin14[0] === '0', substr($gtin14, 1)],
        [true, $gtin14],
        [true, ltrim($gtin14, '0')],
    ];
    foreach ($options as $opt) {
        if ($opt[0] && $opt[1] !== '' && !in_array($opt[1], $list, true)) $list[] = $opt[1];
    }
    return $list;
}
