# Movies - Sub-Application AI Agent Guidelines

A movie log in `htdocs/Movies/`. Follow this together with the root `AGENTS.md`. The governing plan is `docs/PLAN.md` (milestones, data model, sharing rules). Each milestone ends with the owner testing it live; do not start the next without their go-ahead. **Built so far: M1** (on the device; no sync or sharing between users yet).

## Files
- `js/app.js`: shared helpers (`MovieApp.el`), records in memory, hash router, home screen. `js/add.js` (`#/add`), `js/movie.js` (`#/movie/<id>`), `js/lists.js` (`#/lists`, `#/list/<id>`), `js/settings.js`, `js/share.js` (share as text).
- `js/movie-core.js`: pure rules, tested in Node. `js/store.js`: IndexedDB `movies`. `js/theme.js`: dark (default) or light, localStorage `moviesTheme`.
- `js/tmdb.js` + `../api/movies-tmdb.php` (rules in `../api/movies-tmdb-lib.php`; tables `movies_tmdb_cache`, `movies_fetch_log`): search and details, signed in only, rate limited.
- `api/config.php`: the TMDB token. Git-ignored, uploaded by hand; `api/config.sample.php` is the template.

## Rules
- The TMDB token must never reach JS, responses or logs.
- TMDB data may be kept for six months at most. It lives only in the `info` store and `movies_tmdb_cache`, refetched after 150 days; never copy posters, actors or genres of a TMDB movie into a movie record.
- Keep the TMDB logo and the attribution sentence in Settings, smaller than the app's title. The logo file must not be altered.
- Notes are private: any share leaves them out unless the user switches them on for that share.
- A list's members are kept on the movie (`list_ids`), not on the list.
- A watch date is `YYYY-MM-DD`, `YYYY`, or empty when unknown.
- Every colour is a token in `style.css`, set for both themes, with text contrast at least 4.5:1. Insert all user and TMDB text with `textContent`.

## Tests
`node tools/movies-tests/core.test.js`, `php tools/movies-tests/tmdb.test.php` (needs pdo_sqlite; see its header), `node tools/movies-tests/browser.test.js` (real PHP on SQLite with a stand-in for TMDB; see its header).
