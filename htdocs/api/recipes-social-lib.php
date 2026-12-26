<?php
// WebAppSuite Recipes sharing between users
// Sending someone a copy of a recipe, and shared cookbooks. Used by recipes.php after sign-in; requires recipes-lib.php.
// Every read of another profile's recipe or photo is checked here against an accepted cookbook membership.

$RECIPES_SOCIAL_VERSION = '1.3';

const RECIPES_MAX_PENDING_SENDS = 100;               // unanswered recipes one profile may have waiting with others
const RECIPES_SHARED_FIELDS = ['id', 'updated_at', 'title', 'description', 'servings', 'prep_min', 'cook_min', 'total_min',
    'ingredients', 'steps', 'notes', 'source', 'photo_ids', 'nutrition_text'];

function recipesNowStamp() {
    return gmdate('Y-m-d\TH:i:s') . '.000Z';
}

function recipesNewUuid() {
    $b = random_bytes(16);
    $b[6] = chr((ord($b[6]) & 0x0f) | 0x40);
    $b[8] = chr((ord($b[8]) & 0x3f) | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($b), 4));
}

/** Sharing needs a password, or anyone could sign in as the profile and read what was shared. */
function recipesNeedPassword($user) {
    if (empty($user['password_hash'])) {
        throw new RecipesError(403, 'Set a password on your profile first.', ['passwordRequired' => true]);
    }
}

/** The profile with exactly this username. There is no user list to browse. */
function recipesFindUser(PDO $pdo, $user, $username) {
    $stmt = $pdo->prepare('SELECT id, username FROM suite_users WHERE username = ?');
    $stmt->execute([trim((string) $username)]);
    $found = $stmt->fetch();
    if (!$found) throw new RecipesError(404, 'No one has that username. Check the spelling.');
    if ((int) $found['id'] === (int) $user['id']) throw new RecipesError(400, 'That is your own username.');
    return $found;
}

function recipesRecord(PDO $pdo, $userId, $store, $id) {
    $stmt = $pdo->prepare('SELECT data_json FROM recipes_records WHERE user_id = ? AND store = ? AND record_id = ? AND deleted = 0');
    $stmt->execute([$userId, $store, (string) $id]);
    $json = $stmt->fetchColumn();
    return $json === false ? null : json_decode($json, true);
}

/* ------------------------------------------------------------- copies */

/** A recipe as it travels: its cooking fields, plus its tags by name since each profile has its own tag ids. */
function recipesSnapshot(PDO $pdo, $ownerId, array $recipe) {
    $shot = array_intersect_key($recipe, array_flip(RECIPES_SHARED_FIELDS));
    $shot['tags'] = [];
    foreach ($recipe['tag_ids'] ?? [] as $id) {
        $tag = recipesRecord($pdo, $ownerId, 'tags', $id);
        $group = $tag ? recipesRecord($pdo, $ownerId, 'tag_groups', $tag['group_id'] ?? '') : null;
        if ($tag && $group) $shot['tags'][] = ['group_id' => $group['id'], 'group' => $group['name'], 'name' => $tag['name']];
    }
    return $shot;
}

/** The profile's records of one kind, live ones only. */
function recipesAll(PDO $pdo, $userId, $store) {
    $stmt = $pdo->prepare('SELECT data_json FROM recipes_records WHERE user_id = ? AND store = ? AND deleted = 0');
    $stmt->execute([$userId, $store]);
    return array_map(function ($row) { return json_decode($row['data_json'], true); }, $stmt->fetchAll());
}

/**
 * Makes the profile its own copy of a recipe, with its photos. Tags match by group and name; missing ones are made.
 * The copy arrives on the profile's devices through the ordinary sync.
 *
 * @return array ['recipeId', 'photosSkipped']
 */
function recipesCopyTo(PDO $pdo, $userId, $fromId, array $shot) {
    $now = recipesNowStamp();
    $base = function ($id) use ($now) { return ['id' => $id, 'created_at' => $now, 'updated_at' => $now, 'deleted' => false]; };
    $same = function ($a, $b) { return strcasecmp(trim($a), trim($b)) === 0; };
    $groups = recipesAll($pdo, $userId, 'tag_groups');
    $tags = recipesAll($pdo, $userId, 'tags');
    $push = [];
    $tagIds = [];
    foreach ($shot['tags'] ?? [] as $want) {
        $starter = strpos($want['group_id'], 'group-') === 0;
        $groupId = $starter ? $want['group_id'] : null;
        foreach ($groups as $g) {
            if ($groupId === null && $same($g['name'], $want['group'])) $groupId = $g['id'];
        }
        if ($groupId === null) {
            $group = $base(recipesNewUuid()) + ['name' => $want['group'], 'multiple' => true, 'sort' => count($groups)];
            $groups[] = $group;
            $push[] = ['store' => 'tag_groups', 'record' => $group];
            $groupId = $group['id'];
        }
        $tagId = null;
        foreach ($tags as $t) {
            if ($t['group_id'] === $groupId && $same($t['name'], $want['name'])) { $tagId = $t['id']; break; }
        }
        if ($tagId === null) {
            // A starter tag keeps its fixed id, so it does not appear twice once the profile's device adds the starters
            $slug = 'tag-' . substr($groupId, 6) . '-' . preg_replace('/[^a-z]+/', '-', strtolower($want['name']));
            $tag = $base($starter && preg_match('/^tag-[a-z\-]{1,46}$/', $slug) ? $slug : recipesNewUuid()) + ['group_id' => $groupId, 'name' => $want['name']];
            $tags[] = $tag;
            $push[] = ['store' => 'tags', 'record' => $tag];
            $tagId = $tag['id'];
        }
        $tagIds[] = $tagId;
    }

    // Photos keep their ids; rows are separate per profile
    $have = recipesPhotoList($pdo, $userId);
    $used = $have['used'];
    $skipped = 0;
    $photoIds = [];
    $read = $pdo->prepare('SELECT thumb_img, full_img, bytes FROM recipes_photos WHERE user_id = ? AND id = ?');
    $write = $pdo->prepare('INSERT INTO recipes_photos (user_id, id, thumb_img, full_img, bytes, created_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP())');
    foreach ($shot['photo_ids'] ?? [] as $photoId) {
        if (in_array($photoId, $have['ids'], true)) { $photoIds[] = $photoId; continue; }
        $read->execute([$fromId, $photoId]);
        $row = $read->fetch();
        $read->closeCursor();
        if (!$row) continue;                                  // the sender has removed it since
        if ($used + (int) $row['bytes'] > RECIPES_PHOTO_QUOTA) { $skipped++; continue; }
        $used += (int) $row['bytes'];
        $write->bindValue(1, $userId, PDO::PARAM_INT);
        $write->bindValue(2, $photoId);
        $write->bindValue(3, $row['thumb_img'], PDO::PARAM_LOB);
        $write->bindValue(4, $row['full_img'], PDO::PARAM_LOB);
        $write->bindValue(5, (int) $row['bytes'], PDO::PARAM_INT);
        $write->execute();
        $photoIds[] = $photoId;
    }

    $recipe = array_intersect_key($shot, array_flip(RECIPES_SHARED_FIELDS));
    $recipe = array_merge($recipe, $base(recipesNewUuid()), ['tag_ids' => $tagIds, 'photo_ids' => $photoIds, 'rating' => 0, 'favorite' => false]);
    $push[] = ['store' => 'recipes', 'record' => $recipe];
    recipesPush($pdo, $userId, $push);
    return ['recipeId' => $recipe['id'], 'photosSkipped' => $skipped];
}

/* ----------------------------------------------------- sending a recipe */

function recipesSendTo(PDO $pdo, $user, $recipeId, $username) {
    recipesNeedPassword($user);
    $recipe = recipesRecord($pdo, $user['id'], 'recipes', $recipeId);
    if (!$recipe) throw new RecipesError(404, 'This recipe has not reached the server yet. Sync and try again.');
    $to = recipesFindUser($pdo, $user, $username);
    // Sending the same recipe again replaces the one still waiting
    $pdo->prepare('DELETE FROM recipes_inbox WHERE sender_id = ? AND recipient_id = ? AND recipe_id = ?')->execute([$user['id'], $to['id'], $recipeId]);
    $count = $pdo->prepare('SELECT COUNT(*) FROM recipes_inbox WHERE sender_id = ?');
    $count->execute([$user['id']]);
    if ((int) $count->fetchColumn() >= RECIPES_MAX_PENDING_SENDS) throw new RecipesError(429, 'Too many recipes are still waiting to be accepted.');
    $pdo->prepare('INSERT INTO recipes_inbox (id, sender_id, recipient_id, recipe_id, data_json, created_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP())')
        ->execute([recipesNewUuid(), $user['id'], $to['id'], $recipeId, json_encode(recipesSnapshot($pdo, $user['id'], $recipe))]);
    return ['sentTo' => $to['username']];
}

/** Accepts (copies) or declines a recipe someone sent. Either way it leaves the inbox. */
function recipesAnswer(PDO $pdo, $user, $offerId, $accept) {
    $stmt = $pdo->prepare('SELECT sender_id, data_json FROM recipes_inbox WHERE id = ? AND recipient_id = ?');
    $stmt->execute([(string) $offerId, $user['id']]);
    $offer = $stmt->fetch();
    $stmt->closeCursor();
    if (!$offer) throw new RecipesError(404, 'That recipe is no longer waiting.');
    $result = $accept ? recipesCopyTo($pdo, (int) $user['id'], (int) $offer['sender_id'], json_decode($offer['data_json'], true)) : [];
    $pdo->prepare('DELETE FROM recipes_inbox WHERE id = ?')->execute([(string) $offerId]);
    return $result;
}

/* ----------------------------------------------------- shared cookbooks */

function recipesMember(PDO $pdo, $ownerId, $cookbookId, $memberId) {
    $stmt = $pdo->prepare('SELECT role, status FROM recipes_cookbook_members WHERE owner_id = ? AND cookbook_id = ? AND member_id = ?');
    $stmt->execute([$ownerId, (string) $cookbookId, $memberId]);
    $row = $stmt->fetch();
    $stmt->closeCursor();
    return $row ?: null;
}

/** Invites a user, or changes what someone already invited may do. role: 'viewer' or 'contributor'. */
function recipesInvite(PDO $pdo, $user, $cookbookId, $username, $role) {
    recipesNeedPassword($user);
    if (!recipesRecord($pdo, $user['id'], 'cookbooks', $cookbookId)) throw new RecipesError(404, 'This cookbook has not reached the server yet. Sync and try again.');
    $to = recipesFindUser($pdo, $user, $username);
    $role = $role === 'contributor' ? 'contributor' : 'viewer';
    if (recipesMember($pdo, $user['id'], $cookbookId, $to['id'])) {
        $pdo->prepare('UPDATE recipes_cookbook_members SET role = ? WHERE owner_id = ? AND cookbook_id = ? AND member_id = ?')
            ->execute([$role, $user['id'], $cookbookId, $to['id']]);
    } else {
        $pdo->prepare("INSERT INTO recipes_cookbook_members (owner_id, cookbook_id, member_id, role, status, created_at) VALUES (?, ?, ?, ?, 'pending', UTC_TIMESTAMP())")
            ->execute([$user['id'], $cookbookId, $to['id'], $role]);
    }
    return ['invited' => $to['username']];
}

/** Takes a member out, with the recipes they added. Used when the owner removes them and when they leave or decline. */
function recipesDropMember(PDO $pdo, $ownerId, $cookbookId, $memberId) {
    $pdo->prepare('DELETE FROM recipes_cookbook_members WHERE owner_id = ? AND cookbook_id = ? AND member_id = ?')->execute([$ownerId, (string) $cookbookId, $memberId]);
    $pdo->prepare('DELETE FROM recipes_cookbook_items WHERE owner_id = ? AND cookbook_id = ? AND contributor_id = ?')->execute([$ownerId, (string) $cookbookId, $memberId]);
    return [];
}

function recipesRemoveMember(PDO $pdo, $user, $cookbookId, $username) {
    return recipesDropMember($pdo, $user['id'], $cookbookId, recipesFindUser($pdo, $user, $username)['id']);
}

/** Accepting opens someone's recipes to this profile for as long as it is a member, so it needs a password too. */
function recipesJoin(PDO $pdo, $user, $ownerId, $cookbookId, $accept) {
    if (!recipesMember($pdo, (int) $ownerId, $cookbookId, $user['id'])) throw new RecipesError(404, 'That invitation is gone.');
    if (!$accept) return recipesDropMember($pdo, (int) $ownerId, $cookbookId, $user['id']);
    recipesNeedPassword($user);
    $pdo->prepare("UPDATE recipes_cookbook_members SET status = 'accepted' WHERE owner_id = ? AND cookbook_id = ? AND member_id = ?")
        ->execute([(int) $ownerId, (string) $cookbookId, $user['id']]);
    return [];
}

/** A contributor puts one of their own recipes into a shared cookbook, or takes it back. */
function recipesContribute(PDO $pdo, $user, $ownerId, $cookbookId, $recipeId, $on) {
    $member = recipesMember($pdo, (int) $ownerId, $cookbookId, $user['id']);
    if (!$member || $member['status'] !== 'accepted' || $member['role'] !== 'contributor') {
        throw new RecipesError(403, 'You cannot add recipes to this cookbook.');
    }
    $key = [(int) $ownerId, (string) $cookbookId, $user['id'], (string) $recipeId];
    $pdo->prepare('DELETE FROM recipes_cookbook_items WHERE owner_id = ? AND cookbook_id = ? AND contributor_id = ? AND recipe_id = ?')->execute($key);
    if ($on) {
        recipesNeedPassword($user);
        if (!recipesRecord($pdo, $user['id'], 'recipes', $recipeId)) throw new RecipesError(404, 'This recipe has not reached the server yet. Sync and try again.');
        $pdo->prepare('INSERT INTO recipes_cookbook_items (owner_id, cookbook_id, contributor_id, recipe_id) VALUES (?, ?, ?, ?)')->execute($key);
    }
    return [];
}

/** The owner takes a member's recipe out of their cookbook. */
function recipesRemoveItem(PDO $pdo, $user, $cookbookId, $contributorId, $recipeId) {
    $pdo->prepare('DELETE FROM recipes_cookbook_items WHERE owner_id = ? AND cookbook_id = ? AND contributor_id = ? AND recipe_id = ?')
        ->execute([$user['id'], (string) $cookbookId, (int) $contributorId, (string) $recipeId]);
    return [];
}

/** The names of the owner's tags on a recipe, in tag group order then A to Z. */
function recipesTagNames(PDO $pdo, $ownerId, array $recipe) {
    $found = [];
    foreach ($recipe['tag_ids'] ?? [] as $id) {
        $tag = recipesRecord($pdo, $ownerId, 'tags', $id);
        $group = $tag ? recipesRecord($pdo, $ownerId, 'tag_groups', $tag['group_id'] ?? '') : null;
        if ($group) $found[] = [(int) ($group['sort'] ?? 0), $tag['name']];
    }
    usort($found, function ($a, $b) { return $a[0] <=> $b[0] ?: strcasecmp($a[1], $b[1]); });
    return array_column($found, 1);
}

/** One recipe as other members see it: the owner's tags by name, and no rating or account details beyond the username. */
function recipesShown(PDO $pdo, array $recipe, $ownerId, $by) {
    return ['owner' => (int) $ownerId, 'by' => $by,
        'recipe' => array_intersect_key($recipe, array_flip(RECIPES_SHARED_FIELDS)) + ['tags' => recipesTagNames($pdo, (int) $ownerId, $recipe)],
        'meal' => recipesMealOf($pdo, (int) $ownerId, $recipe)];
}

/** The heading a recipe falls under in a cookbook: its Meal tag, else its Course tag (as RecipeCore.mealOf does). */
function recipesMealOf(PDO $pdo, $ownerId, array $recipe) {
    $order = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Appetizer', 'Main', 'Side', 'Dessert', 'Drink'];
    $found = [];
    foreach ($recipe['tag_ids'] ?? [] as $id) {
        $tag = recipesRecord($pdo, $ownerId, 'tags', $id);
        if (!$tag) continue;
        $at = array_search($tag['name'], $order, true);
        $found[$tag['group_id']][$tag['name']] = $at === false ? count($order) : $at;
    }
    foreach (['group-meal', 'group-course'] as $group) {
        if (!empty($found[$group])) {
            asort($found[$group]);
            return (string) array_key_first($found[$group]);
        }
    }
    return '';
}

/** The recipes members with the contributor role have added to a cookbook. */
function recipesAdded(PDO $pdo, $ownerId, $cookbookId) {
    $stmt = $pdo->prepare("SELECT i.contributor_id, i.recipe_id, u.username FROM recipes_cookbook_items i
        JOIN recipes_cookbook_members m ON m.owner_id = i.owner_id AND m.cookbook_id = i.cookbook_id AND m.member_id = i.contributor_id
        JOIN suite_users u ON u.id = i.contributor_id
        WHERE i.owner_id = ? AND i.cookbook_id = ? AND m.status = 'accepted' AND m.role = 'contributor'");
    $stmt->execute([$ownerId, $cookbookId]);
    $out = [];
    foreach ($stmt->fetchAll() as $row) {
        $recipe = recipesRecord($pdo, (int) $row['contributor_id'], 'recipes', $row['recipe_id']);
        if ($recipe) $out[] = recipesShown($pdo, $recipe, $row['contributor_id'], $row['username']);
    }
    return $out;
}

/**
 * Everything other people are involved in: recipes waiting to be accepted, cookbook invitations, the cookbooks this
 * profile has joined, and who is in its own.
 */
function recipesSocial(PDO $pdo, $user) {
    $me = (int) $user['id'];
    $out = ['offers' => [], 'invites' => [], 'joined' => [], 'mine' => []];

    $stmt = $pdo->prepare('SELECT i.id, i.data_json, u.username FROM recipes_inbox i JOIN suite_users u ON u.id = i.sender_id
        WHERE i.recipient_id = ? ORDER BY i.created_at');
    $stmt->execute([$me]);
    foreach ($stmt->fetchAll() as $row) {
        $out['offers'][] = ['id' => $row['id'], 'from' => $row['username'], 'title' => json_decode($row['data_json'], true)['title'] ?? ''];
    }

    $stmt = $pdo->prepare('SELECT m.owner_id, m.cookbook_id, m.role, m.status, u.username FROM recipes_cookbook_members m
        JOIN suite_users u ON u.id = m.owner_id WHERE m.member_id = ?');
    $stmt->execute([$me]);
    foreach ($stmt->fetchAll() as $row) {
        $ownerId = (int) $row['owner_id'];
        $book = recipesRecord($pdo, $ownerId, 'cookbooks', $row['cookbook_id']);
        if (!$book) continue;
        $entry = ['ownerId' => $ownerId, 'owner' => $row['username'], 'cookbookId' => $row['cookbook_id'], 'name' => $book['name'], 'role' => $row['role']];
        if ($row['status'] !== 'accepted') { $out['invites'][] = $entry; continue; }
        $entry['sections'] = $book['sections'] ?? null;
        $entry['cover'] = $book['cover'] ?? null;
        $entry['icon_photo_id'] = $book['icon_photo_id'] ?? '';
        $entry['recipes'] = [];
        foreach ($book['recipe_ids'] as $id) {
            $recipe = recipesRecord($pdo, $ownerId, 'recipes', $id);
            if ($recipe) $entry['recipes'][] = recipesShown($pdo, $recipe, $ownerId, $row['username']);
        }
        $entry['recipes'] = array_merge($entry['recipes'], recipesAdded($pdo, $ownerId, $row['cookbook_id']));
        $out['joined'][] = $entry;
    }

    $stmt = $pdo->prepare('SELECT m.cookbook_id, m.role, m.status, u.username FROM recipes_cookbook_members m
        JOIN suite_users u ON u.id = m.member_id WHERE m.owner_id = ? ORDER BY u.username');
    $stmt->execute([$me]);
    $mine = [];
    foreach ($stmt->fetchAll() as $row) {
        $mine[$row['cookbook_id']][] = ['username' => $row['username'], 'role' => $row['role'], 'status' => $row['status']];
    }
    foreach ($mine as $cookbookId => $members) {
        if (!recipesRecord($pdo, $me, 'cookbooks', $cookbookId)) continue;
        $out['mine'][] = ['cookbookId' => (string) $cookbookId, 'members' => $members, 'added' => recipesAdded($pdo, $me, (string) $cookbookId)];
    }
    return $out;
}

/** The recipes of other profiles this one may currently see. */
function recipesVisible(PDO $pdo, $user) {
    $social = recipesSocial($pdo, $user);
    $all = [];
    foreach ($social['joined'] as $book) $all = array_merge($all, $book['recipes']);
    foreach ($social['mine'] as $book) $all = array_merge($all, $book['added']);
    return $all;
}

function recipesSharedPhoto(PDO $pdo, $user, $ownerId, $photoId, $size) {
    foreach (recipesVisible($pdo, $user) as $item) {
        if ($item['owner'] === (int) $ownerId && in_array($photoId, $item['recipe']['photo_ids'] ?? [], true)) {
            return recipesPhotoGet($pdo, (int) $ownerId, $photoId, $size);
        }
    }
    // Cover and section pictures of a cookbook this profile has joined
    foreach (recipesSocial($pdo, $user)['joined'] as $book) {
        if ($book['ownerId'] === (int) $ownerId && in_array($photoId, recipesSectionPhotos($book), true)) {
            return recipesPhotoGet($pdo, (int) $ownerId, $photoId, $size);
        }
    }
    throw new RecipesError(404, 'Photo not found.');
}

/** A personal copy of a recipe seen in a shared cookbook. */
function recipesSaveCopy(PDO $pdo, $user, $ownerId, $recipeId) {
    foreach (recipesVisible($pdo, $user) as $item) {
        if ($item['owner'] === (int) $ownerId && $item['recipe']['id'] === $recipeId) {
            $recipe = recipesRecord($pdo, (int) $ownerId, 'recipes', $recipeId);
            return recipesCopyTo($pdo, (int) $user['id'], (int) $ownerId, recipesSnapshot($pdo, (int) $ownerId, $recipe));
        }
    }
    throw new RecipesError(404, 'That recipe is not shared with you any more.');
}
