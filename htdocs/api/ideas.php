<?php
// Idea Inbox API: Sophia's app sends ideas here, and the admin reads them on the launcher.
//   POST ?action=send  {message, version}  no sign-in; size and rate limited
//   GET                                    admin only; lists the ideas not yet done
//   POST ?action=done  {id}                admin only; takes an idea off the list

$IDEAS_API_VERSION = '1.0';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/auth.php';

const IDEA_MAX_CHARS = 1000;
const IDEA_MAX_PER_HOUR = 20; // all senders together
const IDEA_MAX_OPEN = 100;    // ideas waiting in the inbox

function ideaSend($status, $body) {
    http_response_code($status);
    echo json_encode($body);
    exit;
}

$method = $_SERVER['REQUEST_METHOD'];
$action = isset($_GET['action']) ? $_GET['action'] : '';

$pdo = getDbConnection();
if (!$pdo) {
    ideaSend(503, ['error' => 'Database unavailable.']);
}

try {
    // The table is created on first use
    $isSqlite = $pdo->getAttribute(PDO::ATTR_DRIVER_NAME) === 'sqlite';
    $idColumn = $isSqlite
        ? 'id INTEGER PRIMARY KEY AUTOINCREMENT'
        : 'id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY';
    // utf8mb4 keeps emoji intact in MySQL
    $tableOptions = $isSqlite ? '' : 'DEFAULT CHARSET=utf8mb4';
    $pdo->exec("CREATE TABLE IF NOT EXISTS suite_ideas (
        $idColumn,
        message TEXT NOT NULL,
        app_version VARCHAR(20) NOT NULL,
        created_at DATETIME NOT NULL,
        done TINYINT NOT NULL DEFAULT 0
    ) $tableOptions");

    $payload = [];
    if ($method === 'POST') {
        $decoded = json_decode(file_get_contents('php://input', false, null, 0, 20000), true);
        $payload = is_array($decoded) ? $decoded : [];
    }

    if ($method === 'POST' && $action === 'send') {
        $message = isset($payload['message']) && is_string($payload['message']) ? trim($payload['message']) : '';
        $version = isset($payload['version']) && is_string($payload['version']) ? $payload['version'] : '';
        // Count characters rather than bytes so emoji are not penalized
        $length = preg_match_all('/./su', $message);
        if ($length === false || $length === 0 || $length > IDEA_MAX_CHARS) {
            ideaSend(400, ['error' => 'The idea is empty or too long.']);
        }
        if (!preg_match('/^[0-9]{1,4}(\.[0-9]{1,4}){0,2}$/', $version)) {
            $version = 'unknown';
        }

        $recent = $pdo->prepare('SELECT COUNT(*) FROM suite_ideas WHERE created_at > ?');
        $recent->execute([gmdate('Y-m-d H:i:s', time() - 3600)]);
        $open = (int)$pdo->query('SELECT COUNT(*) FROM suite_ideas WHERE done = 0')->fetchColumn();
        if ((int)$recent->fetchColumn() >= IDEA_MAX_PER_HOUR || $open >= IDEA_MAX_OPEN) {
            ideaSend(429, ['error' => 'Too many ideas right now.']);
        }

        $insert = $pdo->prepare('INSERT INTO suite_ideas (message, app_version, created_at) VALUES (?, ?, ?)');
        $insert->execute([$message, $version, gmdate('Y-m-d H:i:s')]);
        ideaSend(200, ['ok' => true]);
    }

    // Everything below is for the admin
    $user = authenticateUser($pdo, getAuthToken($payload));
    if (!$user) {
        ideaSend(401, ['error' => 'Authentication required.']);
    }
    if (!getUserAccess($pdo, $user)['isAdmin']) {
        ideaSend(403, ['error' => 'Admin access required.']);
    }

    if ($method === 'GET') {
        $rows = $pdo->query('SELECT id, message, app_version, created_at FROM suite_ideas
                             WHERE done = 0 ORDER BY id DESC')->fetchAll(PDO::FETCH_ASSOC);
        ideaSend(200, ['ideas' => $rows]);
    }

    if ($method === 'POST' && $action === 'done') {
        $update = $pdo->prepare('UPDATE suite_ideas SET done = 1 WHERE id = ?');
        $update->execute([(int)($payload['id'] ?? 0)]);
        ideaSend(200, ['ok' => true]);
    }

    ideaSend(400, ['error' => 'Unknown request.']);
} catch (PDOException $e) {
    ideaSend(500, ['error' => 'Database error.']);
}
