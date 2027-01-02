<?php
// WebAppSuite admin storage reports: table sizes, large records, and storage by user.
// Used by admin.php (which enforces Admin access). Only sizes and record keys are returned, never record content.

/**
 * Column that says which user each table's rows belong to.
 * 'id' columns hold suite_users.id; 'name' columns hold a username. Tables not listed have no owner.
 */
function storageOwnerMap() {
    return [
        'suite_users' => ['id', 'id'],
        'suite_user_data' => ['user_id', 'id'],
        'suite_sessions' => ['user_id', 'id'],
        'suite_user_groups' => ['user_id', 'id'],
        'scoreboard_games' => ['owner_id', 'id'],
        'period_sync_state' => ['user_id', 'id'],
        'period_records' => ['user_id', 'id'],
        'plate_sync_state' => ['user_id', 'id'],
        'plate_records' => ['user_id', 'id'],
        'recipes_sync_state' => ['user_id', 'id'],
        'recipes_records' => ['user_id', 'id'],
        'recipes_photos' => ['user_id', 'id'],
        'recipes_fetch_log' => ['user_id', 'id'],
        'recipes_food_log' => ['user_id', 'id'],
        'recipes_links' => ['user_id', 'id'],
        'recipes_inbox' => ['sender_id', 'id'],
        'recipes_cookbook_members' => ['owner_id', 'id'],
        'recipes_cookbook_items' => ['contributor_id', 'id'],
        'movies_sync_state' => ['user_id', 'id'],
        'movies_records' => ['user_id', 'id'],
        'movies_inbox' => ['sender_id', 'id'],
        'movies_list_members' => ['owner_id', 'id'],
        'movies_links' => ['user_id', 'id'],
        'movies_fetch_log' => ['user_id', 'id'],
        'bingo_cards' => ['created_by', 'name'],
        'bingo_card_favorites' => ['user_id', 'name'],
        'bingo_scan_samples' => ['uploaded_by', 'name']
    ];
}

/** Backtick-quotes a table or column name. */
function storageQuote($name) {
    return '`' . str_replace('`', '``', $name) . '`';
}

/** SQL expression for the number of bytes stored in one row (column contents, without index overhead). */
function storageRowBytesSql(array $columns) {
    $parts = [];
    foreach ($columns as $column) {
        $parts[] = 'COALESCE(LENGTH(' . storageQuote($column) . '), 0)';
    }
    return '(' . implode(' + ', $parts) . ')';
}

/**
 * Reads every table of the current database with its allocated size and columns.
 *
 * @return array table name => ['bytes' => int, 'columns' => string[], 'keys' => string[]]
 */
function storageReadSchema(PDO $pdo) {
    $tables = [];
    $stmt = $pdo->query("SELECT TABLE_NAME AS t, COALESCE(data_length, 0) + COALESCE(index_length, 0) AS b
        FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'");
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $tables[$row['t']] = ['bytes' => (int)$row['b'], 'columns' => [], 'keys' => []];
    }

    $stmt = $pdo->query('SELECT TABLE_NAME AS t, COLUMN_NAME AS c, COLUMN_KEY AS k
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
        ORDER BY TABLE_NAME, ORDINAL_POSITION');
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
        if (!isset($tables[$row['t']])) {
            continue;
        }
        $tables[$row['t']]['columns'][] = $row['c'];
        if ($row['k'] === 'PRI') {
            $tables[$row['t']]['keys'][] = $row['c'];
        }
    }
    return $tables;
}

/** Returns [id => username] for every profile. */
function storageUsernames(PDO $pdo) {
    $names = [];
    foreach ($pdo->query('SELECT id, username FROM suite_users')->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $names[(int)$row['id']] = $row['username'];
    }
    return $names;
}

/**
 * Columns that identify a record on screen: the primary key plus app_id. Secret tokens are left out.
 */
function storageLabelColumns(array $table) {
    $columns = $table['keys'];
    if (in_array('app_id', $table['columns'], true)) {
        $columns[] = 'app_id';
    }
    return array_values(array_filter(array_unique($columns), function ($column) {
        return stripos($column, 'token') === false;
    }));
}

/**
 * Table sizes, largest first, each with its row count and the rows at or above the large-record threshold.
 *
 * @param array $schema Output of storageReadSchema()
 * @param array $names Output of storageUsernames()
 * @param int $threshold Row size in bytes that counts as large
 * @param int $limit Most large rows listed per table
 * @return array
 */
function storageTableReport(PDO $pdo, array $schema, array $names, $threshold, $limit = 10) {
    $owners = storageOwnerMap();
    $threshold = (int)$threshold;
    $report = [];

    foreach ($schema as $name => $table) {
        $entry = [
            'name' => $name,
            'bytes' => $table['bytes'],
            'rows' => null,
            'largestRowBytes' => 0,
            'largeCount' => 0,
            'largeRows' => []
        ];
        try {
            $from = ' FROM ' . storageQuote($name);
            $size = storageRowBytesSql($table['columns']);
            $summary = $pdo->query("SELECT COUNT(*) AS n, MAX($size) AS biggest,
                SUM(CASE WHEN $size >= $threshold THEN 1 ELSE 0 END) AS large" . $from)->fetch(PDO::FETCH_ASSOC);
            $entry['rows'] = (int)$summary['n'];
            $entry['largestRowBytes'] = (int)$summary['biggest'];
            $entry['largeCount'] = (int)$summary['large'];

            if ($entry['largeCount'] > 0) {
                $labels = storageLabelColumns($table);
                $select = ["$size AS row_bytes"];
                foreach ($labels as $i => $column) {
                    $select[] = storageQuote($column) . " AS label_$i";
                }
                $owner = isset($owners[$name]) && in_array($owners[$name][0], $table['columns'], true) ? $owners[$name] : null;
                if ($owner) {
                    $select[] = storageQuote($owner[0]) . ' AS row_owner';
                }
                $rows = $pdo->query('SELECT ' . implode(', ', $select) . $from
                    . " WHERE $size >= $threshold ORDER BY row_bytes DESC LIMIT " . (int)$limit)->fetchAll(PDO::FETCH_ASSOC);
                foreach ($rows as $row) {
                    $key = [];
                    foreach ($labels as $i => $column) {
                        $key[] = $column . ' ' . $row["label_$i"];
                    }
                    $user = null;
                    if ($owner && $row['row_owner'] !== null) {
                        $user = $owner[1] === 'name' ? $row['row_owner'] : ($names[(int)$row['row_owner']] ?? null);
                    }
                    $entry['largeRows'][] = [
                        'bytes' => (int)$row['row_bytes'],
                        'key' => implode(', ', $key),
                        'user' => $user
                    ];
                }
            }
        } catch (PDOException $e) {
            // The table keeps its allocated size; a null row count tells the page it could not be measured
        }
        $report[] = $entry;
    }

    usort($report, function ($a, $b) {
        return [$b['bytes'], $b['largestRowBytes']] <=> [$a['bytes'], $a['largestRowBytes']];
    });
    return $report;
}

/**
 * Bytes stored for each user, largest first, broken down by table (suite_user_data also by app).
 * Rows with no matching profile (guest games, seeded bingo cards) are totalled separately.
 *
 * @return array ['users' => [...], 'unowned' => [...], 'skipped' => string[]]
 */
function storageUserReport(PDO $pdo, array $schema, array $names) {
    $users = [];
    foreach ($names as $id => $username) {
        $users[$id] = ['username' => $username, 'bytes' => 0, 'rows' => 0, 'parts' => []];
    }
    $unowned = ['bytes' => 0, 'rows' => 0, 'parts' => []];
    $skipped = [];

    // Username-keyed tables are matched without regard to letter case
    $idByName = [];
    foreach ($names as $id => $username) {
        $idByName[strtolower($username)] = $id;
    }

    foreach (storageOwnerMap() as $table => list($column, $kind)) {
        if (!isset($schema[$table]) || !in_array($column, $schema[$table]['columns'], true)) {
            continue;
        }
        $byApp = in_array('app_id', $schema[$table]['columns'], true) && $table === 'suite_user_data';
        $group = storageQuote($column) . ($byApp ? ', ' . storageQuote('app_id') : '');
        try {
            $rows = $pdo->query('SELECT ' . storageQuote($column) . ' AS row_owner, '
                . ($byApp ? storageQuote('app_id') . ' AS app, ' : '')
                . 'COUNT(*) AS n, SUM(' . storageRowBytesSql($schema[$table]['columns']) . ') AS b FROM '
                . storageQuote($table) . ' GROUP BY ' . $group)->fetchAll(PDO::FETCH_ASSOC);
        } catch (PDOException $e) {
            $skipped[] = $table;
            continue;
        }

        foreach ($rows as $row) {
            $owner = $row['row_owner'];
            if ($kind === 'name') {
                $owner = $owner === null ? null : ($idByName[strtolower($owner)] ?? null);
            }
            $label = $byApp ? $table . ' (' . $row['app'] . ')' : $table;

            if ($owner !== null && isset($users[(int)$owner])) {
                $target = &$users[(int)$owner];
            } else {
                $target = &$unowned;
            }
            if (!isset($target['parts'][$label])) {
                $target['parts'][$label] = ['label' => $label, 'bytes' => 0, 'rows' => 0];
            }
            $target['parts'][$label]['bytes'] += (int)$row['b'];
            $target['parts'][$label]['rows'] += (int)$row['n'];
            $target['bytes'] += (int)$row['b'];
            $target['rows'] += (int)$row['n'];
            unset($target);
        }
    }

    // Turns each breakdown into a list ordered by size
    $finish = function ($entry) {
        $parts = array_values($entry['parts']);
        usort($parts, function ($a, $b) {
            return $b['bytes'] <=> $a['bytes'];
        });
        $entry['parts'] = $parts;
        return $entry;
    };
    $list = array_map($finish, array_values($users));
    usort($list, function ($a, $b) {
        return $b['bytes'] <=> $a['bytes'] ?: strcasecmp($a['username'], $b['username']);
    });

    return ['users' => $list, 'unowned' => $finish($unowned), 'skipped' => $skipped];
}
