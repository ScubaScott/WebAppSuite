# BagScore - Sub-Application AI Agent Guidelines

This document defines the agent parameters, domain rules, and architecture specific to the **BagScore** (Cornhole Scorekeeper) sub-application under `htdocs/BagScore/`.

---

## 1. Sub-App Overview

BagScore is a digital scoring utility for Cornhole / Bag Toss games. It features an interactive visual board target, team score tracking, and subtractive (cancellation) round scoring.

### Primary Files
- `index.html`: Main scoreboard view, interactive board canvas/SVG, action buttons, and scoring logic.
- `style.css`: Scoreboard layouts, team color themes (Red vs. Blue), board target styling, and responsive media queries.

---

## 2. Domain & Scoring Rules

### Game Format & Rules
- **Teams**: Two competing sides (Red Team and Blue Team).
- **Bags per Inning/Round**: Each team throws exactly 4 bags per round (total 8 bags per inning).
- **Target Points**:
  - **Hole Target**: `+3` points (bag inside the hole).
  - **Board Target**: `+1` point (bag resting on the board surface).
  - **Off-Board / Foul**: `0` points (missed or bounced off ground).
- **Subtractive / Cancellation Scoring**:
  - At the end of each 8-bag frame, calculate:
    $$\Delta = |\text{Red Round Points} - \text{Blue Round Points}|$$
  - Only the team with the higher round total is awarded the net difference ($\Delta$) added to their total game score. The other team scores 0 for that round.
- **Winning Condition**: Standard cornhole target is 21 points. Preserve options for exact-21 (bust penalty back to 11 or 15) vs. play-to-or-exceed 21 if configured.

---

## 3. UI & Interaction Parameters

- **Turn Progression**: Clearly indicate active throwing team via turn indicator banners and visual highlights on the active team box.
- **Interactive Board Element**: Clicking/tapping `#hole-element` registers a 3-point bag; clicking `#board-element` registers a 1-point bag.
- **Drawn Bags**: each tap also draws a square bag in the active team's color at the tap point (stored as `x`/`y` fractions plus a random `rot` angle on the bag entry, rendered into `#bag-layer`). The bag shows its score (e.g. +3) rotated with the bag. Holding a bag for 2 seconds removes it (a floating "Removing" bar above the bag drains during the hold and pops "Removed" when the bag is deleted); a shorter press or a drag away does not.
- **Round Score**: `#round-score` sits between the two team boxes and shows the live round result ("Red +1", "Blue +3" or "Tied") from the bags currently on the board.
- **Round Stats**: the "Round stats" link above the scoreboard opens `stats.html` (`stats.css`, `stats.js`), which reads `gameState.rounds` (`{ red, blue }` round points, pushed by End Round when any bag was thrown, cleared by Reset Game) from the `beanBagScoreState` localStorage key and shows summary tiles, a running game-score line chart and a round history table.
- **Team Colors & Names**: Settings has a "Team Colors" group per team with a name field, preset swatches and a color wheel. State is `gameState.teams = { red, blue }` (`{ color, name }`; the keys are just the first and second team slot) and syncs with the cloud preferences. `teams.js` (shared with the stats page) holds the presets, `colorNameFor` (nearest preset within a distance, else none), `teamDisplayName` (typed name, else the color's name, else "Team 1"/"Team 2"), `contrastColor` (readable text on bags) and `applyTeamColors` (sets `--red-team`, `--blue-team`, `--red-on`, `--blue-on` on `<body>`). Never hard-code "Red"/"Blue" in UI text; use the display name. The other team's current preset is disabled in a team's swatch row.
- **Bag Limit Safeguard**: Prevent scoring more than 4 bags per team per round; show a notification toast (`#limitToast`) if a team attempts to exceed 4 bags.
- **Undo & Reset Actions**:
  - Undo must accurately revert the last thrown bag and restore previous round sub-totals.
  - Reset Round clears pending round points and bag tallies without altering cumulative game scores.
  - Reset Game resets all cumulative scores and starts a fresh match.

---

## 4. Coding & Maintenance Guidelines

- Adhere to the root `AGENTS.md` versioning and commenting rules:
  - Document all current functions and event handlers with clear inline comments.
  - Increment the 2-part version constant (`APP_VERSION`) by `0.1` upon every functional edit and update the footer version element.
- Keep layout responsive for handheld mobile use outdoors on cornhole courts.
