<?php
// WebAppSuite Plate Sync API
// Per-user server copy of the records Plate keeps on the phone (settings, log entries, goals,
// recipes and water cups), synced record by record: the version with the later updated_at wins. Any signed-in
// profile may use it and each profile only ever sees its own rows. Source data from Open Food Facts,
// USDA or fatsecret is never stored here, and no API key passes through this endpoint.

// API endpoint version identifier
$API_VERSION = '1.5';

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/auth.php';

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    exit;
}

// Record types Plate syncs
const PLATE_STORES = ['settings', 'log_entries', 'recipes', 'goals', 'water'];
const PLATE_MAX_BODY_BYTES = 524288;      // 512 KB request limit
const PLATE_MAX_RECORD_BYTES = 65536;     // 64 KB per record (recipes carry ingredient snapshots)
const PLATE_MAX_PUSH_RECORDS = 200;       // records per push request
const PLATE_PULL_PAGE = 500;              // records per pull page
const PLATE_MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const PLATE_LOG_SOURCES = ['off', 'usda', 'usda_basic', 'fatsecret', 'manual', 'recipe'];
const PLATE_RECIPE_ITEMS_MAX = 50;
const PLATE_RECIPE_SERVINGS_MAX = 1000;
const PLATE_LOG_NAME_MAX = 120;
const PLATE_LOG_PORTION_MAX = 200;
const PLATE_LOG_MAX_NUTRIENTS = 80;
const PLATE_WATER_CUPS_MAX = 100;         // cups in one day

// Sends a JSON error and stops
function plateFail($status, $error, $extra = []) {
    http_response_code($status);
    echo json_encode(array_merge(['success' => false, 'error' => $error], $extra));
    exit;
}

// Reads the JSON request body (512 KB limit)
function plateReadBody() {
    $raw = file_get_contents('php://input');
    if (strlen($raw) > PLATE_MAX_BODY_BYTES) {
        plateFail(413, 'Request body exceeds 512 KB limit.');
    }
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : [];
}

// True when the string is a fixed-format ISO UTC timestamp such as 2026-11-22T23:00:00.123Z
function plateValidTimestamp($value) {
    return is_string($value) && preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/', $value) === 1;
}

// Length of a string in characters (bytes when the mbstring extension is missing)
function plateTextLength($text) {
    return function_exists('mb_strlen') ? mb_strlen($text, 'UTF-8') : strlen($text);
}

// True when the string is a real calendar date written as YYYY-MM-DD
function plateValidDay($value) {
    if (!is_string($value) || preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $value, $m) !== 1) {
        return false;
    }
    return checkdate((int)$m[2], (int)$m[3], (int)$m[1]);
}

// Checks the fields of a log entry; returns an error message, or null when it is acceptable
function plateValidateLogEntry($record) {
    if (!isset($record['date']) || !plateValidDay($record['date'])) {
        return 'Invalid log date.';
    }
    if (!isset($record['meal']) || !is_string($record['meal']) || !in_array($record['meal'], PLATE_MEALS, true)) {
        return 'Invalid meal.';
    }
    return plateValidateFoodFields($record);
}

// Checks what a log entry and a saved meal or recipe item share: source, name, portion, estimate, barcode, nutrients
function plateValidateFoodFields($record) {
    if (!isset($record['source']) || !is_string($record['source']) || !in_array($record['source'], PLATE_LOG_SOURCES, true)) {
        return 'Invalid source.';
    }
    if (!isset($record['name']) || !is_string($record['name']) || trim($record['name']) === ''
        || plateTextLength($record['name']) > PLATE_LOG_NAME_MAX) {
        return 'Invalid name.';
    }
    if (!isset($record['portion']) || !is_string($record['portion']) || plateTextLength($record['portion']) > PLATE_LOG_PORTION_MAX) {
        return 'Invalid portion.';
    }
    if (!isset($record['estimate']) || !is_bool($record['estimate'])) {
        return 'Invalid estimate flag.';
    }
    // Optional product barcode, kept only so the same lookup can be repeated
    if (isset($record['upc']) && (!is_string($record['upc']) || preg_match('/^\d{8,14}$/', $record['upc']) !== 1)) {
        return 'Invalid barcode.';
    }
    if (!isset($record['nutrients']) || !is_array($record['nutrients']) || count($record['nutrients']) > PLATE_LOG_MAX_NUTRIENTS) {
        return 'Invalid nutrients.';
    }
    foreach ($record['nutrients'] as $key => $value) {
        if (!is_string($key) || preg_match('/^[a-z0-9_]{1,40}$/', $key) !== 1) {
            return 'Invalid nutrient name.';
        }
        if ($value !== null && !(is_int($value) || is_float($value))) {
            return 'Invalid nutrient value.';
        }
        if (is_float($value) && !is_finite($value)) {
            return 'Invalid nutrient value.';
        }
    }
    return null;
}

// Field checks for a live saved meal or recipe; returns an error message, or null
function plateValidateRecipe($record) {
    if (!isset($record['kind']) || !in_array($record['kind'], ['meal', 'recipe'], true)) {
        return 'Invalid recipe type.';
    }
    if (!isset($record['name']) || !is_string($record['name']) || trim($record['name']) === ''
        || plateTextLength($record['name']) > PLATE_LOG_NAME_MAX) {
        return 'Invalid name.';
    }
    if (!isset($record['items']) || !is_array($record['items']) || count($record['items']) < 1
        || count($record['items']) > PLATE_RECIPE_ITEMS_MAX || array_keys($record['items']) !== range(0, count($record['items']) - 1)) {
        return 'Invalid items.';
    }
    foreach ($record['items'] as $item) {
        if (!is_array($item)) {
            return 'Invalid item.';
        }
        $problem = plateValidateFoodFields($item);
        if ($problem !== null) {
            return $problem;
        }
    }
    $servings = isset($record['servings']) ? $record['servings'] : null;
    if ($record['kind'] === 'recipe') {
        if (!(is_int($servings) || is_float($servings)) || !is_finite((float) $servings)
            || $servings <= 0 || $servings > PLATE_RECIPE_SERVINGS_MAX) {
            return 'Invalid servings.';
        }
    } elseif ($servings !== null) {
        return 'A meal has no servings.';
    }
    return null;
}

// Field checks for a live goal; returns an error message, or null
function plateValidateGoal($record) {
    if (!isset($record['nutrient']) || !is_string($record['nutrient']) || preg_match('/^[a-z0-9_]{1,40}$/', $record['nutrient']) !== 1) {
        return 'Invalid goal nutrient.';
    }
    if (!isset($record['kind']) || !in_array($record['kind'], ['max', 'min', 'range'], true)) {
        return 'Invalid goal type.';
    }
    if (!isset($record['origin']) || !in_array($record['origin'], ['manual', 'fda'], true)) {
        return 'Invalid goal origin.';
    }
    foreach (['min', 'max'] as $bound) {
        $value = isset($record[$bound]) ? $record[$bound] : null;
        if ($value !== null && (!(is_int($value) || is_float($value)) || $value < 0 || !is_finite((float) $value))) {
            return 'Invalid goal number.';
        }
    }
    $min = isset($record['min']) ? $record['min'] : null;
    $max = isset($record['max']) ? $record['max'] : null;
    if (($record['kind'] === 'max' && ($max === null || $min !== null))
        || ($record['kind'] === 'min' && ($min === null || $max !== null))
        || ($record['kind'] === 'range' && ($min === null && $max === null))
        || ($min !== null && $max !== null && $min > $max)) {
        return 'Goal numbers do not fit the type.';
    }
    if (!isset($record['active_from']) || !plateValidDay($record['active_from'])) {
        return 'Invalid goal start day.';
    }
    if (isset($record['active_to']) && !plateValidDay($record['active_to'])) {
        return 'Invalid goal end day.';
    }
    return null;
}

// Checks one pushed record; returns an error message, or null when it is acceptable
function plateValidateRecord($store, $record) {
    if (!is_string($store) || !in_array($store, PLATE_STORES, true)) {
        return 'Unknown store.';
    }
    if (!is_array($record) || empty($record['id']) || !is_string($record['id'])) {
        return 'Record has no id.';
    }
    if ($store === 'settings') {
        if ($record['id'] !== 'settings') {
            return 'Invalid settings id.';
        }
    } elseif ($store === 'water') {
        // One record per day: the id is the day
        if (!plateValidDay($record['id'])) {
            return 'Invalid water day.';
        }
    } elseif (!preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i', $record['id'])) {
        return 'Invalid record id.';
    }
    if (!isset($record['updated_at']) || !plateValidTimestamp($record['updated_at'])) {
        return 'Invalid updated_at.';
    }
    if (!isset($record['deleted']) || !is_bool($record['deleted'])) {
        return 'Missing deleted flag.';
    }
    if (strlen(json_encode($record)) > PLATE_MAX_RECORD_BYTES) {
        return 'Record too large.';
    }
    if ($store === 'log_entries' && !$record['deleted']) {
        // A deleted entry may be sent in a reduced form; a live one must carry every field
        return plateValidateLogEntry($record);
    }
    if ($store === 'goals' && !$record['deleted']) {
        return plateValidateGoal($record);
    }
    if ($store === 'recipes' && !$record['deleted']) {
        return plateValidateRecipe($record);
    }
    if ($store === 'water' && !$record['deleted']
        && (!isset($record['cups']) || !is_int($record['cups']) || $record['cups'] < 0 || $record['cups'] > PLATE_WATER_CUPS_MAX)) {
        return 'Invalid cup count.';
    }
    return null;
}

$pdo = getDbConnection();
if (!$pdo) {
    http_response_code(503);
    echo json_encode([
        'success' => false,
        'error' => 'Database service unavailable.',
        'dbAvailable' => false
    ]);
    exit;
}

$action = isset($_GET['action']) ? trim($_GET['action']) : '';
$body = $_SERVER['REQUEST_METHOD'] === 'POST' ? plateReadBody() : [];

// Every action needs a valid session; there is no group restriction for Plate
$user = authenticateUser($pdo, getAuthToken($body));
if (!$user) {
    plateFail(401, 'Authentication required.');
}
$userId = (int)$user['id'];

// Returns the user's sync state row, or null when sync is not enabled
function plateGetState($pdo, $userId) {
    $stmt = $pdo->prepare('SELECT enabled_at, last_seq FROM plate_sync_state WHERE user_id = ?');
    $stmt->execute([$userId]);
    $row = $stmt->fetch();
    return $row ? $row : null;
}

// Counts the user's stored records (including soft-deleted ones)
function plateCountRecords($pdo, $userId) {
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM plate_records WHERE user_id = ?');
    $stmt->execute([$userId]);
    return (int)$stmt->fetchColumn();
}

// Status summary returned by status and enable
function plateStatusPayload($pdo, $userId) {
    $state = plateGetState($pdo, $userId);
    return [
        'success' => true,
        'enabled' => $state !== null,
        'lastSeq' => $state ? (int)$state['last_seq'] : 0,
        'recordCount' => plateCountRecords($pdo, $userId)
    ];
}

// 1. Status: is sync enabled and how much is stored
if ($action === 'status') {
    echo json_encode(plateStatusPayload($pdo, $userId));
    exit;
}

// 2. Enable: turns sync on for this user (idempotent)
if ($action === 'enable') {
    $stmt = $pdo->prepare('INSERT IGNORE INTO plate_sync_state (user_id, enabled_at, last_seq) VALUES (?, UTC_TIMESTAMP(), 0)');
    $stmt->execute([$userId]);
    echo json_encode(plateStatusPayload($pdo, $userId));
    exit;
}

// Remaining actions need sync to be enabled
$state = plateGetState($pdo, $userId);
if (!$state) {
    plateFail(409, 'Sync is not turned on for this profile.', ['notEnabled' => true]);
}

// 3. Push: stores records that are newer than the server copy
if ($action === 'push') {
    $items = isset($body['records']) && is_array($body['records']) ? $body['records'] : [];
    if (count($items) > PLATE_MAX_PUSH_RECORDS) {
        plateFail(400, 'Too many records in one request.');
    }

    // Validate everything first so a bad batch changes nothing
    foreach ($items as $item) {
        $store = is_array($item) && isset($item['store']) ? $item['store'] : '';
        $record = is_array($item) && isset($item['record']) ? $item['record'] : null;
        $problem = plateValidateRecord($store, $record);
        if ($problem !== null) {
            plateFail(400, $problem);
        }
    }

    $accepted = 0;
    $stale = [];
    try {
        $pdo->beginTransaction();

        // Lock the counter row so concurrent pushes from two devices get distinct sequence numbers
        $seqStmt = $pdo->prepare('SELECT last_seq FROM plate_sync_state WHERE user_id = ? FOR UPDATE');
        $seqStmt->execute([$userId]);
        $seq = (int)$seqStmt->fetchColumn();

        $findStmt = $pdo->prepare('SELECT client_updated_at, data_json FROM plate_records WHERE user_id = ? AND store = ? AND record_id = ?');
        $upsertStmt = $pdo->prepare('INSERT INTO plate_records (user_id, store, record_id, data_json, client_updated_at, deleted, change_seq)
                                     VALUES (?, ?, ?, ?, ?, ?, ?)
                                     ON DUPLICATE KEY UPDATE
                                     data_json = VALUES(data_json),
                                     client_updated_at = VALUES(client_updated_at),
                                     deleted = VALUES(deleted),
                                     change_seq = VALUES(change_seq)');

        foreach ($items as $item) {
            $store = $item['store'];
            $record = $item['record'];
            $findStmt->execute([$userId, $store, $record['id']]);
            $existingRow = $findStmt->fetch();

            if ($existingRow) {
                $existing = $existingRow['client_updated_at'];
                if (strcmp($existing, $record['updated_at']) > 0) {
                    // The server copy is newer: send it back so the client can adopt it
                    $stale[] = ['store' => $store, 'id' => $record['id'], 'record' => json_decode($existingRow['data_json'], true)];
                    continue;
                }
                if (strcmp($existing, $record['updated_at']) === 0) {
                    // Identical version already stored
                    continue;
                }
            }

            $seq++;
            $upsertStmt->execute([
                $userId, $store, $record['id'], json_encode($record),
                $record['updated_at'], $record['deleted'] ? 1 : 0, $seq
            ]);
            $accepted++;
        }

        $update = $pdo->prepare('UPDATE plate_sync_state SET last_seq = ? WHERE user_id = ?');
        $update->execute([$seq, $userId]);
        $pdo->commit();
    } catch (PDOException $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('plate push failed: ' . $e->getMessage());
        plateFail(500, 'Could not save records.');
    }

    echo json_encode(['success' => true, 'accepted' => $accepted, 'stale' => $stale, 'lastSeq' => $seq]);
    exit;
}

// 4. Pull: records changed after the client's cursor
if ($action === 'pull') {
    $since = isset($_GET['since']) ? max(0, (int)$_GET['since']) : 0;

    $stmt = $pdo->prepare('SELECT store, data_json, change_seq FROM plate_records
                           WHERE user_id = ? AND change_seq > ?
                           ORDER BY change_seq ASC
                           LIMIT ?');
    $stmt->bindValue(1, $userId, PDO::PARAM_INT);
    $stmt->bindValue(2, $since, PDO::PARAM_INT);
    $stmt->bindValue(3, PLATE_PULL_PAGE, PDO::PARAM_INT);
    $stmt->execute();
    $rows = $stmt->fetchAll();

    $records = [];
    $cursor = $since;
    foreach ($rows as $row) {
        $records[] = ['store' => $row['store'], 'record' => json_decode($row['data_json'], true)];
        $cursor = (int)$row['change_seq'];
    }

    echo json_encode([
        'success' => true,
        'records' => $records,
        'cursor' => $cursor,
        'hasMore' => count($rows) === PLATE_PULL_PAGE,
        'lastSeq' => (int)$state['last_seq']
    ]);
    exit;
}

// 5. Reset: marks every stored record deleted so other devices drop it too
if ($action === 'reset' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    try {
        $pdo->beginTransaction();
        $seqStmt = $pdo->prepare('SELECT last_seq FROM plate_sync_state WHERE user_id = ? FOR UPDATE');
        $seqStmt->execute([$userId]);
        $seq = (int)$seqStmt->fetchColumn();

        $now = gmdate('Y-m-d\TH:i:s') . '.000Z';
        $select = $pdo->prepare('SELECT store, record_id, data_json FROM plate_records WHERE user_id = ? AND deleted = 0');
        $select->execute([$userId]);
        $rows = $select->fetchAll();

        $mark = $pdo->prepare('UPDATE plate_records SET data_json = ?, client_updated_at = ?, deleted = 1, change_seq = ?
                               WHERE user_id = ? AND store = ? AND record_id = ?');
        foreach ($rows as $row) {
            $record = json_decode($row['data_json'], true);
            if (!is_array($record)) {
                $record = ['id' => $row['record_id']];
            }
            $record['deleted'] = true;
            $record['updated_at'] = $now;
            $seq++;
            $mark->execute([json_encode($record), $now, $seq, $userId, $row['store'], $row['record_id']]);
        }

        $update = $pdo->prepare('UPDATE plate_sync_state SET last_seq = ? WHERE user_id = ?');
        $update->execute([$seq, $userId]);
        $pdo->commit();
    } catch (PDOException $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('plate reset failed: ' . $e->getMessage());
        plateFail(500, 'Could not reset the server copy.');
    }
    echo json_encode(['success' => true, 'lastSeq' => $seq, 'serverTime' => $now]);
    exit;
}

// 6. Delete data: removes the user's server copy and turns sync off for the profile
if ($action === 'delete_data' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    try {
        $pdo->beginTransaction();
        $pdo->prepare('DELETE FROM plate_records WHERE user_id = ?')->execute([$userId]);
        $pdo->prepare('DELETE FROM plate_sync_state WHERE user_id = ?')->execute([$userId]);
        $pdo->commit();
    } catch (PDOException $e) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('plate delete failed: ' . $e->getMessage());
        plateFail(500, 'Could not delete the server copy.');
    }
    echo json_encode(['success' => true]);
    exit;
}

plateFail(400, 'Invalid action request.');
