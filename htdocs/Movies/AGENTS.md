# Movies - Sub-Application AI Agent Guidelines

A movie log in `htdocs/Movies/`. Follow this together with the root `AGENTS.md`. The governing plan is `docs/PLAN.md` (milestones, data model, sharing rules). Each milestone ends with the owner testing it live; do not start the next without their go-ahead. **All three milestones are built.**

## Files
- `js/app.js`: shared helpers (`MovieApp.el`), records in memory, hash router, main page (my movies; its search box filters them and lists new TMDB movies below). `js/add.js` (`MovieAdd`: finding and adding, `#/add/<list>`, `#/type`), `js/movie.js` (`#/movie/<id>`, a form with Save), `js/lists.js` (`#/lists`, `#/list/<id>`), `js/settings.js`, `js/share.js` (share as text).
- `js/movie-core.js`: pure rules, tested in Node. `js/store.js`: IndexedDB `movies`. `js/theme.js`: dark (default) or light, localStorage `moviesTheme`.
- `js/tmdb.js` + `../api/movies-tmdb.php` (rules in `../api/movies-tmdb-lib.php`; tables `movies_tmdb_cache`, `movies_fetch_log`): search and details, signed in only, rate limited.
- `js/sync.js` + `../api/movies.php` (rules in `../api/movies-lib.php`; tables `movies_sync_state`, `movies_records`): per-profile record sync, the later `updated_at` wins. `movies_owner` in localStorage names the profile whose movies are on the device; another profile is asked before they are removed. The same TMDB movie or list name made on two devices is joined by `MovieCore.mergeDuplicates`.
- `js/social.js` + `../api/movies-social-lib.php` (actions of `movies.php`; tables `movies_inbox`, `movies_list_members`): `#/inbox` (movies sent to you, invitations), `#/shared/<owner>_<list>` (someone's list, view only), and the sharing cards of your own lists. What others share is cached read-only in the `shared` store.
- `share.html` + `js/share-page.js` + `../api/movies-public.php` (table `movies_links`): what a web link to a list shows, without sign-in.
- `api/config.php`: the TMDB token. Git-ignored, uploaded by hand; `api/config.sample.php` is the template.

## Rules
- The TMDB token must never reach JS, responses or logs.
- TMDB data may be kept for six months at most. It lives only in the `info` store and `movies_tmdb_cache`, refetched after 150 days; never copy posters, actors or genres of a TMDB movie into a movie record.
- Keep the TMDB logo and the attribution sentence in Settings, smaller than the app's title. The logo file must not be altered.
- Notes are private: any share leaves them out unless the user switches them on for that share (`include_notes`, per person and per link, enforced in `moviesShown`). Watch dates are never shared.
- Every read of another profile's list is checked on the server. Sending, inviting, joining and links need a password on the profile. Usernames must be typed exactly; there is no directory.
- A list's members are kept on the movie (`list_ids`), not on the list.
- Movies show as tiles or as rows with a thumbnail (`settings.view`), drawn by `MovieApp.drawMovies` on every screen.
- While text is typed the other filters are ignored, so a movie the user has is never offered as new.
- Tapping a new movie always asks "Add to…" Watched or Want to watch, then clears the search and shows the tab it went to.
- A new watch starts at the moment it is added. A watch date is `YYYY-MM-DDTHH:MM` (local time), `YYYY-MM-DD`, `YYYY`, or empty when unknown.
- Every colour is a token in `style.css`, set for both themes, with text contrast at least 4.5:1. Insert all user and TMDB text with `textContent`.

## Tests
`node tools/movies-tests/core.test.js`, `node tools/movies-tests/browser.test.js` (also runs `tmdb.test.php`) and `node tools/movies-tests/sync.test.js` (two devices, two profiles; also runs `sync.test.php`) and `node tools/movies-tests/social.test.js` (sharing between two accounts, and the web link; also runs `social.test.php`). The browser ones use the real PHP on SQLite with a stand-in for TMDB (`harness.js`) and can run at the same time.
