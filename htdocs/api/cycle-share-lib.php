<?php
// WebAppSuite Cycle Tracker partner sharing
// Lets a profile show a read-only, filtered view of its server backup to one other profile. Used by cycle.php after
// sign-in and the 'cycle' access check. Every read of another profile's data goes through cycleShareView().

$CYCLE_SHARE_VERSION = '1.0';

// What the owner can switch on for the partner; period dates and predictions are always included
const CYCLE_SHARE_SWITCHES = ['phases', 'intimacy', 'declines', 'decline_reasons', 'notes'];

// A refused sharing request: HTTP status, message for the user and optional extra response fields
class CycleShareError extends Exception {
    public $status;
    public $extra;
    public function __construct($status, $message, $extra = []) {
        parent::__construct($message);
        $this->status = $status;
        $this->extra = $extra;
    }
}

/**
 * Creates the grants table when it is missing (same definition as schema.sql), so deleting the server copy can
 * always end sharing. Runs outside transactions because CREATE TABLE commits an open one in MySQL.
 */
function cycleShareEnsureTable(PDO $pdo) {
    $pdo->exec("CREATE TABLE IF NOT EXISTS `period_shares` (
        `owner_id` INT UNSIGNED NOT NULL,
        `partner_id` INT UNSIGNED NOT NULL,
        `status` VARCHAR(10) NOT NULL,
        `shows_json` VARCHAR(255) NOT NULL,
        `created_at` DATETIME NOT NULL,
        PRIMARY KEY (`owner_id`, `partner_id`),
        INDEX `idx_period_shares_partner` (`partner_id`),
        CONSTRAINT `fk_period_shares_owner` FOREIGN KEY (`owner_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT `fk_period_shares_partner` FOREIGN KEY (`partner_id`) REFERENCES `suite_users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}

/** Keeps the known switches as booleans; anything not exactly true is off. Reasons need declines. */
function cycleShareShows($input) {
    $shows = [];
    foreach (CYCLE_SHARE_SWITCHES as $key) {
        $shows[$key] = is_array($input) && isset($input[$key]) && $input[$key] === true;
    }
    $shows['decline_reasons'] = $shows['decline_reasons'] && $shows['declines'];
    return $shows;
}

/** Both sides need a password, or anyone could sign in as the profile and read what is shared. */
function cycleShareNeedPassword($user) {
    if (empty($user['password_hash'])) {
        throw new CycleShareError(403, 'Set a password on your profile first. You can do that from the app launcher.', ['passwordRequired' => true]);
    }
}

/** Sharing as the signed-in profile sees it: the partner it shares with, and who shares (or offers to) with it. */
function cycleShareStatus(PDO $pdo, $user) {
    $stmt = $pdo->prepare('SELECT u.username, s.status, s.shows_json FROM period_shares s
                           JOIN suite_users u ON u.id = s.partner_id WHERE s.owner_id = ? LIMIT 1');
    $stmt->execute([$user['id']]);
    $row = $stmt->fetch();
    $stmt->closeCursor();
    $in = $pdo->prepare('SELECT u.username, s.status FROM period_shares s
                         JOIN suite_users u ON u.id = s.owner_id WHERE s.partner_id = ? ORDER BY s.created_at, u.username');
    $in->execute([$user['id']]);
    return [
        'hasPassword' => !empty($user['password_hash']),
        'sharing' => $row ? [
            'partner' => $row['username'],
            'status' => $row['status'],
            'shows' => cycleShareShows(json_decode($row['shows_json'], true))
        ] : null,
        'incoming' => array_map(function ($r) {
            return ['owner' => $r['username'], 'status' => $r['status']];
        }, $in->fetchAll())
    ];
}

/** Invites the profile with exactly this username. One partner at a time. */
function cycleShareInvite(PDO $pdo, $user, $username, $shows) {
    cycleShareNeedPassword($user);
    $username = is_string($username) ? trim($username) : '';
    if ($username === '') throw new CycleShareError(400, 'Enter your partner’s username.');
    $find = $pdo->prepare('SELECT id, username, password_hash FROM suite_users WHERE username = ?');
    $find->execute([$username]);
    $partner = $find->fetch();
    $find->closeCursor();
    if (!$partner) throw new CycleShareError(404, 'No one has that username. Check the spelling.');
    if ((int) $partner['id'] === (int) $user['id']) throw new CycleShareError(400, 'That is your own username.');
    if (!in_array('cycle', getAllowedRestrictedApps($pdo, $partner), true)) {
        throw new CycleShareError(403, $partner['username'] . ' does not have access to Cycle yet. Ask the site admin to add them to the Special group.');
    }
    if (empty($partner['password_hash'])) {
        throw new CycleShareError(403, $partner['username'] . ' needs to set a password on their profile first.');
    }

    $pdo->beginTransaction();
    try {
        // Locking the owner's backup row makes two invites sent at once take turns
        $lock = $pdo->prepare('SELECT user_id FROM period_sync_state WHERE user_id = ? FOR UPDATE');
        $lock->execute([$user['id']]);
        $hasBackup = $lock->fetchColumn() !== false;
        $lock->closeCursor();
        if (!$hasBackup) throw new CycleShareError(409, 'Turn on server backup first.');
        $count = $pdo->prepare('SELECT COUNT(*) FROM period_shares WHERE owner_id = ?');
        $count->execute([$user['id']]);
        $taken = (int) $count->fetchColumn() > 0;
        $count->closeCursor();
        if ($taken) throw new CycleShareError(409, 'You can share with one person at a time. Stop sharing first.');
        $pdo->prepare("INSERT INTO period_shares (owner_id, partner_id, status, shows_json, created_at) VALUES (?, ?, 'pending', ?, UTC_TIMESTAMP())")
            ->execute([$user['id'], $partner['id'], json_encode(cycleShareShows($shows))]);
        $pdo->commit();
    } catch (Exception $e) {
        $pdo->rollBack();
        throw $e;
    }
}

/** Changes what the partner sees, for a waiting invite or an active share. */
function cycleShareUpdate(PDO $pdo, $user, $shows) {
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM period_shares WHERE owner_id = ?');
    $stmt->execute([$user['id']]);
    if ((int) $stmt->fetchColumn() === 0) throw new CycleShareError(404, 'You are not sharing with anyone.');
    $stmt->closeCursor();
    $pdo->prepare('UPDATE period_shares SET shows_json = ? WHERE owner_id = ?')
        ->execute([json_encode(cycleShareShows($shows)), $user['id']]);
}

/** Ends sharing (or cancels the invite) for the owner. */
function cycleShareStop(PDO $pdo, $userId) {
    $pdo->prepare('DELETE FROM period_shares WHERE owner_id = ?')->execute([$userId]);
}

/** The owner id and switches of the share from $ownerName to this profile, or a 404. */
function cycleShareFind(PDO $pdo, $user, $ownerName, $status = null) {
    $stmt = $pdo->prepare('SELECT s.owner_id, s.status, s.shows_json, u.username, u.password_hash FROM period_shares s
                           JOIN suite_users u ON u.id = s.owner_id WHERE s.partner_id = ? AND u.username = ?');
    $stmt->execute([$user['id'], is_string($ownerName) ? $ownerName : '']);
    $row = $stmt->fetch();
    $stmt->closeCursor();
    if (!$row || ($status !== null && $row['status'] !== $status)) {
        throw new CycleShareError(404, 'This is no longer shared with you.', ['notShared' => true]);
    }
    return $row;
}

/** Accepts an invite; or declines it, or leaves an active share (both remove it). */
function cycleShareAnswer(PDO $pdo, $user, $ownerName, $accept) {
    $share = cycleShareFind($pdo, $user, $ownerName);
    if ($accept) {
        cycleShareNeedPassword($user);
        $pdo->prepare("UPDATE period_shares SET status = 'active' WHERE owner_id = ? AND partner_id = ?")->execute([$share['owner_id'], $user['id']]);
    } else {
        $pdo->prepare('DELETE FROM period_shares WHERE owner_id = ? AND partner_id = ?')->execute([$share['owner_id'], $user['id']]);
    }
}

/** The owner's live records of one kind, newest edit first. */
function cycleShareRecords(PDO $pdo, $ownerId, $store) {
    $stmt = $pdo->prepare('SELECT data_json FROM period_records WHERE user_id = ? AND store = ? AND deleted = 0 ORDER BY client_updated_at DESC, record_id');
    $stmt->execute([$ownerId, $store]);
    $records = array_map(function ($row) { return json_decode($row['data_json'], true); }, $stmt->fetchAll());
    return array_values(array_filter($records, 'is_array'));
}

/**
 * What the partner may see, built field by field so a new field on a record is never shared by accident.
 * Cycle flags give only "leave this cycle out of the estimates", never the reason or note. Turning on hormonal
 * birth control, or hiding ovulation, the fertile window or sex tracking, hides the same thing from the partner.
 */
function cycleShareView(PDO $pdo, $user, $ownerName) {
    cycleShareNeedPassword($user);
    $share = cycleShareFind($pdo, $user, $ownerName, 'active');
    $ownerId = (int) $share['owner_id'];
    $owner = ['id' => $ownerId, 'password_hash' => $share['password_hash']];
    if (empty($share['password_hash']) || !in_array('cycle', getAllowedRestrictedApps($pdo, $owner), true)) {
        throw new CycleShareError(403, 'Sharing is paused because ' . $share['username'] . ' no longer has access to Cycle.');
    }

    $shows = cycleShareShows(json_decode($share['shows_json'], true));
    $settings = cycleShareRecords($pdo, $ownerId, 'settings')[0] ?? [];
    $setting = function ($key, $default) use ($settings) { return array_key_exists($key, $settings) ? $settings[$key] : $default; };
    $shows['phases'] = $shows['phases'] && $setting('hormonal_birth_control', 'yes') !== 'yes';   // unknown counts as on
    if ($setting('show_sex_tracking', false) !== true) {
        $shows['intimacy'] = $shows['declines'] = $shows['decline_reasons'] = false;
    }
    $isDate = function ($v) { return is_string($v) && preg_match('/^\d{4}-\d{2}-\d{2}$/D', $v) === 1; };
    $text = function ($v) { return is_string($v) && trim($v) !== '' ? $v : null; };
    $precision = function ($v) { return $v === 'approximate' ? 'approximate' : 'exact'; };

    $entries = [];
    foreach (cycleShareRecords($pdo, $ownerId, 'period_entries') as $e) {
        if (!$isDate($e['start_date'] ?? null)) continue;
        $entry = [
            'id' => (string) ($e['id'] ?? ''),
            'start_date' => $e['start_date'],
            'end_date' => $isDate($e['end_date'] ?? null) ? $e['end_date'] : null,
            'start_precision' => $precision($e['start_precision'] ?? null),
            'end_precision' => $precision($e['end_precision'] ?? null)
        ];
        if ($shows['notes'] && ($note = $text($e['note'] ?? null)) !== null) $entry['note'] = $note;
        $entries[] = $entry;
    }

    $excluded = [];
    foreach (cycleShareRecords($pdo, $ownerId, 'cycle_flags') as $f) {
        if (($f['exclude_from_stats'] ?? false) === true) $excluded[] = (string) ($f['period_entry_id'] ?? '');
    }

    $logs = [];
    if ($shows['intimacy'] || $shows['declines'] || $shows['notes']) {
        foreach (cycleShareRecords($pdo, $ownerId, 'daily_logs') as $l) {
            if (!$isDate($l['date'] ?? null)) continue;
            $log = [];
            if ($shows['intimacy'] && is_array($l['sex_types'] ?? null)) {
                $types = array_values(array_intersect(['intercourse', 'oral', 'other'], $l['sex_types']));
                if ($types) $log['sex_types'] = $types;
            }
            if ($shows['declines'] && ($l['declined'] ?? false) === true) {
                $log['declined'] = true;
                if (in_array($l['declined_by'] ?? null, ['me', 'partner'], true)) $log['declined_by'] = $l['declined_by'];
                if ($shows['decline_reasons'] && ($reason = $text($l['declined_reason'] ?? null)) !== null) $log['declined_reason'] = $reason;
            }
            if ($shows['notes'] && ($note = $text($l['note'] ?? null)) !== null) $log['note'] = $note;
            if ($log) $logs[] = ['date' => $l['date']] + $log;
        }
    }

    return [
        'owner' => $share['username'],
        'shows' => $shows,
        'settings' => [
            'usual_cycle_length' => $setting('usual_cycle_length', null),
            'usual_period_length' => $setting('usual_period_length', null),
            'show_ovulation' => $shows['phases'] && $setting('show_ovulation', true) !== false,
            'show_fertile_window' => $shows['phases'] && $setting('show_fertile_window', true) !== false
        ],
        'entries' => $entries,
        'excluded' => $excluded,
        'logs' => $logs
    ];
}

/** Runs one share_* action and returns its response fields. Every change returns the new sharing status. */
function cycleShareAction(PDO $pdo, $user, $action, $body) {
    cycleShareEnsureTable($pdo);
    switch ($action) {
        case 'share_status':
            break;
        case 'share_invite':
            cycleShareInvite($pdo, $user, $body['username'] ?? '', $body['shows'] ?? null);
            break;
        case 'share_update':
            cycleShareUpdate($pdo, $user, $body['shows'] ?? null);
            break;
        case 'share_stop':
            cycleShareStop($pdo, $user['id']);
            break;
        case 'share_answer':
            cycleShareAnswer($pdo, $user, $body['owner'] ?? '', ($body['accept'] ?? false) === true);
            break;
        case 'share_view':
            return cycleShareView($pdo, $user, $body['owner'] ?? '');
        default:
            throw new CycleShareError(400, 'Invalid action request.');
    }
    return cycleShareStatus($pdo, $user);
}
