<?php
// Tests for the Movies sharing rules (dev tool, never deployed), on SQLite in memory. social.test.js runs this file too.
//   php -d extension_dir=<php>/ext -d extension=pdo_sqlite tools/movies-tests/social.test.php
require __DIR__ . '/../../htdocs/api/movies-lib.php';
require __DIR__ . '/../../htdocs/api/movies-social-lib.php';
$failed = 0;
function check($ok, $msg) { global $failed; echo ($ok ? 'ok   - ' : 'FAIL - ') . $msg . "\n"; if (!$ok) $failed++; }
class Db extends PDO {
    public function prepare(string $q, array $o = []): PDOStatement|false { return parent::prepare(str_replace(['INSERT IGNORE', ' FOR UPDATE'], ['INSERT OR IGNORE', ''], $q), $o); }
}
$pdo = new Db('sqlite::memory:', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
$pdo->sqliteCreateFunction('UTC_TIMESTAMP', fn() => gmdate('Y-m-d H:i:s'));
// The same tables as the browser tests
preg_match_all("/^\s+'((?:movies_|suite_users)[^']+)',$/m", file_get_contents(__DIR__ . '/sqlite-config.php'), $tables);
foreach ($tables[1] as $t) $pdo->exec("CREATE TABLE $t");
$pdo->exec("INSERT INTO suite_users (id, username, password_hash) VALUES (1, 'Olive', 'x'), (2, 'Max', 'x'), (3, 'Nora', 'x'), (4, 'Open', NULL)");
[$olive, $max, $nora, $open] = array_map(fn($id, $p) => ['id' => $id, 'password_hash' => $p], [1, 2, 3, 4], ['x', 'x', 'x', null]);
$id = fn($n) => sprintf('00000000-0000-4000-8000-%012d', $n);
$second = 10;
$put = function ($owner, $store, $n, $fields) use ($pdo, $id, &$second) {
    $base = $store === 'lists' ? ['name' => 'L'] : ['tmdb_id' => null, 'title' => 'M', 'year' => null, 'cast' => [], 'watches' => [], 'want' => true, 'list_ids' => [], 'note' => ''];
    moviesPush($pdo, $owner['id'], [['store' => $store, 'record' => $fields + $base + ['id' => $id($n), 'created_at' => 'x', 'updated_at' => '2027-01-01T00:00:' . $second++ . '.000Z', 'deleted' => false]]]);
};
/** The status a refused call answers with, or 0 when it went through. */
$status = function ($work) { try { $work(); } catch (MoviesSyncError $e) { return $e->status; } return 0; };
$joined = fn($user) => moviesSocial($pdo, $user)['joined'];

$L = $id(1);
$put($olive, 'lists', 1, ['name' => 'Scary']);
$put($olive, 'movies', 2, ['title' => 'Seen', 'watches' => [['id' => $id(9), 'date' => '2026-12-25']], 'want' => false, 'list_ids' => [$L], 'note' => 'PRIVATE']);
$put($olive, 'movies', 3, ['title' => 'Elsewhere', 'note' => 'SECRET']);

check($status(fn() => moviesInvite($pdo, $open, $L, 'Max', false)) === 403, 'sharing needs a password');
check($status(fn() => moviesInvite($pdo, $max, $L, 'Nora', false)) === 404, 'nobody can share a list that is not theirs');
check($status(fn() => moviesInvite($pdo, $olive, $L, 'Ma', false)) === 404 && $status(fn() => moviesInvite($pdo, $olive, $L, 'Olive', false)) === 400, 'the username must be exact, and not your own');
check($status(fn() => moviesJoin($pdo, $max, 1, $L, true)) === 404 && $joined($max) === [], 'joining without an invitation is refused');

moviesInvite($pdo, $olive, $L, 'Max', false);
$pending = moviesSocial($pdo, $max);
check(count($pending['invites']) === 1 && $pending['joined'] === [] && !str_contains(json_encode($pending), 'Seen'), 'an invitation shows the name of the list but no movies');
check($status(fn() => moviesJoin($pdo, $nora, 1, $L, true)) === 404 && $joined($nora) === [], 'someone else cannot use it');
moviesJoin($pdo, $max, 1, $L, true);
$seen = $joined($max);
check(count($seen) === 1 && $seen[0]['movies'] === [['tmdb_id' => null, 'title' => 'Seen', 'year' => null, 'cast' => [], 'watched' => true]], 'a member sees the movies in the list and nothing more about them');
check(!preg_match('/PRIVATE|SECRET|Elsewhere|2026-12-25/', json_encode(moviesSocial($pdo, $max))), 'no notes, watch dates or other movies');
moviesInvite($pdo, $olive, $L, 'max', true);
check($joined($max)[0]['movies'][0]['note'] === 'PRIVATE' && !str_contains(json_encode($joined($max)), 'SECRET'), 'notes switched on reach a member without joining again');
moviesInvite($pdo, $olive, $L, 'Max', false);
check(!str_contains(json_encode($joined($max)), 'PRIVATE'), 'and are gone when switched off');
$put($olive, 'movies', 4, ['title' => 'Added later', 'list_ids' => [$L]]);
check(count($joined($max)[0]['movies']) === 2, 'later changes show');
check(moviesSocial($pdo, $olive)['members'] === [['listId' => $L, 'username' => 'Max', 'joined' => true, 'notes' => false]] && moviesSocial($pdo, $nora)['members'] === [], 'only the owner sees who is on it');
moviesRemoveMember($pdo, $nora, $L, 'Max');
check(count($joined($max)) === 1, 'only the owner can remove someone');
moviesRemoveMember($pdo, $olive, $L, 'Max');
check($joined($max) === [] && $status(fn() => moviesJoin($pdo, $max, 1, $L, true)) === 404, 'a removed member gets nothing and cannot come back');
moviesInvite($pdo, $olive, $L, 'Max', false);
moviesJoin($pdo, $max, 1, $L, true);
moviesJoin($pdo, $max, 1, $L, false);
check($joined($max) === [] && moviesSocial($pdo, $olive)['members'] === [], 'a member can leave');
moviesInvite($pdo, $olive, $L, 'Open', false);
check($status(fn() => moviesJoin($pdo, $open, 1, $L, true)) === 403, 'joining needs a password');

// Web links
check($status(fn() => moviesLinkSet($pdo, $open, $L, false)) === 403 && $status(fn() => moviesLinkSet($pdo, $max, $L, false)) === 404, 'a link needs a password and your own list');
$token = moviesLinkSet($pdo, $olive, $L, false)['token'];
$linked = json_encode(moviesLinked($pdo, $token));
check(str_contains($linked, 'Seen') && !preg_match('/PRIVATE|SECRET|Elsewhere|2026-12-25|Olive/', $linked), 'a link shows the list without notes, watch dates or whose it is');
check(moviesLinkSet($pdo, $olive, $L, true)['token'] === $token && str_contains(json_encode(moviesLinked($pdo, $token)), 'PRIVATE'), 'switching notes on keeps the same link');
check(moviesLinkGet($pdo, 2, $L)['token'] === '', 'nobody else can look the link up');
moviesLinkRevoke($pdo, 2, $L);
check($status(fn() => moviesLinked($pdo, $token)) === 0, 'or turn it off');
moviesLinkRevoke($pdo, 1, $L);
check($status(fn() => moviesLinked($pdo, $token)) === 404, 'a link that is off shows nothing');
$new = moviesLinkSet($pdo, $olive, $L, false)['token'];
check($new !== $token && $status(fn() => moviesLinked($pdo, $token)) === 404, 'a new link does not revive the old one');
foreach (['', 'x', null, ['a'], $new . "\n", strtoupper($new) . 'A'] as $bad) check($status(fn() => moviesLinked($pdo, $bad)) === 404, 'bad token ' . json_encode($bad));

// Sending a movie
check($status(fn() => moviesSendTo($pdo, $open, $id(2), 'Max', false)) === 403 && $status(fn() => moviesSendTo($pdo, $max, $id(2), 'Nora', false)) === 404, 'sending needs a password and your own movie');
moviesSendTo($pdo, $olive, $id(2), 'Max', false);
check(!preg_match('/PRIVATE|watch|2026/', json_encode(moviesSocial($pdo, $max)['offers'])), 'a sent movie carries no note or watch dates');
moviesSendTo($pdo, $olive, $id(2), 'Max', true);
$offers = moviesSocial($pdo, $max)['offers'];
check(count($offers) === 1 && $offers[0]['movie']['note'] === 'PRIVATE' && $offers[0]['from'] === 'Olive', 'sending it again replaces it, with the note when asked');
moviesAnswer($pdo, $nora, 1, $id(2));
check(count(moviesSocial($pdo, $max)['offers']) === 1, 'nobody else can answer it');
moviesAnswer($pdo, $max, 1, $id(2));
check(moviesSocial($pdo, $max)['offers'] === [], 'answering takes it away');

// Deleting the list ends every share of it
moviesInvite($pdo, $olive, $L, 'Max', true);
moviesJoin($pdo, $max, 1, $L, true);
$put($olive, 'lists', 1, ['name' => 'Scary', 'deleted' => true]);
check($joined($max) === [] && $status(fn() => moviesLinked($pdo, $new)) === 404, 'a deleted list is gone for members and links');
exit($failed ? 1 : 0);
