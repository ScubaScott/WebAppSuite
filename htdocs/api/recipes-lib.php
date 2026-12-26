<?php
// WebAppSuite Recipes sync library
// Each profile's own recipes, tags, tag groups and settings, synced record by record (the later updated_at wins),
// and the photos those recipes use. Used by recipes.php; every query is limited to the signed-in profile's rows.

$RECIPES_LIB_VERSION = '1.4';

const RECIPES_STORES = ['settings', 'tag_groups', 'tags', 'recipes', 'cookbooks'];
const RECIPES_MAX_RECORD_BYTES = 409600;             // one record
const RECIPES_MAX_PUSH_RECORDS = 200;
const RECIPES_PULL_PAGE = 200;
const RECIPES_MAX_THUMB_BYTES = 61440;               // the phone makes these at most 30 KB
const RECIPES_MAX_FULL_BYTES = 409600;               // and these at most 300 KB
const RECIPES_PHOTO_QUOTA = 104857600;               // 100 MB of photos per profile
const RECIPES_PHOTOS_PER_RECIPE = 6;

class RecipesError extends Exception {
    public $status;
    public $extra;
    public function __construct($status, $message, $extra = []) {
        parent::__construct($message);
        $this->status = $status;
        $this->extra = $extra;
    }
}

function recipesUuid($value) {
    return is_string($value) && preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i', $value) === 1;
}

/** Record ids: a UUID, a fixed starter id such as "tag-meal-dinner", or "settings". */
function recipesRecordId($value) {
    return recipesUuid($value) || (is_string($value) && preg_match('/^(settings|(tag|group)-[a-z\-]{1,50})$/', $value) === 1);
}

/** True for a list (not a keyed object) of at most $max entries. */
function recipesList($value, $max) {
    return is_array($value) && count($value) <= $max && ($value === [] || array_keys($value) === range(0, count($value) - 1));
}

/** An error message for one pushed record, or null when it is acceptable. */
function recipesCheckRecord($store, $record) {
    if (!in_array($store, RECIPES_STORES, true)) return 'Unknown store.';
    if (!is_array($record) || !recipesRecordId($record['id'] ?? null)) return 'Invalid record id.';
    if (!is_string($record['updated_at'] ?? null) || !preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/', $record['updated_at'])) {
        return 'Invalid updated_at.';
    }
    if (!is_bool($record['deleted'] ?? null)) return 'Missing deleted flag.';
    if (strlen(json_encode($record)) > RECIPES_MAX_RECORD_BYTES) return 'A record is too large.';
    if ($store === 'recipes') {
        foreach (['ingredients' => 200, 'steps' => 200, 'tag_ids' => 200, 'photo_ids' => RECIPES_PHOTOS_PER_RECIPE] as $key => $max) {
            if (!recipesList($record[$key] ?? null, $max)) return "Invalid $key.";
        }
        if (!is_string($record['title'] ?? null)) return 'Invalid title.';
        foreach ($record['photo_ids'] as $id) {
            if (!recipesUuid($id)) return 'Invalid photo id.';
        }
    }
    if ($store === 'cookbooks') {
        if (!recipesList($record['recipe_ids'] ?? null, 1000)) return 'Invalid recipe_ids.';
        foreach ($record['recipe_ids'] as $id) {
            if (!recipesUuid($id)) return 'Invalid recipe id.';
        }
        $cover = $record['cover'] ?? null;
        if ($cover !== null && (!is_array($cover) || (($cover['photo_id'] ?? '') !== '' && !recipesUuid($cover['photo_id'])))) return 'Invalid cover.';
        if (($record['icon_photo_id'] ?? '') !== '' && !recipesUuid($record['icon_photo_id'])) return 'Invalid cookbook picture.';
        $sections = $record['sections'] ?? [];
        if (!recipesList($sections, 100)) return 'Invalid sections.';
        foreach ($sections as $s) {
            if (!is_array($s) || !recipesUuid($s['id'] ?? null) || !is_string($s['title'] ?? null) || !is_string($s['text'] ?? null)
                || !recipesList($s['recipe_ids'] ?? null, 1000) || (($s['photo_id'] ?? '') !== '' && !recipesUuid($s['photo_id']))) return 'Invalid section.';
        }
    }
    if (($store === 'tags' || $store === 'tag_groups' || $store === 'cookbooks') && !is_string($record['name'] ?? null)) return 'Invalid name.';
    return null;
}

/** The pictures a cookbook itself holds: its cover's, its sections' and its chosen one. */
function recipesSectionPhotos($book) {
    $ids = array_column($book['sections'] ?? [], 'photo_id');
    $ids[] = $book['cover']['photo_id'] ?? '';
    $ids[] = $book['icon_photo_id'] ?? '';
    return array_values(array_filter($ids));
}

/**
 * Stores the records that are newer than the server copy. Photos a recipe or cookbook no longer lists are removed.
 *
 * @return array ['accepted', 'stale' => [['store', 'record']], 'lastSeq']
 */
function recipesPush(PDO $pdo, $userId, $items) {
    if (!is_array($items) || count($items) > RECIPES_MAX_PUSH_RECORDS) throw new RecipesError(400, 'Invalid records.');
    // Validate everything first so a bad batch changes nothing
    foreach ($items as $item) {
        $problem = recipesCheckRecord(is_array($item) ? ($item['store'] ?? '') : '', is_array($item) ? ($item['record'] ?? null) : null);
        if ($problem !== null) throw new RecipesError(400, $problem);
    }
    $accepted = 0;
    $stale = [];
    $pdo->prepare('INSERT IGNORE INTO recipes_sync_state (user_id, last_seq) VALUES (?, 0)')->execute([$userId]);
    $pdo->beginTransaction();
    try {
        // Lock the counter so two devices pushing at once get distinct sequence numbers
        $stmt = $pdo->prepare('SELECT last_seq FROM recipes_sync_state WHERE user_id = ? FOR UPDATE');
        $stmt->execute([$userId]);
        $seq = (int) $stmt->fetchColumn();

        $find = $pdo->prepare('SELECT client_updated_at, data_json FROM recipes_records WHERE user_id = ? AND store = ? AND record_id = ?');
        $insert = $pdo->prepare('INSERT INTO recipes_records (data_json, client_updated_at, deleted, change_seq, user_id, store, record_id) VALUES (?, ?, ?, ?, ?, ?, ?)');
        $update = $pdo->prepare('UPDATE recipes_records SET data_json = ?, client_updated_at = ?, deleted = ?, change_seq = ? WHERE user_id = ? AND store = ? AND record_id = ?');
        $dropPhoto = $pdo->prepare('DELETE FROM recipes_photos WHERE user_id = ? AND id = ?');

        foreach ($items as $item) {
            $store = $item['store'];
            $record = $item['record'];
            $find->execute([$userId, $store, $record['id']]);
            $old = $find->fetch();
            $find->closeCursor();
            if ($old) {
                $order = strcmp($old['client_updated_at'], $record['updated_at']);
                if ($order > 0) {
                    $stale[] = ['store' => $store, 'record' => json_decode($old['data_json'], true)];
                    continue;
                }
                if ($order === 0) continue;
                if ($store === 'recipes') {
                    $before = json_decode($old['data_json'], true)['photo_ids'] ?? [];
                    foreach (array_diff($before, $record['photo_ids']) as $gone) $dropPhoto->execute([$userId, $gone]);
                }
                if ($store === 'cookbooks') {
                    $before = recipesSectionPhotos(json_decode($old['data_json'], true));
                    foreach (array_diff($before, recipesSectionPhotos($record)) as $gone) $dropPhoto->execute([$userId, $gone]);
                }
            }
            $seq++;
            ($old ? $update : $insert)->execute([json_encode($record), $record['updated_at'], $record['deleted'] ? 1 : 0, $seq, $userId, $store, $record['id']]);
            $accepted++;
        }
        $pdo->prepare('UPDATE recipes_sync_state SET last_seq = ? WHERE user_id = ?')->execute([$seq, $userId]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    return ['accepted' => $accepted, 'stale' => $stale, 'lastSeq' => $seq];
}

/** Records changed after the client's cursor. */
function recipesPull(PDO $pdo, $userId, $since) {
    $stmt = $pdo->prepare('SELECT store, data_json, change_seq FROM recipes_records
                           WHERE user_id = ? AND change_seq > ? ORDER BY change_seq ASC LIMIT ' . RECIPES_PULL_PAGE);
    $stmt->execute([$userId, max(0, (int) $since)]);
    $rows = $stmt->fetchAll();
    $records = [];
    $cursor = max(0, (int) $since);
    foreach ($rows as $row) {
        $records[] = ['store' => $row['store'], 'record' => json_decode($row['data_json'], true)];
        $cursor = (int) $row['change_seq'];
    }
    return ['records' => $records, 'cursor' => $cursor, 'hasMore' => count($rows) === RECIPES_PULL_PAGE];
}

/** The ids of the profile's stored photos and the space they take. */
function recipesPhotoList(PDO $pdo, $userId) {
    $stmt = $pdo->prepare('SELECT id, bytes FROM recipes_photos WHERE user_id = ?');
    $stmt->execute([$userId]);
    $rows = $stmt->fetchAll();
    return ['ids' => array_column($rows, 'id'), 'used' => (int) array_sum(array_column($rows, 'bytes')), 'limit' => RECIPES_PHOTO_QUOTA];
}

/** Stores one photo. Only a photo that one of the profile's recipes or cookbooks lists is kept. A photo never changes once stored. */
function recipesPhotoPut(PDO $pdo, $userId, $id, $thumb, $full) {
    if (!recipesUuid($id)) throw new RecipesError(400, 'Invalid photo id.');
    foreach ([[$thumb, RECIPES_MAX_THUMB_BYTES], [$full, RECIPES_MAX_FULL_BYTES]] as $pair) {
        if (!is_string($pair[0]) || strlen($pair[0]) > $pair[1] || substr($pair[0], 0, 3) !== "\xFF\xD8\xFF") {
            throw new RecipesError(400, 'A photo is not a small enough JPEG.');
        }
    }
    $used = $pdo->prepare('SELECT 1 FROM recipes_records WHERE user_id = ? AND store IN (?, ?) AND data_json LIKE ? LIMIT 1');
    $used->execute([$userId, 'recipes', 'cookbooks', '%"' . $id . '"%']);
    if (!$used->fetchColumn()) throw new RecipesError(409, 'No recipe uses this photo.');
    $have = recipesPhotoList($pdo, $userId);
    if (in_array($id, $have['ids'], true)) return ['id' => $id];
    $bytes = strlen($thumb) + strlen($full);
    if ($have['used'] + $bytes > RECIPES_PHOTO_QUOTA) {
        throw new RecipesError(413, 'Photo storage is full. Recipes still sync; remove some photos to add more.', ['quota' => true]);
    }
    $stmt = $pdo->prepare('INSERT INTO recipes_photos (user_id, id, thumb_img, full_img, bytes, created_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP())');
    $stmt->bindValue(1, $userId, PDO::PARAM_INT);
    $stmt->bindValue(2, $id);
    $stmt->bindValue(3, $thumb, PDO::PARAM_LOB);
    $stmt->bindValue(4, $full, PDO::PARAM_LOB);
    $stmt->bindValue(5, $bytes, PDO::PARAM_INT);
    $stmt->execute();
    return ['id' => $id];
}

/** The JPEG bytes of one of the profile's photos. */
function recipesPhotoGet(PDO $pdo, $userId, $id, $size) {
    $column = $size === 'full' ? 'full_img' : 'thumb_img';
    $stmt = $pdo->prepare("SELECT $column FROM recipes_photos WHERE user_id = ? AND id = ?");
    $stmt->execute([$userId, (string) $id]);
    $data = $stmt->fetchColumn();
    if ($data === false) throw new RecipesError(404, 'Photo not found.');
    return is_resource($data) ? stream_get_contents($data) : $data;
}

/** The stored copy of one of the profile's recipes, or null when it is missing or deleted. */
function recipesLiveRecipe(PDO $pdo, $userId, $recipeId) {
    $stmt = $pdo->prepare('SELECT data_json FROM recipes_records WHERE user_id = ? AND store = ? AND record_id = ? AND deleted = 0');
    $stmt->execute([$userId, 'recipes', (string) $recipeId]);
    $json = $stmt->fetchColumn();
    return $json === false ? null : json_decode($json, true);
}

/** The token of a recipe's working link, or '' when it has none. */
function recipesLinkGet(PDO $pdo, $userId, $recipeId) {
    $stmt = $pdo->prepare('SELECT token FROM recipes_links WHERE user_id = ? AND recipe_id = ? AND revoked = 0 LIMIT 1');
    $stmt->execute([$userId, (string) $recipeId]);
    return ['token' => (string) $stmt->fetchColumn()];
}

/** Makes (or returns) a read-only link. Sharing needs a password, or anyone could sign in as the sharer. */
function recipesLinkCreate(PDO $pdo, $user, $recipeId) {
    if (empty($user['password_hash'])) {
        throw new RecipesError(403, 'Set a password on your profile before sharing by link.', ['passwordRequired' => true]);
    }
    if (!recipesUuid($recipeId) || !recipesLiveRecipe($pdo, $user['id'], $recipeId)) {
        throw new RecipesError(404, 'This recipe has not reached the server yet. Sync and try again.');
    }
    $have = recipesLinkGet($pdo, $user['id'], $recipeId);
    if ($have['token'] !== '') return $have;
    $token = bin2hex(random_bytes(16));
    $pdo->prepare('INSERT INTO recipes_links (token, user_id, recipe_id, created_at, revoked) VALUES (?, ?, ?, UTC_TIMESTAMP(), 0)')
        ->execute([$token, $user['id'], $recipeId]);
    return ['token' => $token];
}

function recipesLinkRevoke(PDO $pdo, $userId, $recipeId) {
    $pdo->prepare('UPDATE recipes_links SET revoked = 1 WHERE user_id = ? AND recipe_id = ?')->execute([$userId, (string) $recipeId]);
    return ['token' => ''];
}

/**
 * What a link shows: the recipe's cooking fields only (no rating, tags or account details).
 *
 * @return array ['userId', 'recipe', 'photoId' (null without one)]
 */
function recipesShared(PDO $pdo, $token) {
    $gone = new RecipesError(404, 'This link is not working any more.');
    if (!is_string($token) || !preg_match('/^[0-9a-f]{32}$/', $token)) throw $gone;
    $stmt = $pdo->prepare('SELECT user_id, recipe_id FROM recipes_links WHERE token = ? AND revoked = 0');
    $stmt->execute([$token]);
    $link = $stmt->fetch();
    $recipe = $link ? recipesLiveRecipe($pdo, (int) $link['user_id'], $link['recipe_id']) : null;
    if (!$recipe) throw $gone;
    $shown = [];
    foreach (['title', 'description', 'servings', 'prep_min', 'cook_min', 'total_min', 'ingredients', 'steps', 'notes', 'source'] as $key) {
        $shown[$key] = $recipe[$key] ?? null;
    }
    $photo = $recipe['photo_ids'][0] ?? null;
    if ($photo !== null) {
        $has = $pdo->prepare('SELECT 1 FROM recipes_photos WHERE user_id = ? AND id = ?');
        $has->execute([(int) $link['user_id'], $photo]);
        if (!$has->fetchColumn()) $photo = null;
    }
    return ['userId' => (int) $link['user_id'], 'recipe' => $shown, 'photoId' => $photo];
}
