<?php
// WebAppSuite Movies lookup API
// Looks movies up in TMDB for a signed-in profile; the token stays on the server. Rules are in movies-tmdb-lib.php.
// Actions: search (GET q) -> { results }, info (GET ids, comma separated) -> { movies, missing }.

$API_VERSION = '1.0';

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/../Plate/api/lib/common.php';
require_once __DIR__ . '/movies-tmdb-lib.php';

fs_json_endpoint_setup();

try {
    $pdo = getDbConnection();
    if (!$pdo) throw new MoviesError(503, 'Database service unavailable.');
    $user = authenticateUser($pdo, getAuthToken());
    if (!$user) throw new MoviesError(401, 'Sign in to search for movies.');
    if (moviesToken() === '' || !function_exists('curl_init')) {
        throw new MoviesError(500, 'Movie search is not set up on this server yet.');
    }
    moviesEnsureTables($pdo);
    switch ((string) ($_GET['action'] ?? '')) {
        case 'search':
            $result = ['results' => moviesSearch($pdo, (int) $user['id'], $_GET['q'] ?? '')];
            break;
        case 'info':
            $result = moviesInfo($pdo, (int) $user['id'], $_GET['ids'] ?? '');
            break;
        default:
            throw new MoviesError(400, 'Invalid action request.');
    }
    fs_respond(['success' => true] + $result);
} catch (MoviesError $e) {
    fs_respond(['success' => false, 'error' => $e->getMessage()], $e->status);
} catch (PDOException $e) {
    error_log('movies lookup failed: ' . fs_redact($e->getMessage()));
    fs_respond(['success' => false, 'error' => 'The server could not complete that.'], 500);
}
