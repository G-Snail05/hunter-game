// Planner tests, registered by tests/run.mjs.
import assert from 'node:assert/strict';
import { createSim, stepSim, gatherPerceptions, suggestTask } from '../js/sim.js';
import { decideAction } from '../js/ai.js';
import { createRng } from '../js/rng.js';
import { recordObservation } from '../js/memory.js';
import {
  generatePlan, computeStock, updatePlanner, applyPlannerDecision, currentTask, suggestionsLeft
} from '../js/planner.js';
import { measureDither } from '../tools/dither.mjs';

export function registerPlannerTests(test, tuning) {
  function make(intel = 8, biome = 'meadow') {
    const sim = createSim({ seed: 1000, biome, genes: { intelligence: intel }, tuning, enableEvents: false });
    const h = sim.human;
    sim.world.animals = [];
    sim.world.items = [];
    sim.world.plants = [];
    h.needs.hunger = 90; h.needs.thirst = 90; h.needs.sleep = 90; h.needs.stamina = 90; h.needs.temp = 60;
    return sim;
  }
  function addCamp(sim) {
    const h = sim.human;
    sim.world.camp = {
      x: h.x, y: h.y, setTick: 0, establishedDay: 1, markerPos: { x: h.x, y: h.y },
      tent: null, bed: null, nightsSurvived: 0, walls: [], torches: [],
      basket: { x: h.x, y: h.y, items: {} }
    };
    return sim.world.camp;
  }
  function decide(sim) {
    const inputs = gatherPerceptions(sim);
    const d = decideAction(inputs, sim.memory, tuning, createRng(7));
    const chosen = applyPlannerDecision(sim, d, inputs);
    return { chosen, trace: d.trace, candidates: d.candidates };
  }
  function item(sim, kind, dx, dy = 0) {
    const h = sim.human;
    const it = { id: sim.world.nextId++, kind, x: h.x + dx, y: h.y + dy };
    sim.world.items.push(it);
    return it;
  }
  function animal(sim, kind, dx) {
    const h = sim.human;
    const a = {
      id: sim.world.nextId++, kind, x: h.x + dx, y: h.y, vx: 0, vy: 0, facing: 'left',
      hp: tuning.animals[kind].hp, maxHp: tuning.animals[kind].hp, alive: true,
      state: 'idle', targetX: h.x + dx, targetY: h.y, stateTimer: 1e9, attackCooldown: 0
    };
    sim.world.animals.push(a);
    return a;
  }
  function custom(sim, tasks) {
    sim.human.plan = {
      day: sim.day, createdTick: sim.tick, reason: 'test', tier: 'high', horizon: 'today',
      tasks, currentId: tasks[0].id, interrupted: null, detour: null, foodDays: 0
    };
    tasks[0].status = 'active';
    return tasks[0];
  }
  function gather(id, kind, min = 2) {
    return {
      id, kind: 'gather', label: 'Gather ' + kind, cond: { type: 'stock', item: kind, min },
      status: 'pending', items: [kind], recipes: [], actions: [], workTicks: 0, activeTicks: 0, createdTick: 0
    };
  }

  test('Planner generates 2-4 daily tasks from stock, tool wear and camp needs, and checks them off', () => {
    const sim = make(8);
    const h = sim.human;
    addCamp(sim);
    h.inventory = { spear: 1, knife: 1, flint: 1, stick: 0 };
    h.durability = { spear: 40, knife: 100 };
    h.inventory.meat_dried = 4;
    sim.stage.level = 3; // walls unlock in the Fortify stage
    const p = generatePlan(sim, 'test');
    assert.ok(p.tasks.length >= 2 && p.tasks.length <= 4);
    assert.ok(p.tasks.some(t => t.kind === 'repair' && t.toolId === 'spear'), 'worn spear should be planned for repair');
    assert.ok(p.tasks.some(t => t.kind === 'walls'), 'camp with open wall slots should plan walls');
    assert.ok(!p.tasks.some(t => t.kind === 'hunt'), 'well-fed human should not plan a food hunt');

    const t = custom(sim, [gather('a', 'fibre', 1), gather('b', 'stone', 1)]);
    h.inventory.fibre = 1;
    sim.tick = 5;
    updatePlanner(sim);
    assert.equal(t.status, 'done');
    assert.equal(currentTask(sim).id, 'b');
  });

  test('Planner counts carried, basket and rack food and lowers hunting when food is abundant', () => {
    const sim = make(8);
    const h = sim.human;
    const c = addCamp(sim);
    h.inventory = { spear: 1, meat_cooked: 1 };
    const one = computeStock(sim);
    c.basket.items = { meat_cooked: 1, hide: 10 };
    c.rack = { x: c.x, y: c.y, slots: [{ kind: 'meat_dried' }] };
    const all = computeStock(sim);
    assert.ok(all.foodDays > one.foodDays);
    assert.equal(all.stock.hide, 10);

    const deer = animal(sim, 'deer', 6);
    const hunt = () => {
      const inputs = gatherPerceptions(sim);
      return decideAction(inputs, sim.memory, tuning, createRng(3)).candidates.find(x => x.type === 'hunt' && x.targetId === deer.id);
    };
    const rich = hunt();
    h.inventory.meat_cooked = 0;
    c.basket.items = { hide: 10 };
    c.rack.slots = [];
    const poor = hunt();
    assert.ok(rich.needWeight < poor.needWeight * 0.5, 'abundant hunt ' + rich.needWeight + ' vs scarce ' + poor.needWeight);
    assert.ok(rich.abundanceReduced);

    // Plenty of hides: no extra hide-driven hunting.
    h.inventory.meat_cooked = 0;
    c.basket.items = {};
    const noHides = hunt();
    c.basket.items = { hide: 10 };
    const manyHides = hunt();
    assert.ok(manyHides.needWeight <= noHides.needWeight);

    // Close, easy prey remains worth taking.
    c.basket.items = { meat_cooked: 4, hide: 10 };
    deer.x = h.x + 1.5;
    const close = hunt();
    assert.ok(!close.abundanceReduced);
  });

  test('Planner interrupts for urgent needs and resumes the same task afterwards', () => {
    const sim = make(8);
    const h = sim.human;
    const st = item(sim, 'stone', 3);
    const t = custom(sim, [gather('a', 'stone', 2), gather('b', 'fibre', 1)]);
    let d = decide(sim);
    assert.equal(d.chosen.type, 'gather');
    assert.equal(d.chosen.targetId, st.id);
    h.action = d.chosen;

    h.needs.thirst = 5;
    d = decide(sim);
    assert.equal(d.chosen.type, 'drink');
    assert.equal(d.trace.plan.interruptedBy, 'drink');
    assert.equal(t.status, 'active');
    h.action = d.chosen;

    h.needs.thirst = 90;
    d = decide(sim);
    assert.equal(d.chosen.type, 'gather');
    assert.equal(d.chosen.targetId, st.id);
    assert.equal(d.trace.plan.resumed, true);
    assert.equal(d.trace.plan.task.id, 'a');
    assert.ok(d.trace.plan.hysteresis);

    const wolf = animal(sim, 'wolf', 1.5);
    wolf.state = 'hunt';
    h.inventory.spear = 1;
    d = decide(sim);
    assert.equal(d.chosen.type, 'fight');
    const second = animal(sim, 'wolf', -1.5);
    second.state = 'hunt';
    d = decide(sim);
    assert.equal(d.chosen.type, 'flee');
  });

  test('Planner hysteresis keeps the current action unless a rival wins by a clear margin', () => {
    const sim = make(8);
    const h = sim.human;
    const a = item(sim, 'stone', 2);
    const b = item(sim, 'stone', -2);
    custom(sim, [gather('a', 'stone', 3)]);
    const mk = (id, total) => ({ type: 'gather', targetId: id, itemKind: 'stone', targetPos: { x: h.x, y: h.y }, label: 'Pick up Stone', total });
    const run = (ta, tb) => {
      const ca = mk(a.id, ta), cb = mk(b.id, tb);
      const candidates = [ca, cb].sort((x, y) => y.total - x.total);
      return applyPlannerDecision(sim, { chosen: candidates[0], trace: {}, candidates }, gatherPerceptions(sim));
    };
    h.action = mk(a.id, 0.3);
    assert.equal(run(0.30, 0.36).targetId, a.id);
    assert.equal(run(0.30, 0.70).targetId, b.id);
  });

  test('Planner reduces goal switches compared with the reactive AI', () => {
    const off = structuredClone(tuning);
    off.planner.enabled = false;
    const opts = { seeds: [1000], biomes: ['meadow', 'woodland'], days: 2 };
    const before = measureDither(off, opts);
    const after = measureDither(tuning, opts);
    assert.ok(after.switchesPerHour < before.switchesPerHour,
      'expected fewer switches, before ' + before.switchesPerHour + ' after ' + after.switchesPerHour);
  });

  test('Planner bundles plan-relevant items along the route', () => {
    const sim = make(8);
    const h = sim.human;
    const far = item(sim, 'stone', 5);
    const near = item(sim, 'fibre', 1.5, 0.2);
    custom(sim, [gather('a', 'stone', 2), gather('b', 'fibre', 1)]);
    const d = decide(sim);
    assert.equal(d.chosen.type, 'gather');
    assert.equal(d.chosen.targetId, near.id);
    assert.equal(d.trace.plan.bundled, 'fibre');
    assert.ok(far);
  });

  test('Player suggestions go to the top, are limited per day, and can be declined with a journal reason', () => {
    const sim = make(8);
    const h = sim.human;
    addCamp(sim);
    generatePlan(sim, 'test');
    const r = suggestTask(sim, 'fibre', { roll: 0.99 });
    assert.equal(r.ok, true);
    assert.equal(h.plan.tasks[0].id, r.task.id);
    assert.equal(currentTask(sim).id, r.task.id);
    assert.equal(suggestionsLeft(sim), tuning.planner.suggestionsPerDay - 1);

    // Survival still overrides a suggestion.
    h.needs.thirst = 5;
    assert.equal(decide(sim).chosen.type, 'drink');
    h.needs.thirst = 90;

    recordObservation(sim.memory, { subject: 'spear', relation: 'vs', object: 'boar', success: false, value: -0.8, tick: 0, intelligence: 8, tuning });
    const no = suggestTask(sim, 'hunt', { roll: 0 });
    assert.equal(no.declined, true);
    assert.ok(sim.memory.planner.journal.some(j => /Declined suggestion to hunt: .*boar/.test(j.text)));
    assert.equal(currentTask(sim).id, r.task.id);

    assert.equal(suggestTask(sim, 'wood').ok, false);
    sim.day += 1;
    assert.equal(suggestionsLeft(sim), tuning.planner.suggestionsPerDay);
  });

  test('Planner is gated by intelligence', () => {
    const low = make(2), mid = make(5), high = make(8);
    assert.equal(low.human.plan, null);
    assert.equal(gatherPerceptions(low).stock, null);
    assert.equal(mid.human.plan.tier, 'mid');
    assert.equal(high.human.plan.tier, 'high');
    assert.ok(high.human.plan.tasks.length > mid.human.plan.tasks.length);
    assert.ok(computeStock(high).desiredFoodDays > computeStock(mid).desiredFoodDays);
    assert.ok(high.human.plan.tasks.some(t => t.kind === 'craft' && t.items.length > 0), 'high intelligence pre-gathers for crafts');

    for (const sim of [low, mid]) {
      sim.human.inventory = { spear: 1, meat_dried: 4 };
    }
    const la = animal(low, 'deer', 6), ma = animal(mid, 'deer', 6);
    const lh = decideAction(gatherPerceptions(low), low.memory, tuning, createRng(1)).candidates.find(c => c.targetId === la.id && c.type === 'hunt');
    const mh = decideAction(gatherPerceptions(mid), mid.memory, tuning, createRng(1)).candidates.find(c => c.targetId === ma.id && c.type === 'hunt');
    assert.ok(!lh.abundanceReduced);
    assert.ok(mh.abundanceReduced);

    // Low intelligence still accepts a player suggestion.
    const r = suggestTask(low, 'wood', { roll: 0.99 });
    assert.equal(r.ok, true);
    assert.equal(currentTask(low).id, r.task.id);
  });

  test('Planner learns food reserves from near-starvation and spoilage', () => {
    const sim = make(8);
    const m = sim.memory.planner;
    const start = m.foodBuffer;
    m.skippedHuntTick = sim.tick;
    sim.human.needs.hunger = 10;
    updatePlanner(sim);
    assert.ok(m.foodBuffer > start);
    const raised = m.foodBuffer;
    sim.human.needs.hunger = 80;
    sim.spoilCount = (sim.spoilCount || 0) + 1;
    updatePlanner(sim);
    assert.ok(m.foodBuffer < raised);
    assert.ok(sim.memory.beliefs['food|store|surplus']);
  });

  test('Planner writes its plan and task into the simulation trace and thinking text', () => {
    const sim = createSim({ seed: 1000, biome: 'meadow', genes: { intelligence: 8 }, tuning, enableEvents: false });
    let seen = false;
    for (let i = 0; i < 100; i++) {
      stepSim(sim);
      if (/^Task \d\/\d: /.test(sim.human.thought)) seen = true;
    }
    const tr = sim.decisionTraces[sim.decisionTraces.length - 1];
    assert.ok(tr.plan && tr.plan.tier === 'high');
    assert.ok(seen, 'thinking text should name the current task');
  });
}
