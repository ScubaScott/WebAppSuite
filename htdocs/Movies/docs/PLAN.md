# Movies: new sub-app to track movies watched through the year

## Context
The suite has no way to log movies. This app records what you watched and when, keeps a want-to-watch list, sorts movies into your own lists, fills in cover art, release year and top actors from a free movie database, and shares a movie or a list. Recipes already solved sync, sharing and hidden API keys on this host, so Movies follows its patterns.

**Owner decisions**
- Movies only (no TV): watched, with rewatches, plus want to watch.
- Sharing a list with a user gives them a **live, view-only** list.
- Notes are **private unless you switch them on** for that share.
- **Dark and light themes**, dark by default.

**Defaults chosen here (change any at approval)**
- Name and folder: **Movies**, `htdocs/Movies/`, open to every user.
- Movie search needs sign-in, which protects the key. Signed out, you can still add movies by typing them.
- Sharing with users or by link needs a password on the profile, as in Recipes. Sharing as text does not.
- Shared lists show watched or want to watch, but not your watch dates.

## Movie database: TMDB
TMDB is free for non-commercial use. It covers everything needed; OMDb limits its poster service to paying patrons.

- **You do once:** make a free TMDB account, request an API Read Access Token, put it in `htdocs/Movies/api/config.php` (copied from `config.sample.php`), and upload that file by FTP. It is git-ignored, so deploy never sends it.
- **Key stays on the server.** The browser calls our PHP, which sends the token in a header. It never reaches JS, responses or logs.
- **Six-month limit.** TMDB's terms forbid keeping its data longer. Details live in a cache separate from your records and are refetched after 150 days. Only your own log entry (title, year, dates, notes) is permanent.
- **Attribution.** Settings and the share page show the approved TMDB logo, smaller than the app name, and "This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB."
- **Posters** load from TMDB's image server and are not stored by us. Offline, or for typed-in movies, a tile with the title appears instead.

## Screens
- **Main page:** my movies as poster tiles or a list with thumbnails, opening on movies watched this year, with a count ("23 movies, 25 viewings in 2027"). Switch between Watched, Want to watch and All. The search box filters my movies and, below them, lists new ones; tapping a new one asks "Add to…" Watched (with the current date and time) or Want to watch.
  - **Filter:** year watched, list, genre, and text search over title, actors and notes.
  - **Sort:** date watched, title, release year, date added; either direction. The last choice is remembered.
- **Movie:** tapping one of my movies opens a form: watched or want to watch, watch dates, lists and note, with Save. Share and Delete are below it. "Type it in myself" is offered while searching.
- **Lists:** create, rename, delete (movies stay), share; lists shared with you appear below yours.
- **Settings (gear):** account and sync, theme, TMDB credit.

Standard suite header, footer version, `SuiteDialog` and 44px touch targets. All colors are CSS tokens, with contrast of at least 4.5:1 in both themes.

## Sharing
| What | Phone share menu (or text, email, copy) | To a suite user |
| :-- | :-- | :-- |
| **Movie** | Title, year, actors and its TMDB page link | Arrives as a suggestion; accepting adds it to their want to watch |
| **List** | The titles as text, or a read-only web link you can turn off | Invite by exact username; live and view only; you can remove them, they can leave |
| **Current view** (such as "Watched in 2027") | The titles as text | Put the movies in a list first |

- Every share screen has an **Include my notes** switch, off by default. It is stored per person and per link, and enforced on the server.
- From a shared list, a user can add any movie to their own want to watch.

## Data
Records carry `id, created_at, updated_at, deleted`; the later save wins, as in Recipes.

- **movie:** `tmdb_id` (null if typed in), `title, year, cast[]` (typed-in only), `watches[] {id, date}`, `want`, `list_ids[]`, `note`. A date may be a date and time, a date, only a year, or unknown.
- **list:** `name`. Membership is kept on the movie, so adding different movies on two devices never conflicts.
- **settings:** sort and filter choices. Theme stays on the device.
- **info** (device cache, not synced): `tmdb_id, title, year, poster_path, cast[3], genres[], fetched_at`.

**Server tables** in `schema.sql`: `movies_sync_state`, `movies_records`, `movies_tmdb_cache`, `movies_fetch_log` (hourly limit), `movies_inbox`, `movies_list_members` (status, include_notes), `movies_links` (token, include_notes, revoked).

## Milestones
Each ends with you testing it live before the next starts.

| | Delivers |
| :-- | :-- |
| **M1 Core** | TMDB search and details, add and edit, want to watch, rewatches, lists, notes, sort and filter, themes, sharing as text. Stored on the device |
| **M2 Sync** | The same movies on every device you sign in to |
| **M3 Sharing** | Send a movie to a user, live shared lists, read-only web links |

M1 starts with the TMDB endpoint, to prove early that the host can reach it.

**Later, if wanted:** star ratings, year-in-review stats, TV shows, CSV export.

## Files
**New, `htdocs/Movies/`**
- `index.html`, `style.css`, `AGENTS.md`, `docs/PLAN.md` (this plan), `api/config.sample.php`, `api/.htaccess`, TMDB logo in `media/`
- `js/`: `theme.js`, `movie-core.js` (pure: filter, sort, counts, share text, duplicates), `store.js`, `tmdb.js` (search and info cache), `app.js` (router and home), `add.js`, `movie.js`, `lists.js`, `share.js`, `settings.js`
- M2: `js/sync.js`. M3: `js/social.js`, `share.html`, `js/share-page.js`

**New, `htdocs/api/`**
- M1: `movies-tmdb.php` (actions `search`, `info` for up to 20 ids), `movies-tmdb-lib.php`
- M2: `movies.php`, `movies-lib.php`. M3: `movies-social-lib.php`, `movies-public.php`

**Changed**
- `htdocs/media/suite-profile.js`: add `/Movies` to **both** path lists (`getApiUrl` and service worker registration), bump version
- `htdocs/sw.js`: add files to `APP_SHELL`, bump `SW_VERSION`
- `htdocs/index.html`: launcher card, bump version
- `htdocs/api/schema.sql`, `setup.php` (message), `admin-storage-lib.php` (table owners)
- Root `AGENTS.md`: directory row. `.gitignore`: `htdocs/Movies/api/config.php` and `!tools/movies-tests/`

## Reuse
- `api/recipes-foods.php`: model for the signed-in, rate-limited proxy.
- `Plate/api/lib/common.php`: `fs_http_multi` (parallel fetch with retry), `fs_secrets` and `fs_redact` (hide the token), `fs_respond`.
- `Plate/api/.htaccess`: blocks web access to the config file.
- `Recipes/js/store.js`, `Recipes/js/sync.js` (without photos), `api/recipes-lib.php` (`recipesPush`, `recipesPull`, links): adapt copies.
- `Recipes/js/app.js`: `el`, `button`, hash router, and the `recipes_owner` prompt when another profile signs in.
- `Recipes/js/share.js` `sendButtons`; `api/recipes-social-lib.php` invite, join, answer, remove and password rules.

Text from TMDB and users is inserted with `textContent` only. Share pages are `noindex` and show no account details.

## Verification
- **Node, `tools/movies-tests/core.test.js`:** filters, every sort, year counts with rewatches, partial dates, duplicates, and share text with and without notes.
- **PHP:** TMDB response parsing from saved samples, cache expiry, hourly limit, and proof that the token never appears in output.
- **Two devices, two accounts** (pattern of `tools/recipes-tests/sync.test.js`, with a stand-in for TMDB): sync and conflicts; a removed member, non-member or turned-off link gets nothing; notes are absent from server responses unless switched on.
- **Browser at phone width, both themes:** add, edit, filter, share, offline reload, signed out, and search failing.
- **Live, by you at each gate:** M1 needs the TMDB token uploaded. Run `api/setup.php` after deploying each milestone. Try real searches, the share menu on your phone, and a second account.

## First step after approval
Build M1 only, save this plan as `htdocs/Movies/docs/PLAN.md`, and stop for your review. Commit or push only when asked.
