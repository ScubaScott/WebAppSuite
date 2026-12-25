<?php
// WebAppSuite Recipes shared link
// Read-only and without sign-in: the one recipe a link's token names, or its cover photo (photo=1).
// Nothing about the profile is sent. A turned-off link or a deleted recipe answers 404.

$API_VERSION = '1.0';

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/recipes-lib.php';

ini_set('display_errors', '0');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('X-Robots-Tag: noindex, nofollow');

function publicSend($status, $body) {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($body);
    exit;
}

$pdo = getDbConnection();
if (!$pdo) {
    publicSend(503, ['success' => false, 'error' => 'Database service unavailable.']);
}

try {
    $shared = recipesShared($pdo, $_GET['t'] ?? '');
    if (isset($_GET['photo'])) {
        if (!$shared['photoId']) publicSend(404, ['success' => false, 'error' => 'No photo.']);
        $data = recipesPhotoGet($pdo, $shared['userId'], $shared['photoId'], 'full');
        header('Content-Type: image/jpeg');
        echo $data;
        exit;
    }
    publicSend(200, ['success' => true, 'recipe' => $shared['recipe'], 'hasPhoto' => $shared['photoId'] !== null]);
} catch (RecipesError $e) {
    publicSend($e->status, ['success' => false, 'error' => $e->getMessage()]);
} catch (PDOException $e) {
    error_log('recipes shared link failed: ' . $e->getMessage());
    publicSend(500, ['success' => false, 'error' => 'The recipe could not be loaded.']);
}
