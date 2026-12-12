<?php
// WebAppSuite Game Tracking API
// Handles match synchronization, active games directory, and user game archive persistence.

// API endpoint version identifier
$GAMES_API_VERSION = '1.6';

// Inactivity threshold (in hours) after which a live game is automatically finalized
define('GAME_TIMEOUT_HOURS', 3);

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/auth.php';

header('Content-Type: application/json; charset=utf-8');

// Ensure database availability
$pdo = getDbConnection();
if (!$pdo) {
    http_response_code(503);
    echo json_encode([
        'success' => false,
        'error' => 'Database service unavailable. Operating in local cache mode.'
    ]);
    exit;
}

$action = isset($_GET['action']) ? trim($_GET['action']) : '';

// Helper function to read and decode JSON request body with 256 KB size limit
function getRequestPayload() {
    $raw = file_get_contents('php://input');
    if (strlen($raw) > 262144) {
        http_response_code(413);
        echo json_encode(['success' => false, 'error' => 'Payload exceeds 256 KB limit.']);
        exit;
    }
    return json_decode($raw, true) ?: [];
}

// Helper function to clean text inputs and remove control characters
function sanitizeText($text, $maxLength = 60) {
    if (!is_string($text)) {
        return '';
    }
    // Strip ASCII control characters (0x00-0x1F, 0x7F) and trim
    $cleaned = preg_replace('/[\x00-\x1F\x7F]/u', '', trim($text));
    return mb_substr($cleaned, 0, $maxLength, 'UTF-8');
}

/**
 * True when the user belongs to the Admin group and their profile has a password
 * (the same gate as api/admin.php).
 *
 * @param PDO $pdo
 * @param array|null $user Authenticated user row, or null for a guest
 * @return bool
 */
function isAdminUser($pdo, $user) {
    if (!$user || empty($user['password_hash'])) {
        return false;
    }
    $stmt = $pdo->prepare('SELECT 1 FROM suite_user_groups ug
                           JOIN suite_groups g ON g.id = ug.group_id
                           WHERE ug.user_id = ? AND g.slug = \'admin\' LIMIT 1');
    $stmt->execute([$user['id']]);
    return (bool)$stmt->fetchColumn();
}

/**
 * Maps owner ids to usernames for the admin lists. Games without an owner are guest games.
 *
 * @param PDO $pdo
 * @param array $rows Rows that include an owner_id column
 * @return array<int,string> owner id => username
 */
function loadOwnerNames($pdo, $rows) {
    $ids = [];
    foreach ($rows as $row) {
        if ($row['owner_id'] !== null) {
            $ids[(int)$row['owner_id']] = true;
        }
    }
    if (!$ids) {
        return [];
    }
    $ids = array_keys($ids);
    $marks = implode(',', array_fill(0, count($ids), '?'));
    $stmt = $pdo->prepare('SELECT id, username FROM suite_users WHERE id IN (' . $marks . ')');
    $stmt->execute($ids);
    $names = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $user) {
        $names[(int)$user['id']] = $user['username'];
    }
    return $names;
}

/**
 * Builds the WHERE clause for the admin All Games lists. Expired guest games (about to be purged) are
 * always left out. Optional payload filters:
 *   owner: '' = everyone, 'guest' = games without an owner, a numeric string = that owner id.
 *   team:  home team name (only when $withTeam is true); the column collation ignores case and trailing spaces.
 *
 * @param array $payload Request payload
 * @param bool $withTeam Whether to apply the team filter
 * @return array [string $where, array $params]
 */
function buildAllGamesFilter($payload, $withTeam) {
    $where = '(expires_at IS NULL OR expires_at > UTC_TIMESTAMP())';
    $params = [];

    $owner = isset($payload['owner']) ? trim((string)$payload['owner']) : '';
    if ($owner === 'guest') {
        $where .= ' AND owner_id IS NULL';
    } elseif ($owner !== '' && ctype_digit($owner)) {
        $where .= ' AND owner_id = ?';
        $params[] = (int)$owner;
    }

    if ($withTeam) {
        $team = isset($payload['team']) ? sanitizeText($payload['team'], 60) : '';
        if ($team !== '') {
            $where .= ' AND home_name = ?';
            $params[] = $team;
        }
    }

    return [$where, $params];
}

/**
 * SELECT columns that count a game total plus the win-loss-tie record of the matching games, from our
 * team's side (home is always us). Only finished games count: final, or live but idle past the timeout
 * (the lists already show those as final). A live game has no result yet.
 *
 * @return string SQL select list producing total, wins, losses, ties
 */
function recordSelectSql() {
    $finished = '(status = \'final\' OR last_activity_at <= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ' . (int)GAME_TIMEOUT_HOURS . ' HOUR))';
    return 'COUNT(*) AS total,
            COALESCE(SUM(' . $finished . ' AND home_score > away_score), 0) AS wins,
            COALESCE(SUM(' . $finished . ' AND home_score < away_score), 0) AS losses,
            COALESCE(SUM(' . $finished . ' AND home_score = away_score), 0) AS ties';
}

/**
 * Converts a row from recordSelectSql() into the response's record object.
 *
 * @param array $row
 * @return array{wins:int, losses:int, ties:int}
 */
function recordFromRow($row) {
    return [
        'wins' => (int)$row['wins'],
        'losses' => (int)$row['losses'],
        'ties' => (int)$row['ties']
    ];
}

// -----------------------------------------------------------------------------
// 1. Sync Game (Create or Update snapshot)
// -----------------------------------------------------------------------------
if ($action === 'sync') {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        http_response_code(405);
        echo json_encode(['success' => false, 'error' => 'Method not allowed. Use POST.']);
        exit;
    }

    $payload = getRequestPayload();
    $gameId = isset($payload['game_id']) ? trim($payload['game_id']) : '';
    $writeToken = isset($payload['write_token']) ? trim($payload['write_token']) : '';
    $rev = isset($payload['rev']) ? (int)$payload['rev'] : 0;
    $visibility = isset($payload['visibility']) && $payload['visibility'] === 'private' ? 'private' : 'public';
    $status = isset($payload['status']) && $payload['status'] === 'final' ? 'final' : 'live';
    $endedBy = isset($payload['ended_by']) && in_array($payload['ended_by'], ['user', 'new_game', 'timeout', 'abandoned'], true) ? $payload['ended_by'] : null;
    $snapshot = isset($payload['snapshot']) && is_array($payload['snapshot']) ? $payload['snapshot'] : [];

    // Validate game UUID and write token format (64-character hex string)
    if (empty($gameId) || strlen($gameId) > 36 || !preg_match('/^[a-zA-Z0-9_\-]{8,36}$/', $gameId)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Invalid or missing game_id.']);
        exit;
    }
    if (empty($writeToken) || !preg_match('/^[a-fA-F0-9]{64}$/', $writeToken)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Invalid or missing write_token (must be 64 hex characters).']);
        exit;
    }

    // Check tombstone registry: reject sync if game was previously deleted
    try {
        $tombStmt = $pdo->prepare('SELECT game_id FROM scoreboard_game_tombstones WHERE game_id = ? LIMIT 1');
        $tombStmt->execute([$gameId]);
        if ($tombStmt->fetch()) {
            http_response_code(410);
            echo json_encode([
                'success' => false,
                'stopped' => true,
                'conflict' => true,
                'error_code' => 'game_deleted',
                'error' => 'This game was deleted and cannot be modified.'
            ]);
            exit;
        }
    } catch (Exception $e) {
        // Continue if tombstone check encounters temporary error
    }

    // Extract denormalized summary fields from the snapshot
    $homeName = sanitizeText($snapshot['homeTeamName'] ?? 'Home', 60);
    $awayName = sanitizeText($snapshot['awayTeamName'] ?? 'Away', 60);
    $homeScore = isset($snapshot['homeScore']) ? (int)$snapshot['homeScore'] : 0;
    $awayScore = isset($snapshot['awayScore']) ? (int)$snapshot['awayScore'] : 0;
    $currentPeriod = isset($snapshot['currentPeriod']) ? max(1, (int)$snapshot['currentPeriod']) : 1;
    $timerRunning = !empty($snapshot['timerRunning']) ? 1 : 0;
    $isPaused = !empty($snapshot['isPaused']) ? 1 : 0;
    $elapsedMs = isset($snapshot['elapsedMs']) ? max(0, (int)$snapshot['elapsedMs']) : 0;

    // Cap score history log array at 2000 entries to prevent database exhaustion
    if (isset($snapshot['scoreHistory']) && is_array($snapshot['scoreHistory'])) {
        if (count($snapshot['scoreHistory']) > 2000) {
            $snapshot['scoreHistory'] = array_slice($snapshot['scoreHistory'], -2000);
        }
    }

    // Theme saved with the game: a catalog key or image file name only, because pages put it in an image URL
    if (isset($snapshot['theme'])) {
        if (!is_string($snapshot['theme']) || strlen($snapshot['theme']) > 64
            || !preg_match('/^[A-Za-z0-9._-]+$/', $snapshot['theme'])) {
            unset($snapshot['theme']);
        }
    }

    // Resolve user session if a token is present
    $token = getAuthToken($payload);
    $user = authenticateUser($pdo, $token);
    $writeTokenHash = hash('sha256', $writeToken);
    $nowUtc = gmdate('Y-m-d H:i:s');

    // Started and ended timestamp calculations (supports millisecond epoch or ISO 8601 string)
    $startedAt = $nowUtc;
    if (!empty($snapshot['startedAt'])) {
        if (is_numeric($snapshot['startedAt'])) {
            $startedAt = gmdate('Y-m-d H:i:s', (int)($snapshot['startedAt'] / 1000));
        } else {
            $parsedTs = strtotime($snapshot['startedAt']);
            if ($parsedTs !== false) {
                $startedAt = gmdate('Y-m-d H:i:s', $parsedTs);
            }
        }
    }
    $endedAt = ($status === 'final') ? $nowUtc : null;

    $stateJson = json_encode($snapshot, JSON_UNESCAPED_UNICODE);

    // Check if the game row already exists
    $stmt = $pdo->prepare('SELECT id, owner_id, write_token_hash, visibility, status, ended_by, rev, ended_at FROM scoreboard_games WHERE game_id = ? LIMIT 1');
    $stmt->execute([$gameId]);
    $existing = $stmt->fetch();

    if (!$existing) {
        // Reject final-on-create: games must have a live phase before reaching final status
        if ($status === 'final') {
            http_response_code(409);
            echo json_encode([
                'success' => false,
                'error_code' => 'final_without_live',
                'error' => 'Cannot create a game directly in final status.'
            ]);
            exit;
        }

        // --- CREATE NEW GAME ---
        $ownerId = $user ? (int)$user['id'] : null;
        // For guest games, force visibility to public and set 24-hour expiration
        if ($ownerId === null) {
            $visibility = 'public';
            $expiresAt = gmdate('Y-m-d H:i:s', time() + 86400);
        } else {
            $expiresAt = null; // Owned games are kept until deleted
        }

        $insertSql = 'INSERT INTO scoreboard_games (
            game_id, app_id, owner_id, write_token_hash, visibility, status, ended_by, rev,
            home_name, away_name, home_score, away_score, current_period, timer_running, is_paused, elapsed_ms,
            state_json, started_at, ended_at, last_activity_at, expires_at
        ) VALUES (?, "scoreboard", ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';

        $insertStmt = $pdo->prepare($insertSql);
        $insertStmt->execute([
            $gameId, $ownerId, $writeTokenHash, $visibility, $status, $endedBy, $rev,
            $homeName, $awayName, $homeScore, $awayScore, $currentPeriod, $timerRunning, $isPaused, $elapsedMs,
            $stateJson, $startedAt, $endedAt, $nowUtc, $expiresAt
        ]);

        echo json_encode([
            'success' => true,
            'rev' => $rev,
            'status' => $status,
            'visibility' => $visibility
        ]);
        exit;
    } else {
        // --- UPDATE EXISTING GAME ---
        // Authorize write: either write_token matches or authenticated session owns the row
        $tokenMatches = hash_equals($existing['write_token_hash'], $writeTokenHash);
        $isOwner = ($user && (int)$user['id'] === (int)$existing['owner_id']);

        if (!$tokenMatches && !$isOwner) {
            http_response_code(403);
            echo json_encode(['success' => false, 'error' => 'Not authorized to modify this game.']);
            exit;
        }

        // Stale revision protection: reject update if revision is not strictly newer
        if ($rev <= (int)$existing['rev']) {
            http_response_code(409);
            echo json_encode([
                'success' => false,
                'conflict' => true,
                'rev' => (int)$existing['rev'],
                'status' => $existing['status']
            ]);
            exit;
        }

        // Auto-claim guest game when a signed-in user provides matching write token
        $ownerId = $existing['owner_id'];
        $expiresAt = null;
        if ($existing['owner_id'] === null && $user !== null && $tokenMatches) {
            $ownerId = (int)$user['id'];
            $expiresAt = null;
        } elseif ($existing['owner_id'] === null) {
            // Unowned guest game: refresh 24-hour expiration
            $expiresAt = gmdate('Y-m-d H:i:s', time() + 86400);
        }

        // Section 8.2: Visibility is authoritative from server for existing games.
        // Sync payload visibility is ignored on updates; visibility changes only via set_visibility.
        $targetVisibility = $existing['visibility'];

        // Preserve finalized state: if existing match is final, do not revert to live
        $effectiveStatus = ($existing['status'] === 'final') ? 'final' : $status;

        // Retain existing ended_by reason if already final; only set ended_by on transition from live to final
        $effectiveEndedBy = ($existing['status'] === 'final') ? $existing['ended_by'] : $endedBy;

        // Retain original completion timestamp if already final, otherwise set to nowUtc if newly final
        $effectiveEndedAt = ($effectiveStatus === 'final') ? (!empty($existing['ended_at']) ? $existing['ended_at'] : $nowUtc) : null;

        $updateSql = 'UPDATE scoreboard_games SET
            owner_id = ?,
            visibility = ?,
            status = ?,
            ended_by = ?,
            rev = ?,
            home_name = ?,
            away_name = ?,
            home_score = ?,
            away_score = ?,
            current_period = ?,
            timer_running = ?,
            is_paused = ?,
            elapsed_ms = ?,
            state_json = ?,
            ended_at = ?,
            last_activity_at = ?,
            expires_at = ?
            WHERE id = ?';

        $updateStmt = $pdo->prepare($updateSql);
        $updateStmt->execute([
            $ownerId, $targetVisibility, $effectiveStatus, $effectiveEndedBy, $rev,
            $homeName, $awayName, $homeScore, $awayScore, $currentPeriod, $timerRunning, $isPaused, $elapsedMs,
            $stateJson, $effectiveEndedAt, $nowUtc, $expiresAt, $existing['id']
        ]);

        echo json_encode([
            'success' => true,
            'rev' => $rev,
            'status' => $effectiveStatus,
            'visibility' => $targetVisibility
        ]);
        exit;
    }
}

// -----------------------------------------------------------------------------
// 2. List Public Games (Active Games board)
// -----------------------------------------------------------------------------
if ($action === 'list_public') {
    // Opportunistically prune expired guest records
    try {
        $pdo->exec('DELETE FROM scoreboard_games WHERE expires_at IS NOT NULL AND expires_at < UTC_TIMESTAMP() LIMIT 100');
    } catch (Exception $e) {
        // Continue if opportunistic purge encounters locks
    }

    $nowUtc = gmdate('Y-m-d H:i:s');
    $nowTs = time();

    // Owner names are shown to admins only; other callers get the list without them
    $viewer = authenticateUser($pdo, getAuthToken());
    $viewerIsAdmin = isAdminUser($pdo, $viewer);

    // Query public active games and recent games finished within the past 24 hours
    $sql = 'SELECT game_id, owner_id, visibility, home_name, away_name, home_score, away_score, current_period,
                   status, timer_running, is_paused, elapsed_ms, started_at, ended_at, last_activity_at,
                   TIMESTAMPDIFF(SECOND, last_activity_at, UTC_TIMESTAMP()) AS age_seconds
            FROM scoreboard_games
            WHERE visibility = "public"
              AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP())
              AND (status = "live" OR COALESCE(ended_at, last_activity_at) >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR))
            ORDER BY last_activity_at DESC
            LIMIT 100';

    $stmt = $pdo->query($sql);
    $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

    $games = [];
    $timeoutSeconds = GAME_TIMEOUT_HOURS * 3600;
    $ownerNames = $viewerIsAdmin ? loadOwnerNames($pdo, $rows) : [];

    foreach ($rows as $row) {
        $ageSeconds = max(0, (int)$row['age_seconds']);
        $effectiveStatus = $row['status'];
        $timerRunning = (int)$row['timer_running'];

        // Auto-finalize games inactive for longer than the timeout threshold
        if ($row['status'] === 'live' && $ageSeconds >= $timeoutSeconds) {
            $effectiveStatus = 'final';
            $timerRunning = 0;

            // Lazily persist timeout finalization to database
            try {
                $finalizeStmt = $pdo->prepare('UPDATE scoreboard_games SET status = "final", ended_by = "timeout", ended_at = last_activity_at, timer_running = 0 WHERE game_id = ? AND status = "live"');
                $finalizeStmt->execute([$row['game_id']]);
            } catch (Exception $e) {}
        }

        $games[] = [
            'id' => $row['game_id'],
            'game_id' => $row['game_id'],
            'homeTeamName' => $row['home_name'],
            'awayTeamName' => $row['away_name'],
            'homeScore' => (int)$row['home_score'],
            'awayScore' => (int)$row['away_score'],
            'currentPeriod' => (int)$row['current_period'],
            'status' => $effectiveStatus,
            'timerRunning' => $timerRunning === 1,
            'isPaused' => (int)$row['is_paused'] === 1,
            'elapsedMs' => (int)$row['elapsed_ms'],
            'age_ms' => $ageSeconds * 1000,
            'lastUpdate' => ($nowTs - $ageSeconds) * 1000,
            'visibility' => $row['visibility'] ?? 'public',
            'startedAt' => $row['started_at'],
            'endedAt' => $row['ended_at'],
            'last_activity_at' => $row['last_activity_at'],
            'gameTitle' => $row['home_name'] . ' vs ' . $row['away_name']
        ];
        if ($viewerIsAdmin) {
            $games[count($games) - 1]['ownerName'] = $row['owner_id'] === null
                ? 'guest'
                : ($ownerNames[(int)$row['owner_id']] ?? 'unknown');
        }
    }

    // Sort: Non-final games first ordered by last_activity_at descending; then finals ordered by ended_at descending
    usort($games, function($a, $b) {
        $aFinal = ($a['status'] === 'final') ? 1 : 0;
        $bFinal = ($b['status'] === 'final') ? 1 : 0;
        if ($aFinal !== $bFinal) {
            return $aFinal - $bFinal;
        }
        if (!$aFinal) {
            return strcmp($b['last_activity_at'] ?? '', $a['last_activity_at'] ?? '');
        }
        $aEnd = !empty($a['endedAt']) ? $a['endedAt'] : ($a['last_activity_at'] ?? '');
        $bEnd = !empty($b['endedAt']) ? $b['endedAt'] : ($b['last_activity_at'] ?? '');
        return strcmp($bEnd, $aEnd);
    });

    if (count($games) > 50) {
        $games = array_slice($games, 0, 50);
    }

    echo json_encode([
        'success' => true,
        'games' => $games,
        'server_now' => $nowTs * 1000
    ]);
    exit;
}

// -----------------------------------------------------------------------------
// 3. Get Game Details (Spectator Viewer & Operator Loader)
// -----------------------------------------------------------------------------
if ($action === 'get') {
    $payload = ($_SERVER['REQUEST_METHOD'] === 'POST') ? getRequestPayload() : [];
    $gameId = isset($_GET['id']) ? trim($_GET['id']) : ($payload['id'] ?? ($payload['game_id'] ?? ''));

    if (empty($gameId)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Missing game identifier.']);
        exit;
    }

    $token = getAuthToken($payload);
    $user = authenticateUser($pdo, $token);

    $stmt = $pdo->prepare('SELECT game_id, owner_id, visibility, status, ended_by,
                                  home_name, away_name, home_score, away_score, current_period,
                                  timer_running, is_paused, elapsed_ms, state_json,
                                  started_at, ended_at, last_activity_at,
                                  TIMESTAMPDIFF(SECOND, last_activity_at, UTC_TIMESTAMP()) AS age_seconds
                           FROM scoreboard_games
                           WHERE game_id = ?
                           LIMIT 1');
    $stmt->execute([$gameId]);
    $game = $stmt->fetch(PDO::FETCH_ASSOC);

    if (!$game) {
        http_response_code(404);
        echo json_encode(['success' => false, 'error' => 'Game not found.']);
        exit;
    }

    // Access control for private games: only the verified owner may retrieve them
    if ($game['visibility'] === 'private') {
        if ((!$user || (int)$user['id'] !== (int)$game['owner_id']) && !isAdminUser($pdo, $user)) {
            http_response_code(404);
            echo json_encode(['success' => false, 'error' => 'Game not found or no longer shared.']);
            exit;
        }
    }

    $ageSeconds = max(0, (int)$game['age_seconds']);
    $timeoutSeconds = GAME_TIMEOUT_HOURS * 3600;
    $effectiveStatus = $game['status'];
    $timerRunning = (int)$game['timer_running'] === 1;

    // Check auto-finalize threshold for live games
    if ($game['status'] === 'live' && $ageSeconds >= $timeoutSeconds) {
        $effectiveStatus = 'final';
        $timerRunning = false;
        try {
            $finalizeStmt = $pdo->prepare('UPDATE scoreboard_games SET status = "final", ended_by = "timeout", ended_at = last_activity_at, timer_running = 0 WHERE game_id = ? AND status = "live"');
            $finalizeStmt->execute([$game['game_id']]);
        } catch (Exception $e) {}
    }

    $snapshotData = json_decode($game['state_json'], true) ?: [];

    // Synthesize structured payload for viewer and scoreboard controller
    $responseGame = array_merge($snapshotData, [
        'id' => $game['game_id'],
        'game_id' => $game['game_id'],
        'homeTeamName' => $game['home_name'],
        'awayTeamName' => $game['away_name'],
        'homeScore' => (int)$game['home_score'],
        'awayScore' => (int)$game['away_score'],
        'currentPeriod' => (int)$game['current_period'],
        'status' => $effectiveStatus,
        'timerRunning' => $timerRunning,
        'isPaused' => (int)$game['is_paused'] === 1,
        'elapsedMs' => (int)$game['elapsed_ms'],
        'visibility' => $game['visibility'],
        'startedAt' => $game['started_at'],
        'endedAt' => $game['ended_at'],
        'gameTitle' => $game['home_name'] . ' vs ' . $game['away_name'],
        'lastUpdate' => (time() - $ageSeconds) * 1000
    ]);

    echo json_encode([
        'success' => true,
        'game' => $responseGame,
        'age_ms' => $ageSeconds * 1000,
        'server_now' => time() * 1000
    ]);
    exit;
}

// -----------------------------------------------------------------------------
// 4. List User's Games (My Games Dashboard)
// -----------------------------------------------------------------------------
if ($action === 'list_mine') {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        http_response_code(405);
        echo json_encode(['success' => false, 'error' => 'Method not allowed. Use POST.']);
        exit;
    }

    $payload = getRequestPayload();
    $token = getAuthToken($payload);
    $user = authenticateUser($pdo, $token);

    if (!$user) {
        http_response_code(401);
        echo json_encode(['success' => false, 'error' => 'Authentication required to view your games.']);
        exit;
    }

    $limit = isset($payload['limit']) ? max(1, min(100, (int)$payload['limit'])) : 20;
    $offset = isset($payload['offset']) ? max(0, (int)$payload['offset']) : 0;

    // Optional filter: only games where this is our team (home_name). The column collation ignores case
    // and trailing spaces, so "Eagles" and "eagles " are the same team.
    $team = isset($payload['team']) ? sanitizeText($payload['team'], 60) : '';
    $teamClause = $team !== '' ? ' AND home_name = ?' : '';

    // Total and win-loss-tie record of every matching owned game (not just this page)
    $countStmt = $pdo->prepare('SELECT ' . recordSelectSql() . ' FROM scoreboard_games WHERE owner_id = ?' . $teamClause);
    $countStmt->execute($team !== '' ? [$user['id'], $team] : [$user['id']]);
    $countRow = $countStmt->fetch(PDO::FETCH_ASSOC);
    $total = (int)$countRow['total'];
    $record = recordFromRow($countRow);

    // Query paginated games list including timer and pause fields for unified row derivation
    $listStmt = $pdo->prepare('SELECT game_id, visibility, status, ended_by,
                                      home_name, away_name, home_score, away_score, current_period,
                                      timer_running, is_paused, elapsed_ms,
                                      started_at, ended_at, last_activity_at,
                                      TIMESTAMPDIFF(SECOND, last_activity_at, UTC_TIMESTAMP()) AS age_seconds
                               FROM scoreboard_games
                               WHERE owner_id = ?' . $teamClause . '
                               ORDER BY started_at DESC
                               LIMIT ? OFFSET ?');
    $bindIndex = 1;
    $listStmt->bindValue($bindIndex++, (int)$user['id'], PDO::PARAM_INT);
    if ($team !== '') {
        $listStmt->bindValue($bindIndex++, $team, PDO::PARAM_STR);
    }
    $listStmt->bindValue($bindIndex++, $limit, PDO::PARAM_INT);
    $listStmt->bindValue($bindIndex++, $offset, PDO::PARAM_INT);
    $listStmt->execute();
    $rows = $listStmt->fetchAll(PDO::FETCH_ASSOC);

    $games = [];
    $timeoutSeconds = GAME_TIMEOUT_HOURS * 3600;

    foreach ($rows as $row) {
        $ageSeconds = max(0, (int)$row['age_seconds']);
        $effectiveStatus = $row['status'];
        if ($row['status'] === 'live' && $ageSeconds >= $timeoutSeconds) {
            $effectiveStatus = 'final';
        }

        $games[] = [
            'id' => $row['game_id'],
            'game_id' => $row['game_id'],
            'homeTeamName' => $row['home_name'],
            'awayTeamName' => $row['away_name'],
            'homeScore' => (int)$row['home_score'],
            'awayScore' => (int)$row['away_score'],
            'currentPeriod' => (int)$row['current_period'],
            'status' => $effectiveStatus,
            'timerRunning' => (int)$row['timer_running'] === 1,
            'isPaused' => (int)$row['is_paused'] === 1,
            'elapsedMs' => (int)$row['elapsed_ms'],
            'age_ms' => $ageSeconds * 1000,
            'age_seconds' => $ageSeconds,
            'visibility' => $row['visibility'],
            'startedAt' => $row['started_at'],
            'endedAt' => $row['ended_at'],
            'lastActivityAt' => $row['last_activity_at']
        ];
    }

    echo json_encode([
        'success' => true,
        'games' => $games,
        'total' => $total,
        'record' => $record,
        'limit' => $limit,
        'offset' => $offset
    ]);
    exit;
}

// -----------------------------------------------------------------------------
// 4a. List every game (admins only), with the owner's username
// -----------------------------------------------------------------------------
if ($action === 'list_all') {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        http_response_code(405);
        echo json_encode(['success' => false, 'error' => 'Method not allowed. Use POST.']);
        exit;
    }

    $payload = getRequestPayload();
    $user = authenticateUser($pdo, getAuthToken($payload));

    if (!$user) {
        http_response_code(401);
        echo json_encode(['success' => false, 'error' => 'Authentication required.']);
        exit;
    }
    if (!isAdminUser($pdo, $user)) {
        http_response_code(403);
        echo json_encode(['success' => false, 'error' => 'Admin access required.']);
        exit;
    }

    $limit = isset($payload['limit']) ? max(1, min(100, (int)$payload['limit'])) : 20;
    $offset = isset($payload['offset']) ? max(0, (int)$payload['offset']) : 0;

    // Optional owner and home-team filters, combined with AND
    list($where, $params) = buildAllGamesFilter($payload, true);

    // Total and win-loss-tie record of every matching game (not just this page)
    $countStmt = $pdo->prepare('SELECT ' . recordSelectSql() . ' FROM scoreboard_games WHERE ' . $where);
    $countStmt->execute($params);
    $countRow = $countStmt->fetch(PDO::FETCH_ASSOC);
    $total = (int)$countRow['total'];
    $record = recordFromRow($countRow);

    $listStmt = $pdo->prepare('SELECT game_id, owner_id, visibility, status, ended_by,
                                      home_name, away_name, home_score, away_score, current_period,
                                      timer_running, is_paused, elapsed_ms,
                                      started_at, ended_at, last_activity_at,
                                      TIMESTAMPDIFF(SECOND, last_activity_at, UTC_TIMESTAMP()) AS age_seconds
                               FROM scoreboard_games
                               WHERE ' . $where . '
                               ORDER BY last_activity_at DESC
                               LIMIT ? OFFSET ?');
    $bindIndex = 1;
    foreach ($params as $param) {
        $listStmt->bindValue($bindIndex++, $param, is_int($param) ? PDO::PARAM_INT : PDO::PARAM_STR);
    }
    $listStmt->bindValue($bindIndex++, $limit, PDO::PARAM_INT);
    $listStmt->bindValue($bindIndex++, $offset, PDO::PARAM_INT);
    $listStmt->execute();
    $rows = $listStmt->fetchAll(PDO::FETCH_ASSOC);

    $ownerNames = loadOwnerNames($pdo, $rows);
    $games = [];

    foreach ($rows as $row) {
        $ageSeconds = max(0, (int)$row['age_seconds']);
        $effectiveStatus = $row['status'];
        if ($row['status'] === 'live' && $ageSeconds >= GAME_TIMEOUT_HOURS * 3600) {
            $effectiveStatus = 'final';
        }

        $games[] = [
            'id' => $row['game_id'],
            'game_id' => $row['game_id'],
            'homeTeamName' => $row['home_name'],
            'awayTeamName' => $row['away_name'],
            'homeScore' => (int)$row['home_score'],
            'awayScore' => (int)$row['away_score'],
            'currentPeriod' => (int)$row['current_period'],
            'status' => $effectiveStatus,
            'timerRunning' => (int)$row['timer_running'] === 1,
            'isPaused' => (int)$row['is_paused'] === 1,
            'elapsedMs' => (int)$row['elapsed_ms'],
            'age_ms' => $ageSeconds * 1000,
            'age_seconds' => $ageSeconds,
            'visibility' => $row['visibility'],
            'startedAt' => $row['started_at'],
            'endedAt' => $row['ended_at'],
            'lastActivityAt' => $row['last_activity_at'],
            'ownerId' => $row['owner_id'] === null ? null : (int)$row['owner_id'],
            'ownerName' => $row['owner_id'] === null ? 'guest' : ($ownerNames[(int)$row['owner_id']] ?? 'unknown')
        ];
    }

    echo json_encode([
        'success' => true,
        'games' => $games,
        'total' => $total,
        'record' => $record,
        'limit' => $limit,
        'offset' => $offset
    ]);
    exit;
}

// -----------------------------------------------------------------------------
// 4a-ii. Filter choices for the All Games tab (admins only): owners and home teams with game counts
// -----------------------------------------------------------------------------
if ($action === 'list_all_filters') {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        http_response_code(405);
        echo json_encode(['success' => false, 'error' => 'Method not allowed. Use POST.']);
        exit;
    }

    $payload = getRequestPayload();
    $user = authenticateUser($pdo, getAuthToken($payload));

    if (!$user) {
        http_response_code(401);
        echo json_encode(['success' => false, 'error' => 'Authentication required.']);
        exit;
    }
    if (!isAdminUser($pdo, $user)) {
        http_response_code(403);
        echo json_encode(['success' => false, 'error' => 'Admin access required.']);
        exit;
    }

    // Owners: every owner with games that are not expired (guest games share one entry)
    $ownerRows = $pdo->query('SELECT owner_id, COUNT(*) AS games
                              FROM scoreboard_games
                              WHERE (expires_at IS NULL OR expires_at > UTC_TIMESTAMP())
                              GROUP BY owner_id
                              ORDER BY games DESC')->fetchAll(PDO::FETCH_ASSOC);
    $ownerNames = loadOwnerNames($pdo, $ownerRows);
    $owners = [];
    foreach ($ownerRows as $row) {
        $owners[] = [
            'key' => $row['owner_id'] === null ? 'guest' : (string)(int)$row['owner_id'],
            'name' => $row['owner_id'] === null ? 'guest' : ($ownerNames[(int)$row['owner_id']] ?? 'unknown'),
            'games' => (int)$row['games']
        ];
    }

    // Home teams: limited to the selected owner (if any). The column collation merges spellings that
    // differ only by case or trailing spaces.
    list($where, $params) = buildAllGamesFilter($payload, false);
    $teamStmt = $pdo->prepare('SELECT home_name, COUNT(*) AS games, MAX(last_activity_at) AS last_activity
                               FROM scoreboard_games
                               WHERE ' . $where . '
                               GROUP BY home_name
                               ORDER BY last_activity DESC
                               LIMIT 100');
    $teamStmt->execute($params);
    $teams = [];
    foreach ($teamStmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $teams[] = ['name' => $row['home_name'], 'games' => (int)$row['games']];
    }

    echo json_encode(['success' => true, 'owners' => $owners, 'teams' => $teams]);
    exit;
}

// -----------------------------------------------------------------------------
// 4b. List the user's teams (distinct home_name values with game counts)
// -----------------------------------------------------------------------------
if ($action === 'list_my_teams') {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        http_response_code(405);
        echo json_encode(['success' => false, 'error' => 'Method not allowed. Use POST.']);
        exit;
    }

    $payload = getRequestPayload();
    $token = getAuthToken($payload);
    $user = authenticateUser($pdo, $token);

    if (!$user) {
        http_response_code(401);
        echo json_encode(['success' => false, 'error' => 'Authentication required to view your teams.']);
        exit;
    }

    // The column collation merges spellings that differ only by case or trailing spaces
    $teamStmt = $pdo->prepare('SELECT home_name, COUNT(*) AS games, MAX(started_at) AS last_started_at
                               FROM scoreboard_games
                               WHERE owner_id = ?
                               GROUP BY home_name
                               ORDER BY last_started_at DESC
                               LIMIT 100');
    $teamStmt->execute([$user['id']]);

    $teams = [];
    foreach ($teamStmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $teams[] = [
            'name' => $row['home_name'],
            'games' => (int)$row['games'],
            'lastStartedAt' => $row['last_started_at']
        ];
    }

    echo json_encode(['success' => true, 'teams' => $teams]);
    exit;
}

// -----------------------------------------------------------------------------
// 5. Set Game Visibility (Toggle Public/Private)
// -----------------------------------------------------------------------------
if ($action === 'set_visibility') {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        http_response_code(405);
        echo json_encode(['success' => false, 'error' => 'Method not allowed. Use POST.']);
        exit;
    }

    $payload = getRequestPayload();
    $token = getAuthToken($payload);
    $user = authenticateUser($pdo, $token);

    if (!$user) {
        http_response_code(401);
        echo json_encode(['success' => false, 'error' => 'Authentication required.']);
        exit;
    }

    $gameId = isset($payload['game_id']) ? trim($payload['game_id']) : '';
    $visibility = isset($payload['visibility']) && $payload['visibility'] === 'private' ? 'private' : 'public';

    if (empty($gameId)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Missing game_id.']);
        exit;
    }

    // Verify ownership
    $stmt = $pdo->prepare('SELECT id, owner_id FROM scoreboard_games WHERE game_id = ? LIMIT 1');
    $stmt->execute([$gameId]);
    $game = $stmt->fetch();

    if (!$game || (int)$game['owner_id'] !== (int)$user['id']) {
        http_response_code(403);
        echo json_encode(['success' => false, 'error' => 'Not authorized to change visibility for this game.']);
        exit;
    }

    $updateStmt = $pdo->prepare('UPDATE scoreboard_games SET visibility = ? WHERE id = ?');
    $updateStmt->execute([$visibility, $game['id']]);

    echo json_encode([
        'success' => true,
        'game_id' => $gameId,
        'visibility' => $visibility
    ]);
    exit;
}

// -----------------------------------------------------------------------------
// 6. Delete Game (Archive Hard Removal)
// -----------------------------------------------------------------------------
if ($action === 'delete') {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        http_response_code(405);
        echo json_encode(['success' => false, 'error' => 'Method not allowed. Use POST.']);
        exit;
    }

    $payload = getRequestPayload();
    $token = getAuthToken($payload);
    $user = authenticateUser($pdo, $token);

    if (!$user) {
        http_response_code(401);
        echo json_encode(['success' => false, 'error' => 'Authentication required.']);
        exit;
    }

    $gameId = isset($payload['game_id']) ? trim($payload['game_id']) : '';
    if (empty($gameId)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Missing game_id.']);
        exit;
    }

    // Check game existence, ownership, and activity status
    $stmt = $pdo->prepare('SELECT id, owner_id, status, last_activity_at, TIMESTAMPDIFF(SECOND, last_activity_at, UTC_TIMESTAMP()) AS age_seconds FROM scoreboard_games WHERE game_id = ? LIMIT 1');
    $stmt->execute([$gameId]);
    $game = $stmt->fetch(PDO::FETCH_ASSOC);

    if (!$game || ((int)$game['owner_id'] !== (int)$user['id'] && !isAdminUser($pdo, $user))) {
        http_response_code(404);
        echo json_encode(['success' => false, 'error' => 'Game not found or not owned by user.']);
        exit;
    }

    $ageSeconds = max(0, (int)$game['age_seconds']);
    $timeoutSeconds = GAME_TIMEOUT_HOURS * 3600;
    $effectiveStatus = $game['status'];

    // Lazily finalize live games that exceeded the timeout threshold so they can be deleted
    if ($game['status'] === 'live' && $ageSeconds >= $timeoutSeconds) {
        $effectiveStatus = 'final';
        try {
            $finalizeStmt = $pdo->prepare('UPDATE scoreboard_games SET status = "final", ended_by = "timeout", ended_at = last_activity_at, timer_running = 0 WHERE id = ?');
            $finalizeStmt->execute([$game['id']]);
        } catch (Exception $e) { }
    }

    // Reject deletion of currently active games
    if ($effectiveStatus !== 'final') {
        http_response_code(409);
        echo json_encode([
            'success' => false,
            'error_code' => 'game_live',
            'error' => 'Game is still live. End it before deleting.'
        ]);
        exit;
    }

    $deleteStmt = $pdo->prepare('DELETE FROM scoreboard_games WHERE id = ?');
    $deleteStmt->execute([$game['id']]);

    // Register deleted game in tombstones table to prevent resurrection by open scorer tabs
    try {
        $tombInsert = $pdo->prepare('INSERT INTO scoreboard_game_tombstones (game_id, deleted_at) VALUES (?, UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE deleted_at = UTC_TIMESTAMP()');
        $tombInsert->execute([$gameId]);
        $pdo->exec('DELETE FROM scoreboard_game_tombstones WHERE deleted_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)');
    } catch (Exception $e) {}

    echo json_encode([
        'success' => true,
        'game_id' => $gameId
    ]);
    exit;
}

// -----------------------------------------------------------------------------
// 7. Finalize Game (end a live game from the games list, without the original device)
// -----------------------------------------------------------------------------
if ($action === 'finalize') {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        http_response_code(405);
        echo json_encode(['success' => false, 'error' => 'Method not allowed. Use POST.']);
        exit;
    }

    $payload = getRequestPayload();
    $user = authenticateUser($pdo, getAuthToken($payload));

    if (!$user) {
        http_response_code(401);
        echo json_encode(['success' => false, 'error' => 'Authentication required.']);
        exit;
    }

    $gameId = isset($payload['game_id']) ? trim($payload['game_id']) : '';
    if (empty($gameId)) {
        http_response_code(400);
        echo json_encode(['success' => false, 'error' => 'Missing game_id.']);
        exit;
    }

    $stmt = $pdo->prepare('SELECT id, owner_id, status, state_json FROM scoreboard_games WHERE game_id = ? LIMIT 1');
    $stmt->execute([$gameId]);
    $game = $stmt->fetch(PDO::FETCH_ASSOC);

    // Same gate as delete: the owner or an admin
    if (!$game || ((int)$game['owner_id'] !== (int)$user['id'] && !isAdminUser($pdo, $user))) {
        http_response_code(404);
        echo json_encode(['success' => false, 'error' => 'Game not found or not owned by user.']);
        exit;
    }

    // Already final: nothing to do
    if ($game['status'] === 'final') {
        echo json_encode(['success' => true, 'game_id' => $gameId, 'status' => 'final']);
        exit;
    }

    // Freeze the stored snapshot so viewers see a stopped clock
    $snapshot = json_decode($game['state_json'], true) ?: [];
    $snapshot['timerRunning'] = false;
    $snapshot['isPaused'] = false;

    // last_activity_at is kept so the game's place in the recent-games ordering stays honest
    $updateStmt = $pdo->prepare('UPDATE scoreboard_games SET
        status = "final",
        ended_by = "abandoned",
        ended_at = last_activity_at,
        timer_running = 0,
        is_paused = 0,
        rev = rev + 1,
        state_json = ?
        WHERE id = ?');
    $updateStmt->execute([json_encode($snapshot, JSON_UNESCAPED_UNICODE), $game['id']]);

    echo json_encode(['success' => true, 'game_id' => $gameId, 'status' => 'final']);
    exit;
}

http_response_code(400);
echo json_encode(['success' => false, 'error' => 'Invalid action request.']);
