<?php
// WebAppSuite Movies sync library
// Each profile's own movies, lists and settings, synced record by record (the later updated_at wins).
// Used by movies.php; every query is limited to the signed-in profile's rows.

$MOVIES_LIB_VERSION = '1.1';

const MOVIES_STORES = ['movies', 'lists', 'settings'];
const MOVIES_MAX_RECORD_BYTES = 65536;
const MOVIES_MAX_PUSH_RECORDS = 200;
const MOVIES_PULL_PAGE = 200;

class MoviesSyncError extends Exception {
    public $status;
    public $extra;
    public function __construct($status, $message, $extra = []) {
        parent::__construct($message);
        $this->status = $status;
        $this->extra = $extra;
    }
}

function moviesUuid($value) {
    return is_string($value) && preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iD', $value) === 1;
}

/** True for a list (not a keyed object) of at most $max entries that all pass $check. */
function moviesListOf($value, $max, callable $check) {
    if (!is_array($value) || count($value) > $max || ($value !== [] && array_keys($value) !== range(0, count($value) - 1))) return false;
    foreach ($value as $entry) {
        if (!$check($entry)) return false;
    }
    return true;
}

/** An error message for one pushed record, or null when it is acceptable. */
function moviesCheckRecord($store, $record) {
    if (!in_array($store, MOVIES_STORES, true)) return 'Unknown store.';
    if (!is_array($record)) return 'Invalid record.';
    $id = $record['id'] ?? null;
    if ($store === 'settings' ? $id !== 'settings' : !moviesUuid($id)) return 'Invalid record id.';
    if (!is_string($record['updated_at'] ?? null) || !preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/D', $record['updated_at'])) {
        return 'Invalid updated_at.';
    }
    if (!is_bool($record['deleted'] ?? null)) return 'Missing deleted flag.';
    $json = json_encode($record);
    if ($json === false || strlen($json) > MOVIES_MAX_RECORD_BYTES) return 'A record is too large.';
    if ($store === 'lists' && !is_string($record['name'] ?? null)) return 'Invalid name.';
    if ($store === 'movies') {
        $tmdb = $record['tmdb_id'] ?? null;
        $year = $record['year'] ?? null;
        if (!is_string($record['title'] ?? null) || !is_string($record['note'] ?? null)) return 'Invalid title or note.';
        if (($tmdb !== null && (!is_int($tmdb) || $tmdb < 1)) || ($year !== null && !is_int($year))) return 'Invalid movie number or year.';
        if (!is_bool($record['want'] ?? null)) return 'Invalid want flag.';
        if (!moviesListOf($record['cast'] ?? null, 10, 'is_string')) return 'Invalid cast.';
        if (!moviesListOf($record['list_ids'] ?? null, 200, 'moviesUuid')) return 'Invalid list ids.';
        $watch = function ($w) {
            return is_array($w) && moviesUuid($w['id'] ?? null) && is_string($w['date'] ?? null)
                && preg_match('/^(\d{4}(-\d{2}-\d{2}(T\d{2}:\d{2})?)?)?$/D', $w['date']) === 1;
        };
        if (!moviesListOf($record['watches'] ?? null, 500, $watch)) return 'Invalid watch dates.';
    }
    return null;
}

/**
 * Stores the records that are newer than the server copy.
 *
 * @return array ['accepted', 'stale' => [['store', 'record']]]: stale ones are newer on the server and come back instead
 */
function moviesPush(PDO $pdo, $userId, $items) {
    if (!is_array($items) || count($items) > MOVIES_MAX_PUSH_RECORDS) throw new MoviesSyncError(400, 'Invalid records.');
    // Everything is checked first so a bad batch changes nothing
    foreach ($items as $item) {
        $problem = is_array($item) ? moviesCheckRecord($item['store'] ?? '', $item['record'] ?? null) : 'Invalid record.';
        if ($problem !== null) throw new MoviesSyncError(400, $problem);
    }
    $accepted = 0;
    $stale = [];
    $pdo->prepare('INSERT IGNORE INTO movies_sync_state (user_id, last_seq) VALUES (?, 0)')->execute([$userId]);
    $pdo->beginTransaction();
    try {
        // Lock the counter so two devices pushing at once get distinct sequence numbers
        $stmt = $pdo->prepare('SELECT last_seq FROM movies_sync_state WHERE user_id = ? FOR UPDATE');
        $stmt->execute([$userId]);
        $seq = (int) $stmt->fetchColumn();
        $stmt->closeCursor();

        $find = $pdo->prepare('SELECT client_updated_at, data_json FROM movies_records WHERE user_id = ? AND store = ? AND record_id = ?');
        $insert = $pdo->prepare('INSERT INTO movies_records (data_json, client_updated_at, deleted, change_seq, user_id, store, record_id) VALUES (?, ?, ?, ?, ?, ?, ?)');
        $update = $pdo->prepare('UPDATE movies_records SET data_json = ?, client_updated_at = ?, deleted = ?, change_seq = ? WHERE user_id = ? AND store = ? AND record_id = ?');
        foreach ($items as $item) {
            $record = $item['record'];
            $find->execute([$userId, $item['store'], $record['id']]);
            $old = $find->fetch();
            $find->closeCursor();
            if ($old) {
                $order = strcmp($old['client_updated_at'], $record['updated_at']);
                if ($order > 0) $stale[] = ['store' => $item['store'], 'record' => json_decode($old['data_json'], true)];
                if ($order >= 0) continue;
            }
            $seq++;
            ($old ? $update : $insert)->execute([json_encode($record), $record['updated_at'], $record['deleted'] ? 1 : 0, $seq, $userId, $item['store'], $record['id']]);
            $accepted++;
        }
        $pdo->prepare('UPDATE movies_sync_state SET last_seq = ? WHERE user_id = ?')->execute([$seq, $userId]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    return ['accepted' => $accepted, 'stale' => $stale];
}

/** Records changed after the client's cursor, oldest change first. */
function moviesPull(PDO $pdo, $userId, $since) {
    $cursor = max(0, (int) $since);
    $stmt = $pdo->prepare('SELECT store, data_json, change_seq FROM movies_records
                           WHERE user_id = ? AND change_seq > ? ORDER BY change_seq ASC LIMIT ' . MOVIES_PULL_PAGE);
    $stmt->execute([$userId, $cursor]);
    $records = [];
    foreach ($stmt->fetchAll() as $row) {
        $records[] = ['store' => $row['store'], 'record' => json_decode($row['data_json'], true)];
        $cursor = (int) $row['change_seq'];
    }
    return ['records' => $records, 'cursor' => $cursor, 'hasMore' => count($records) === MOVIES_PULL_PAGE];
}
