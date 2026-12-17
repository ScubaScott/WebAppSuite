<?php
// FoodScan restaurant search matching (pure functions, no network).
// fatsecret only offers plain search (its autocomplete is a Premier feature), so typo tolerance and
// "which menu items match what was typed" are done here:
//   1. fs_rs_variants()  turns what was typed into a few search expressions to send to fatsecret.
//   2. fs_rs_score()     scores each returned item against the typed words (typo, plural and
//                        "cheese burger" / "cheeseburger" tolerant) so the best matches come first.

// Chain names typed without punctuation => the spelling fatsecret stores. Keys are lower case with
// apostrophes removed; a key may be several words.
const FS_RS_ALIASES = [
    'mcdonalds' => "mcdonald's", 'mcdonald' => "mcdonald's", 'macdonalds' => "mcdonald's",
    'wendys' => "wendy's", 'arbys' => "arby's", 'dennys' => "denny's", 'hardees' => "hardee's",
    'dominos' => "domino's", 'papa johns' => "papa john's", 'carls jr' => "carl's jr.",
    'chick fil a' => 'chick-fil-a', 'chickfila' => 'chick-fil-a', 'dunkin donuts' => "dunkin'",
    'dunkin' => "dunkin'", 'culvers' => "culver's", 'jimmy johns' => "jimmy john's",
    'applebees' => "applebee's", 'chilis' => "chili's", 'bojangles' => "bojangles'",
    'popeyes' => 'popeyes', 'five guys' => 'five guys', 'in n out' => 'in-n-out burger',
    'subway' => 'subway', 'starbucks' => 'starbucks', 'chipotle' => 'chipotle', 'panera' => 'panera bread',
    'panera bread' => 'panera bread', 'taco bell' => 'taco bell', 'burger king' => 'burger king', 'kfc' => 'kfc',
    'pizza hut' => 'pizza hut', 'olive garden' => 'olive garden', 'sonic' => 'sonic', 'panda express' => 'panda express',
    'dairy queen' => 'dairy queen', 'jack in the box' => 'jack in the box', 'shake shack' => 'shake shack',
    'little caesars' => 'little caesars', 'whataburger' => 'whataburger', 'raising canes' => "raising cane's",
    'jersey mikes' => "jersey mike's", 'firehouse subs' => 'firehouse subs', 'qdoba' => 'qdoba',
    'tim hortons' => 'tim hortons', 'krispy kreme' => 'krispy kreme', 'white castle' => 'white castle',
    'del taco' => 'del taco', 'buffalo wild wings' => 'buffalo wild wings', 'texas roadhouse' => 'texas roadhouse',
];

// Words ignored when counting how much of the typed text an item covers.
const FS_RS_STOPWORDS = ['with', 'and', 'the', 'a', 'an', 'of', 'w', 'in', 'on', 'or', 'n'];

/** Lower-cases, flattens accents and curly apostrophes to plain ASCII. */
function fs_rs_ascii($text) {
    $text = str_replace(["\u{2019}", "\u{2018}", "\u{00B4}", '`'], "'", (string) $text);
    $text = strtr($text, [
        'À' => 'a', 'Á' => 'a', 'Â' => 'a', 'Ã' => 'a', 'Ä' => 'a', 'Å' => 'a', 'à' => 'a', 'á' => 'a', 'â' => 'a', 'ã' => 'a', 'ä' => 'a', 'å' => 'a',
        'È' => 'e', 'É' => 'e', 'Ê' => 'e', 'Ë' => 'e', 'è' => 'e', 'é' => 'e', 'ê' => 'e', 'ë' => 'e',
        'Ì' => 'i', 'Í' => 'i', 'Î' => 'i', 'Ï' => 'i', 'ì' => 'i', 'í' => 'i', 'î' => 'i', 'ï' => 'i',
        'Ò' => 'o', 'Ó' => 'o', 'Ô' => 'o', 'Õ' => 'o', 'Ö' => 'o', 'ò' => 'o', 'ó' => 'o', 'ô' => 'o', 'õ' => 'o', 'ö' => 'o',
        'Ù' => 'u', 'Ú' => 'u', 'Û' => 'u', 'Ü' => 'u', 'ù' => 'u', 'ú' => 'u', 'û' => 'u', 'ü' => 'u',
        'Ñ' => 'n', 'ñ' => 'n', 'Ç' => 'c', 'ç' => 'c', 'ß' => 'ss', '&' => ' and ',
    ]);
    return strtolower($text);
}

/** Words of a text: lower case, apostrophes removed (McDonald's => mcdonalds), anything else a separator. */
function fs_rs_words($text) {
    $text = str_replace("'", '', fs_rs_ascii($text));
    $text = preg_replace('/[^a-z0-9]+/', ' ', $text);
    $words = preg_split('/\s+/', trim((string) $text), -1, PREG_SPLIT_NO_EMPTY);
    return $words ?: [];
}

/** Cleans typed search text for sending: trimmed, single spaces, no control characters, at most 80 characters. */
function fs_rs_clean_query($text) {
    $text = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', (string) $text);
    $text = trim((string) preg_replace('/\s+/u', ' ', (string) $text));
    return mb_substr($text, 0, 80);
}

/** Edit distance where two neighbouring letters swapped (subwya / subway) count as one edit. */
function fs_rs_distance($a, $b) {
    $d = levenshtein($a, $b);
    if ($d === 2 && strlen($a) === strlen($b)) {
        for ($i = 0, $n = strlen($a) - 1; $i < $n; $i++) {
            $swapped = $a;
            $swapped[$i] = $a[$i + 1];
            $swapped[$i + 1] = $a[$i];
            if ($swapped === $b) return 1;
        }
    }
    return $d;
}

/** Reduces a word to a comparable stem: plural and possessive endings removed (fries/fry, wings/wing). */
function fs_rs_stem($word) {
    $n = strlen($word);
    if ($n > 4 && substr($word, -3) === 'ies') return substr($word, 0, -3) . 'y';
    if ($n > 3 && substr($word, -1) === 's' && substr($word, -2) !== 'ss') return substr($word, 0, -1);
    return $word;
}

/**
 * Finds a known chain at the start of the typed words. Returns [number of words used, stored spelling],
 * or [0, ''] when none. An exact match wins; otherwise a close spelling (one or two letters off) counts.
 */
function fs_rs_find_chain(array $words) {
    for ($take = min(3, count($words)); $take >= 1; $take--) {
        $lead = implode(' ', array_slice($words, 0, $take));
        if (isset(FS_RS_ALIASES[$lead])) return [$take, FS_RS_ALIASES[$lead]];
    }
    for ($take = min(3, count($words)); $take >= 1; $take--) {
        $lead = implode(' ', array_slice($words, 0, $take));
        if (strlen($lead) < 5) continue;
        $limit = strlen($lead) >= 8 ? 2 : 1;
        $best = null;
        $bestDistance = $limit + 1;
        foreach (FS_RS_ALIASES as $key => $name) {
            if (substr_count($key, ' ') !== $take - 1) continue;
            $d = fs_rs_distance($lead, (string) $key);
            if ($d < $bestDistance) { $bestDistance = $d; $best = $name; }
        }
        if ($best !== null) return [$take, $best];
    }
    return [0, ''];
}

/**
 * The search expressions to try, in order. Each is ['expr' => text sent to fatsecret, 'why' => short label].
 *  - the words as typed;
 *  - the same with a known chain name spelled the way fatsecret stores it (mcdonalds => mcdonald's);
 *  - without the first word (the chain name may not be part of the searched text);
 *  - the first word alone (the chain's whole menu, narrowed down locally afterwards).
 */
function fs_rs_variants($query) {
    $query = fs_rs_clean_query($query);
    $words = fs_rs_words($query);
    if (!$words) return [];
    $out = [];
    $add = function ($expr, $why) use (&$out) {
        $expr = trim($expr);
        foreach ($out as $existing) if (strtolower($existing['expr']) === strtolower($expr)) return;
        if ($expr !== '') $out[] = ['expr' => $expr, 'why' => $why];
    };
    $add($query, 'as typed');

    // Known chain at the start of the words: swap in the stored spelling (a typo in the chain name is corrected)
    [$aliasWords, $aliasName] = fs_rs_find_chain($words);
    $rest = $aliasWords ? array_slice($words, $aliasWords) : [];
    if ($aliasWords) $add(trim($aliasName . ' ' . implode(' ', $rest)), 'chain spelling');

    if (count($words) >= 2) {
        $add(implode(' ', array_slice($words, $aliasWords ?: 1)), 'without first word');
        $add($aliasWords ? $aliasName : $words[0], 'first word only');
    }
    return array_slice($out, 0, 4);
}

/** How well one typed word matches any of the item's words (0 to 1). $candidates holds stems, including joined neighbours. */
function fs_rs_word_score($word, array $candidates) {
    $best = 0.0;
    $len = strlen($word);
    foreach ($candidates as $c) {
        if ($c === $word) return 1.0;
        $clen = strlen($c);
        // Typed the start of a word ("quar" for quarter)
        if ($len >= 3 && $clen > $len && strpos($c, $word) === 0) $best = max($best, 0.85);
        // A typo or two
        $d = fs_rs_distance($word, $c);
        if ($len >= 6 && $d <= 2) $best = max($best, 0.75);
        elseif ($len >= 4 && $d <= 1) $best = max($best, 0.85);
    }
    return $best;
}

/**
 * Scores an item against the typed text. Returns ['score' => 0..1.05 (ranking), 'coverage' => 0..1 share
 * of typed words found, 'exact' => bool]. The item's brand and name are matched together as one set of words.
 */
function fs_rs_score($query, $brand, $name) {
    $typed = array_values(array_filter(fs_rs_words($query), function ($w) { return !in_array($w, FS_RS_STOPWORDS, true); }));
    if (!$typed) $typed = fs_rs_words($query);
    if (!$typed) return ['score' => 0.0, 'coverage' => 0.0, 'exact' => false];

    $itemWords = fs_rs_words($brand . ' ' . $name);
    $stems = array_map('fs_rs_stem', $itemWords);
    // Candidates: each word plus 2- and 3-word joins ("cheese burger" => "cheeseburger")
    $candidates = $stems;
    for ($i = 0, $n = count($stems); $i < $n; $i++) {
        if ($i + 1 < $n) $candidates[] = $stems[$i] . $stems[$i + 1];
        if ($i + 2 < $n) $candidates[] = $stems[$i] . $stems[$i + 1] . $stems[$i + 2];
    }
    $candidates = array_values(array_unique($candidates));

    $total = 0.0;
    for ($i = 0, $n = count($typed); $i < $n; $i++) {
        $score = fs_rs_word_score(fs_rs_stem($typed[$i]), $candidates);
        // Two typed words may be one item word ("cheese burger" typed, "cheeseburger" stored)
        if ($score < 1.0 && $i + 1 < $n) {
            $joined = fs_rs_word_score(fs_rs_stem($typed[$i] . $typed[$i + 1]), $candidates);
            if ($joined >= 0.85 && $joined > $score) { $total += $joined * 2; $i++; continue; }
        }
        $total += $score;
    }
    $coverage = min(1.0, $total / count($typed));

    // Ranking extras: typed words appearing together in order, and a small nudge for shorter names
    $rank = $coverage;
    $phrase = implode(' ', array_map('fs_rs_stem', $typed));
    if ($coverage >= 0.999 && strpos(implode(' ', $stems), $phrase) !== false) $rank += 0.05;
    $rank -= 0.002 * max(0, count($itemWords) - count($typed));
    return ['score' => round($rank, 4), 'coverage' => round($coverage, 4), 'exact' => $coverage >= 0.999];
}

/** True when an item covers enough of the typed words to be listed. */
function fs_rs_keep($coverage, $typedWordCount) {
    return $typedWordCount <= 1 ? $coverage >= 0.75 : $coverage >= 0.6;
}

/** Number of meaningful typed words (stop words excluded), at least 1. */
function fs_rs_word_count($query) {
    $typed = array_filter(fs_rs_words($query), function ($w) { return !in_array($w, FS_RS_STOPWORDS, true); });
    return max(1, count($typed));
}
