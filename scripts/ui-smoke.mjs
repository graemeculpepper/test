// UI smoke test: drives the app in a real headless Chromium — loads the
// setup screen, plays several turns vs the AI (including targeting), tests
// undo and the playtest tools, opens the library, and runs a full AI-vs-AI
// game at turbo speed. Fails on any page error or console error.
//
// Optional tooling (NOT needed to play the game):
//   npm install --no-save playwright-core
//   …plus a Chromium binary (set CHROME_PATH, or a Playwright browsers dir
//   at PLAYWRIGHT_BROWSERS_PATH / /opt/pw-browsers is auto-detected).
//
// Run: node scripts/ui-smoke.mjs   (screenshots land in scripts/screenshots/)

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8123;
const SHOTS = path.join(root, 'scripts', 'screenshots');

function findChrome() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, '/opt/pw-browsers',
    path.join(process.env.HOME || '', '.cache/ms-playwright')].filter(Boolean);
  for (const r of roots) {
    if (!existsSync(r)) continue;
    for (const dir of readdirSync(r)) {
      if (!dir.startsWith('chromium')) continue;
      for (const sub of ['chrome-linux/chrome', 'chrome-linux/headless_shell']) {
        const p = path.join(r, dir, sub);
        if (existsSync(p)) return p;
      }
    }
  }
  return null;
}

let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch {
  console.error('playwright-core is not installed. Run: npm install --no-save playwright-core');
  process.exit(1);
}
const executablePath = findChrome();
if (!executablePath) {
  console.error('No Chromium found. Set CHROME_PATH to a Chrome/Chromium binary.');
  process.exit(1);
}

mkdirSync(SHOTS, { recursive: true });
const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'],
  { cwd: root, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 700));

const browser = await chromium.launch({ executablePath });
const page = await browser.newPage({ viewport: { width: 1380, height: 860 } });

const problems = [];
page.on('pageerror', (e) => problems.push(`pageerror: ${e}`));
page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });

const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const evalBench = (fn) => page.evaluate(fn);
const humanTurnOrOver = () =>
  page.waitForFunction(() => {
    const g = window.bench.game;
    return !g || g.state.winner !== null || g.state.active === window.bench.app.humanSide;
  }, null, { timeout: 30_000 });

try {
  // --- Setup screen -------------------------------------------------------
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.setup', { timeout: 10_000 });
  await shot('01-setup');

  // --- Card library -------------------------------------------------------
  await page.click('button:has-text("Card library")');
  await page.waitForSelector('.library-grid .card');
  await shot('02-library');
  await page.keyboard.press('Escape');

  // --- Start a seeded game vs the AI --------------------------------------
  await page.fill('input[type="text"]', 'smoke-seed');
  await page.click('button:has-text("Play vs AI")');
  await page.waitForSelector('.game');
  await humanTurnOrOver();
  await shot('03-game-start');

  // --- Play up to 25 human actions, letting the AI respond ----------------
  let targetedShot = false;
  for (let i = 0; i < 25; i++) {
    const over = await evalBench(() => window.bench.game.state.winner !== null);
    if (over) break;
    const act = await evalBench(() => {
      const acts = window.bench.legalActions();
      return acts.find((a) => a.type === 'play')
        || acts.find((a) => a.type === 'attack')
        || { type: 'endTurn' };
    });
    if (act.type === 'endTurn') {
      await page.click('button:has-text("End turn")');
    } else {
      const sel = act.type === 'play'
        ? `.hand .card[data-iid="${act.iid}"]`
        : `.board-row .unit[data-iid="${act.iid}"]`;
      await page.click(sel);
      // If the click opened targeting, pick the first highlighted target.
      const target = await page.$('.targetable');
      if (target) {
        if (!targetedShot) {
          await shot('04-targeting');
          targetedShot = true;
        }
        await target.click();
      }
    }
    await humanTurnOrOver();
  }
  await shot('05-midgame');

  // --- Undo ----------------------------------------------------------------
  const canUndo = await evalBench(() =>
    window.bench.game.state.winner === null && window.bench.app.history.length > 0);
  if (canUndo) {
    const before = await evalBench(() => window.bench.game.state.log.length);
    await page.click('button:has-text("Undo")');
    const after = await evalBench(() => window.bench.game.state.log.length);
    if (after >= before) problems.push(`undo did not rewind the log (${before} -> ${after})`);
  }

  // --- Playtest tools: add a card to hand ----------------------------------
  const toolsUsable = await evalBench(() => window.bench.game.state.winner === null);
  if (toolsUsable) {
    await page.click('button:has-text("Playtest tools")');
    const handBefore = await evalBench(() => window.bench.game.state.players[0].hand.length);
    if (handBefore < 10) {
      await page.selectOption('#dev-card', 'fire_bolt');
      await page.click('button:has-text("→ my hand")');
      const handAfter = await evalBench(() => window.bench.game.state.players[0].hand.length);
      if (handAfter !== handBefore + 1) problems.push(`dev add card: hand ${handBefore} -> ${handAfter}`);
    }
    await shot('06-tools');
  }

  // --- Watch mode at turbo speed to a finished game ------------------------
  await page.click('button:has-text("Quit")');
  await page.waitForSelector('.setup');
  await page.click('button:has-text("Watch AI vs AI")');
  await page.waitForSelector('.watch-controls');
  await page.selectOption('.watch-controls select', '10');
  await page.waitForFunction(() => window.bench.game.state.winner !== null, null, { timeout: 120_000 });
  await shot('07-watch-finished');
} catch (e) {
  problems.push(`script error: ${e.message}`);
  await shot('99-failure').catch(() => {});
} finally {
  await browser.close();
  server.kill();
}

if (problems.length) {
  console.error(`\nUI smoke FAILED with ${problems.length} problem(s):`);
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log(`UI smoke passed. Screenshots in ${path.relative(root, SHOTS)}/`);
