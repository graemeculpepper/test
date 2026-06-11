// Soak test: full AI-vs-AI games across decks, difficulties and seeds.
// Catches rules crashes, infinite games, and state-invariant violations.
// This is also a handy balance harness — see the winrate summary it prints.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createGame, legalActions, applyAction } from '../src/engine.js';
import { chooseAction } from '../src/ai.js';
import { resolveConfig, buildDb, expandDeck } from '../src/data.js';

const cards = JSON.parse(fs.readFileSync(new URL('../data/cards.json', import.meta.url)));
const decks = JSON.parse(fs.readFileSync(new URL('../data/decks.json', import.meta.url)));
const config = resolveConfig(JSON.parse(fs.readFileSync(new URL('../data/config.json', import.meta.url))));
const db = buildDb(cards);

const ACTION_CAP = 4000;

function checkInvariants(g, where) {
  for (const p of g.state.players) {
    assert.ok(p.mana >= 0, `${where}: negative mana`);
    assert.ok(p.hand.length <= g.config.maxHandSize, `${where}: hand overflow`);
    assert.ok(p.board.length <= g.config.maxBoardSize, `${where}: board overflow`);
    for (const u of p.board) {
      assert.ok(u.health > 0 && !u.doomed, `${where}: dead unit ${u.name} left on board`);
      assert.ok(u.attack >= 0, `${where}: negative attack`);
    }
    assert.ok(Number.isFinite(p.life), `${where}: life is not a number`);
  }
}

function playGame({ deckA, deckB, diffA, diffB, seed }) {
  const g = createGame({
    db, config,
    decks: [expandDeck(deckA), expandDeck(deckB)],
    names: ['A', 'B'],
    seed,
    first: 0,
  });
  let actions = 0;
  while (g.state.winner === null) {
    assert.ok(actions++ < ACTION_CAP, `game exceeded ${ACTION_CAP} actions (infinite game?)`);
    const side = g.state.active;
    const action = chooseAction(g, side, side === 0 ? diffA : diffB);
    assert.ok(action, 'AI returned no action in a live game');
    applyAction(g, action);
    checkInvariants(g, `seed=${seed} action#${actions}`);
  }
  assert.ok(legalActions(g).length === 0, 'no actions once game is over');
  return { winner: g.state.winner, turns: g.state.turn, actions };
}

test('AI vs AI soak: every deck pairing, every difficulty, many seeds', { timeout: 120_000 }, () => {
  const results = [];
  const difficulties = ['easy', 'normal', 'hard'];
  let n = 0;
  for (let da = 0; da < decks.length; da++) {
    for (let db2 = 0; db2 < decks.length; db2++) {
      for (const diff of difficulties) {
        for (let s = 0; s < 3; s++) {
          const r = playGame({
            deckA: decks[da], deckB: decks[db2],
            diffA: diff, diffB: diff,
            seed: `soak-${da}-${db2}-${diff}-${s}`,
          });
          results.push({ da, db: db2, diff, ...r });
          n++;
        }
      }
    }
  }
  assert.equal(n, decks.length * decks.length * 3 * 3);

  // Sanity: games end in a sane number of turns on average.
  const avgTurns = results.reduce((a, r) => a + r.turns, 0) / results.length;
  assert.ok(avgTurns > 4 && avgTurns < 80, `suspicious average game length: ${avgTurns}`);

  // Balance summary (informational).
  const lines = ['', 'AI vs AI summary (mirror-difficulty):'];
  for (let i = 0; i < decks.length; i++) {
    const as0 = results.filter((r) => r.da === i);
    const wins = as0.filter((r) => r.winner === 0).length;
    lines.push(`  ${decks[i].name} as first player: ${wins}/${as0.length} wins`);
  }
  lines.push(`  average game length: ${avgTurns.toFixed(1)} turns`);
  console.log(lines.join('\n'));
});

test('normal beats easy more often than not (eval sanity)', { timeout: 120_000 }, () => {
  let normalWins = 0;
  const N = 12;
  for (let s = 0; s < N; s++) {
    // Alternate which seat the stronger AI sits in to cancel first-player advantage.
    const normalSeat = s % 2;
    const r = playGame({
      deckA: decks[s % decks.length],
      deckB: decks[(s + 1) % decks.length],
      diffA: normalSeat === 0 ? 'normal' : 'easy',
      diffB: normalSeat === 1 ? 'normal' : 'easy',
      seed: `skill-${s}`,
    });
    if (r.winner === normalSeat) normalWins++;
  }
  assert.ok(normalWins >= N / 2, `normal AI won only ${normalWins}/${N} vs easy`);
});
