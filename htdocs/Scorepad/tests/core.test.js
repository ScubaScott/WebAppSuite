// Unit tests for core.js:  node htdocs/Scorepad/tests/core.test.js
const assert = require('assert');
const Core = require('../core.js');

const game = Core.newGame([{ name: 'Ann' }, { name: 'Bo' }]);
const [ann, bo] = game.players;

// Decimal sums stay exact and points can go below zero
Core.addPoints(game, ann.id, 0.1);
Core.addPoints(game, ann.id, 0.2);
Core.addPoints(game, bo.id, -4);
assert.strictEqual(Core.total(game, ann.id), 0.3);
assert.strictEqual(Core.total(game, bo.id), -4);

// Scores always carry a sign; zero is plain
assert.strictEqual(Core.format(12, 'auto'), '+12');
assert.strictEqual(Core.format(-3.5, 'auto'), '-3.5');
assert.strictEqual(Core.format(0, 'auto'), '0');
assert.strictEqual(Core.format(5, 2), '+5.00');
assert.strictEqual(Core.format(2.5, 0), '+2.5');       // finer scores are never hidden

// Ranking follows the low-score-wins setting, and ties share a rank
assert.strictEqual(Core.standings(game)[0].player, ann);
game.settings.lowWins = true;
assert.strictEqual(Core.standings(game)[0].player, bo);
Core.addPoints(game, bo.id, 4.3);
assert.deepStrictEqual(Core.standings(game).map(r => r.rank), [1, 1]);

// Rounds: points land in the current round; a player added later has no earlier values
Core.goToRound(game, 2);
const cy = Core.addPlayer(game, 'Cy');
Core.addPoints(game, cy.id, 7);
assert.strictEqual(Core.roundCount(game), 3);
assert.deepStrictEqual(Core.series(game, cy.id, true), [null, null, 7]);
assert.deepStrictEqual(Core.series(game, ann.id, true), [0.3, 0.3, 0.3]);
assert.deepStrictEqual(Core.series(game, ann.id, false), [0.3, 0, 0]);
Core.goToRound(game, -5);
assert.strictEqual(game.round, 0);

// Removing a player drops their scores
Core.removePlayer(game, cy.id);
assert.strictEqual(game.players.length, 2);
assert.strictEqual(Core.roundCount(game), 1);

// Ranked bars: graphed bars share one scale around zero; shaded bars all start at the left
assert.deepStrictEqual(Core.barLayout([30, -10], 'graph'), { zero: 25, bars: [{ left: 25, width: 75 }, { left: 0, width: 25 }] });
assert.deepStrictEqual(Core.barLayout([30, -15], 'shade'), { zero: 0, bars: [{ left: 0, width: 100 }, { left: 0, width: 50 }] });
assert.strictEqual(Core.barLayout([0, 0], 'graph').zero, 0);

// Keypad typing
const type = (keys, decimals) => keys.split('').reduce((t, k) => Core.typeKey(t, k, decimals), '');
assert.strictEqual(type('.5', 'auto'), '0.5');
assert.strictEqual(type('1.2.3', 'auto'), '1.23');
assert.strictEqual(type('1.2345', 'auto'), '1.234');
assert.strictEqual(type('1.25', 1), '1.2');
assert.strictEqual(type('1.5', 0), '15');
assert.strictEqual(type('007', 'auto'), '7');

// Saved data survives a round trip; junk is rejected
assert.deepStrictEqual(Core.normalizeGame(JSON.parse(JSON.stringify(game))), game);
assert.strictEqual(Core.normalizeGame(null), null);

// A different or shorter cloud copy is reported as losing scores
assert.strictEqual(Core.losesScores(game, Core.normalizeGame(game)), false);
assert.strictEqual(Core.losesScores(game, Core.newGame()), true);

console.log('Scorepad core tests passed');
