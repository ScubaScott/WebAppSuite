<?php
// WebAppSuite Movies sharing between users
// Sending someone a movie, live view-only lists, and read-only web links to a list. Used by movies.php after sign-in and
// by movies-public.php; requires movies-lib.php. Every read of another profile's list is checked here against an accepted
// membership or a working link. Notes leave the owner's rows only where that share has include_notes; watch dates never do.

$MOVIES_SOCIAL_VERSION = '1.0';

const MOVIES_MAX_PENDING_SENDS = 100;                // unanswered movies one profile may have waiting with others
const MOVIES_MAX_MEMBERS = 50;                       // people one list may be shared with

/** Sharing needs a password, or anyone could sign in as the profile and read what was shared. */
function moviesNeedPassword($user) {
    if (empty($user['password_hash'])) {
        throw new MoviesSyncError(403, 'Set a password on your profile first.', ['passwordRequired' => true]);
    }
}

/** The profile with exactly this username. There is no user list to browse. */
function moviesFindUser(PDO $pdo, $user, $username) {
    $stmt = $pdo->prepare('SELECT id, username FROM suite_users WHERE username = ?');
    $stmt->execute([is_string($username) ? trim($username) : '']);
    $found = $stmt->fetch();
    $stmt->closeCursor();
    if (!$found) throw new MoviesSyncError(404, 'No one has that username. Check the spelling.');
    if ((int) $found['id'] === (int) $user['id']) throw new MoviesSyncError(400, 'That is your own username.');
    return $found;
}

/** One live record of a profile, or null. */
function moviesRecord(PDO $pdo, $userId, $store, $id) {
    $stmt = $pdo->prepare('SELECT data_json FROM movies_records WHERE user_id = ? AND store = ? AND record_id = ? AND deleted = 0');
    $stmt->execute([$userId, $store, is_string($id) ? $id : '']);
    $json = $stmt->fetchColumn();
    $stmt->closeCursor();
    return $json === false ? null : json_decode($json, true);
}

function moviesOwnList(PDO $pdo, $user, $listId) {
    $list = moviesRecord($pdo, $user['id'], 'lists', $listId);
    if (!$list) throw new MoviesSyncError(404, 'This list has not reached the server yet. Sync and try again.');
    return $list;
}

/** A movie as others see it: no watch dates, and the note only when asked for. */
function moviesShown(array $movie, $notes) {
    $shown = ['tmdb_id' => $movie['tmdb_id'], 'title' => $movie['title'], 'year' => $movie['year'], 'cast' => $movie['cast'],
        'watched' => count($movie['watches']) > 0];
    if ($notes && $movie['note'] !== '') $shown['note'] = $movie['note'];
    return $shown;
}

/** The movies in a profile's list, as others see them. */
function moviesInList(PDO $pdo, $ownerId, $listId, $notes) {
    $stmt = $pdo->prepare("SELECT data_json FROM movies_records WHERE user_id = ? AND store = 'movies' AND deleted = 0");
    $stmt->execute([$ownerId]);
    $out = [];
    while (($json = $stmt->fetchColumn()) !== false) {
        $movie = json_decode($json, true);
        if (in_array($listId, $movie['list_ids'], true)) $out[] = moviesShown($movie, $notes);
    }
    usort($out, function ($a, $b) { return strcasecmp($a['title'], $b['title']); });
    return $out;
}

/* ------------------------------------------------------ sending a movie */

function moviesSendTo(PDO $pdo, $user, $movieId, $username, $notes) {
    moviesNeedPassword($user);
    $movie = moviesRecord($pdo, $user['id'], 'movies', $movieId);
    if (!$movie) throw new MoviesSyncError(404, 'This movie has not reached the server yet. Sync and try again.');
    $to = moviesFindUser($pdo, $user, $username);
    // Sending the same movie again replaces the one still waiting
    $pdo->prepare('DELETE FROM movies_inbox WHERE sender_id = ? AND recipient_id = ? AND movie_id = ?')->execute([$user['id'], $to['id'], $movieId]);
    $count = $pdo->prepare('SELECT COUNT(*) FROM movies_inbox WHERE sender_id = ?');
    $count->execute([$user['id']]);
    if ((int) $count->fetchColumn() >= MOVIES_MAX_PENDING_SENDS) throw new MoviesSyncError(429, 'Too many movies are still waiting for an answer.');
    $shown = moviesShown($movie, $notes);
    unset($shown['watched']);
    $pdo->prepare('INSERT INTO movies_inbox (sender_id, recipient_id, movie_id, data_json, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())')
        ->execute([$user['id'], $to['id'], $movieId, json_encode($shown)]);
    return ['sentTo' => $to['username']];
}

/** Takes a movie out of the profile's inbox, whether it was added or turned down. The app adds it before calling this. */
function moviesAnswer(PDO $pdo, $user, $senderId, $movieId) {
    $pdo->prepare('DELETE FROM movies_inbox WHERE recipient_id = ? AND sender_id = ? AND movie_id = ?')->execute([$user['id'], (int) $senderId, (string) $movieId]);
    return [];
}

/* --------------------------------------------------------- shared lists */

/** Invites someone to a list, or changes whether someone already invited sees the notes. */
function moviesInvite(PDO $pdo, $user, $listId, $username, $notes) {
    moviesNeedPassword($user);
    moviesOwnList($pdo, $user, $listId);
    $to = moviesFindUser($pdo, $user, $username);
    $have = $pdo->prepare('SELECT COUNT(*) FROM movies_list_members WHERE owner_id = ? AND list_id = ? AND member_id = ?');
    $have->execute([$user['id'], $listId, $to['id']]);
    if ((int) $have->fetchColumn()) {
        $pdo->prepare('UPDATE movies_list_members SET include_notes = ? WHERE owner_id = ? AND list_id = ? AND member_id = ?')
            ->execute([$notes ? 1 : 0, $user['id'], $listId, $to['id']]);
    } else {
        $count = $pdo->prepare('SELECT COUNT(*) FROM movies_list_members WHERE owner_id = ? AND list_id = ?');
        $count->execute([$user['id'], $listId]);
        if ((int) $count->fetchColumn() >= MOVIES_MAX_MEMBERS) throw new MoviesSyncError(429, 'This list is already shared with as many people as it can be.');
        $pdo->prepare("INSERT INTO movies_list_members (owner_id, list_id, member_id, status, include_notes, created_at) VALUES (?, ?, ?, 'pending', ?, UTC_TIMESTAMP())")
            ->execute([$user['id'], $listId, $to['id'], $notes ? 1 : 0]);
    }
    return ['invited' => $to['username']];
}

function moviesDropMember(PDO $pdo, $ownerId, $listId, $memberId) {
    $pdo->prepare('DELETE FROM movies_list_members WHERE owner_id = ? AND list_id = ? AND member_id = ?')->execute([(int) $ownerId, (string) $listId, (int) $memberId]);
    return [];
}

function moviesRemoveMember(PDO $pdo, $user, $listId, $username) {
    return moviesDropMember($pdo, $user['id'], $listId, moviesFindUser($pdo, $user, $username)['id']);
}

/** Accepts an invitation, or (accept false) turns it down or leaves. Joining opens someone's list to this profile, so it needs a password too. */
function moviesJoin(PDO $pdo, $user, $ownerId, $listId, $accept) {
    if (!$accept) return moviesDropMember($pdo, $ownerId, $listId, $user['id']);
    moviesNeedPassword($user);
    $have = $pdo->prepare('SELECT COUNT(*) FROM movies_list_members WHERE owner_id = ? AND list_id = ? AND member_id = ?');
    $have->execute([(int) $ownerId, (string) $listId, $user['id']]);
    if (!(int) $have->fetchColumn()) throw new MoviesSyncError(404, 'That invitation is gone.');
    $pdo->prepare("UPDATE movies_list_members SET status = 'accepted' WHERE owner_id = ? AND list_id = ? AND member_id = ?")
        ->execute([(int) $ownerId, (string) $listId, $user['id']]);
    return [];
}

/**
 * Everything other people are involved in: movies sent to this profile, list invitations, the lists it has joined (with
 * their movies), and who its own lists are shared with.
 */
function moviesSocial(PDO $pdo, $user) {
    $me = (int) $user['id'];
    $out = ['offers' => [], 'invites' => [], 'joined' => [], 'members' => []];

    $stmt = $pdo->prepare('SELECT i.sender_id, i.movie_id, i.data_json, u.username FROM movies_inbox i JOIN suite_users u ON u.id = i.sender_id
        WHERE i.recipient_id = ? ORDER BY i.created_at');
    $stmt->execute([$me]);
    foreach ($stmt->fetchAll() as $row) {
        $out['offers'][] = ['senderId' => (int) $row['sender_id'], 'from' => $row['username'], 'movieId' => $row['movie_id'], 'movie' => json_decode($row['data_json'], true)];
    }

    $stmt = $pdo->prepare('SELECT m.owner_id, m.list_id, m.status, m.include_notes, u.username FROM movies_list_members m
        JOIN suite_users u ON u.id = m.owner_id WHERE m.member_id = ? ORDER BY m.created_at');
    $stmt->execute([$me]);
    foreach ($stmt->fetchAll() as $row) {
        $list = moviesRecord($pdo, (int) $row['owner_id'], 'lists', $row['list_id']);
        if (!$list) continue;                                // deleted by its owner
        $entry = ['ownerId' => (int) $row['owner_id'], 'owner' => $row['username'], 'listId' => $row['list_id'], 'name' => $list['name']];
        if ($row['status'] === 'accepted') {
            $out['joined'][] = $entry + ['movies' => moviesInList($pdo, (int) $row['owner_id'], $row['list_id'], (bool) $row['include_notes'])];
        } else {
            $out['invites'][] = $entry;
        }
    }

    $stmt = $pdo->prepare('SELECT m.list_id, m.status, m.include_notes, u.username FROM movies_list_members m
        JOIN suite_users u ON u.id = m.member_id WHERE m.owner_id = ? ORDER BY u.username');
    $stmt->execute([$me]);
    foreach ($stmt->fetchAll() as $row) {
        $out['members'][] = ['listId' => $row['list_id'], 'username' => $row['username'], 'joined' => $row['status'] === 'accepted', 'notes' => (bool) $row['include_notes']];
    }
    return $out;
}

/* ------------------------------------------------------------ web links */

/** A list's working link: its token ('' without one) and whether it shows the notes. */
function moviesLinkGet(PDO $pdo, $userId, $listId) {
    $stmt = $pdo->prepare('SELECT token, include_notes FROM movies_links WHERE user_id = ? AND list_id = ? AND revoked = 0 LIMIT 1');
    $stmt->execute([$userId, (string) $listId]);
    $row = $stmt->fetch();
    $stmt->closeCursor();
    return ['token' => $row ? $row['token'] : '', 'notes' => $row ? (bool) $row['include_notes'] : false];
}

/** Makes the list's link, or changes whether the one it has shows the notes. */
function moviesLinkSet(PDO $pdo, $user, $listId, $notes) {
    moviesNeedPassword($user);
    moviesOwnList($pdo, $user, $listId);
    if (moviesLinkGet($pdo, $user['id'], $listId)['token'] !== '') {
        $pdo->prepare('UPDATE movies_links SET include_notes = ? WHERE user_id = ? AND list_id = ? AND revoked = 0')->execute([$notes ? 1 : 0, $user['id'], $listId]);
    } else {
        $pdo->prepare('INSERT INTO movies_links (token, user_id, list_id, include_notes, created_at, revoked) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), 0)')
            ->execute([bin2hex(random_bytes(16)), $user['id'], $listId, $notes ? 1 : 0]);
    }
    return moviesLinkGet($pdo, $user['id'], $listId);
}

function moviesLinkRevoke(PDO $pdo, $userId, $listId) {
    $pdo->prepare('UPDATE movies_links SET revoked = 1 WHERE user_id = ? AND list_id = ?')->execute([$userId, (string) $listId]);
    return ['token' => '', 'notes' => false];
}

/** What a link shows: ['userId', 'name', 'movies']. A turned-off link and a deleted list look the same. */
function moviesLinked(PDO $pdo, $token) {
    $gone = new MoviesSyncError(404, 'This link is not working any more.');
    if (!is_string($token) || !preg_match('/^[0-9a-f]{32}$/D', $token)) throw $gone;
    $stmt = $pdo->prepare('SELECT user_id, list_id, include_notes FROM movies_links WHERE token = ? AND revoked = 0');
    $stmt->execute([$token]);
    $link = $stmt->fetch();
    $stmt->closeCursor();
    $list = $link ? moviesRecord($pdo, (int) $link['user_id'], 'lists', $link['list_id']) : null;
    if (!$list) throw $gone;
    return ['userId' => (int) $link['user_id'], 'name' => $list['name'],
        'movies' => moviesInList($pdo, (int) $link['user_id'], $link['list_id'], (bool) $link['include_notes'])];
}
