
// 390px phone screenshots for the mastery branch: journal with a mastered entry, Records view.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const OUT = process.argv[2] || '/workspace/hunter-game/screenshots/mastery';
fs.mkdirSync(OUT, { recursive: true });
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '') || 'index.html';
  const full = path.join(ROOT, rel);
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:' + server.address().port + '/';
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/opt/google/chrome/chrome', args: ['--no-sandbox'] });
const errs = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  p.on('console', m => { if (m.type() === 'error') errs.push('console.error: ' + m.text()); });
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  const overflow = async (label) => {
    const r = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    if (r.sw > r.iw + 1) errs.push(label + ': horizontal overflow ' + r.sw + ' > ' + r.iw);
  };
  const shot = async (file, label) => { await p.waitForTimeout(300); await overflow(label); await p.screenshot({ path: path.join(OUT, file) }); console.log('shot', file); };

  // Start screen with the Records button, empty records.
  await p.goto(BASE, { waitUntil: 'networkidle' });
  await p.evaluate(() => { try { localStorage.clear(); } catch {} });
  await p.reload({ waitUntil: 'networkidle' });
  await p.locator('[data-act="records"]').scrollIntoViewIfNeeded();
  await shot('01-start-records-button.png', 'start');
  await p.locator('[data-act="records"]').click();
  await p.waitForSelector('.records-card');
  await shot('02-records-empty.png', 'records-empty');
  await p.locator('[data-ract="close"]').click();

  // Play a meadow run, letting the UI record mastery as it happens.
  await p.goto(BASE + '?autostart=1&biome=meadow&seed=1000&ff=40&noevents=1&pause=1', { waitUntil: 'networkidle' });
  await p.waitForSelector('#world-canvas');
  const info = await p.evaluate(async () => {
    const g = window.__game, sim = g.sim;
    const dayLen = g.tuning.sim.dayLengthTicks;
    for (let t = 0; t < dayLen * 30 && sim.human.alive; t++) {
      if (sim.activeEvent) continue;
      g.stepSim(sim);
      g.ui.updateGame(sim, false);
    }
    g.ui.updateGame(sim, true);
    if (sim.deathSummary) document.querySelector('#modal-slot').innerHTML = '';
    const mastered = Object.values(sim.memory.beliefs).filter(b => b.mastered).map(b => b.key + ' d' + b.masteredDay);
    return { day: sim.day, alive: sim.human.alive, mastered, log: sim.log.filter(e => /Master/.test(e.text)).map(e => 'D' + e.day + ' ' + e.text), records: localStorage.getItem('hunterGame.needRecords.v1') };
  });
  console.log(JSON.stringify(info, null, 1));

  await p.evaluate(() => { window.__game.ui.openJournal('discoveries'); window.__game.ui.updateGame(window.__game.sim, true); });
  await p.waitForSelector('.j-belief-row');
  await p.evaluate(() => { const el = document.querySelector('.j-belief-row.is-mastered'); if (el) el.scrollIntoView({ block: 'center' }); });
  const badges = await p.evaluate(() => [...document.querySelectorAll('.j-belief-row.is-mastered')].map(r => r.innerText.replace(/\s+/g, ' ')));
  console.log('mastered rows', badges);
  if (!badges.length) errs.push('no mastered row in journal');
  await shot('03-journal-mastered.png', 'journal');

  // Log tab soon after a mastery, so the entry is still in the log.
  await p.goto(BASE + '?autostart=1&biome=meadow&seed=1000&noevents=1&pause=1', { waitUntil: 'networkidle' });
  await p.evaluate(() => {
    const g = window.__game, sim = g.sim;
    for (let t = 0; t < 1200 * 30 && sim.human.alive; t++) {
      g.stepSim(sim);
      g.ui.updateGame(sim, false);
      if (sim.log.some(e => /Mastered/.test(e.text)) && sim.tick % 1 === 0 && sim.log.findIndex(e => /Mastered/.test(e.text)) >= 0 && t > 0) {
        if (!sim._logShotUntil) sim._logShotUntil = sim.tick + 400;
        if (sim.tick >= sim._logShotUntil) break;
      }
    }
    g.ui.closeJournal();
    g.ui.setActiveTab('log');
    g.ui.updateGame(sim, true);
    if (sim.deathSummary) document.querySelector('#modal-slot').innerHTML = '';
  });
  await p.locator('#tab-body').scrollIntoViewIfNeeded();
  const logHas = await p.evaluate(() => document.querySelector('#tab-body').innerText.includes('Mastered'));
  console.log('log shows mastered:', logHas);
  await shot('04-log-mastered.png', 'log');

  // Records from the journal link.
  await p.evaluate(() => { window.__game.ui.openJournal('discoveries'); window.__game.ui.updateGame(window.__game.sim, true); });
  await p.locator('[data-jact="records"]').scrollIntoViewIfNeeded();
  await p.locator('[data-jact="records"]').click();
  await p.waitForSelector('.records-card');
  console.log('records text:', (await p.locator('.records-card').innerText()).replace(/\n+/g, ' | '));
  await shot('05-records-journal.png', 'records');

  // Records persist on the start screen of a new life.
  await p.goto(BASE, { waitUntil: 'networkidle' });
  await p.locator('[data-act="records"]').click();
  await p.waitForSelector('.records-card');
  await shot('06-records-start-screen.png', 'records-start');
  await ctx.close();
} finally {
  await browser.close();
  server.close();
}
if (errs.length) { console.error('ERRORS', errs); process.exit(1); }
console.log('clean');
