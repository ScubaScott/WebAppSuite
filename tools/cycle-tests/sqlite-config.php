<?php
// Stand-in for api/config.php used only by the Cycle sharing tests: the suite's MySQL database is played by a SQLite file
// seeded with a few profiles. The MySQL-only pieces of SQL are rewritten on the way in.
// Sessions: token "tok-<username>". holly, sam and eve have passwords and Cycle access; open has no password;
// general has no Cycle access.

class SqliteStandIn extends PDO {
    public function prepare(string $query, array $options = []): PDOStatement|false {
        if (strpos($query, 'ON DUPLICATE KEY UPDATE') !== false) $query = 'INSERT OR REPLACE' . substr(strstr($query, 'ON DUPLICATE KEY UPDATE', true), 6);
        return parent::prepare(str_replace(['INSERT IGNORE', ' FOR UPDATE'], ['INSERT OR IGNORE', ''], $query), $options);
    }
    public function exec(string $statement): int|false { return strpos($statement, 'ENGINE=InnoDB') !== false ? 0 : parent::exec($statement); }
}

function getDbConnection() {
    static $pdo = null;
    if ($pdo) return $pdo;
    $file = __DIR__ . '/test.sqlite';
    $new = !file_exists($file);
    $pdo = new SqliteStandIn('sqlite:' . $file, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
    $now = function () { return gmdate('Y-m-d H:i:s'); };
    $pdo->sqliteCreateFunction('NOW', $now);
    $pdo->sqliteCreateFunction('UTC_TIMESTAMP', $now);
    if (!$new) return $pdo;
    foreach ([
        'suite_users (id INTEGER PRIMARY KEY, username TEXT UNIQUE COLLATE NOCASE, password_hash TEXT, last_login TEXT)',
        'suite_sessions (id INTEGER PRIMARY KEY, user_id INT, token_hash TEXT, last_used_at TEXT, expires_at TEXT)',
        'suite_groups (id INTEGER PRIMARY KEY, slug TEXT, `rank` INT)',
        'suite_user_groups (user_id INT, group_id INT)',
        'suite_app_access (app_id TEXT, min_group_id INT)',
        'period_sync_state (user_id INTEGER PRIMARY KEY, enabled_at TEXT, last_seq INT)',
        'period_records (user_id INT, store TEXT, record_id TEXT, data_json TEXT, client_updated_at TEXT, deleted INT, change_seq INT, PRIMARY KEY (user_id, store, record_id))',
        'period_shares (owner_id INT, partner_id INT, status TEXT, shows_json TEXT, created_at TEXT, PRIMARY KEY (owner_id, partner_id))',
    ] as $t) $pdo->exec("CREATE TABLE $t");
    $pdo->exec("INSERT INTO suite_groups VALUES (1, 'general', 0), (2, 'special', 10), (3, 'admin', 100)");
    $pdo->exec("INSERT INTO suite_app_access VALUES ('cycle', 2)");
    foreach (['holly' => true, 'sam' => true, 'eve' => true, 'open' => true, 'general' => false] as $name => $special) {
        $pdo->prepare('INSERT INTO suite_users (username, password_hash, last_login) VALUES (?, ?, ?)')->execute([$name, $name === 'open' ? null : 'x', $now()]);
        $id = $pdo->lastInsertId();
        $pdo->prepare("INSERT INTO suite_sessions (user_id, token_hash, expires_at) VALUES (?, ?, '2099-01-01 00:00:00')")->execute([$id, hash('sha256', "tok-$name")]);
        if ($special) $pdo->exec("INSERT INTO suite_user_groups VALUES ($id, 2)");
    }
    return $pdo;
}
