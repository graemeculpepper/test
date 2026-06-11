// The rules engine. Pure logic — no DOM, no fetch — so it runs in the
// browser UI, in Node tests, and inside the AI's simulations.
//
// A game is { db, config, state }:
//   db     Map<cardId, def>   shared, immutable
//   config resolved config    shared, immutable
//   state  plain serializable object — structuredClone(state) is a full
//          snapshot, which is what powers undo and AI lookahead.
//
// The only ways to mutate a game:
//   applyAction(g, action)  with an action from legalActions(g)
//   the dev* helpers (playtest tools)
//
// Action shapes:
//   { type: 'play',   iid, target? }   play a card from the active hand
//   { type: 'attack', iid, target }    attack with a board unit
//   { type: 'endTurn' }
// Target refs: { t: 'hero', side } | { t: 'unit', iid }

import { randInt, shuffle, seedFromString } from './rng.js';
import { CHOOSE_SPECS, chooseSpec } from './data.js';

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

export function createGame({ db, config, decks, names = ['You', 'AI'], seed, first = 0 }) {
  const state = {
    seed: String(seed),
    rng: seedFromString(String(seed)),
    turn: 0,
    active: first,
    winner: null, // null | 0 | 1 | 'draw'
    iid: 1,
    log: [],
    players: [0, 1].map((side) => ({
      side,
      name: names[side],
      life: config.startingLife,
      maxLife: config.startingLife,
      mana: 0,
      manaCap: 0,
      turnsTaken: 0,
      fatigue: 0,
      deck: [],
      hand: [],
      board: [],
    })),
  };
  const g = { db, config, state };

  for (const side of [0, 1]) {
    state.players[side].deck = decks[side].slice();
    shuffle(state, state.players[side].deck);
  }
  drawCards(g, first, config.startingHandSize);
  drawCards(g, 1 - first, config.startingHandSize + config.secondPlayerBonusCards);
  log(g, null, `${names[first]} goes first. (seed: ${state.seed})`);
  beginTurn(g);
  return g;
}

function log(g, side, text) {
  g.state.log.push({ turn: g.state.turn, side, text });
}

const def = (g, cardId) => {
  const d = g.db.get(cardId);
  if (!d) throw new Error(`Unknown card id "${cardId}"`);
  return d;
};

export const playerName = (g, side) => g.state.players[side].name;

// ---------------------------------------------------------------------------
// Turn flow
// ---------------------------------------------------------------------------

function beginTurn(g) {
  const { state, config } = g;
  state.turn++;
  const p = state.players[state.active];
  p.turnsTaken++;
  p.manaCap = Math.min(config.maxMana, config.startingManaCap + (p.turnsTaken - 1) * config.manaPerTurn);
  p.mana = p.manaCap;
  for (const u of p.board) {
    u.sick = false;
    u.attacksLeft = 1;
  }
  log(g, state.active, `— Turn ${state.turn}: ${p.name} (${p.mana} mana) —`);
  drawCards(g, state.active, config.drawPerTurn);
  checkWinner(g);
}

function drawCards(g, side, n) {
  const { state, config } = g;
  const p = state.players[side];
  for (let i = 0; i < n; i++) {
    if (p.deck.length === 0) {
      if (config.fatigue) {
        p.fatigue++;
        p.life -= p.fatigue;
        log(g, side, `${p.name} has no cards left and takes ${p.fatigue} fatigue damage.`);
      }
      continue;
    }
    const cardId = p.deck.pop();
    if (p.hand.length >= config.maxHandSize) {
      log(g, side, `${p.name}'s hand is full — ${def(g, cardId).name} is burned!`);
      continue;
    }
    p.hand.push({ iid: state.iid++, cardId });
  }
}

// ---------------------------------------------------------------------------
// Queries (used by UI and AI)
// ---------------------------------------------------------------------------

export function findUnit(g, iid) {
  for (const p of g.state.players) {
    const u = p.board.find((x) => x.iid === iid);
    if (u) return u;
  }
  return null;
}

export function unitSide(g, iid) {
  return g.state.players.findIndex((p) => p.board.some((u) => u.iid === iid));
}

export function canAttack(u) {
  return u.attack > 0 && u.attacksLeft > 0 && !u.sick;
}

/** Refs a unit of `side` may attack: guards first, else any enemy character. */
export function attackTargets(g, side) {
  const enemy = g.state.players[1 - side];
  const guards = enemy.board.filter((u) => u.guard);
  if (guards.length > 0) return guards.map((u) => ({ t: 'unit', iid: u.iid }));
  return [
    ...enemy.board.map((u) => ({ t: 'unit', iid: u.iid })),
    { t: 'hero', side: 1 - side },
  ];
}

/** Candidate refs for a chosen-target spec, from `side`'s point of view. */
export function targetCandidates(g, side, spec) {
  const me = g.state.players[side];
  const foe = g.state.players[1 - side];
  const units = (p) => p.board.map((u) => ({ t: 'unit', iid: u.iid }));
  const hero = (p) => ({ t: 'hero', side: p.side });
  switch (spec) {
    case 'anyUnit': return [...units(foe), ...units(me)];
    case 'enemyUnit': return units(foe);
    case 'friendlyUnit': return units(me);
    case 'anyCharacter': return [hero(foe), ...units(foe), hero(me), ...units(me)];
    case 'enemyCharacter': return [hero(foe), ...units(foe)];
    case 'friendlyCharacter': return [hero(me), ...units(me)];
    default: return [];
  }
}

export function legalActions(g) {
  const { state } = g;
  if (state.winner !== null) return [];
  const side = state.active;
  const p = state.players[side];
  const actions = [];

  for (const h of p.hand) {
    const d = def(g, h.cardId);
    if (d.cost > p.mana) continue;
    if (d.type === 'unit' && p.board.length >= g.config.maxBoardSize) continue;
    const spec = chooseSpec(d);
    if (spec) {
      const cands = targetCandidates(g, side, spec);
      if (cands.length > 0) {
        for (const c of cands) actions.push({ type: 'play', iid: h.iid, target: c });
      } else if (d.type === 'unit') {
        // Units may be played without a target (the effect fizzles);
        // targeted spells need a live target.
        actions.push({ type: 'play', iid: h.iid });
      }
    } else {
      actions.push({ type: 'play', iid: h.iid });
    }
  }

  for (const u of p.board) {
    if (!canAttack(u)) continue;
    for (const t of attackTargets(g, side)) {
      actions.push({ type: 'attack', iid: u.iid, target: t });
    }
  }

  actions.push({ type: 'endTurn' });
  return actions;
}

// ---------------------------------------------------------------------------
// Applying actions
// ---------------------------------------------------------------------------

export function applyAction(g, action) {
  const { state } = g;
  if (state.winner !== null) throw new Error('Game is over.');
  switch (action.type) {
    case 'play':
      playCard(g, action);
      break;
    case 'attack':
      attack(g, action);
      break;
    case 'endTurn': {
      state.active = 1 - state.active;
      beginTurn(g);
      break;
    }
    default:
      throw new Error(`Unknown action type "${action.type}"`);
  }
  checkWinner(g);
  return g;
}

function makeUnit(g, cardId) {
  const d = def(g, cardId);
  const kw = new Set(d.keywords || []);
  return {
    iid: g.state.iid++,
    cardId,
    name: d.name,
    attack: d.attack,
    health: d.health,
    maxHealth: d.health,
    guard: kw.has('guard'),
    lifesteal: kw.has('lifesteal'),
    deadly: kw.has('deadly'),
    shield: kw.has('shield'),
    sick: !kw.has('swift'),
    attacksLeft: 1,
    doomed: false,
    onDeath: d.onDeath || [],
  };
}

function targetLabel(g, ref) {
  if (!ref) return '';
  if (ref.t === 'hero') return g.state.players[ref.side].name;
  const u = findUnit(g, ref.iid);
  return u ? u.name : 'a unit';
}

function playCard(g, { iid, target }) {
  const { state } = g;
  const side = state.active;
  const p = state.players[side];
  const idx = p.hand.findIndex((h) => h.iid === iid);
  if (idx === -1) throw new Error('Card not in hand.');
  const d = def(g, p.hand[idx].cardId);
  if (d.cost > p.mana) throw new Error(`Not enough mana for ${d.name}.`);
  if (d.type === 'unit' && p.board.length >= g.config.maxBoardSize) throw new Error('Board is full.');
  if (target && !validTarget(g, side, d, target)) throw new Error(`Invalid target for ${d.name}.`);

  p.mana -= d.cost;
  p.hand.splice(idx, 1);

  if (d.type === 'unit') {
    const u = makeUnit(g, d.id);
    p.board.push(u);
    log(g, side, `${p.name} plays ${d.name}.`);
    if (d.onPlay?.length) runEffects(g, side, d.onPlay, target, d.name);
  } else {
    log(g, side, `${p.name} casts ${d.name}${target ? ` on ${targetLabel(g, target)}` : ''}.`);
    runEffects(g, side, d.effects, target, d.name);
  }
  sweepDeaths(g);
}

function validTarget(g, side, d, target) {
  const spec = chooseSpec(d);
  if (!spec) return false;
  return targetCandidates(g, side, spec).some(
    (c) => (c.t === 'hero' && target.t === 'hero' && c.side === target.side) ||
           (c.t === 'unit' && target.t === 'unit' && c.iid === target.iid)
  );
}

function attack(g, { iid, target }) {
  const { state } = g;
  const side = state.active;
  const attacker = state.players[side].board.find((u) => u.iid === iid);
  if (!attacker) throw new Error('Attacker not on your board.');
  if (!canAttack(attacker)) throw new Error(`${attacker.name} cannot attack right now.`);
  const legal = attackTargets(g, side);
  const ok = legal.some(
    (c) => (c.t === 'hero' && target.t === 'hero' && c.side === target.side) ||
           (c.t === 'unit' && target.t === 'unit' && c.iid === target.iid)
  );
  if (!ok) throw new Error('Illegal attack target (Guard in the way?).');

  attacker.attacksLeft--;

  if (target.t === 'hero') {
    log(g, side, `${attacker.name} attacks ${playerName(g, target.side)} for ${attacker.attack}.`);
    damageHero(g, target.side, attacker.attack, attacker.lifesteal ? side : null);
  } else {
    const defender = findUnit(g, target.iid);
    log(g, side, `${attacker.name} (${attacker.attack}/${attacker.health}) attacks ${defender.name} (${defender.attack}/${defender.health}).`);
    // Simultaneous combat damage.
    damageUnit(g, defender, attacker.attack, { deadly: attacker.deadly, lifestealSide: attacker.lifesteal ? side : null });
    if (defender.attack > 0) {
      damageUnit(g, attacker, defender.attack, { deadly: defender.deadly, lifestealSide: defender.lifesteal ? 1 - side : null });
    }
  }
  sweepDeaths(g);
}

// ---------------------------------------------------------------------------
// Damage / healing / death
// ---------------------------------------------------------------------------

function damageUnit(g, unit, amount, { deadly = false, lifestealSide = null } = {}) {
  if (amount <= 0 || !unit) return;
  if (unit.shield) {
    unit.shield = false;
    log(g, null, `${unit.name}'s shield absorbs the damage.`);
    return;
  }
  unit.health -= amount;
  if (lifestealSide !== null) healHero(g, lifestealSide, amount);
  if (deadly && unit.health > 0) {
    unit.doomed = true;
    log(g, null, `${unit.name} is struck by a deadly blow.`);
  }
}

function damageHero(g, side, amount, lifestealSide = null) {
  if (amount <= 0) return;
  const p = g.state.players[side];
  p.life -= amount;
  if (lifestealSide !== null) healHero(g, lifestealSide, amount);
}

function healHero(g, side, amount) {
  const p = g.state.players[side];
  const healed = Math.min(p.maxLife, p.life + amount) - p.life;
  if (healed > 0) {
    p.life += healed;
    log(g, null, `${p.name} restores ${healed} health.`);
  }
}

/**
 * Remove dead units and fire their onDeath effects, looping until the board
 * is stable (deathrattles can kill more units). This is the ONLY place
 * deaths are processed; effect/combat code just lowers health or dooms.
 */
function sweepDeaths(g) {
  let changed = true;
  let safety = 100;
  while (changed && safety-- > 0) {
    changed = false;
    for (const p of g.state.players) {
      for (const u of p.board.slice()) {
        if (u.health <= 0 || u.doomed) {
          p.board.splice(p.board.indexOf(u), 1);
          log(g, p.side, `${u.name} dies.`);
          changed = true;
          if (u.onDeath.length) runEffects(g, p.side, u.onDeath, null, u.name);
        }
      }
    }
  }
}

function checkWinner(g) {
  const { state } = g;
  if (state.winner !== null) return;
  const dead0 = state.players[0].life <= 0;
  const dead1 = state.players[1].life <= 0;
  if (!dead0 && !dead1) return;
  state.winner = dead0 && dead1 ? 'draw' : dead0 ? 1 : 0;
  log(g, null,
    state.winner === 'draw'
      ? 'Both heroes fall — the game is a draw!'
      : `${playerName(g, state.winner)} wins on turn ${state.turn}!`);
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------

/** Resolve refs for an effect's target spec. Chosen specs use `chosen`. */
function resolveTargets(g, side, spec, chosen) {
  if (CHOOSE_SPECS.has(spec)) return chosen ? [chosen] : [];
  const me = g.state.players[side];
  const foe = g.state.players[1 - side];
  const units = (p) => p.board.map((u) => ({ t: 'unit', iid: u.iid }));
  switch (spec) {
    case 'enemyHero': return [{ t: 'hero', side: foe.side }];
    case 'friendlyHero': return [{ t: 'hero', side: me.side }];
    case 'allUnits': return [...units(foe), ...units(me)];
    case 'allEnemyUnits': return units(foe);
    case 'allFriendlyUnits': return units(me);
    case 'randomEnemyUnit': {
      if (foe.board.length === 0) return [];
      const u = foe.board[randInt(g.state, foe.board.length)];
      return [{ t: 'unit', iid: u.iid }];
    }
    default: return [];
  }
}

function runEffects(g, side, effects, chosen, sourceName) {
  for (const ef of effects) {
    switch (ef.action) {
      case 'damage':
        for (const ref of resolveTargets(g, side, ef.target, chosen)) {
          if (ref.t === 'hero') {
            damageHero(g, ref.side, ef.amount);
            log(g, side, `${sourceName} deals ${ef.amount} damage to ${playerName(g, ref.side)}.`);
          } else {
            const u = findUnit(g, ref.iid);
            if (!u) continue;
            log(g, side, `${sourceName} deals ${ef.amount} damage to ${u.name}.`);
            damageUnit(g, u, ef.amount);
          }
        }
        break;
      case 'heal':
        for (const ref of resolveTargets(g, side, ef.target, chosen)) {
          if (ref.t === 'hero') {
            healHero(g, ref.side, ef.amount);
          } else {
            const u = findUnit(g, ref.iid);
            if (!u) continue;
            const healed = Math.min(u.maxHealth, u.health + ef.amount) - u.health;
            if (healed > 0) {
              u.health += healed;
              log(g, side, `${sourceName} restores ${healed} health to ${u.name}.`);
            }
          }
        }
        break;
      case 'buff':
        for (const ref of resolveTargets(g, side, ef.target, chosen)) {
          if (ref.t !== 'unit') continue;
          const u = findUnit(g, ref.iid);
          if (!u) continue;
          const a = ef.attack ?? 0;
          const h = ef.health ?? 0;
          u.attack = Math.max(0, u.attack + a);
          u.maxHealth += h;
          u.health = Math.min(u.health + h, u.maxHealth);
          log(g, side, `${sourceName} gives ${u.name} ${a >= 0 ? '+' : ''}${a}/${h >= 0 ? '+' : ''}${h}.`);
        }
        break;
      case 'destroy':
        for (const ref of resolveTargets(g, side, ef.target, chosen)) {
          if (ref.t !== 'unit') continue;
          const u = findUnit(g, ref.iid);
          if (!u) continue;
          u.doomed = true;
          log(g, side, `${sourceName} destroys ${u.name}.`);
        }
        break;
      case 'draw':
        log(g, side, `${sourceName}: ${playerName(g, side)} draws ${ef.count} card${ef.count > 1 ? 's' : ''}.`);
        drawCards(g, side, ef.count);
        break;
      case 'summon': {
        const p = g.state.players[side];
        const n = ef.count ?? 1;
        for (let i = 0; i < n; i++) {
          if (p.board.length >= g.config.maxBoardSize) {
            log(g, side, `${sourceName}: the board is full, summon is lost.`);
            break;
          }
          const u = makeUnit(g, ef.card);
          p.board.push(u);
          log(g, side, `${sourceName} summons ${u.name}.`);
        }
        break;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Playtest (dev) helpers — used by the in-app playtest tools panel.
// ---------------------------------------------------------------------------

export function devAddCard(g, side, cardId) {
  const p = g.state.players[side];
  if (p.hand.length >= g.config.maxHandSize) return false;
  def(g, cardId); // throws on unknown id
  p.hand.push({ iid: g.state.iid++, cardId });
  log(g, side, `[playtest] ${def(g, cardId).name} added to ${p.name}'s hand.`);
  return true;
}

export function devRefillMana(g, side) {
  const p = g.state.players[side];
  p.mana = p.manaCap;
  log(g, side, `[playtest] ${p.name}'s mana refilled.`);
}

export function devDraw(g, side) {
  drawCards(g, side, 1);
  log(g, side, `[playtest] ${g.state.players[side].name} draws a card.`);
  checkWinner(g);
}

// Snapshot helpers (undo / AI simulation).
export const snapshot = (g) => structuredClone(g.state);
export const restore = (g, snap) => { g.state = structuredClone(snap); };
export const forkGame = (g) => ({ db: g.db, config: g.config, state: structuredClone(g.state) });
