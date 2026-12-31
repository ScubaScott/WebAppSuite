# Scorepad - Sub-Application AI Agent Guidelines

This document covers the **Scorepad** score keeper under `htdocs/Scorepad/`. Follow the root `AGENTS.md` as well.

---

## 1. Sub-App Overview

Scorepad keeps score for any game. It has no forced structure: no win target, no turn order, no round limit.

| File | Role |
| :--- | :--- |
| `index.html` | One screen (round card, leaders card, players card) plus the points and settings dialogs |
| `core.js` | Pure game state and scoring (`ScorepadCore`); no DOM |
| `chart.js` | SVG line chart (`ScorepadChart`) with negative values and a zero line |
| `app.js` | Page controller: rendering, dialogs, persistence, cloud sync, wake lock |
| `styles.css` | Dark theme tokens and layout |
| `tests/core.test.js` | Node tests (`node htdocs/Scorepad/tests/core.test.js`) |

---

## 2. Rules

- Players are added and removed at any time (up to 20). Tapping a player opens the points dialog, with Rename and Remove player under the name, **-** / **+** buttons (+ is the default), a keypad, and Cancel and Add/Remove points at the bottom. It closes only from its buttons, not from an outside tap or Escape.
- Every score on screen carries its sign (`ScorepadCore.format`); zero is a plain `0`.
- **Track rounds** (main screen) shows the round number with Prev Round and Next Round. Points always go to the current round. With tracking off, the round controls and the round charts are hidden.
- **Leaders** views: **Total** (ranked bars), **By round** (running total line chart), **Per round** (points in each round).
- Settings: **Low score wins** (ranking and leader highlight) **Decimal places** (As entered, or 0-3) and **Negative scores on the Total chart** (graphed left of a zero marker, the default, or a striped bar). Scores keep up to 3 decimals, and a setting never changes a stored score.
- Undo restores whole-game snapshots (30 steps per session), including player removal and New game.

---

## 3. Storage & Sync

| Key | Contents |
| :--- | :--- |
| `scorepadGame` | `{ id, settings, players, scores: { playerId: { round: points } }, round, updatedAt }` |
| `scorepadPrefs` | Chosen leaders view |

`SuiteProfile.saveAppData('scorepad', { game })` backs the game up for signed-in users; the newer `updatedAt` wins, and the user is asked before a cloud copy drops scores held on the device. Both keys are in `SUITE_APP_KEYS` in `media/suite-profile.js`.

---

## 4. Maintenance

- `APP_VERSION` (`app.js`), `SCOREPAD_CORE_VERSION` and `SCOREPAD_CHART_VERSION` go up by 0.1 per change.
- New files go in `APP_SHELL` in `htdocs/sw.js`; bump `SW_VERSION`.
