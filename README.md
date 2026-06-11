# TCG Playtest Bench

A zero-dependency, browser-based sandbox for playtesting a work-in-progress
trading card game against an AI opponent. Your cards, decks and core rules
live in three JSON files — edit them, refresh, and play.

(Want screenshots? `scripts/ui-smoke.mjs` drives the whole app in a headless
browser and drops a gallery in `scripts/screenshots/`.)

## Quick start

```bash
python3 -m http.server 8000     # or: npm start, or any static file server
# open http://localhost:8000
```

No build step, no dependencies. (A server is needed because the app loads
JSON via `fetch`; opening `index.html` directly from disk won't work.)

Run the rules-engine tests (Node 18+):

```bash
npm test
```

## Make it your game

The shipped cards are **placeholders** that demonstrate every mechanic.
Replace them with your designs:

| File | What it holds |
|---|---|
| `data/cards.json` | Every card in your game |
| `data/decks.json` | Named decklists used on the setup screen |
| `data/config.json` | Core rule numbers (life, mana, hand/board sizes…) |

Data problems show up as friendly errors/warnings on the setup screen
(unknown ids, bad effects block play; off-size decks just warn).

### Card schema

```jsonc
{
  "id": "ember_whelp",          // unique, referenced by decks & summons
  "name": "Ember Whelp",
  "type": "unit",               // "unit" | "spell"
  "cost": 1,
  "attack": 2, "health": 1,     // units only
  "keywords": ["swift"],        // units only, see below
  "onPlay":  [ /* effects */ ], // units: battlecry-style trigger
  "onDeath": [ /* effects */ ], // units: deathrattle-style trigger
  "effects": [ /* effects */ ], // spells: what the spell does
  "text": "optional override",  // rules text is auto-generated if omitted
  "token": true                 // optional: summoned-only cards
}
```

**Keywords** (units):

| Keyword | Meaning |
|---|---|
| `swift` | Can attack the turn it enters play |
| `guard` | Enemies must attack your guards before anything else |
| `shield` | The first damage it would take is prevented |
| `deadly` | Any unit it damages is destroyed |
| `lifesteal` | Damage it deals also heals your hero |

**Effects** are `{ "action": ..., "target": ..., ...params }`:

| Action | Params | Example |
|---|---|---|
| `damage` | `amount` | `{"action":"damage","target":"allEnemyUnits","amount":2}` |
| `heal` | `amount` | `{"action":"heal","target":"friendlyHero","amount":3}` |
| `buff` | `attack`, `health` (either may be negative) | `{"action":"buff","target":"friendlyUnit","attack":2,"health":1}` |
| `destroy` | — | `{"action":"destroy","target":"enemyUnit"}` |
| `draw` | `count` (no target; the player who controls the effect draws) | `{"action":"draw","count":2}` |
| `summon` | `card`, `count` (no target; summons to your side) | `{"action":"summon","card":"wolf_token","count":2}` |

**Targets** come in two flavors:

- *Chosen* (the player/AI picks one): `anyCharacter`, `anyUnit`, `enemyUnit`,
  `friendlyUnit`, `enemyCharacter`, `friendlyCharacter`.
  A card may use **one** chosen-target spec (shared by all its effects that
  need one). `onDeath` triggers can't use chosen targets.
- *Automatic*: `enemyHero`, `friendlyHero`, `allUnits`, `allEnemyUnits`,
  `allFriendlyUnits`, `randomEnemyUnit`.

A targeted **spell** with no legal target can't be cast; a targeted **unit**
can still be played (the effect fizzles).

### Config (`data/config.json`)

| Key | Default | Meaning |
|---|---|---|
| `startingLife` | 25 | Hero life (and heal cap) |
| `startingHandSize` | 4 | Opening hand |
| `secondPlayerBonusCards` | 1 | Extra opening cards for going second |
| `maxHandSize` | 10 | Extra draws are burned |
| `maxBoardSize` | 7 | Per side; full board blocks plays, fizzles summons |
| `startingManaCap` | 1 | Mana on each player's first turn |
| `manaPerTurn` | 1 | Mana-cap growth per own turn |
| `maxMana` | 10 | Mana-cap ceiling |
| `drawPerTurn` | 1 | Cards drawn at turn start |
| `deckSize` | 20 | Expected deck size (warning only) |
| `maxCopies` | 2 | Per-card deck limit (warning only) |
| `fatigue` | true | Empty-deck draws deal 1, 2, 3… damage |

### Default ruleset (the parts not in config)

- Mana refills to the cap every turn; unspent mana doesn't carry over.
- Units have summoning sickness unless `swift`, and attack once per turn.
- Combat between units is simultaneous; attacking a hero is one-way.
- Deaths resolve after each action, then `onDeath` triggers, cascading.
- A hero at 0 or less life loses; both at once is a draw.

## Playtesting features

- **Seeded games** — every game has a seed (set it on the setup screen);
  the same seed + same plays = the same game, draws included. Great for
  reproducing a situation you're iterating on.
- **Undo (Ctrl+Z)** — unwinds your last action, including everything the AI
  did after it. Deterministic: redoing the same action gives the same draws.
- **Playtest tools panel** (bottom-left in game): put any card into either
  hand, refill your mana, draw cards, reveal the AI's hand, replay the same
  seed, copy the full game log.
- **Watch AI vs AI** — pit two decks against each other with pause / step /
  turbo controls. Good for smoke-testing balance; for bulk stats see the
  winrate summary printed by `npm test` (`test/simulation.test.js`).
- **Card library** (📚) — browse every card with generated rules text.
- **Console access** — `bench.game.state`, `bench.legalActions()` etc. in
  the browser devtools for surgical state inspection.

Shortcuts: click a card to play (then click a target if it needs one), click
a unit then a target to attack, `E` ends turn, `Esc` cancels targeting.

## The AI

Three difficulties on the setup screen:

- **easy** — mostly random, but takes a one-action win if it sees one.
- **normal** — greedy: simulates each legal action and keeps the best one.
- **hard** — beam-searches whole turn lines (re-planning after every action,
  so it never "knows" what it will draw).

The evaluation lives in `src/ai.js` (`WEIGHTS` + `evaluate`). Tuning those
weights to your game's economy is the highest-leverage way to make the AI
play your game well. The AI only reads visible information plus hand/deck
counts — it does not peek at your hand or either deck order.

## Project layout

```
index.html, style.css     shell & theme
src/engine.js             rules engine (pure, no DOM — runs in Node too)
src/ai.js                 AI policies + evaluation weights
src/data.js               JSON validation, config defaults, rules-text generation
src/ui.js                 DOM rendering
src/main.js               app state, turn loop, undo, input handling
data/*.json               YOUR GAME lives here
test/engine.test.js       mechanic-by-mechanic engine tests
test/simulation.test.js   AI-vs-AI soak test + balance summary
scripts/ui-smoke.mjs      optional headless-browser UI test (see file header)
```

## Extending the engine

The engine is deliberately small and direct. Common additions:

- **New keyword**: add it to `KEYWORDS` in `src/data.js`, set the flag in
  `makeUnit` (`src/engine.js`), apply it where relevant (combat lives in
  `attack`/`damageUnit`, targeting in `attackTargets`/`targetCandidates`),
  and give it a weight in `src/ai.js`.
- **New effect action**: add a case to `runEffects` + validation in
  `validateData` + a sentence in `effectSentence` (`src/data.js`).
- **New trigger** (e.g. start-of-turn): fire `runEffects` from the right
  spot in the turn flow (`beginTurn`).

Things deliberately *not* modeled (yet): board positioning, auras/ongoing
effects, multi-attack, spell schools/classes, mulligans, graveyard
interactions. The state-snapshot architecture (everything in `g.state`,
cloned for undo/AI) makes most of these straightforward to add.
