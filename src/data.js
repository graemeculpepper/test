// Loading, validation and shared helpers for the JSON game data.
// Pure module — no DOM, no fetch — usable from both the browser and Node.

// Target specs the player/AI must pick interactively.
export const CHOOSE_SPECS = new Set([
  'anyCharacter',
  'anyUnit',
  'enemyUnit',
  'friendlyUnit',
  'enemyCharacter',
  'friendlyCharacter',
]);

// Target specs the engine resolves automatically.
export const AUTO_SPECS = new Set([
  'enemyHero',
  'friendlyHero',
  'allUnits',
  'allEnemyUnits',
  'allFriendlyUnits',
  'randomEnemyUnit',
]);

export const KEYWORDS = {
  swift: 'Swift — can attack the turn it enters play.',
  guard: 'Guard — enemies must attack this unit before anything else.',
  shield: 'Shield — the first damage this unit would take is prevented.',
  deadly: 'Deadly — any unit this damages is destroyed.',
  lifesteal: 'Lifesteal — damage this unit deals also heals your hero.',
};

export const ACTIONS = new Set(['damage', 'heal', 'buff', 'draw', 'summon', 'destroy']);

// Which target specs make sense for each action. draw/summon are untargeted.
const ACTION_SPECS = {
  damage: new Set([...CHOOSE_SPECS, ...AUTO_SPECS]),
  heal: new Set([...CHOOSE_SPECS, ...AUTO_SPECS]),
  buff: new Set(['anyUnit', 'enemyUnit', 'friendlyUnit', 'allUnits', 'allEnemyUnits', 'allFriendlyUnits', 'randomEnemyUnit']),
  destroy: new Set(['anyUnit', 'enemyUnit', 'friendlyUnit', 'allUnits', 'allEnemyUnits', 'allFriendlyUnits', 'randomEnemyUnit']),
};

export const CONFIG_DEFAULTS = {
  startingLife: 25,
  startingHandSize: 4,
  secondPlayerBonusCards: 1,
  maxHandSize: 10,
  maxBoardSize: 7,
  startingManaCap: 1,
  manaPerTurn: 1,
  maxMana: 10,
  drawPerTurn: 1,
  deckSize: 20,
  maxCopies: 2,
  fatigue: true,
};

/** Merge user config over defaults. Unknown keys are kept (harmless). */
export function resolveConfig(raw) {
  return { ...CONFIG_DEFAULTS, ...(raw || {}) };
}

/** Build a Map id -> card def. */
export function buildDb(cards) {
  const db = new Map();
  for (const c of cards) db.set(c.id, c);
  return db;
}

function isInt(v) {
  return Number.isInteger(v);
}

/**
 * Validate cards/decks/config. Returns { errors, warnings } — errors make the
 * data unplayable, warnings are playtest-friendly nudges (off-curve deck
 * sizes etc.) that do not block starting a game.
 */
export function validateData({ cards, decks, config }) {
  const errors = [];
  const warnings = [];
  const err = (m) => errors.push(m);
  const warn = (m) => warnings.push(m);

  if (!Array.isArray(cards) || cards.length === 0) {
    err('cards.json must be a non-empty array of card definitions.');
    return { errors, warnings };
  }

  const ids = new Set();
  for (const c of cards) {
    const where = `card "${c.id || c.name || '?'}"`;
    if (!c.id || typeof c.id !== 'string') err(`${where}: missing string "id".`);
    else if (ids.has(c.id)) err(`duplicate card id "${c.id}".`);
    else ids.add(c.id);
    if (!c.name) err(`${where}: missing "name".`);
    if (c.type !== 'unit' && c.type !== 'spell') err(`${where}: "type" must be "unit" or "spell".`);
    if (!isInt(c.cost) || c.cost < 0) err(`${where}: "cost" must be an integer >= 0.`);

    if (c.type === 'unit') {
      if (!isInt(c.attack) || c.attack < 0) err(`${where}: unit "attack" must be an integer >= 0.`);
      if (!isInt(c.health) || c.health < 1) err(`${where}: unit "health" must be an integer >= 1.`);
      for (const k of c.keywords || []) {
        if (!(k in KEYWORDS)) err(`${where}: unknown keyword "${k}". Known: ${Object.keys(KEYWORDS).join(', ')}.`);
      }
      if (c.effects) err(`${where}: units use "onPlay"/"onDeath", not "effects".`);
    } else if (c.type === 'spell') {
      if (!Array.isArray(c.effects) || c.effects.length === 0) {
        err(`${where}: spells need a non-empty "effects" array.`);
      }
      if (c.onPlay || c.onDeath || c.keywords) err(`${where}: spells only support "effects".`);
    }

    for (const [trigger, list] of [
      ['onPlay', c.onPlay],
      ['onDeath', c.onDeath],
      ['effects', c.effects],
    ]) {
      if (list === undefined) continue;
      if (!Array.isArray(list)) {
        err(`${where}: "${trigger}" must be an array of effects.`);
        continue;
      }
      const chooseSpecs = new Set();
      for (const ef of list) {
        validateEffect(ef, `${where} ${trigger}`, err);
        if (ef && CHOOSE_SPECS.has(ef.target)) chooseSpecs.add(ef.target);
      }
      if (chooseSpecs.size > 1) {
        err(`${where}: ${trigger} mixes different chosen-target specs (${[...chooseSpecs].join(', ')}); a card may use at most one.`);
      }
      if (trigger === 'onDeath' && chooseSpecs.size > 0) {
        err(`${where}: onDeath effects cannot use chosen targets (no one is around to choose). Use auto/random specs.`);
      }
    }
  }

  // Second pass: summon references must point at existing unit cards.
  const byId = new Map(cards.map((c) => [c.id, c]));
  for (const c of cards) {
    for (const list of [c.onPlay, c.onDeath, c.effects]) {
      for (const ef of list || []) {
        if (ef && ef.action === 'summon') {
          const t = byId.get(ef.card);
          if (!t) err(`card "${c.id}": summon references unknown card "${ef.card}".`);
          else if (t.type !== 'unit') err(`card "${c.id}": summon target "${ef.card}" must be a unit.`);
        }
      }
    }
  }

  if (!Array.isArray(decks) || decks.length === 0) {
    err('decks.json must be a non-empty array of decks.');
  } else {
    for (const d of decks) {
      const where = `deck "${d.name || '?'}"`;
      if (!d.name) err(`${where}: missing "name".`);
      if (!d.cards || typeof d.cards !== 'object') {
        err(`${where}: missing "cards" map of cardId -> count.`);
        continue;
      }
      let total = 0;
      for (const [id, count] of Object.entries(d.cards)) {
        if (!byId.has(id)) err(`${where}: unknown card id "${id}".`);
        if (!isInt(count) || count < 1) err(`${where}: count for "${id}" must be an integer >= 1.`);
        else {
          total += count;
          if (count > config.maxCopies) warn(`${where}: ${count}x "${id}" exceeds maxCopies (${config.maxCopies}).`);
        }
      }
      if (total !== config.deckSize) {
        warn(`${where}: has ${total} cards, config.deckSize is ${config.deckSize}. Playable, but off-spec.`);
      }
    }
  }

  for (const [k, v] of Object.entries(config)) {
    if (k in CONFIG_DEFAULTS && (!isInt(v) && typeof v !== 'boolean')) {
      err(`config "${k}" must be ${typeof CONFIG_DEFAULTS[k] === 'boolean' ? 'true/false' : 'an integer'}.`);
    }
  }

  return { errors, warnings };
}

function validateEffect(ef, where, err) {
  if (!ef || typeof ef !== 'object') {
    err(`${where}: effect must be an object.`);
    return;
  }
  if (!ACTIONS.has(ef.action)) {
    err(`${where}: unknown action "${ef.action}". Known: ${[...ACTIONS].join(', ')}.`);
    return;
  }
  switch (ef.action) {
    case 'damage':
    case 'heal':
      if (!isInt(ef.amount) || ef.amount < 1) err(`${where}: ${ef.action} needs integer "amount" >= 1.`);
      if (!ACTION_SPECS[ef.action].has(ef.target)) err(`${where}: ${ef.action} has invalid target "${ef.target}".`);
      break;
    case 'buff':
      if (!isInt(ef.attack ?? 0) || !isInt(ef.health ?? 0)) err(`${where}: buff "attack"/"health" must be integers.`);
      if ((ef.attack ?? 0) === 0 && (ef.health ?? 0) === 0) err(`${where}: buff must change attack and/or health.`);
      if (!ACTION_SPECS.buff.has(ef.target)) err(`${where}: buff has invalid target "${ef.target}" (units only).`);
      break;
    case 'destroy':
      if (!ACTION_SPECS.destroy.has(ef.target)) err(`${where}: destroy has invalid target "${ef.target}" (units only).`);
      break;
    case 'draw':
      if (!isInt(ef.count) || ef.count < 1) err(`${where}: draw needs integer "count" >= 1.`);
      break;
    case 'summon':
      if (typeof ef.card !== 'string') err(`${where}: summon needs a "card" id.`);
      if (!isInt(ef.count ?? 1) || (ef.count ?? 1) < 1) err(`${where}: summon "count" must be an integer >= 1.`);
      break;
  }
}

/** Expand a decklist ({cards: {id: n}}) into a flat array of card ids. */
export function expandDeck(deck) {
  const out = [];
  for (const [id, count] of Object.entries(deck.cards)) {
    for (let i = 0; i < count; i++) out.push(id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Card text generation. Cards may provide their own "text"; otherwise we
// build rules text from keywords + effects so cards always read accurately.
// ---------------------------------------------------------------------------

const SPEC_PHRASE = {
  anyCharacter: 'any character',
  anyUnit: 'a unit',
  enemyUnit: 'an enemy unit',
  friendlyUnit: 'a friendly unit',
  enemyCharacter: 'an enemy character',
  friendlyCharacter: 'a friendly character',
  enemyHero: 'the enemy hero',
  friendlyHero: 'your hero',
  allUnits: 'all units',
  allEnemyUnits: 'all enemy units',
  allFriendlyUnits: 'your units',
  randomEnemyUnit: 'a random enemy unit',
};

function effectSentence(ef) {
  const t = SPEC_PHRASE[ef.target] || ef.target;
  switch (ef.action) {
    case 'damage':
      return `deal ${ef.amount} damage to ${t}`;
    case 'heal':
      return `restore ${ef.amount} health to ${t}`;
    case 'buff': {
      const a = ef.attack ?? 0;
      const h = ef.health ?? 0;
      const fmt = (n) => (n >= 0 ? `+${n}` : `${n}`);
      return `give ${t} ${fmt(a)}/${fmt(h)}`;
    }
    case 'draw':
      return `draw ${ef.count} card${ef.count > 1 ? 's' : ''}`;
    case 'summon':
      return `summon ${ef.count ?? 1 > 1 ? `${ef.count} ` : ''}${ef.cardName || ef.card}`;
    case 'destroy':
      return `destroy ${t}`;
    default:
      return ef.action;
  }
}

function sentenceList(effects, db) {
  return effects
    .map((ef) => {
      if (ef.action === 'summon' && db) {
        const target = db.get(ef.card);
        const n = ef.count ?? 1;
        const name = target ? target.name : ef.card;
        return n > 1 ? `summon ${n} ${name}s` : `summon a ${name}`;
      }
      return effectSentence(ef);
    })
    .join(', then ');
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Human-readable rules text for a card definition. */
export function cardText(def, db) {
  if (def.text) return def.text;
  const parts = [];
  for (const k of def.keywords || []) parts.push(capitalize(k) + '.');
  if (def.onPlay?.length) parts.push(`When played: ${sentenceList(def.onPlay, db)}.`);
  if (def.onDeath?.length) parts.push(`On death: ${sentenceList(def.onDeath, db)}.`);
  if (def.effects?.length) parts.push(capitalize(sentenceList(def.effects, db)) + '.');
  return parts.join(' ');
}

/**
 * The chosen-target spec a card needs when played, or null.
 * (Validation guarantees at most one distinct choose spec per card.)
 */
export function chooseSpec(def) {
  const list = def.type === 'spell' ? def.effects : def.onPlay;
  for (const ef of list || []) {
    if (CHOOSE_SPECS.has(ef.target)) return ef.target;
  }
  return null;
}
