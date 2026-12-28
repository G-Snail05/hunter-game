// Night fuel regression: the hunter fetches sticks, returns to camp and lights or refuels the fire.
import assert from 'node:assert/strict';
import { createSim, stepSim, gatherPerceptions } from '../js/sim.js';
import { TILE, spawnAnimal } from '../js/world.js';
import { recordDiscovery } from '../js/memory.js';
import { generatePlan, isUrgent } from '../js/planner.js';
import { decideAction } from '../js/ai.js';
import { createRng } from '../js/rng.js';
import { loadTuning } from '../js/tuning.js';

export function setupNightFuel(tuning, opts = {}) {
  const {
    seed = 1000, biome = 'uplands', intel = 2, temp = 40, tent = true,
    progress = 0.85, lowFire = false, inventory = { flint: 1 },
    sticks = [[7, 0], [8, 1], [7, -1]], known = true
  } = opts;
  const T = structuredClone(tuning);
  if (!opts.allowFailure) {
    T.crafting.minSuccess = 1;
    T.crafting.maxSuccess = 1;
  }
  const sim = createSim({ seed, biome, genes: { intelligence: intel }, tuning: T, enableEvents: false });
  const h = sim.human, w = sim.world;
  w.tiles.fill(TILE.GRASS); w.props.fill(null);
  w.animals = []; w.items = []; w.plants = []; w.fires = [];
  h.stats.intelligence = intel;
  sim.tick = Math.round(T.sim.dayLengthTicks * (progress - 0.25));
  sim.dayProgress = progress;
  sim.isNight = progress < 0.22 || progress > 0.78;
  w.camp = { x: 24.5, y: 18.5, setTick: 0, establishedDay: 1, tent: tent ? { x: 23.5, y: 18.5 } : null, bed: null, nightsSurvived: 0, walls: [], torches: [] };
  h.x = h.prevX = 27.5; h.y = h.prevY = 18.5;
  h.inventory = { ...inventory };
  Object.assign(h.needs, { hunger: 90, thirst: 90, sleep: 90, stamina: 90, temp });
  if (known) recordDiscovery(sim.memory, 'fire', 'Fire', 0, 1);
  if (lowFire) w.fires.push({ id: w.nextId++, x: 24.5, y: 18.5, ttl: 300, isCampFire: true });
  for (const [dx, dy] of sticks) w.items.push({ id: w.nextId++, kind: 'stick', x: 24.5 + dx, y: 18.5 + dy });
  generatePlan(sim, 'test');
  return sim;
}

const campFire = sim => sim.world.fires.find(f => Math.hypot(f.x - sim.world.camp.x, f.y - sim.world.camp.y) <= 1.6);

export function runNightFuel(tuning, opts = {}, ticks = 300) {
  const sim = setupNightFuel(tuning, opts);
  const h = sim.human;
  let last = null, flips = 0, reversals = 0, allFlips = 0, allLast = null;
  let gathered = false, completedAt = null;
  const sequence = [];
  for (let i = 0; i < ticks && h.alive; i++) {
    stepSim(sim);
    const a = h.action;
    if ((h.inventory.stick || 0) > 0) gathered = true;
    if (a) {
      const label = a.type + (a.itemKind ? ':' + a.itemKind : '') + (a.recipeId ? ':' + a.recipeId : '');
      if (sequence[sequence.length - 1] !== label) sequence.push(label);
      const fuelGather = (a.type === 'gather' && (a.itemKind === 'stick' || a.itemKind === 'flint')) || a.type === 'chop';
      if (fuelGather || a.type === 'return_camp') {
        const k = fuelGather ? 'gather' : 'return_camp';
        if (last && last !== k) {
          flips++;
          if (k === 'gather') reversals++;
        }
        last = k;
      }
      if (a.type === 'gather' || a.type === 'return_camp') {
        if (allLast && allLast !== a.type) allFlips++;
        allLast = a.type;
      }
    }
    const f = campFire(sim);
    if (completedAt === null && gathered && f && (!opts.lowFire || f.ttl > 300)) completedAt = i;
  }
  const c = sim.world.camp;
  return {
    sim, flips, reversals, allFlips, gathered, completedAt, sequence,
    fire: Boolean(campFire(sim)),
    campDist: Math.hypot(h.x - c.x, h.y - c.y)
  };
}

export const REPRO_CASES = [
  { name: 'uplands night, tent', opts: {} },
  { name: 'meadow night', opts: { biome: 'meadow', tent: false, temp: 60 } },
  { name: 'woodland dusk', opts: { biome: 'woodland', tent: false, temp: 50, progress: 0.73 } },
  { name: 'medium intelligence', opts: { biome: 'meadow', intel: 5, tent: false, temp: 50 } },
  { name: 'high intelligence', opts: { biome: 'woodland', intel: 9, tent: false, temp: 60 } },
  { name: 'low fire', opts: { biome: 'meadow', lowFire: true, tent: false, temp: 45 } }
];

function startRun(tuning, opts = {}) {
  const sim = setupNightFuel(tuning, opts);
  for (let i = 0; i < 5; i++) stepSim(sim);
  assert.equal(sim.human.fuelRun?.phase, 'gather', 'fuel run should start');
  return sim;
}

function nextDecision(sim) {
  const n = sim.tuning.sim.decisionIntervalTicks;
  do { stepSim(sim); } while (sim.tick % n !== 0);
}

export async function registerNightFuelTests(test, tuning) {
  const { campHasWarmth, prepareFuelRun } = await import('../js/fuel.js');

  for (const { name, opts } of REPRO_CASES) {
    test('Night fuel: gathers, returns and ' + (opts.lowFire ? 'refuels' : 'lights') + ' without oscillating (' + name + ')', () => {
      const r = runNightFuel(tuning, opts);
      const detail = JSON.stringify({ flips: r.flips, reversals: r.reversals, sequence: r.sequence });
      assert.ok(r.gathered, detail);
      assert.ok(r.completedAt !== null && r.fire, detail);
      assert.equal(r.reversals, 0, detail);
      assert.ok(r.flips <= 1, detail);
      assert.ok(r.campDist <= tuning.camp.radius, detail + ' distance ' + r.campDist);
    });
  }

  test('Night fuel: gathering is urgent and dusk return is suppressed while fuel is missing', () => {
    const sim = setupNightFuel(tuning, { temp: 60 });
    const fuel = prepareFuelRun(sim);
    const inputs = { ...gatherPerceptions(sim), weather: 'clear', fuel };
    const d = decideAction(inputs, sim.memory, sim.tuning, createRng(1));
    const stick = d.candidates.find(c => c.type === 'gather' && c.itemKind === 'stick');
    assert.ok(stick && isUrgent(stick, inputs, sim.tuning));
    const back = { type: 'return_camp' };
    assert.equal(isUrgent(back, inputs, sim.tuning), false);
    assert.equal(d.candidates.some(c => c.type === 'return_camp'), false);
    assert.equal(isUrgent(back, { ...inputs, fuel: null }, sim.tuning), true);

    const cold = { ...inputs, needs: { ...inputs.needs, temp: 25 } };
    const dc = decideAction(cold, sim.memory, sim.tuning, createRng(1));
    const coldStick = dc.candidates.find(c => c.type === 'gather' && c.itemKind === 'stick');
    assert.ok(coldStick.needWeight > stick.needWeight);
  });

  test('Night fuel: commits until enough sticks and uses a single stick if it is the only one', () => {
    const sim = startRun(tuning);
    let sawOne = false;
    for (let i = 0; i < 60; i++) {
      stepSim(sim);
      if ((sim.human.inventory.stick || 0) === 1 && !campFire(sim)) {
        sawOne = true;
        assert.equal(sim.human.fuelRun?.phase, 'gather');
      }
      if ((sim.human.inventory.stick || 0) >= 2) break;
    }
    assert.ok(sawOne);
    assert.equal(sim.human.inventory.stick, 2);
    const single = runNightFuel(tuning, { sticks: [[6, 0]] });
    assert.ok(single.fire, JSON.stringify(single.sequence));
    assert.equal(single.reversals, 0);
  });

  test('Night fuel: respects the tunable safe radius', () => {
    const sim = setupNightFuel(tuning, { sticks: [[11, 0], [12, 0]] });
    stepSim(sim);
    assert.ok(!sim.human.fuelRun);
    const T = structuredClone(tuning);
    T.fuelRun = { ...T.fuelRun, safeRadius: 4 };
    const s2 = setupNightFuel(T, { sticks: [[6, 0]] });
    stepSim(s2);
    assert.ok(!s2.human.fuelRun);
    const s3 = setupNightFuel(tuning, { sticks: [[6, 0]] });
    stepSim(s3);
    assert.ok(s3.human.fuelRun);
  });

  test('Night fuel: camp warmth requires a lit fire, tent, or all materials to light a fire', () => {
    const sim = setupNightFuel(tuning, { tent: false });
    const base = gatherPerceptions(sim);
    const T = structuredClone(tuning);
    T.recipes.fire.inputs.stick = 2;
    assert.equal(campHasWarmth({ ...base, inventory: { stick: 1, flint: 1 } }, T), false);
    assert.equal(campHasWarmth({ ...base, inventory: { stick: 2, flint: 1 } }, T), true);
    assert.equal(campHasWarmth({ ...base, inventory: { stick: 2 } }, T), false);
    assert.equal(campHasWarmth({ ...base, inventory: {}, campFireLit: true }, T), true);
    assert.equal(campHasWarmth({ ...base, inventory: {}, camp: { ...base.camp, tent: { x: 23.5, y: 18.5 } } }, T), true);

    // A low burning fire needs two sticks before the hunter considers it supplied.
    const low = setupNightFuel(tuning, { lowFire: true, inventory: { stick: 1, flint: 1 } });
    stepSim(low);
    assert.equal(low.human.fuelRun?.phase, 'gather');
  });

  test('Night fuel: abandons for low health, critical cold near warmth, or leaving the leash', () => {
    const a = startRun(tuning);
    a.human.needs.health = 20;
    nextDecision(a);
    assert.ok(!a.human.fuelRun);
    assert.equal(a.human.lastFuelExit?.reason, 'low health');

    const b = startRun(tuning);
    b.human.needs.temp = 12;
    b.world.fires.push({ id: b.world.nextId++, x: b.human.x, y: b.human.y + 1, ttl: 1800 });
    nextDecision(b);
    assert.ok(!b.human.fuelRun);
    assert.equal(b.human.lastFuelExit?.reason, 'critical temperature');
    assert.equal(b.human.action?.type, 'warm');

    const c = startRun(tuning);
    c.human.x = c.human.prevX = c.world.camp.x + tuning.fuelRun.leashRadius + 1;
    nextDecision(c);
    assert.ok(!c.human.fuelRun);
    assert.equal(c.human.lastFuelExit?.reason, 'beyond leash');
    assert.equal(c.human.action?.type, 'return_camp');
  });

  test('Night fuel: flees or fights when a predator threatens the run', () => {
    const sim = startRun(tuning);
    const h = sim.human;
    const wolf = spawnAnimal(sim.world, 'wolf', sim.tuning.animals.wolf, sim.rng, { x: h.x + 1.5, y: h.y });
    wolf.state = 'hunt';
    nextDecision(sim);
    assert.ok(['flee', 'fight'].includes(h.action?.type), 'action was ' + h.action?.type);
  });
}
