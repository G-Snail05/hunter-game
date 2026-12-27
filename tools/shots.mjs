// Captures first-playable screenshots at phone360, phone390, and desktop,
// and verifies zero console errors and zero horizontal overflow.
// Usage: node tools/shots.mjs [outDir] [--planner | --ui-polish | --ledger | --combat]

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

    if (process.argv.includes('--combat')) {
      if (name !== 'phone390') { await ctx.close(); continue; }
      await p.goto(BASE, { waitUntil: 'networkidle' });
      await p.locator('[data-gene="speed"]').first().scrollIntoViewIfNeeded();
      await snap('01-setup-speed.png', 'setup', false);
      await p.goto(BASE + '?autostart=1&biome=meadow&seed=1000&noevents=1&pause=1&zoom=1.5', { waitUntil: 'networkidle' });

      const scenes = ['barehanded', 'knife', 'spear', 'axe', 'hammer', 'throw', 'flight', 'ground', 'retreat', 'fire', 'dodge', 'art-up-iron-axe', 'art-down-obsidian-knife', 'art-left-iron-spear', 'art-dressed-up-knife-stab', 'art-up-throw', 'art-down-dodge'];
      let n = 2;
      for (const scene of scenes) {
        const info = await p.evaluate(async (scene) => {
          const g = window.__game, sim = g.sim, h = sim.human, w = sim.world;
          const C = await import('./js/combat.js');
          const W = await import('./js/world.js');
          const cx = 24, cy = 18;
          for (let y = cy - 5; y <= cy + 5; y++) for (let x = cx - 6; x <= cx + 6; x++) {
            w.tiles[y * w.width + x] = W.TILE.GRASS;
            w.props[y * w.width + x] = null;
          }
          w.animals = []; w.items = []; w.plants = []; w.fires = []; w.projectiles = []; w.combatFx = [];
          sim.popups = [];
          h.x = cx + 0.5; h.y = cy + 0.5; h.facing = 'right'; h.pose = 'idle';
          h.combatAnim = null; h.heldTorchUntil = 0; h.actionCooldown = 0; h.dodgeTick = null;
          h.inventory = {}; h.durability = {}; h.recoverables = []; h.wearingClothing = false; h.knifeSwings = 0;
          g.camera.follow();
          const wolf = W.spawnAnimal(w, 'wolf', g.tuning.animals.wolf, sim.rng, { x: h.x + (scene === 'spear' ? 1.7 : 1.2), y: h.y });
          wolf.facing = 'left';
          if (['barehanded', 'knife', 'spear', 'axe', 'hammer'].includes(scene)) {
            if (scene !== 'barehanded') h.inventory[scene] = 1;
            C.beginSwing(sim, scene, wolf);
            C.addHitFx(sim, wolf, scene, 10);
            sim.tick += 2;
          } else if (scene === 'throw' || scene === 'flight' || scene === 'ground') {
            wolf.x = h.x + 4;
            h.inventory.spear = 1;
            const chance = sim.rng.chance;
            sim.rng.chance = () => true;
            C.throwSpear(sim, wolf, 'spear');
            sim.rng.chance = chance;
            const pr = w.projectiles[0];
            if (scene === 'throw') {
              w.projectiles = [];
            } else if (scene === 'flight') {
              pr.pending = false;
              pr.x = h.x + 2; pr.y = h.y;
              sim.tick += 3;
            } else {
              w.projectiles = [];
              h.combatAnim = null;
              C.dropRecoverable(sim, 'spear', h.x + 2, h.y + 0.5, { durability: 92, thrown: true });
              C.dropRecoverable(sim, 'spear_iron', h.x + 2.8, h.y + 1.2, { durability: 92, thrown: true });
              C.dropRecoverable(sim, 'arrow', h.x + 3, h.y - 0.6, { fromArrow: true });
              C.dropRecoverable(sim, 'stick', h.x + 1.2, h.y + 1.3, { fromArrow: true });
            }
          } else if (scene === 'retreat') {
            h.inventory.spear = 1;
            wolf.x = h.x + 2;
            wolf.hp = 5;
            C.checkWolfRetreat(sim, wolf, 'spear');
            wolf.facing = 'right';
          } else if (scene.startsWith('art-')) {
            const specs = {
              'art-up-iron-axe': ['axe_iron', 0, -1.3, false],
              'art-down-obsidian-knife': ['knife_obsidian', 0, 1.1, false],
              'art-left-iron-spear': ['spear_iron', -1.7, 0, false],
              'art-dressed-up-knife-stab': ['knife', 0, -1.1, true],
              'art-up-throw': ['spear_iron', 0, -3.5, false],
              'art-down-dodge': ['knife', 0, 1.2, true]
            };
            const [weapon, dx, dy, dressed] = specs[scene];
            h.wearingClothing = dressed;
            h.inventory[weapon] = 1;
            wolf.x = h.x + dx; wolf.y = h.y + dy;
            wolf.facing = dx < 0 ? 'right' : 'left';
            if (scene === 'art-up-throw') {
              C.throwSpear(sim, wolf, weapon);
              sim.tick += 2;
              const pr = w.projectiles[0];
              C.releasePendingSpear(sim, pr);
              pr.y = h.y - 1.7;
            } else if (scene === 'art-down-dodge') {
              const chance = sim.rng.chance;
              sim.rng.chance = () => true;
              C.tryDodge(sim, wolf);
              sim.rng.chance = chance;
              sim.tick += 1;
            } else {
              h.knifeSwings = scene.includes('stab') ? 1 : 0;
              C.beginSwing(sim, weapon, wolf);
              C.addHitFx(sim, wolf, weapon, 10);
              sim.tick += 2;
            }
          } else if (scene === 'dodge') {
            const chance = sim.rng.chance;
            sim.rng.chance = () => true;
            C.tryDodge(sim, wolf);
            sim.rng.chance = chance;
            sim.tick += 1;
          } else if (scene === 'fire') {
            w.fires.push({ id: 99000, x: h.x - 1, y: h.y + 0.3, ttl: 1000 });
            h.heldTorchUntil = sim.tick + 500;
            wolf.x = h.x + 2.6;
            wolf.state = 'flee';
            wolf.facing = 'right';
          }
          g.ui.updateGame(sim, true);
          return { scene, alive: h.alive };
        }, scene);
        await p.locator('canvas').first().scrollIntoViewIfNeeded();
        await snap(String(n++).padStart(2, '0') + '-' + scene + '.png', scene, false);
        if (!info.alive) errs.push('combat screenshot: human is not alive');
      }
      await p.evaluate(() => { const g = window.__game; g.ui.openJournal('stats'); g.ui.updateGame(g.sim, true); });
      await snap(String(n++).padStart(2, '0') + '-journal-stats.png', 'journal', false);
      await p.locator('[data-jact="close"]').click();
      const variants = await p.evaluate(async () => {
        const g = window.__game, sim = g.sim, h = sim.human, w = sim.world;
        const W = await import('./js/world.js');
        const A = await import('./js/animal-combat.js');
        w.animals = []; w.fires = []; w.projectiles = []; w.combatFx = [];
        sim.popups = [];
        h.combatAnim = null; h.pose = 'idle'; h.inventory = { spear: 1 };
        const pick = variant => {
          for (let i = 0; i < 500; i++) {
            const a = W.spawnAnimal(w, 'wolf', g.tuning.animals.wolf, sim.rng, { x: h.x, y: h.y });
            w.animals.pop();
            if (a.combat.variant === variant && (variant === 'small' ? a.combat.roll < 0.12 : a.combat.roll > 0.88)) return a;
          }
          throw new Error('no wolf variant ' + variant);
        };
        const small = pick('small'), large = pick('large');
        small.x = h.x - 1.7; small.y = h.y - 0.7; small.facing = 'right'; small.state = 'idle';
        large.x = h.x + 1.8; large.y = h.y - 0.7; large.facing = 'left'; large.state = 'idle';
        w.animals.push(small, large);
        for (const a of w.animals) {
          sim.popups.push({ x: a.x, y: a.y - 1.15, text: A.animalName(a, g.tuning.animals.wolf), color: '#fff4d6', ttl: 28 });
        }
        const M = await import('./js/memory.js');
        M.markSeen(sim.memory, 'animals', 'wolf', sim.tick);
        g.camera.follow();
        g.ui.updateGame(sim, true);
        return w.animals.map(a => ({ name: A.animalName(a, g.tuning.animals.wolf), ...a.combat }));
      });
      console.log(JSON.stringify(variants));
      await p.locator('canvas').first().scrollIntoViewIfNeeded();
      await snap(String(n++).padStart(2, '0') + '-wolf-variants.png', 'wolf variants', false);
      await p.evaluate(async () => {
        const g = window.__game, sim = g.sim, h = sim.human, w = sim.world;
        const W = await import('./js/world.js');
        const A = await import('./js/animal-combat.js');
        w.animals = []; sim.popups = [];
        const kinds = ['rabbit', 'deer', 'boar', 'bear', 'chicken'];
        kinds.forEach((kind, i) => {
          const a = W.spawnAnimal(w, kind, g.tuning.animals[kind], sim.rng, {
            x: h.x + (i % 2 === 0 ? -1.8 : 1.8),
            y: h.y - 1.5 + Math.floor(i / 2) * 1.5
          });
          a.state = 'idle';
          sim.popups.push({ x: a.x, y: a.y - 1.0, text: A.animalName(a, g.tuning.animals[kind]), color: '#fff4d6', ttl: 28 });
        });
        g.ui.updateGame(sim, true);
      });
      await snap(String(n++).padStart(2, '0') + '-animal-species.png', 'animal species', false);
      await p.evaluate(async () => {
        const g = window.__game, sim = g.sim, h = sim.human, w = sim.world;
        const W = await import('./js/world.js');
        w.animals = []; sim.popups = [];
        for (const variant of ['small', 'large']) {
          for (let i = 0; i < 500; i++) {
            const a = W.spawnAnimal(w, 'wolf', g.tuning.animals.wolf, sim.rng, { x: h.x + (variant === 'small' ? -1.7 : 1.8), y: h.y });
            if (a.combat.variant === variant) break;
            w.animals.pop();
          }
        }
        g.ui.updateGame(sim, true);
        g.ui.openJournal('animals');
        g.ui.updateGame(sim, true);
      });
      await p.locator('[data-jentry="wolf"]').click();
      await p.getByText('Combat Traits', { exact: true }).evaluate(e => e.scrollIntoView({ block: 'center' }));
      await snap(String(n++).padStart(2, '0') + '-journal-wolf-variants.png', 'journal wolf variants', false);
      await ctx.close();
      continue;
    }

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
