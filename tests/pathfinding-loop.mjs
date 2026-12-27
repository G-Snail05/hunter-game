// Pathfinding regression for G's report: the human walks toward a destination,
// meets an animal, flees, walks back, and repeats.
// Seeded setup: human, a berry target beyond an animal, the animal in between.
// Extended to 48x36 big map with both standard and long-range (24-tile) corridors.
import { loadTuning } from '../js/tuning.js';
import { createSim, stepSim } from '../js/sim.js';
import { recordObservation } from '../js/memory.js';

export const LOOP_SEEDS = [1, 2, 3, 7, 11, 42, 1000];
export const LOOP_ANIMALS = ['boar', 'bear', 'wolf'];
export const MAX_TICKS = 250;
export const BIG_MAX_TICKS = 340;
export const MAX_FLIPS = 4;

export function setupLoop(tuning, { seed = 7, animal = 'boar', span = 8 } = {}) {
  const sim = createSim({ seed, biome: 'meadow', tuning, enableEvents: false });
  const W = sim.world;
  const cx = Math.floor(W.width / 2);
  const cyTile = Math.floor(W.height / 2);
  const halfSpan = Math.floor(span / 2);
  const hx = Math.max(5, cx - halfSpan);
  const px = Math.min(W.width - 6, cx + halfSpan);
  // Clear an interior arena well inside the mountain/water border rings so layout is consistent per seed.
  for (let y = cyTile - 6; y <= cyTile + 6; y++) {
    for (let x = hx - 2; x <= px + 2; x++) {
      W.tiles[y * W.width + x] = 'grass';
    }
  }
  const cy = cyTile + 0.5;
  W.animals = []; W.items = []; W.plants = []; W.fires = [];
  const h = sim.human;
  h.x = hx + 0.5; h.y = cy; h.prevX = h.x; h.prevY = h.y;
  h.needs.hunger = 30;
  h.needs.thirst = 95; h.needs.sleep = 95; h.needs.stamina = 95;
  h.inventory.spear = 1;
  // Learned the spear is a bad idea against this animal, so it wants the berries, not a fight.
  for (let i = 0; i < 3; i++) {
    recordObservation(sim.memory, { subject: 'spear', relation: 'vs', object: animal, success: false, value: -0.8, tick: 0, intelligence: 5, tuning });
  }
  const ax = cx + 0.5;
  const a = {
    id: W.nextId++, kind: animal, x: ax, y: cy, vx: 0, vy: 0, facing: 'left',
    hp: tuning.animals[animal].hp, maxHp: tuning.animals[animal].hp, alive: true, deadAtTick: 0,
    state: 'idle', targetX: ax, targetY: cy, stateTimer: 1e9, attackCooldown: 0, frozen: true
  };
  W.animals.push(a);
  const p = { id: W.nextId++, kind: 'berry_good', x: px + 0.5, y: cy, available: true, regrowAt: 0 };
  W.plants.push(p);
  return { sim, animal: a, plant: p };
}

export function runLoop(tuning, opts = {}, maxTicks = MAX_TICKS) {
  const { sim, animal, plant } = setupLoop(tuning, opts);
  let flips = 0, prev = null, reachedAt = null, abandons = 0, lastAbandon = null;
  const frozenX = animal.x, frozenY = animal.y;
  const xs = [];
  for (let t = 0; t < maxTicks; t++) {
    stepSim(sim);
    if (animal.frozen) { animal.x = frozenX; animal.y = frozenY; animal.state = 'idle'; }
    const type = sim.human.action?.type || 'none';
    const mode = type === 'flee' ? 'flee' : 'approach';
    if (prev && mode !== prev) flips++;
    prev = mode;
    const ab = sim.human.abandoned;
    if (ab && ab !== lastAbandon) { lastAbandon = ab; abandons++; }
    if (t % 10 === 0) xs.push((type[0] || '-') + ':' + sim.human.x.toFixed(1) + ',' + sim.human.y.toFixed(1));
    if (!plant.available) { reachedAt = sim.tick; break; }
    if (!sim.human.alive) break;
  }
  return { seed: opts.seed ?? 7, animal: opts.animal ?? 'boar', span: opts.span ?? 8, flips, reachedAt, abandons, alive: sim.human.alive, trail: xs.join(' ') };
}

export function loopPassed(r) {
  const finished = r.reachedAt !== null || r.abandons === 1;
  return finished && r.flips <= MAX_FLIPS && r.abandons <= 1;
}

if (typeof process !== 'undefined' && process.argv[1] && import.meta.url === 'file://' + process.argv[1]) {
  const tuning = await loadTuning();
  let bad = 0;
  const t0 = performance.now();
  for (const animal of LOOP_ANIMALS) {
    for (const seed of LOOP_SEEDS) {
      const r = runLoop(tuning, { seed, animal, span: 8 }, MAX_TICKS);
      const ok = loopPassed(r);
      if (!ok) bad++;
      console.log((ok ? 'PASS' : 'FAIL') + ' [8-tile] ' + animal + ' seed ' + seed + ' flips ' + r.flips + ' reachedAt ' + r.reachedAt + ' abandons ' + r.abandons);
    }
  }
  // Extended big-map 48x36 long-distance corridor (22 tiles across the grid)
  for (const animal of LOOP_ANIMALS) {
    for (const seed of [1, 7, 42, 1000]) {
      const r = runLoop(tuning, { seed, animal, span: 22 }, BIG_MAX_TICKS);
      const ok = loopPassed(r);
      if (!ok) bad++;
      console.log((ok ? 'PASS' : 'FAIL') + ' [big-map 22-tile] ' + animal + ' seed ' + seed + ' flips ' + r.flips + ' reachedAt ' + r.reachedAt + ' abandons ' + r.abandons);
    }
  }
  const elapsed = (performance.now() - t0).toFixed(1);
  console.log((bad ? bad + ' loop cases failed' : 'all loop cases passed') + ' (' + elapsed + ' ms)');
  if (bad) process.exit(1);
}
