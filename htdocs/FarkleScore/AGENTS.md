# FarkleScore - Sub-Application AI Agent Guidelines

This document defines the agent parameters, scoring tables, and architecture specific to the **FarkleScore** (Farkle 10,000) sub-application under `htdocs/FarkleScore/`.

---

## 1. Sub-App Overview

FarkleScore is an interactive score sheet and turn manager for the push-your-luck dice game Farkle. It supports multi-player games, running turn totals, bank/risk decisions, standings, and customizable game settings.

### Primary Files
- `index.html`: The whole app on one page: suite header with settings gear, three tabs (Game, Players, Standings), the settings dialog and the roll editor dialog.
- `app.js`: Core game state machine, score calculators, turn logic, tabs, dialogs and persistence.
- `chart.js`: Dependency-free SVG line chart (`FarkleChart`) for the Standings tab; draws at the size the caller passes.
- `styles.css`: Visual styling, dice score buttons, tabs, dialogs and the landscape chart layout.
- `rules.md` & `directions.md`: Game documentation and player instructions.

---

## 2. Official Farkle Scoring Parameters

Combinations must come from a single roll; combinations cannot be built across multiple rolls.

| Dice Combination | Points Awarded |
| :--- | :--- |
| Single 1 | 100 points |
| Single 5 | 50 points |
| Three 1s | 1,000 points |
| Three of a Kind (2s through 6s) | Face Value $\times 100$ (e.g., three 4s = 400) |
| Four of a Kind | 1,000 points |
| Five of a Kind | 2,000 points |
| Six of a Kind | 3,000 points |
| Straight (1-2-3-4-5-6) | 1,500 points |
| Three Pairs | 1,500 points |

### Turn Flow & Mechanics
- **Turn Start**: Player rolls six dice and must select at least one scoring die/combination.
- **Bank**: Player banks turn points to their permanent game score. Turn passes to next player.
- **Risk / Roll Again**: Player rolls unbanked dice.
- **Hot Dice**: Scoring all 6 dice unlocks "Hot Dice" — the player rolls all 6 dice again, continuing their turn accumulation.
- **Farkle (Bust)**: A roll with zero scoring dice is a Farkle; turn ends immediately and unbanked turn points are lost (0 points for the turn).
- **Opening Board Threshold**: Players must achieve a set threshold (typically 500 or 1,000 points in a single turn) before their first score is recorded on the board.
- **End Game**: Reaching or exceeding 10,000 points triggers the final round; remaining players each receive one final turn to top the leader.

---

## 3. Storage & State Management

- Maintain game state, players, and turn history in `localStorage`.
- Preserve player turn index across reloads and tab switches. The active tab (`farkle-tab`) and standings view (`farkle-chart-mode`) are kept in `sessionStorage`.
- `game.undo` holds a copy of the game taken just before the last Bank or Farkle (one step only); it is saved with the game so Back survives a reload.

---

## 4. UI Notes

- **Tabs**: Game / Players / Standings switch panels in place; the tab bar sticks to the top. Settings is a dialog opened by the header gear (Save applies, Reset defaults only fills the form).
- **Player card**: one row with name, place and total (the name shrinks by length, then ends with an ellipsis), and one status line (game over, last-round target such as "800 to tie Sam", opening requirement, or points to the winning score).
- **Field**: rolls are listed newest first; the heading shows the running turn total. Tapping a die in the current roll removes it. Holding any roll for 500 ms opens the roll editor (add or remove dice; earlier rolls must still score, the current roll may be empty; all rolls together are limited to 6 dice). If edits leave the earlier rolls using all 6 dice, Roll gives hot dice.
- **Back**: undoes the last Bank or Farkle and returns to that player's turn with their rolls intact. It is available until the next player enters a die, edits a roll or rolls, and is cleared by roster changes and new games. The round and game-over summaries also offer Back.
- **Standings tab**: one card with a pill: Standings (default, ranked list with progress bars), Total (running total chart), Per round (points each turn chart). The rotate button requests fullscreen and locks landscape (switching to Total if the list is showing); where the browser refuses, a SuiteDialog tip asks the user to turn the phone. On a short landscape screen the chart fills the space below the tabs.
- **Dialogs**: Start new game and Remove player use `SuiteDialog.confirm`; there are no browser dialogs.

---

## 5. Coding & Maintenance Guidelines

- Follow root `AGENTS.md` rules:
  - Keep inline comments focused on current functionality and calculation logic.
  - Increment the 2-part version constant (`VERSION` in `app.js`, `FARKLE_CHART_VERSION` in `chart.js`) by `0.1` upon every functional edit and update the footer version element.
- Ensure buttons and score inputs provide instant feedback and prevent accidental double-tap Farkles or early banking.
