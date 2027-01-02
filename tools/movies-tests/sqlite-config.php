<?php
// Stand-in for api/config.php used only by the Movies tests: the suite's MySQL database is played by a SQLite file.
// The few MySQL-only pieces of SQL the endpoints use are rewritten on the way in.

class SqliteStandIn extends PDO {
    private static function sql($q) {
        return str_replace(['INSERT IGNORE', ' FOR UPDATE', 'DATE_ADD(UTC_TIMESTAMP(), INTERVAL 90 DAY)'],
            ['INSERT OR IGNORE', '', "datetime('now', '+90 days')"], $q);
    }
    public function prepare(string $query, array $options = []): PDOStatement|false { return parent::prepare(self::sql($query), $options); }
}

function getDbConnection() {
    static $pdo = null;
    if ($pdo) return $pdo;
    $pdo = new SqliteStandIn('sqlite:' . __DIR__ . '/test.sqlite', null, null,
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
    $now = function () { return gmdate('Y-m-d H:i:s'); };
    $pdo->sqliteCreateFunction('NOW', $now);
    $pdo->sqliteCreateFunction('UTC_TIMESTAMP', $now);
    $tables = [
        'suite_users (id INTEGER PRIMARY KEY, username TEXT UNIQUE COLLATE NOCASE, password_hash TEXT, last_login TEXT)',
        'suite_sessions (id INTEGER PRIMARY KEY, user_id INT, token_hash TEXT, last_used_at TEXT, expires_at TEXT)',
        'suite_groups (id INTEGER PRIMARY KEY, slug TEXT, `rank` INT)',
        'suite_user_groups (user_id INT, group_id INT)',
        'suite_app_access (app_id TEXT, min_group_id INT)',
        'movies_inbox (sender_id INT, recipient_id INT, movie_id TEXT, data_json TEXT, created_at TEXT, PRIMARY KEY (recipient_id, sender_id, movie_id))',
        'movies_list_members (owner_id INT, list_id TEXT, member_id INT, status TEXT, include_notes INT, created_at TEXT, PRIMARY KEY (owner_id, list_id, member_id))',
        'movies_links (token TEXT PRIMARY KEY, user_id INT, list_id TEXT, include_notes INT, created_at TEXT, revoked INT)',
        'movies_sync_state (user_id INTEGER PRIMARY KEY, last_seq INT)',
        'movies_records (user_id INT, store TEXT, record_id TEXT, data_json TEXT, client_updated_at TEXT, deleted INT, change_seq INT, PRIMARY KEY (user_id, store, record_id))',
    ];
    foreach ($tables as $t) $pdo->exec("CREATE TABLE IF NOT EXISTS $t");
    return $pdo;
}
