<?php
// WebAppSuite Movies Sync API
// Any signed-in profile; each only ever sees its own rows. The rules are in movies-lib.php.
// Actions: pull (GET since) -> { records, cursor, hasMore }, push (POST JSON records) -> { accepted, stale }.

$API_VERSION = '1.0';

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/movies-lib.php';

ini_set('display_errors', '0');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

const MOVIES_MAX_BODY_BYTES = 2097152;

function moviesSend($status, $body) {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($body);
    exit;
}

try {
    $pdo = getDbConnection();
    if (!$pdo) throw new MoviesSyncError(503, 'Database service unavailable.');
    $action = (string) ($_GET['action'] ?? '');
    $body = [];
    if ($action === 'push') {
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') throw new MoviesSyncError(405, 'Use POST.');
        $raw = file_get_contents('php://input', false, null, 0, MOVIES_MAX_BODY_BYTES + 1);
        if (strlen($raw) > MOVIES_MAX_BODY_BYTES) throw new MoviesSyncError(413, 'Request is too large.');
        $body = json_decode($raw, true);
        if (!is_array($body)) throw new MoviesSyncError(400, 'Invalid request.');
    }
    $user = authenticateUser($pdo, getAuthToken($body));
    if (!$user) throw new MoviesSyncError(401, 'Authentication required.');
    switch ($action) {
        case 'pull':
            $result = moviesPull($pdo, (int) $user['id'], $_GET['since'] ?? 0);
            break;
        case 'push':
            $result = moviesPush($pdo, (int) $user['id'], $body['records'] ?? null);
            break;
        default:
            throw new MoviesSyncError(400, 'Invalid action request.');
    }
    moviesSend(200, ['success' => true] + $result);
} catch (MoviesSyncError $e) {
    moviesSend($e->status, ['success' => false, 'error' => $e->getMessage()]);
} catch (PDOException $e) {
    error_log('movies sync failed: ' . $e->getMessage());
    moviesSend(500, ['success' => false, 'error' => 'The server could not complete that. Has api/setup.php been run?']);
}
