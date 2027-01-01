<?php
// Tests for the Movies sync rules (dev tool, never deployed), on SQLite in memory. sync.test.js runs this file too.
//   php -d extension_dir=<php>/ext -d extension=pdo_sqlite tools/movies-tests/sync.test.php
require __DIR__ . '/../../htdocs/api/movies-lib.php';
$failed = 0;
function check($ok, $msg) { global $failed; echo ($ok ? 'ok   - ' : 'FAIL - ') . $msg . "\n"; if (!$ok) $failed++; }
class Db extends PDO {
    public function prepare(string $q, array $o = []): PDOStatement|false { return parent::prepare(str_replace(['INSERT IGNORE', ' FOR UPDATE'], ['INSERT OR IGNORE', ''], $q), $o); }
}
$pdo = new Db('sqlite::memory:', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
$pdo->exec('CREATE TABLE movies_sync_state (user_id INTEGER PRIMARY KEY, last_seq INT)');
$pdo->exec('CREATE TABLE movies_records (user_id INT, store TEXT, record_id TEXT, data_json TEXT, client_updated_at TEXT, deleted INT, change_seq INT, PRIMARY KEY (user_id, store, record_id))');
$id = fn($n) => sprintf('00000000-0000-4000-8000-%012d', $n);
$movie = fn($n, $at, $extra = []) => ['store' => 'movies', 'record' => $extra + ['id' => $id($n), 'created_at' => 'x', 'updated_at' => "2027-01-01T00:00:$at.000Z", 'deleted' => false,
    'tmdb_id' => null, 'title' => 'M', 'year' => null, 'cast' => [], 'watches' => [], 'want' => true, 'list_ids' => [], 'note' => '']];
$refused = function ($item) use ($pdo) { try { moviesPush($pdo, 1, [$item]); } catch (MoviesSyncError $e) { return true; } return false; };

check(moviesPush($pdo, 1, [$movie(1, '10', ['title' => 'Amélie'])])['accepted'] === 1, 'a new record is stored');
check(moviesPull($pdo, 1, 0)['records'][0]['record']['title'] === 'Amélie' && moviesPull($pdo, 1, 1)['records'] === [], 'and pulled once');
$r = moviesPush($pdo, 1, [$movie(1, '05', ['title' => 'Older'])]);
check($r['accepted'] === 0 && $r['stale'][0]['record']['title'] === 'Amélie', 'an older edit gets the newer copy back');
$r = moviesPush($pdo, 1, [$movie(1, '10')]);
check($r === ['accepted' => 0, 'stale' => []], 'the same record twice changes nothing');
check(moviesPush($pdo, 1, [$movie(1, '20', ['deleted' => true])])['accepted'] === 1 && moviesPull($pdo, 1, 1)['records'][0]['record']['deleted'] === true, 'a delete travels');
check(moviesPull($pdo, 2, 0)['records'] === [], 'another profile sees nothing');
moviesPush($pdo, 2, [$movie(1, '01', ['title' => 'Theirs'])]);
check(moviesPull($pdo, 1, 0)['records'][0]['record']['title'] === 'M', 'and cannot overwrite the same id');
$many = [];
for ($i = 100; $i < 300; $i++) $many[] = $movie($i, '30');
moviesPush($pdo, 3, $many);
moviesPush($pdo, 3, [$movie(400, '30')]);
$page = moviesPull($pdo, 3, 0);
check($page['hasMore'] && count($page['records']) === 200 && count(moviesPull($pdo, 3, $page['cursor'])['records']) === 1, 'long pulls come in pages');
foreach ([
    'a bad id' => $movie(1, '40', ['id' => 'x']), 'a bad time' => $movie(1, '4'), 'a bad title' => $movie(1, '40', ['title' => 5]),
    'a bad watch date' => $movie(1, '40', ['watches' => [['id' => $id(1), 'date' => 'soon']]]), 'a bad list id' => $movie(1, '40', ['list_ids' => ['x']]),
    'a bad TMDB number' => $movie(1, '40', ['tmdb_id' => '5']), 'an oversized record' => $movie(1, '40', ['note' => str_repeat('a', 70000)]),
    'an unknown store' => ['store' => 'info', 'record' => $movie(1, '40')['record']], 'a nonsense item' => 'x',
] as $what => $item) check($refused($item), "$what is refused");
foreach (['', '2020', '2027-01-01', '2027-01-01T10:30'] as $date) {
    check(!$refused($movie(9, '41', ['watches' => [['id' => $id(1), 'date' => $date]]])), "watch date '$date' is accepted");
}
try { moviesPush($pdo, 1, [$movie(50, '40'), $movie(51, '4')]); } catch (MoviesSyncError $e) { /* expected */ }
check(!in_array($id(50), array_map(fn($x) => $x['record']['id'], moviesPull($pdo, 1, 0)['records']), true), 'a batch with a bad record changes nothing');
exit($failed ? 1 : 0);
