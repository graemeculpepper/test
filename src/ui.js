// Presentational layer: builds the DOM from app state and wires events to
// the handler callbacks supplied by main.js. No game mutation happens here.

import { cardText, KEYWORDS } from './data.js';

export const refKey = (ref) =>
  ref.t === 'hero' ? `hero:${ref.side}` : `unit:${ref.iid}`;

/** Tiny element builder. */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') node.value = v;
    else if (k === 'checked') node.checked = true;
    else if (k === 'disabled') node.disabled = true;
    else if (k === 'selected') node.selected = true;
    else node.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const KEYWORD_ICONS = { guard: '🛡️', shield: '✨', deadly: '☠️', lifesteal: '🩸', swift: '⚡' };

export function renderApp(root, app, H) {
  const screen = app.screen === 'setup' ? setupScreen(app, H) : gameScreen(app, H);
  const layers = [screen];
  if (app.overlay === 'library') layers.push(libraryOverlay(app, H));
  if (app.flash) layers.push(el('div', { class: 'flash' }, app.flash));
  root.replaceChildren(...layers);
  const logEl = root.querySelector('.log-entries');
  if (logEl) logEl.scrollTop = logEl.scrollHeight;
}

// ---------------------------------------------------------------------------
// Setup screen
// ---------------------------------------------------------------------------

function setupScreen(app, H) {
  const { decks } = app.data;
  const { errors, warnings } = app.data.validation;
  const s = app.setup;

  const deckOptions = (selected) =>
    decks.map((d, i) => el('option', { value: i, selected: i === Number(selected) }, d.name));

  const field = (label, input) => el('label', { class: 'field' }, el('span', {}, label), input);

  return el('div', { class: 'setup' },
    el('h1', {}, 'TCG Playtest Bench'),
    el('p', { class: 'tagline' },
      'Playtest your work-in-progress card game against an AI. Edit ',
      el('code', {}, 'data/cards.json'), ', ', el('code', {}, 'data/decks.json'),
      ' and ', el('code', {}, 'data/config.json'), ' to make it yours.'),

    errors.length > 0 && el('div', { class: 'banner error' },
      el('strong', {}, 'Data errors (fix to play):'),
      el('ul', {}, errors.map((e) => el('li', {}, e)))),
    warnings.length > 0 && el('div', { class: 'banner warn' },
      el('strong', {}, 'Warnings:'),
      el('ul', {}, warnings.map((w) => el('li', {}, w)))),

    el('div', { class: 'setup-grid' },
      field('Your deck', el('select', { onchange: (e) => H.onSetup('myDeck', e.target.value) }, deckOptions(s.myDeck))),
      field('AI deck', el('select', { onchange: (e) => H.onSetup('aiDeck', e.target.value) }, deckOptions(s.aiDeck))),
      field('AI difficulty', el('select', { onchange: (e) => H.onSetup('difficulty', e.target.value) },
        ['easy', 'normal', 'hard'].map((d) => el('option', { value: d, selected: d === s.difficulty }, d)))),
      field('First player', el('select', { onchange: (e) => H.onSetup('first', e.target.value) },
        [['you', 'You'], ['ai', 'AI'], ['random', 'Random']].map(([v, t]) =>
          el('option', { value: v, selected: v === s.first }, t)))),
      field('Seed (optional, for reproducible games)',
        el('input', { type: 'text', placeholder: 'leave blank for random', value: s.seed,
          oninput: (e) => H.onSetup('seed', e.target.value) })),
    ),

    el('div', { class: 'setup-buttons' },
      el('button', { class: 'btn primary big', disabled: errors.length > 0, onclick: H.onStart }, '⚔️ Play vs AI'),
      el('button', { class: 'btn big', disabled: errors.length > 0, onclick: H.onWatch }, '👁 Watch AI vs AI'),
      el('button', { class: 'btn big', onclick: () => H.onOverlay('library') }, '📚 Card library'),
    ),

    el('p', { class: 'setup-footnote' },
      'In game: click a card to play it, click a unit then a target to attack. ',
      'Esc cancels targeting · E ends turn · Ctrl+Z undoes.'),
  );
}

// ---------------------------------------------------------------------------
// Cards & units
// ---------------------------------------------------------------------------

export function cardEl(def, db, opts = {}) {
  const classes = ['card', def.type, opts.playable && 'playable', opts.selected && 'selected', opts.small && 'small']
    .filter(Boolean).join(' ');
  return el('div', { class: classes, 'data-iid': opts.iid, onclick: opts.onclick, title: `${def.name} — ${cardText(def, db) || 'No abilities.'}` },
    el('div', { class: 'cost' }, def.cost),
    el('div', { class: 'card-name' }, def.name),
    el('div', { class: 'card-text' }, cardText(def, db)),
    def.type === 'unit'
      ? el('div', { class: 'stats' }, el('span', { class: 'atk' }, def.attack), el('span', { class: 'hp' }, def.health))
      : el('div', { class: 'stats spell-tag' }, 'spell'),
  );
}

function unitEl(u, app, H, side) {
  const v = app.view;
  const key = `unit:${u.iid}`;
  const pendingSel = app.pending && app.pending.iid === u.iid && app.pending.kind === 'attack';
  const classes = ['unit',
    u.guard && 'guard', u.shield && 'has-shield', u.sick && 'sick',
    v.attackers.has(u.iid) && 'can-attack',
    v.targets.has(key) && 'targetable',
    pendingSel && 'selected',
    app.pending && !v.targets.has(key) && !pendingSel && 'dimmed',
  ].filter(Boolean).join(' ');

  const badges = ['guard', 'shield', 'deadly', 'lifesteal']
    .filter((k) => u[k])
    .map((k) => el('span', { class: 'badge', title: KEYWORDS[k] }, KEYWORD_ICONS[k]));

  const def = app.game.db.get(u.cardId);
  return el('div', { class: classes, 'data-iid': u.iid, onclick: () => H.onUnitClick(side, u.iid),
      title: `${u.name} — ${cardText(def, app.game.db) || 'No abilities.'}` },
    el('div', { class: 'u-name' }, u.name),
    el('div', { class: 'u-badges' }, badges),
    el('div', { class: 'u-stats' },
      el('span', { class: `atk ${u.attack > def.attack ? 'buffed' : ''}` }, u.attack),
      el('span', { class: `hp ${u.health < u.maxHealth ? 'hurt' : u.maxHealth > def.health ? 'buffed' : ''}` }, u.health)),
  );
}

// ---------------------------------------------------------------------------
// Game screen
// ---------------------------------------------------------------------------

function manaEl(p, config) {
  const dots = [];
  const shown = Math.min(config.maxMana, 10);
  for (let i = 0; i < shown; i++) {
    dots.push(el('span', { class: `mana-dot ${i < p.mana ? 'full' : i < p.manaCap ? 'spent' : 'locked'}` }));
  }
  return el('div', { class: 'mana', title: `${p.mana} of ${p.manaCap} mana available` },
    el('span', { class: 'mana-num' }, `${p.mana}/${p.manaCap}`), dots);
}

function heroEl(app, H, side) {
  const g = app.game;
  const p = g.state.players[side];
  const key = `hero:${side}`;
  const targetable = app.view.targets.has(key);
  const classes = ['hero', targetable && 'targetable', app.pending && !targetable && 'dimmed'].filter(Boolean).join(' ');
  return el('div', { class: classes, 'data-side': side, onclick: () => H.onHeroClick(side) },
    el('div', { class: 'hero-portrait' }, side === app.humanSide && app.mode === 'play' ? '🧙' : '🤖'),
    el('div', { class: 'hero-info' },
      el('div', { class: 'hero-name' }, p.name, g.state.active === side ? ' ⬅' : ''),
      el('div', { class: 'hero-life' }, `❤️ ${p.life}`),
      el('div', { class: 'hero-deck' }, `🂠 ${p.deck.length} in deck`,
        p.deck.length === 0 && g.config.fatigue ? ` · fatigue ${p.fatigue + 1} next draw` : ''),
    ),
    manaEl(p, g.config));
}

function handEl(app, H, side, faceUp) {
  const g = app.game;
  const p = g.state.players[side];
  if (!faceUp) {
    return el('div', { class: 'hand backs' },
      p.hand.map(() => el('div', { class: 'card-back' })),
      el('span', { class: 'hand-count' }, `${p.hand.length} card${p.hand.length === 1 ? '' : 's'}`));
  }
  return el('div', { class: 'hand' },
    p.hand.map((h) => {
      const def = g.db.get(h.cardId);
      const playable = app.view.playable.has(h.iid);
      const selected = app.pending?.kind === 'play' && app.pending.iid === h.iid;
      return cardEl(def, g.db, {
        playable, selected, small: true, iid: h.iid,
        onclick: () => H.onHandClick(h.iid),
      });
    }));
}

function boardEl(app, H, side) {
  const p = app.game.state.players[side];
  return el('div', { class: 'board-row' },
    p.board.length === 0 ? el('span', { class: 'board-empty' }, '· · ·') : null,
    p.board.map((u) => unitEl(u, app, H, side)));
}

function logEl(app) {
  // In watch mode, color side A like "you" so the two AIs stay readable.
  const human = app.mode === 'play' ? app.humanSide : 0;
  return el('aside', { class: 'log' },
    el('div', { class: 'log-title' }, 'Game log'),
    el('div', { class: 'log-entries' },
      app.game.state.log.map((l) => {
        const cls = l.text.startsWith('— Turn') ? 'log-turn'
          : l.side === null ? 'log-neutral'
          : l.side === human ? 'log-you' : 'log-foe';
        return el('div', { class: `log-line ${cls}` }, l.text);
      })));
}

function toolsPanel(app, H) {
  const g = app.game;
  const cards = [...g.db.values()].slice().sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
  if (!app.toolsOpen) {
    return el('div', { class: 'tools collapsed' },
      el('button', { class: 'btn small', onclick: () => H.onToggleTools() }, '🔧 Playtest tools'));
  }
  return el('div', { class: 'tools' },
    el('div', { class: 'tools-head' },
      el('strong', {}, '🔧 Playtest tools'),
      el('button', { class: 'btn small', onclick: () => H.onToggleTools() }, '✕')),
    el('div', { class: 'tools-row' }, `Seed: ${g.state.seed}`),
    el('div', { class: 'tools-row' },
      el('select', { id: 'dev-card' },
        cards.map((c) => el('option', { value: c.id }, `${c.cost}· ${c.name}${c.token ? ' (token)' : ''}`))),
      el('button', { class: 'btn small', onclick: () => H.onDevAdd(app.humanSide) }, '→ my hand'),
      el('button', { class: 'btn small', onclick: () => H.onDevAdd(1 - app.humanSide) }, '→ AI hand')),
    el('div', { class: 'tools-row' },
      el('button', { class: 'btn small', onclick: H.onDevMana }, 'Refill my mana'),
      el('button', { class: 'btn small', onclick: H.onDevDraw }, 'Draw a card')),
    el('div', { class: 'tools-row' },
      el('label', { class: 'check' },
        el('input', { type: 'checkbox', checked: app.revealAI, onchange: H.onToggleReveal }),
        ' Reveal AI hand')),
    el('div', { class: 'tools-row' },
      el('button', { class: 'btn small', onclick: H.onReplaySeed }, 'Replay same seed'),
      el('button', { class: 'btn small', onclick: H.onCopyLog }, app.copied ? 'Copied!' : 'Copy log')),
  );
}

function watchControls(app, H) {
  return el('div', { class: 'watch-controls' },
    el('button', { class: 'btn', onclick: H.onPauseToggle }, app.paused ? '▶ Resume' : '⏸ Pause'),
    el('button', { class: 'btn', disabled: !app.paused, onclick: H.onStep }, '⏭ Step'),
    el('select', { onchange: (e) => H.onSpeed(Number(e.target.value)) },
      [['900', 'Slow'], ['450', 'Normal'], ['120', 'Fast'], ['10', 'Turbo']].map(([v, t]) =>
        el('option', { value: v, selected: Number(v) === app.speed }, t))),
    el('span', { class: 'watch-label' }, 'AI vs AI'),
  );
}

function gameOverOverlay(app, H) {
  const g = app.game;
  const w = g.state.winner;
  let headline;
  if (w === 'draw') headline = 'Draw!';
  else if (app.mode === 'watch') headline = `${g.state.players[w].name} wins!`;
  else headline = w === app.humanSide ? '🏆 You win!' : '💀 The AI wins!';
  return el('div', { class: 'overlay' },
    el('div', { class: 'dialog' },
      el('h2', {}, headline),
      el('p', {}, `Finished on turn ${g.state.turn}. Seed: ${g.state.seed}`),
      el('div', { class: 'dialog-buttons' },
        el('button', { class: 'btn primary', onclick: H.onRematch }, 'Rematch (new seed)'),
        el('button', { class: 'btn', onclick: H.onReplaySeed }, 'Replay same seed'),
        el('button', { class: 'btn', onclick: H.onQuit }, 'Back to setup'))));
}

function gameScreen(app, H) {
  const g = app.game;
  const human = app.mode === 'play' ? app.humanSide : 0;
  const top = 1 - human;
  const humanActing = app.mode === 'play' && g.state.active === app.humanSide && g.state.winner === null;
  const aiThinking = app.mode === 'play' && g.state.active !== app.humanSide && g.state.winner === null;

  return el('div', { class: 'game' },
    el('div', { class: 'table', onclick: (e) => { if (e.target.classList.contains('table') || e.target.classList.contains('board-row')) H.onCancel(); } },
      el('div', { class: 'opp-zone' },
        heroEl(app, H, top),
        handEl(app, H, top, app.mode === 'watch' || app.revealAI)),
      boardEl(app, H, top),
      el('div', { class: 'midline' },
        app.pending
          ? el('span', { class: 'hint' }, app.pending.kind === 'attack' ? 'Choose a target to attack (Esc to cancel)' : 'Choose a target (Esc to cancel)')
          : aiThinking ? el('span', { class: 'hint' }, '🤖 AI is thinking…') : el('span', { class: 'hint dim' }, `Turn ${g.state.turn}`)),
      boardEl(app, H, human),
      el('div', { class: 'my-zone' },
        heroEl(app, H, human),
        handEl(app, H, human, true)),
      el('div', { class: 'action-bar' },
        el('button', { class: 'btn', onclick: H.onQuit }, 'Quit'),
        el('button', { class: 'btn', onclick: () => H.onOverlay('library') }, '📚'),
        app.mode === 'play'
          ? [
              el('button', { class: 'btn', onclick: H.onRematch }, 'New game'),
              el('button', { class: 'btn', disabled: app.history.length === 0, onclick: H.onUndo }, '↩ Undo'),
              el('button', { class: 'btn primary', disabled: !humanActing, onclick: H.onEndTurn }, 'End turn (E)'),
            ]
          : watchControls(app, H),
      ),
    ),
    logEl(app),
    app.mode === 'play' ? toolsPanel(app, H) : null,
    g.state.winner !== null ? gameOverOverlay(app, H) : null,
  );
}

// ---------------------------------------------------------------------------
// Card library overlay
// ---------------------------------------------------------------------------

function libraryOverlay(app, H) {
  const db = app.data.db;
  const all = [...db.values()].sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
  const main = all.filter((c) => !c.token);
  const tokens = all.filter((c) => c.token);
  return el('div', { class: 'overlay scroll', onclick: (e) => { if (e.target.classList.contains('overlay')) H.onOverlay(null); } },
    el('div', { class: 'dialog wide' },
      el('div', { class: 'dialog-head' },
        el('h2', {}, '📚 Card library'),
        el('button', { class: 'btn', onclick: () => H.onOverlay(null) }, '✕ Close')),
      el('div', { class: 'glossary' },
        Object.entries(KEYWORDS).map(([k, txt]) =>
          el('div', { class: 'glossary-item' }, el('strong', {}, `${KEYWORD_ICONS[k]} `), txt))),
      el('div', { class: 'library-grid' }, main.map((c) => cardEl(c, db))),
      tokens.length > 0 && el('h3', {}, 'Tokens'),
      el('div', { class: 'library-grid' }, tokens.map((c) => cardEl(c, db))),
    ));
}
