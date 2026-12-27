// Captures first-playable screenshots at phone360, phone390, and desktop,
// and verifies zero console errors and zero horizontal overflow.
// Usage: node tools/shots.mjs [outDir] [--planner | --ui-polish | --ledger]

import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const OUT = process.argv[2] || '/workspace/hunter-game/screenshots/first-playable';
fs.mkdirSync(OUT, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png'
};

// Lightweight static server following symlinks (for ./assets/pack)
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const full = path.join(ROOT, rel);
  if (!full.startsWith(ROOT)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found: ' + rel); return; }
    const ext = path.extname(full);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const BASE = `http://127.0.0.1:${port}/`;

const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/opt/google/chrome/chrome',
  args: ['--no-sandbox']
});

const sizes = {
  phone360: { viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  phone390: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  desktop:  { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 }
};

const errs = [];
let artSummary = null;

try {
  for (const [name, opt] of Object.entries(sizes)) {
    const ctx = await browser.newContext(opt);
    const p = await ctx.newPage();
    p.on('console', m => {
      if (m.type() === 'error') errs.push(`${name} console.error: ${m.text()}`);
    });
    p.on('pageerror', e => errs.push(`${name} pageerror: ${e.message}`));

    const checkOverflow = async (label) => {
      const r = await p.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth
      }));
      if (r.sw > r.iw + 1) errs.push(`${name} ${label}: horizontal overflow ${r.sw} > ${r.iw}`);
    };

    const snap = async (file, label, fullPage = true) => {
      await p.waitForTimeout(250);
      await checkOverflow(label);
      await p.screenshot({ path: path.join(OUT, `${name}-${file}`), fullPage });
      console.log('shot', `${name}-${file}`);
    };

    if (process.argv.includes('--ledger')) {

        if (name !== 'phone390') { await ctx.close(); continue; }
        await p.goto(BASE + '?autostart=1&biome=meadow&seed=1000&ff=5460&noevents=1&pause=1', { waitUntil: 'networkidle' });
        await p.waitForSelector('#ledger-panel details');
        const first = await p.evaluate(() => {
          const g=window.__game, sim=g.sim;
          for(let i=0;i<100 && sim.stage.level<2;i++) g.stepSim(sim);
          g.ui.openJournal('discoveries');
          g.ui.updateGame(sim,true);
          return {stage:sim.stage,journal:sim.memory.planner.journal};
        });
        console.log('journal',JSON.stringify(first));
        await p.getByText(/Reached stage 2: Settle/).first().evaluate(e=>e.scrollIntoView({block:'center'}));
        await snap('03-journal-stage-up.png','journal',false);

        await p.goto(BASE + '?autostart=1&biome=meadow&seed=1000&ff=12668&noevents=1&pause=1', { waitUntil: 'networkidle' });
        await p.waitForSelector('#ledger-panel details');
        const state=await p.evaluate(async()=>{
          const g=window.__game,sim=g.sim,h=sim.human,c=sim.world.camp;
          const {updateLedger}=await import('./js/ledger.js');
          // Demonstrate mixed upkeep states on the established camp.
          if(c.walls.length){c.walls[0].state='damaged';c.walls[0].hp=1;}
          const fuel=g.tuning.camp2?.torchFuelTicks||800;
          c.torches=[{x:c.x+1,y:c.y,state:'lit',fuel:Math.round(fuel*.7),maxFuel:fuel},{x:c.x-1,y:c.y,state:'lit',fuel,maxFuel:fuel}];
          h.inventory.spear=1;h.inventory.knife=1;h.inventory.axe=1;
          h.durability={...h.durability,spear:20,knife:85,axe:65};
          updateLedger(sim,true);
          g.ui.updateGame(sim,true);
          return {stage:sim.stage.level,alive:h.alive,ledger:document.querySelector('#ledger-panel').innerText};
        });
        console.log(JSON.stringify(state));
        await p.locator('#ledger-panel .ledger-detail summary').click();
        await p.locator('#ledger-panel').evaluate(e=>e.scrollIntoView({block:'center'}));
        await snap('01-camp-ledger.png','ledger',false);
        await p.locator('#ledger-panel > details > summary').click();
        const collapsed=await p.locator('#ledger-panel > details').evaluate(e=>!e.open);
        if(!collapsed)errs.push('ledger did not collapse');
        await p.locator('#ledger-panel > details > summary').click();

        await p.locator('#ledger-panel > details > summary').click();
        await p.locator('#stage-panel > details > summary').click();
        await p.evaluate(()=>{const g=window.__game;g.ui.updateGame(g.sim,true);});
        await p.locator('#stage-panel').evaluate(e=>e.scrollIntoView({block:'center'}));
        await snap('02-stage-locked.png','stages',false);
        const visible=await p.evaluate(()=>{
          const b=document.querySelector('.stage-badge').getBoundingClientRect();
          return {top:b.top,bottom:b.bottom,height:innerHeight,badge:document.querySelector('.stage-badge').textContent};
        });
        console.log('badge',visible);
        await p.locator('.stage-badge').evaluate(e=>e.scrollIntoView({block:'center'}));
        await snap('02a-stage-badge.png','stage-badge',false);

        await ctx.close();continue;

    }

    if (process.argv.includes('--ui-polish')) {
      if (name !== 'phone390') { await ctx.close(); continue; }
      await p.goto(BASE, { waitUntil: 'networkidle' });
      await p.waitForSelector('#seed-random');
      const seeds = await p.evaluate(() => {
        const input = document.querySelector('#seed-input');
        const before = input.value;
        document.querySelector('#seed-random').click();
        const first = input.value;
        document.querySelector('#seed-random').click();
        return { before, first, second: input.value };
      });
      console.log('seeds', seeds);
      if (seeds.before === seeds.first || seeds.first === seeds.second || !Number.isInteger(Number(seeds.second))) errs.push('random seed button failed');
      await p.locator('.seed-row').evaluate(e => e.scrollIntoView({ block: 'center' }));
      await snap('01-seed-picker.png', 'seed-picker', false);
      await p.locator('[data-act="birth"]').click();
      await p.waitForSelector('#needs-grid');
      const startedSeed = await p.evaluate(() => window.__game.sim.seed);
      if (String(startedSeed) !== seeds.second) errs.push('game did not start with the randomized seed: ' + startedSeed);

      for (const [biome, file] of [['uplands', '02-temperature-cold.png'], ['meadow', '03-temperature-mild.png']]) {
        await p.goto(BASE + '?autostart=1&biome=' + biome + '&seed=1000&noevents=1&pause=1', { waitUntil: 'networkidle' });
        await p.waitForSelector('#needs-grid .need-temp');
        const state = await p.evaluate(async (biome) => {
          const g = window.__game, sim = g.sim, h = sim.human;
          const { tempAtTile } = await import('./js/sim.js');
          for (let i = 0; i < 2400 && h.alive; i++) {
            const c = tempAtTile(sim, h.x, h.y);
            if (biome === 'uplands' ? (c <= 1 && c >= -8) : (c >= 10 && c <= 22)) break;
            g.stepSim(sim);
          }
          h.inventory = { ...h.inventory, spear: 1, knife: 1, axe: 1, waterskin: 1, flint: 1, stick: 3, meat_raw: 1 };
          h.waterskinWater = 2;
          h.durability = { ...(h.durability || {}), spear: 94, knife: 83, axe: 60 };
          g.ui.updateGame(sim, true);
          const row = document.querySelector('.need-temp .need-label-row');
          const grid = document.querySelector('#needs-grid').getBoundingClientRect();
          const parts = [...row.children].map(e => e.getBoundingClientRect());
          return {
            text: document.querySelector('.need-temp').innerText.replace(/\s+/g, ' '),
            overlap: parts[0].right > parts[1].left + 0.5,
            inside: parts.every(r => r.left >= grid.left && r.right <= grid.right),
            inventory: [...document.querySelectorAll('#inv-strip .inv-tag')].map(e => e.innerText.replace(/\s+/g, ' ').trim())
          };
        }, biome);
        console.log(biome, state);
        if (state.overlap || !state.inside) errs.push(name + ' temperature label does not fit');
        await p.locator('#needs-grid').scrollIntoViewIfNeeded();
        await snap(file, 'temperature-' + biome, false);
        if (biome === 'meadow') {
          await p.locator('#inv-strip').scrollIntoViewIfNeeded();
          await snap('04-inventory.png', 'inventory', false);
        }
      }
      await ctx.close();
      continue;
    }

    if (process.argv.includes('--planner')) {
      if (name !== 'phone390') { await ctx.close(); continue; }
      await p.goto(BASE + '?autostart=1&biome=meadow&seed=1000&ff=2600&noevents=1&pause=1', { waitUntil: 'networkidle' });
      await p.waitForSelector('#plan-panel');
      const state = await p.evaluate(async () => {
        const g = window.__game;
        const { generatePlan } = await import('./js/planner.js');
        const sim = g.sim;
        // Find a moment where the human is working on a planned task.
        for (let i = 0; i < 1200 && sim.human.alive; i++) {
          if (sim.human.plan && /^Task \d\/\d: /.test(sim.human.thought) && sim.human.plan.tasks.some(t => t.status === 'done')) break;
          g.stepSim(sim);
        }
        if (!sim.human.plan || !/^Task \d\/\d: /.test(sim.human.thought)) {
          generatePlan(sim, 'screenshot');
          for (let i = 0; i < 200 && sim.human.alive; i++) {
            g.stepSim(sim);
            if (/^Task \d\/\d: /.test(sim.human.thought)) break;
          }
        }
        g.ui.updateGame(sim, true);
        return { thought: sim.human.thought, day: sim.day, alive: sim.human.alive };
      });
      console.log('planner state', state);
      await p.locator('#plan-panel').scrollIntoViewIfNeeded();
      await snap('01-plan-checklist.png', 'plan-checklist', false);
      await p.locator('.suggest-chips').scrollIntoViewIfNeeded();
      await p.evaluate(() => window.scrollBy(0, 180));
      await snap('02-suggestion-chips.png', 'suggestion-chips', false);
      await p.evaluate(() => window.scrollTo(0, 0));
      await snap('03-thinking-bubble.png', 'thinking-bubble', false);

      const declined = await p.evaluate(async () => {
        const g = window.__game, sim = g.sim;
        const { recordObservation } = await import('./js/memory.js');
        recordObservation(sim.memory, { subject: 'spear', relation: 'vs', object: 'boar', success: false, value: -0.8, tick: sim.tick, intelligence: sim.human.stats.intelligence, tuning: g.tuning });
        const res = g.suggestTask(sim, 'hunt', { roll: 0 });
        g.ui.openJournal('discoveries');
        g.ui.updateGame(sim, true);
        return res;
      });
      console.log('declined', declined);
      await snap('04-journal-declined.png', 'journal-declined', false);
      await ctx.close();
      continue;
    }

    // 1. Gene setup screen
    await p.goto(BASE, { waitUntil: 'networkidle' });
    await p.waitForSelector('.setup-wrap');
    if (!artSummary) {
      artSummary = await p.evaluate(() => ({
        realCount: window.__game.art.listRealKeys().length,
        placeholders: window.__game.art.listPlaceholderKeys()
      }));
    }
    await snap('01-setup.png', 'setup');

    // 2. World by day (temperate, fast-forwarded so it has spear & learned beliefs)
    await p.goto(`${BASE}?autostart=1&climate=temperate&seed=1037&ff=3600&noevents=1&pause=1&tab=knowledge`, { waitUntil: 'networkidle' });
    await p.waitForSelector('#world-canvas');
    await snap('02-day-world.png', 'day-world');

    // 3. Cold climate in snow at night with campfire glowing
    await p.goto(`${BASE}?autostart=1&climate=cold&seed=1000&ff=1400&weather=snow&night=1&noevents=1&pause=1&tab=nudges`, { waitUntil: 'networkidle' });
    await p.waitForSelector('#world-canvas');
    await snap('03-cold-snow-night.png', 'cold-snow-night');

    // 4. Knowledge panel focused (after ~2.5 days of learning)
    await p.goto(`${BASE}?autostart=1&climate=temperate&seed=1074&ff=4200&noevents=1&pause=1&tab=knowledge`, { waitUntil: 'networkidle' });
    await p.waitForSelector('.belief-card');
    await snap('04-knowledge.png', 'knowledge');

    // 5. Multiple-choice event modal
    await p.goto(`${BASE}?autostart=1&climate=temperate&seed=1037&ff=1800&event=1&pause=1`, { waitUntil: 'networkidle' });
    await p.waitForSelector('.modal-card');
    await snap('05-event.png', 'event', false);

    // 6. Death summary modal
    await p.goto(`${BASE}?autostart=1&climate=cold&seed=1037&kill=1&noevents=1&pause=1`, { waitUntil: 'networkidle' });
    await p.waitForSelector('.death-card');
    await snap('06-death.png', 'death', false);

    await ctx.close();
  }
} finally {
  await browser.close();
  server.close();
}

console.log('\n=== ART SUMMARY ===');
console.log(JSON.stringify(artSummary, null, 2));
if (errs.length) {
  console.error('\n=== ERRORS ===');
  for (const e of errs) console.error(' ', e);
  process.exit(1);
}
console.log('\nAll screenshots captured cleanly with 0 errors and 0 horizontal overflow.');
