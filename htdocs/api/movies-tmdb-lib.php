<?php
// WebAppSuite Movies TMDB library
// Turns TMDB answers into the few fields the app shows, and keeps movie details in movies_tmdb_cache.
// TMDB's terms allow keeping its data for at most six months, so cached rows are dropped after MOVIES_CACHE_DAYS.
// Needs Plate/api/lib/common.php (fs_http_multi, fs_secrets).

$MOVIES_TMDB_LIB_VERSION = '1.1';

const MOVIES_CACHE_DAYS = 150;
const MOVIES_CALLS_PER_HOUR = 600;                   // requests to TMDB one profile may cause
const MOVIES_MAX_IDS = 20;                           // movies in one info request
const MOVIES_CAST_SHOWN = 3;

class MoviesError extends Exception {
    public $status;
    public function __construct($status, $message) {
        parent::__construct($message);
        $this->status = $status;
    }
}

/** The configured token, or '' when it is missing or still the placeholder. It is registered so fs_redact hides it. */
function moviesToken() {
    $path = __DIR__ . '/../Movies/api/config.php';
    if (!defined('MOVIES_TMDB_TOKEN') && is_file($path)) require_once $path;
    $token = defined('MOVIES_TMDB_TOKEN') ? trim((string) MOVIES_TMDB_TOKEN) : '';
    if ($token === '' || strpos($token, 'PASTE_') === 0) return '';
    fs_secrets($token);
    return $token;
}

/** The fs_http_multi request for one TMDB path. MOVIES_TMDB_BASE replaces the address in tests. */
function moviesRequest($path, array $query) {
    $base = defined('MOVIES_TMDB_BASE') ? MOVIES_TMDB_BASE : 'https://api.themoviedb.org/3';
    return ['url' => $base . $path . '?' . http_build_query($query + ['language' => 'en-US']),
        'headers' => ['Accept: application/json', 'Authorization: Bearer ' . moviesToken(), 'User-Agent: Movies/1.0']];
}

/** The fields a search result and full details share, or null when the entry is unusable. */
function moviesBasics($m) {
    if (!is_array($m) || !is_int($m['id'] ?? null) || !is_string($m['title'] ?? null) || trim($m['title']) === '') return null;
    $poster = $m['poster_path'] ?? null;
    return [
        'tmdb_id' => $m['id'],
        'title' => trim($m['title']),
        'year' => preg_match('/^\d{4}/', (string) ($m['release_date'] ?? ''), $y) ? (int) $y[0] : null,
        'poster_path' => is_string($poster) && preg_match('#^/[\w\-]+\.(jpg|png)$#', $poster) ? $poster : null,
    ];
}

/** The movies in a search answer, best match first. */
function moviesSearchList($json) {
    return array_values(array_filter(array_map('moviesBasics', is_array($json['results'] ?? null) ? $json['results'] : [])));
}

/** One movie's details with its first billed actors and genres, or null. */
function moviesDetail($json) {
    $movie = moviesBasics($json);
    if ($movie === null) return null;
    $cast = is_array($json['credits']['cast'] ?? null) ? $json['credits']['cast'] : [];
    usort($cast, function ($a, $b) { return ($a['order'] ?? 999) <=> ($b['order'] ?? 999); });
    $movie['cast'] = array_slice(array_values(array_filter(array_column($cast, 'name'), 'is_string')), 0, MOVIES_CAST_SHOWN);
    $movie['genres'] = array_values(array_filter(array_column(is_array($json['genres'] ?? null) ? $json['genres'] : [], 'name'), 'is_string'));
    return $movie;
}

function moviesEnsureTables(PDO $pdo) {
    $pdo->exec('CREATE TABLE IF NOT EXISTS movies_tmdb_cache (tmdb_id INT UNSIGNED NOT NULL PRIMARY KEY, data_json TEXT NOT NULL, fetched_at INT UNSIGNED NOT NULL)');
    $pdo->exec('CREATE TABLE IF NOT EXISTS movies_fetch_log (user_id INT UNSIGNED NOT NULL, fetched_at INT UNSIGNED NOT NULL)');
}

/** Counts $calls TMDB requests against the profile's hourly limit, or refuses them. */
function moviesSpend(PDO $pdo, $userId, $calls) {
    $pdo->prepare('DELETE FROM movies_fetch_log WHERE fetched_at < ?')->execute([time() - 3600]);
    $count = $pdo->prepare('SELECT COUNT(*) FROM movies_fetch_log WHERE user_id = ?');
    $count->execute([$userId]);
    if ((int) $count->fetchColumn() + $calls > MOVIES_CALLS_PER_HOUR) {
        throw new MoviesError(429, 'Too many movie lookups in the last hour. Try again later, or type the movie in.');
    }
    $add = $pdo->prepare('INSERT INTO movies_fetch_log (user_id, fetched_at) VALUES (?, ?)');
    for ($i = 0; $i < $calls; $i++) $add->execute([$userId, time()]);
}

/** Turns a failed TMDB answer into a message for the user. */
function moviesCheckAnswer(array $r) {
    if ($r['http'] === 200) return;
    if ($r['http'] === 401) throw new MoviesError(500, 'The movie database refused the server\'s token. Check Movies/api/config.php.');
    if ($r['http'] === 429) throw new MoviesError(429, 'The movie database is busy. Try again in a moment.');
    throw new MoviesError(502, 'The movie database could not be reached. Try again, or type the movie in.');
}

function moviesSearch(PDO $pdo, $userId, $query) {
    $query = trim((string) $query);
    if ($query === '' || strlen($query) > 200) throw new MoviesError(400, 'Type a movie to search for.');
    moviesSpend($pdo, $userId, 1);
    $r = fs_http_multi(['search' => moviesRequest('/search/movie', ['query' => $query, 'include_adult' => 'false'])])['search'];
    moviesCheckAnswer($r);
    return moviesSearchList(json_decode($r['body'], true));
}

/** The cached details of these movies, by TMDB number. Rows too old to keep are dropped first. */
function moviesCached(PDO $pdo, array $ids) {
    $pdo->prepare('DELETE FROM movies_tmdb_cache WHERE fetched_at < ?')->execute([time() - MOVIES_CACHE_DAYS * 86400]);
    $movies = [];
    foreach (array_chunk($ids, 100) as $chunk) {
        $stmt = $pdo->prepare('SELECT tmdb_id, data_json, fetched_at FROM movies_tmdb_cache WHERE tmdb_id IN (' . implode(',', array_fill(0, count($chunk), '?')) . ')');
        $stmt->execute($chunk);
        foreach ($stmt->fetchAll() as $row) {
            $movies[(string) $row['tmdb_id']] = json_decode($row['data_json'], true) + ['fetched_at' => (int) $row['fetched_at']];
        }
    }
    return $movies;
}

/**
 * Details for up to MOVIES_MAX_IDS movies, from the cache where possible.
 *
 * @return array ['movies' => details with fetched_at, 'missing' => ids TMDB no longer has]
 */
function moviesInfo(PDO $pdo, $userId, $ids) {
    $ids = array_values(array_unique(explode(',', (string) $ids)));
    if (count($ids) > MOVIES_MAX_IDS) throw new MoviesError(400, 'Too many movies at once.');
    foreach ($ids as $id) {
        if (!preg_match('/^[1-9]\d{0,8}$/', $id)) throw new MoviesError(400, 'Invalid movie.');
    }
    $movies = moviesCached($pdo, $ids);
    $missing = [];
    $want = array_values(array_filter($ids, function ($id) use ($movies) { return !isset($movies[$id]); }));
    if ($want) {
        moviesSpend($pdo, $userId, count($want));
        $requests = [];
        foreach ($want as $id) $requests['m' . $id] = moviesRequest('/movie/' . $id, ['append_to_response' => 'credits']);
        $save = $pdo->prepare('REPLACE INTO movies_tmdb_cache (tmdb_id, data_json, fetched_at) VALUES (?, ?, ?)');
        $failed = null;
        foreach (fs_http_multi($requests) as $key => $r) {
            $id = substr($key, 1);
            $movie = $r['http'] === 200 ? moviesDetail(json_decode($r['body'], true)) : null;
            if ($movie !== null) {
                $now = time();
                $save->execute([$id, json_encode($movie), $now]);
                $movies[$id] = $movie + ['fetched_at' => $now];
            } elseif ($r['http'] === 404) {
                $missing[] = (int) $id;
            } else {
                $failed = $r;
            }
        }
        // Part of an answer is still useful; the app asks again for the rest
        if ($failed && !$movies && !$missing) {
            moviesCheckAnswer($failed);
            throw new MoviesError(502, 'The movie database sent an unusable answer.');
        }
    }
    return ['movies' => array_values($movies), 'missing' => $missing];
}
