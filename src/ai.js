// The AI opponent. Strategy: enumerate legal actions, simulate each on a
// cloned game state, score the result with a material/tempo evaluation, and
// pick greedily (Normal) or with a small within-turn beam search (Hard).
//
// Tweak WEIGHTS to teach the AI what your game values — it is the single
// biggest lever on its play style. If your cards make health more valuable
// than attack, raise unitHealth; if card advantage decides games, raise
// handCard; etc.

import { legalActions, applyAction, forkGame } from './engine.js';

export const WEIGHTS = {
  life: 1.0,        // each point of hero life difference
  lifeLowPanic: 0.5,// extra weight per missing life point below 10
  unitAttack: 1.0,  // each point of attack on the board
  unitHealth: 0.7,  // each point of health on the board
  guard: 1.0,       // flat bonus per keyword a living unit carries
  shield: 1.2,
  deadly: 1.4,
  lifesteal: 0.8,
  swift: 0.2,
  handCard: 0.9,    // each card in hand
  fatigue: 1.2,     // penalty per accumulated fatigue level
  win: 1e9,
};

function unitValue(u) {
  let v = u.attack * WEIGHTS.unitAttack + u.health * WEIGHTS.unitHealth;
  if (u.guard) v += WEIGHTS.guard;
  if (u.shield) v += WEIGHTS.shield;
  if (u.deadly) v += WEIGHTS.deadly;
  if (u.lifesteal) v += WEIGHTS.lifesteal;
  if (!u.sick) v += WEIGHTS.swift;
  return v;
}

/** Score a game state from `side`'s point of view. Higher is better. */
export function evaluate(g, side) {
  const { state } = g;
  if (state.winner === side) return WEIGHTS.win;
  if (state.winner === 1 - side) return -WEIGHTS.win;
  if (state.winner === 'draw') return 0;

  const me = state.players[side];
  const foe = state.players[1 - side];
  let s = 0;
  s += (me.life - foe.life) * WEIGHTS.life;
  // Being at low life is scarier than the linear term suggests.
  s -= Math.max(0, 10 - me.life) * WEIGHTS.lifeLowPanic;
  s += Math.max(0, 10 - foe.life) * WEIGHTS.lifeLowPanic;
  for (const u of me.board) s += unitValue(u);
  for (const u of foe.board) s -= unitValue(u);
  s += (me.hand.length - foe.hand.length) * WEIGHTS.handCard;
  s -= me.fatigue * WEIGHTS.fatigue;
  return s;
}

/**
 * Score the state reached by taking `action` from g's current state.
 * endTurn is scored as "stand pat" (current eval minus a hair) rather than
 * simulated, so the AI never peeks at what the opponent would draw.
 */
function scoreAction(g, side, action) {
  if (action.type === 'endTurn') return { score: evaluate(g, side) - 1e-6, sim: null };
  const sim = forkGame(g);
  applyAction(sim, action);
  return { score: evaluate(sim, side), sim };
}

function greedyAction(g, side) {
  const actions = legalActions(g);
  let best = null;
  let bestScore = -Infinity;
  for (const a of actions) {
    const { score } = scoreAction(g, side, a);
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return best;
}

function randomAction(g, side, rng = Math.random) {
  const actions = legalActions(g);
  // Even a careless opponent takes a win that is one action away.
  for (const a of actions) {
    if (a.type !== 'endTurn' && scoreAction(g, side, a).score >= WEIGHTS.win) return a;
  }
  const plays = actions.filter((a) => a.type !== 'endTurn');
  if (plays.length === 0 || rng() < 0.2) return { type: 'endTurn' };
  return plays[Math.floor(rng() * plays.length)];
}

/**
 * Hard mode: beam search over action sequences within the turn, then commit
 * only the first action of the best line (we re-plan after every action, so
 * random outcomes like draws never desync the plan from reality).
 */
function beamAction(g, side, width = 8, maxDepth = 16) {
  let beams = [{ g, first: null, score: evaluate(g, side), done: false }];
  let best = { first: null, score: -Infinity };

  for (let depth = 0; depth < maxDepth; depth++) {
    const next = [];
    for (const b of beams) {
      if (b.done) continue;
      for (const a of legalActions(b.g)) {
        const first = b.first ?? a;
        if (a.type === 'endTurn') {
          const score = evaluate(b.g, side) - 1e-6;
          if (score > best.score) best = { first, score };
          continue;
        }
        const sim = forkGame(b.g);
        applyAction(sim, a);
        const score = evaluate(sim, side);
        const done = sim.state.winner !== null;
        if (score > best.score) best = { first, score };
        next.push({ g: sim, first, score, done });
      }
    }
    if (next.length === 0) break;
    next.sort((x, y) => y.score - x.score);
    beams = next.slice(0, width);
  }
  return best.first ?? { type: 'endTurn' };
}

/**
 * Pick the next action for `side`. difficulty: 'easy' | 'normal' | 'hard'.
 * Returns an action from legalActions(g); ends the turn when nothing
 * profitable remains.
 */
export function chooseAction(g, side, difficulty = 'normal') {
  if (g.state.winner !== null) return null;
  switch (difficulty) {
    case 'easy': return randomAction(g, side);
    case 'hard': return beamAction(g, side);
    default: return greedyAction(g, side);
  }
}
