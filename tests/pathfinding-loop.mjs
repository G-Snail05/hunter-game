// Pathfinding regression for G's report: the human walks toward a destination,
// meets an animal, flees, walks back, and repeats.
// Seeded setup: human, a berry target beyond an animal, the animal in between.
import { loadTuning } from '../js/tuning.js';
import { createSim, stepSim } from '../js/sim.js';
import { recordObservation } from '../js/memory.js';

export const LOOP_SEEDS = [1, 2, 3, 7, 11, 42, 1000];
export const LOOP_ANIMALS = ['boar', 'bear', 'wolf'];
export const MAX_TICKS = 200;
export const MAX_FLIPS = 4;

export function setupLoop(tuning, { seed = 7, animal = 'boar' } = {}) {
  const sim = createSim({ seed, climate: 'temperate', tuning, enableEvents: false });
  const W = sim.world;
  // Clear a fixed corridor so the layout is the same shape for every seed.
  for (let y = 3; y <= 7; y++) for (let x = 2; x <= 12; x++) W.tiles[y * W.width + x] = 'grass';
  const cy = 5.5;
  W.animals = []; W.items = []; W.plants = []; W.fires = [];
  const h = sim.human;
  h.x = 2.5; h.y = cy; h.prevX = h.x; h.prevY = h.y;
  h.needs.hunger = 30;
  h.needs.thirst = 95; h.needs.sleep = 95; h.needs.stamina = 95;
  h.inventory.spear = 1;
  // It has learned the spear is a bad idea against this animal, so it wants the berries, not a fight.
  for (let i = 0; i < 3; i++) {
    recordObservation(sim.memory, { subject: 'spear', relation: 'vs', object: animal, success: false, value: -0.8, tick: 0, intelligence: 5, tuning });
  }
  const a = {
    id: W.nextId++, kind: animal, x: 6.5, y: cy, vx: 0, vy: 0, facing: 'left',
    hp: tuning.animals[animal].hp, maxHp: tuning.animals[animal].hp, alive: true, deadAtTick: 0,
    state: 'idle', targetX: 6.5, targetY: cy, stateTimer: 1e9, attackCooldown: 0, frozen: true
  };
  W.animals.push(a);
  const p = { id: W.nextId++, kind: 'berry_good', x: 10.5, y: cy, available: true, regrowAt: 0 };
  W.plants.push(p);
  return { sim, animal: a, plant: p };
}

export function runLoop(tuning, opts = {}, maxTicks = MAX_TICKS) {
  const { sim, animal, plant } = setupLoop(tuning, opts);
  let flips = 0, prev = null, reachedAt = null, abandons = 0, lastAbandon = null;
  const xs = [];
  for (let t = 0; t < maxTicks; t++) {
    stepSim(sim);
    if (animal.frozen) { animal.x = animal.targetX; animal.y = animal.targetY; animal.state = 'idle'; }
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
  return { seed: opts.seed ?? 7, animal: opts.animal ?? 'boar', flips, reachedAt, abandons, alive: sim.human.alive, trail: xs.join(' ') };
}

export function loopPassed(r) {
  const finished = r.reachedAt !== null || r.abandons === 1;
  return finished && r.flips <= MAX_FLIPS && r.abandons <= 1;
}

if (typeof process !== 'undefined' && process.argv[1] && import.meta.url === 'file://' + process.argv[1]) {
  const tuning = await loadTuning();
  let bad = 0;
  for (const animal of LOOP_ANIMALS) {
    for (const seed of LOOP_SEEDS) {
      const r = runLoop(tuning, { seed, animal });
      const ok = loopPassed(r);
      if (!ok) bad++;
      console.log((ok ? 'PASS' : 'FAIL') + ' ' + animal + ' seed ' + seed + ' flips ' + r.flips + ' reachedAt ' + r.reachedAt + ' abandons ' + r.abandons + ' trail ' + r.trail);
    }
  }
  console.log(bad ? bad + ' loop cases failed' : 'all loop cases passed');
  if (bad) process.exit(1);
}
