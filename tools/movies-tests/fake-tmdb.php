<?php
// Stand-in for TMDB used by the tests: php -S 127.0.0.1:8081 fake-tmdb.php
// Answers only when the test token is sent in the header. Movie 404 is unknown, movie 500 fails.
header('Content-Type: application/json');
if (($_SERVER['HTTP_AUTHORIZATION'] ?? '') !== 'Bearer secret-test-token') { http_response_code(401); exit('{}'); }
$movies = [
    10 => ['The Big Test', '1999-05-01', '/big.jpg', ['Ann One', 'Bob Two', 'Cy Three', 'Di Four'], ['Comedy']],
    11 => ['Big Sequel', '2004-07-01', null, ['Ann One'], ['Action', 'Comedy']],
    12 => ['<b>Big</b> Markup', '', '/../evil.jpg', [], []],
];
$basic = function ($id) use ($movies) {
    return ['id' => $id, 'title' => $movies[$id][0], 'release_date' => $movies[$id][1], 'poster_path' => $movies[$id][2], 'overview' => 'x'];
};
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if ($path === '/search/movie') {
    $q = strtolower($_GET['query'] ?? '');
    echo json_encode(['results' => array_map($basic, array_values(array_filter(array_keys($movies), fn($id) => str_contains(strtolower($movies[$id][0]), $q))))]);
} elseif (preg_match('#^/movie/(\d+)$#', $path, $m)) {
    $id = (int) $m[1];
    if (!isset($movies[$id])) { http_response_code($id === 500 ? 500 : 404); exit('{}'); }
    $cast = [];
    foreach ($movies[$id][3] as $i => $name) array_unshift($cast, ['name' => $name, 'order' => $i]);   // out of order on purpose
    $extra = ($_GET['append_to_response'] ?? '') === 'credits' ? ['credits' => ['cast' => $cast]] : [];
    echo json_encode($basic($id) + ['genres' => array_map(fn($g) => ['id' => 1, 'name' => $g], $movies[$id][4])] + $extra);
}
