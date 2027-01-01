<?php
// Tests for the TMDB lookup rules (dev tool, never deployed), against fake-tmdb.php. browser.test.js runs this file too.
//   php -S 127.0.0.1:8081 tools/movies-tests/fake-tmdb.php
//   php -d extension_dir=<php>/ext -d extension=pdo_sqlite -d extension=curl tools/movies-tests/tmdb.test.php
define('MOVIES_TMDB_TOKEN', 'secret-test-token');
define('MOVIES_TMDB_BASE', 'http://127.0.0.1:8081');
require __DIR__ . '/../../htdocs/Plate/api/lib/common.php';
require __DIR__ . '/../../htdocs/api/movies-tmdb-lib.php';
$failed = 0;
function check($ok, $msg) { global $failed; echo ($ok ? 'ok   - ' : 'FAIL - ') . $msg . "\n"; if (!$ok) $failed++; }
function refused(callable $f) { try { $f(); } catch (MoviesError $e) { return $e->status; } return 0; }

$pdo = new PDO('sqlite::memory:', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
moviesEnsureTables($pdo);
$spent = fn() => (int) $pdo->query('SELECT COUNT(*) FROM movies_fetch_log')->fetchColumn();

check(moviesToken() === 'secret-test-token' && !str_contains(fs_json(['a' => 'x secret-test-token']), 'secret-test-token'), 'the token is hidden from output');
$found = moviesSearch($pdo, 1, ' big ');
check(count($found) === 3 && $found[0] === ['tmdb_id' => 10, 'title' => 'The Big Test', 'year' => 1999, 'poster_path' => '/big.jpg'], 'search results are reduced');
check($found[2]['year'] === null && $found[2]['poster_path'] === null, 'no year, and an odd poster path is dropped');
check(refused(fn() => moviesSearch($pdo, 1, '  ')) === 400, 'an empty search is refused');

$info = moviesInfo($pdo, 1, '10,404');
check($info['movies'][0]['cast'] === ['Ann One', 'Bob Two', 'Cy Three'] && $info['movies'][0]['genres'] === ['Comedy'], 'top three actors in billing order, and genres');
check($info['missing'] === [404], 'an unknown movie is reported missing');
$before = $spent();
moviesInfo($pdo, 2, '10');
check($spent() === $before, 'a cached movie costs no request');
$pdo->exec('UPDATE movies_tmdb_cache SET fetched_at = ' . (time() - 151 * 86400));
$again = moviesInfo($pdo, 1, '10');
check($spent() === $before + 1 && $again['movies'][0]['fetched_at'] >= time() - 5, 'an old cached movie is fetched again');
check(count(moviesInfo($pdo, 1, '10,500')['movies']) === 1, 'one failure keeps the rest');
check(refused(fn() => moviesInfo($pdo, 1, '500')) === 502, 'nothing but failures is an error');
check(refused(fn() => moviesInfo($pdo, 1, '10;DROP')) === 400 && refused(fn() => moviesInfo($pdo, 1, implode(',', range(1, 21)))) === 400, 'bad or too many ids are refused');
$add = $pdo->prepare('INSERT INTO movies_fetch_log VALUES (1, ?)');
for ($i = 0; $i < 600; $i++) $add->execute([time()]);
check(refused(fn() => moviesSearch($pdo, 1, 'big')) === 429, 'the hourly limit holds');
check(refused(fn() => moviesSearch($pdo, 2, 'big')) === 0, 'for that profile only');
$pdo->exec('UPDATE movies_fetch_log SET fetched_at = ' . (time() - 3700));
check(refused(fn() => moviesSearch($pdo, 1, 'big')) === 0, 'and ends after an hour');
exit($failed ? 1 : 0);
