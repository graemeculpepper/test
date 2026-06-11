// App controller: loads data, owns app state, runs the AI turn loop,
// manages undo history, and routes UI events into engine actions.

import {
  resolveConfig, buildDb, validateData, expandDeck, chooseSpec,
} from './data.js';
import {
  createGame, legalActions, applyAction, targetCandidates, attackTargets,
  findUnit, snapshot, restore,
  devAddCard, devRefillMana, devDraw,
} from './engine.js';
import { chooseAction } from './ai.js';
import { freshSeed } from './rng.js';
import { renderApp, refKey } from './ui.js';

const root = document.getElementById('app');

const app = {
  data: null,            // { cards, decks, config, db, validation }
  screen: 'setup',
  overlay: null,         // null | 'library'
  setup: { myDeck: 0, aiDeck: 1, difficulty: 'normal', first: 'you', seed: '' },
  game: null,            // engine game: { db, config, state }
  mode: 'play',          // 'play' | 'watch'
  humanSide: 0,
  view: { playable: new Set(), attackers: new Set(), targets: new Set() },
  pending: null,         // { kind: 'play'|'attack', iid, candidates: [ref] }
  history: [],           // state snapshots for undo (human decision points)
  toolsOpen: false,
  revealAI: false,
  copied: false,
  flash: null,
  // watch mode
  paused: false,
  speed: 450,
};

let aiTimer = null;
let flashTimer = null;

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function loadData() {
  const fetchJson = async (path) => {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    try {
      return await res.json();
    } catch (e) {
      throw new Error(`${path} is not valid JSON: ${e.message}`);
    }
  };
  const [cards, decks, rawConfig] = await Promise.all([
    fetchJson('data/cards.json'),
    fetchJson('data/decks.json'),
    fetchJson('data/config.json'),
  ]);
  const config = resolveConfig(rawConfig);
  const validation = validateData({ cards, decks, config });
  app.data = { cards, decks, config, db: buildDb(cards), validation };
}

loadData()
  .then(render)
  .catch((e) => {
    root.replaceChildren();
    const div = document.createElement('div');
    div.className = 'boot-message';
    div.innerHTML =
      `<strong>Could not load game data.</strong><p>${escapeHtml(e.message)}</p>` +
      `<p class="boot-hint">Serve this folder over HTTP (e.g. <code>python3 -m http.server 8000</code>) ` +
      `and check the JSON files in <code>data/</code>.</p>`;
    root.append(div);
  });

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function isHumanTurn() {
  return app.mode === 'play' && app.game
    && app.game.state.winner === null
    && app.game.state.active === app.humanSide;
}

function render() {
  if (app.game && app.screen === 'game') {
    const acting = isHumanTurn();
    const acts = acting ? legalActions(app.game) : [];
    app.view = {
      playable: new Set(acts.filter((a) => a.type === 'play').map((a) => a.iid)),
      attackers: new Set(acts.filter((a) => a.type === 'attack').map((a) => a.iid)),
      targets: new Set(app.pending ? app.pending.candidates.map(refKey) : []),
    };
  }
  renderApp(root, app, H);
}

function flash(text) {
  app.flash = text;
  render();
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { app.flash = null; render(); }, 1800);
}

// ---------------------------------------------------------------------------
// Game lifecycle
// ---------------------------------------------------------------------------

function difficultyFor() {
  return app.setup.difficulty;
}

function startGame({ mode, seed }) {
  cancelAi();
  const { decks, config, db } = app.data;
  const deckA = decks[Number(app.setup.myDeck)] ?? decks[0];
  const deckB = decks[Number(app.setup.aiDeck)] ?? decks[0];
  const names = mode === 'watch'
    ? [`AI·A (${deckA.name})`, `AI·B (${deckB.name})`]
    : ['You', `AI (${deckB.name})`];
  let first = 0;
  if (mode === 'play') {
    first = app.setup.first === 'you' ? 0 : app.setup.first === 'ai' ? 1 : (Math.random() < 0.5 ? 0 : 1);
  }
  app.game = createGame({
    db, config,
    decks: [expandDeck(deckA), expandDeck(deckB)],
    names,
    seed: seed || app.setup.seed.trim() || freshSeed(),
    first,
  });
  app.screen = 'game';
  app.mode = mode;
  app.humanSide = 0;
  app.pending = null;
  app.history = [];
  app.paused = false;
  app.copied = false;
  render();
  if (mode === 'watch' || app.game.state.active !== app.humanSide) scheduleAi();
}

function cancelAi() {
  if (aiTimer !== null) {
    clearTimeout(aiTimer);
    aiTimer = null;
  }
}

function aiShouldAct() {
  const g = app.game;
  if (!g || g.state.winner !== null || app.screen !== 'game') return false;
  if (app.mode === 'watch') return !app.paused;
  return g.state.active !== app.humanSide;
}

function aiStepOnce() {
  const g = app.game;
  const side = g.state.active;
  const action = chooseAction(g, side, difficultyFor());
  if (action) applyAction(g, action);
}

function scheduleAi() {
  cancelAi();
  const delay = app.mode === 'watch' ? app.speed : 550;
  aiTimer = setTimeout(() => {
    aiTimer = null;
    if (!aiShouldAct()) { render(); return; }
    aiStepOnce();
    render();
    if (aiShouldAct()) scheduleAi();
  }, delay);
}

/** Apply a human action (undoable), then hand control to the AI if needed. */
function commitHuman(action) {
  if (!isHumanTurn()) return;
  app.history.push(snapshot(app.game));
  try {
    applyAction(app.game, action);
  } catch (e) {
    // Defensive: actions come from legalActions, so this is a bug if hit.
    app.history.pop();
    flash(e.message);
    return;
  }
  app.pending = null;
  render();
  if (aiShouldAct()) scheduleAi();
}

// ---------------------------------------------------------------------------
// Handlers (wired into the UI)
// ---------------------------------------------------------------------------

const H = {
  onSetup(key, value) {
    app.setup[key] = value;
  },
  onStart: () => startGame({ mode: 'play' }),
  onWatch: () => startGame({ mode: 'watch' }),
  onOverlay(name) {
    app.overlay = name;
    render();
  },

  onHandClick(iid) {
    if (!isHumanTurn()) return;
    if (app.pending?.kind === 'play' && app.pending.iid === iid) {
      app.pending = null;
      render();
      return;
    }
    if (!app.view.playable.has(iid)) {
      const h = app.game.state.players[app.humanSide].hand.find((x) => x.iid === iid);
      if (h) {
        const d = app.game.db.get(h.cardId);
        if (d.cost > app.game.state.players[app.humanSide].mana) flash('Not enough mana.');
        else if (d.type === 'unit') flash('The board is full.');
        else flash('No valid targets.');
      }
      return;
    }
    const h = app.game.state.players[app.humanSide].hand.find((x) => x.iid === iid);
    const d = app.game.db.get(h.cardId);
    const spec = chooseSpec(d);
    if (spec) {
      const candidates = targetCandidates(app.game, app.humanSide, spec);
      if (candidates.length === 0) {
        commitHuman({ type: 'play', iid }); // unit with fizzled targeted effect
        return;
      }
      app.pending = { kind: 'play', iid, candidates };
      render();
    } else {
      commitHuman({ type: 'play', iid });
    }
  },

  onUnitClick(side, iid) {
    if (!isHumanTurn()) return;
    if (app.pending) {
      const ref = { t: 'unit', iid };
      if (app.view.targets.has(refKey(ref))) {
        const a = app.pending.kind === 'play'
          ? { type: 'play', iid: app.pending.iid, target: ref }
          : { type: 'attack', iid: app.pending.iid, target: ref };
        commitHuman(a);
      } else if (app.pending.kind === 'attack' && app.pending.iid === iid) {
        app.pending = null;
        render();
      } else {
        app.pending = null;
        render();
      }
      return;
    }
    if (side === app.humanSide && app.view.attackers.has(iid)) {
      app.pending = { kind: 'attack', iid, candidates: attackTargets(app.game, app.humanSide) };
      render();
    } else if (side === app.humanSide) {
      const u = findUnit(app.game, iid);
      if (u && u.attack === 0) flash(`${u.name} has no attack.`);
      else if (u && u.sick) flash(`${u.name} just arrived (summoning sickness).`);
      else if (u && u.attacksLeft === 0) flash(`${u.name} already attacked.`);
    }
  },

  onHeroClick(side) {
    if (!isHumanTurn() || !app.pending) return;
    const ref = { t: 'hero', side };
    if (app.view.targets.has(refKey(ref))) {
      const a = app.pending.kind === 'play'
        ? { type: 'play', iid: app.pending.iid, target: ref }
        : { type: 'attack', iid: app.pending.iid, target: ref };
      commitHuman(a);
    } else {
      app.pending = null;
      render();
    }
  },

  onCancel() {
    if (app.pending) {
      app.pending = null;
      render();
    }
  },

  onEndTurn() {
    if (!isHumanTurn()) return;
    app.pending = null;
    commitHuman({ type: 'endTurn' });
  },

  onUndo() {
    if (app.mode !== 'play' || app.history.length === 0) return;
    cancelAi();
    restore(app.game, app.history.pop());
    app.pending = null;
    render();
    if (aiShouldAct()) scheduleAi();
  },

  onRematch() {
    startGame({ mode: app.mode, seed: freshSeed() });
  },
  onReplaySeed() {
    startGame({ mode: app.mode, seed: app.game.state.seed });
  },
  onQuit() {
    cancelAi();
    app.game = null;
    app.screen = 'setup';
    app.pending = null;
    render();
  },

  // Watch-mode controls
  onPauseToggle() {
    app.paused = !app.paused;
    if (app.paused) cancelAi();
    else if (aiShouldAct()) scheduleAi();
    render();
  },
  onStep() {
    if (app.mode !== 'watch' || !app.paused || app.game.state.winner !== null) return;
    aiStepOnce();
    render();
  },
  onSpeed(ms) {
    app.speed = ms;
    if (aiShouldAct()) scheduleAi();
  },

  // Playtest tools
  onToggleTools() {
    app.toolsOpen = !app.toolsOpen;
    render();
  },
  onToggleReveal() {
    app.revealAI = !app.revealAI;
    render();
  },
  onDevAdd(side) {
    const sel = document.getElementById('dev-card');
    if (!sel || !app.game || app.game.state.winner !== null) return;
    app.history.push(snapshot(app.game));
    const ok = devAddCard(app.game, side, sel.value);
    if (!ok) {
      app.history.pop();
      flash('That hand is full.');
      return;
    }
    render();
  },
  onDevMana() {
    if (!app.game || app.game.state.winner !== null) return;
    app.history.push(snapshot(app.game));
    devRefillMana(app.game, app.humanSide);
    render();
  },
  onDevDraw() {
    if (!app.game || app.game.state.winner !== null) return;
    app.history.push(snapshot(app.game));
    devDraw(app.game, app.humanSide);
    render();
  },
  onCopyLog() {
    const text = app.game.state.log.map((l) => l.text).join('\n');
    navigator.clipboard?.writeText(text).then(() => {
      app.copied = true;
      render();
      setTimeout(() => { app.copied = false; render(); }, 1500);
    }).catch(() => flash('Clipboard unavailable.'));
  },
};

// Keyboard shortcuts.
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.key === 'Escape') {
    if (app.overlay) { app.overlay = null; render(); }
    else H.onCancel();
  } else if ((e.key === 'e' || e.key === 'E') && app.screen === 'game') {
    H.onEndTurn();
  } else if ((e.ctrlKey || e.metaKey) && e.key === 'z' && app.screen === 'game') {
    e.preventDefault();
    H.onUndo();
  }
});

// Console access for poking at the game state while playtesting.
window.bench = {
  get app() { return app; },
  get game() { return app.game; },
  legalActions: () => legalActions(app.game),
  render,
};
