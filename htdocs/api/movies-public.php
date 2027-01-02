<?php
// WebAppSuite Movies shared link
// Read-only and without sign-in: the one list a link's token names (GET t) -> { name, movies }, with posters and actors.
// Nothing about the profile is sent. A turned-off link or a deleted list answers 404.

$API_VERSION = '1.0';

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/../Plate/api/lib/common.php';
require_once __DIR__ . '/movies-lib.php';
require_once __DIR__ . '/movies-social-lib.php';
require_once __DIR__ . '/movies-tmdb-lib.php';

const MOVIES_PUBLIC_LOOKUPS = 40;                    // TMDB requests one visit may cause; the rest arrive on later visits

fs_json_endpoint_setup();
header('X-Robots-Tag: noindex, nofollow');

try {
    $pdo = getDbConnection();
    if (!$pdo) throw new MoviesSyncError(503, 'Database service unavailable.');
    $linked = moviesLinked($pdo, $_GET['t'] ?? '');
    $ids = array_values(array_unique(array_filter(array_column($linked['movies'], 'tmdb_id'))));
    $infos = [];
    try {
        moviesEnsureTables($pdo);
        $infos = moviesCached($pdo, $ids);
        $missing = array_slice(array_values(array_filter($ids, function ($id) use ($infos) { return !isset($infos[$id]); })), 0, MOVIES_PUBLIC_LOOKUPS);
        // Counted against the list owner's hourly limit
        if (moviesToken() !== '') {
            foreach (array_chunk($missing, MOVIES_MAX_IDS) as $chunk) {
                foreach (moviesInfo($pdo, $linked['userId'], implode(',', $chunk))['movies'] as $info) $infos[$info['tmdb_id']] = $info;
            }
        }
    } catch (MoviesError $e) {
        // The list still shows, without the details that could not be had
    }
    $movies = array_map(function ($m) use ($infos) {
        $info = $infos[$m['tmdb_id'] ?? 0] ?? null;
        unset($m['tmdb_id']);
        return ['poster_path' => $info['poster_path'] ?? null, 'cast' => $info['cast'] ?? $m['cast']] + $m;
    }, $linked['movies']);
    fs_respond(['success' => true, 'name' => $linked['name'], 'movies' => $movies]);
} catch (MoviesSyncError $e) {
    fs_respond(['success' => false, 'error' => $e->getMessage()], $e->status);
} catch (PDOException $e) {
    error_log('movies shared link failed: ' . fs_redact($e->getMessage()));
    fs_respond(['success' => false, 'error' => 'The list could not be loaded.'], 500);
}
