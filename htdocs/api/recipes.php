<?php
// WebAppSuite Recipes Sync API
// Any signed-in profile; each only ever sees its own rows. The rules are in recipes-lib.php.
// Actions: pull (GET since), push (POST JSON), photos (GET), photo (GET id, size), photo_put (POST multipart),
// link_get (GET recipe_id), link_create and link_revoke (POST JSON recipe_id),
// and between users (recipes-social-lib.php): social (GET), shared_photo (GET owner, id, size), and by POST JSON send,
// answer, invite, remove_member, join, contribute, remove_item, save_copy.

$API_VERSION = '1.2';

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/recipes-lib.php';
require_once __DIR__ . '/recipes-social-lib.php';

ini_set('display_errors', '0');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function recipesSend($status, $body) {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($body);
    exit;
}

$pdo = getDbConnection();
if (!$pdo) {
    recipesSend(503, ['success' => false, 'error' => 'Database service unavailable.']);
}

$action = isset($_GET['action']) ? (string) $_GET['action'] : '';
$body = [];
if (in_array($action, ['push', 'link_create', 'link_revoke', 'send', 'answer', 'invite', 'remove_member', 'join', 'contribute', 'remove_item', 'save_copy'], true)) {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') recipesSend(405, ['success' => false, 'error' => 'Use POST.']);
    $raw = file_get_contents('php://input', false, null, 0, 2097153);
    if (strlen($raw) > 2097152) {
        recipesSend(413, ['success' => false, 'error' => 'Request is too large.']);
    }
    $body = json_decode($raw, true) ?: [];
}

try {
    $user = authenticateUser($pdo, getAuthToken($body));
    if (!$user) {
        recipesSend(401, ['success' => false, 'error' => 'Authentication required.']);
    }
    $userId = (int) $user['id'];
    $file = function ($name) {
        $f = $_FILES[$name] ?? null;
        return $f && $f['error'] === UPLOAD_ERR_OK && $f['size'] <= RECIPES_MAX_FULL_BYTES ? file_get_contents($f['tmp_name']) : null;
    };

    switch ($action) {
        case 'social':
            $result = recipesSocial($pdo, $user);
            break;
        case 'send':
            $result = recipesSendTo($pdo, $user, $body['recipe_id'] ?? '', $body['username'] ?? '');
            break;
        case 'answer':
            $result = recipesAnswer($pdo, $user, $body['id'] ?? '', !empty($body['accept']));
            break;
        case 'invite':
            $result = recipesInvite($pdo, $user, $body['cookbook_id'] ?? '', $body['username'] ?? '', $body['role'] ?? '');
            break;
        case 'remove_member':
            $result = recipesRemoveMember($pdo, $user, $body['cookbook_id'] ?? '', $body['username'] ?? '');
            break;
        case 'join':
            $result = recipesJoin($pdo, $user, $body['owner'] ?? 0, $body['cookbook_id'] ?? '', !empty($body['accept']));
            break;
        case 'contribute':
            $result = recipesContribute($pdo, $user, $body['owner'] ?? 0, $body['cookbook_id'] ?? '', $body['recipe_id'] ?? '', !empty($body['on']));
            break;
        case 'remove_item':
            $result = recipesRemoveItem($pdo, $user, $body['cookbook_id'] ?? '', $body['contributor'] ?? 0, $body['recipe_id'] ?? '');
            break;
        case 'save_copy':
            $result = recipesSaveCopy($pdo, $user, $body['owner'] ?? 0, $body['recipe_id'] ?? '');
            break;
        case 'shared_photo':
            $data = recipesSharedPhoto($pdo, $user, $_GET['owner'] ?? 0, $_GET['id'] ?? '', $_GET['size'] ?? 'thumb');
            header('Content-Type: image/jpeg');
            echo $data;
            exit;
        case 'link_get':
            $result = recipesLinkGet($pdo, $userId, $_GET['recipe_id'] ?? '');
            break;
        case 'link_create':
            $result = recipesLinkCreate($pdo, $user, $body['recipe_id'] ?? '');
            break;
        case 'link_revoke':
            $result = recipesLinkRevoke($pdo, $userId, $body['recipe_id'] ?? '');
            break;
        case 'pull':
            $result = recipesPull($pdo, $userId, $_GET['since'] ?? 0);
            break;
        case 'push':
            $result = recipesPush($pdo, $userId, $body['records'] ?? null);
            break;
        case 'photos':
            $result = recipesPhotoList($pdo, $userId);
            break;
        case 'photo_put':
            $result = recipesPhotoPut($pdo, $userId, $_POST['id'] ?? '', $file('thumb'), $file('full'));
            break;
        case 'photo':
            $data = recipesPhotoGet($pdo, $userId, $_GET['id'] ?? '', $_GET['size'] ?? 'thumb');
            header('Content-Type: image/jpeg');
            echo $data;
            exit;
        default:
            recipesSend(400, ['success' => false, 'error' => 'Invalid action request.']);
    }
    recipesSend(200, ['success' => true] + $result);
} catch (RecipesError $e) {
    recipesSend($e->status, ['success' => false, 'error' => $e->getMessage()] + $e->extra);
} catch (PDOException $e) {
    error_log('recipes sync failed: ' . $e->getMessage());
    recipesSend(500, ['success' => false, 'error' => 'The server could not complete that. Has api/setup.php been run?']);
}
