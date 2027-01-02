<?php
// WebAppSuite Movies Sync API
// Any signed-in profile; each only ever sees its own rows. The rules are in movies-lib.php.
// Actions: pull (GET since) -> { records, cursor, hasMore }, push (POST JSON records) -> { accepted, stale },
// and for sharing (movies-social-lib.php): social (GET), link_get (GET list_id), and by POST JSON send, answer, invite,
// remove_member, join, link_set and link_revoke.

$API_VERSION = '1.1';

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/movies-lib.php';
require_once __DIR__ . '/movies-social-lib.php';

ini_set('display_errors', '0');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

const MOVIES_MAX_BODY_BYTES = 2097152;
const MOVIES_POST_ACTIONS = ['push', 'send', 'answer', 'invite', 'remove_member', 'join', 'link_set', 'link_revoke'];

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
    if (in_array($action, MOVIES_POST_ACTIONS, true)) {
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
        case 'social':
            $result = moviesSocial($pdo, $user);
            break;
        case 'send':
            $result = moviesSendTo($pdo, $user, $body['movie_id'] ?? '', $body['username'] ?? '', !empty($body['notes']));
            break;
        case 'answer':
            $result = moviesAnswer($pdo, $user, $body['sender'] ?? 0, $body['movie_id'] ?? '');
            break;
        case 'invite':
            $result = moviesInvite($pdo, $user, $body['list_id'] ?? '', $body['username'] ?? '', !empty($body['notes']));
            break;
        case 'remove_member':
            $result = moviesRemoveMember($pdo, $user, $body['list_id'] ?? '', $body['username'] ?? '');
            break;
        case 'join':
            $result = moviesJoin($pdo, $user, $body['owner'] ?? 0, $body['list_id'] ?? '', !empty($body['accept']));
            break;
        case 'link_get':
            $result = moviesLinkGet($pdo, (int) $user['id'], $_GET['list_id'] ?? '');
            break;
        case 'link_set':
            $result = moviesLinkSet($pdo, $user, $body['list_id'] ?? '', !empty($body['notes']));
            break;
        case 'link_revoke':
            $result = moviesLinkRevoke($pdo, (int) $user['id'], $body['list_id'] ?? '');
            break;
        default:
            throw new MoviesSyncError(400, 'Invalid action request.');
    }
    moviesSend(200, ['success' => true] + $result);
} catch (MoviesSyncError $e) {
    moviesSend($e->status, ['success' => false, 'error' => $e->getMessage()] + $e->extra);
} catch (PDOException $e) {
    error_log('movies sync failed: ' . $e->getMessage());
    moviesSend(500, ['success' => false, 'error' => 'The server could not complete that. Has api/setup.php been run?']);
}
