import assert from 'node:assert/strict';
import { createSim, gatherPerceptions, suggestTask } from '../js/sim.js';
import { decideAction } from '../js/ai.js';
import { createRng } from '../js/rng.js';
import { generatePlan, applyPlannerDecision, currentTask } from '../js/planner.js';
import { buildLedger } from '../js/ledger.js';
import { updateStages, stageProgress, suggestionUnlocked } from '../js/stages.js';

export function registerLedgerTests(test, tuning) {
  function make(intel = 8) {
    const sim = createSim({ seed: 1000, biome: 'meadow', genes: { intelligence: intel }, tuning, enableEvents: false });
    const h = sim.human;
    h.stats.intelligence = intel;
    sim.world.animals = []; sim.world.items = []; sim.world.plants = [];
    Object.assign(h.needs, { hunger: 90, thirst: 90, sleep: 90, stamina: 90, temp: 60 });
    sim.world.camp = {
      x: h.x, y: h.y, setTick: 0, establishedDay: 1, markerPos: { x: h.x, y: h.y },
      tent: null, bed: null, nightsSurvived: 0, walls: [], torches: [],
      basket: { x: h.x, y: h.y, items: {}, foodAges: {} }
    };
    sim.world.fires = [{ id: 9001, x: h.x, y: h.y, ttl: tuning.sim.fireDurationTicks }];
    return sim;
  }
  const line = (l, id) => l.lines.find(x => x.id === id);

  test('Camp ledger reports green, amber and red upkeep and feeds maintenance to the planner', () => {
    const sim = make();
    const h = sim.human, c = sim.world.camp;
    h.inventory = { spear: 1, knife: 1, waterskin: 1, meat_dried: 4, stick: 3, flint: 1 };
    h.waterskinWater = 3;
    h.durability = { spear: 100, knife: 100 };
    c.walls = [{ tx: 1, ty: 1, kind: 'fence', state: 'intact', hp: 3 }];
    c.torches = [{ x: c.x, y: c.y, state: 'lit', fuel: 900, maxFuel: 900 }];
    let l = buildLedger(sim);
    assert.deepEqual(l.lines.map(x => x.id), ['walls', 'torches', 'fire', 'tools', 'food', 'water', 'storage']);
    for (const x of l.lines) assert.equal(x.status, 'green', x.id + ': ' + x.text);
    assert.equal(l.jobs.length, 0);

    h.durability.spear = 40;
    c.walls[0].hp = 1; c.walls[0].state = 'damaged';
    l = buildLedger(sim);
    assert.equal(line(l, 'tools').status, 'amber');
    assert.equal(line(l, 'walls').status, 'amber');
    assert.ok(line(l, 'walls').due);

    c.walls[0].hp = 0; c.walls[0].state = 'broken';
    c.torches[0].state = 'burnt'; c.torches[0].fuel = 0;
    sim.world.fires = [];
    sim.isNight = true;
    h.waterskinWater = 0;
    h.needs.thirst = 20;
    h.inventory.meat_dried = 0;
    h.inventory.meat_raw = 1;
    h.foodAges = { meat_raw: [(tuning.camp2.spoilTicks.meat_raw) - 100] };
    const spoiling = line(buildLedger(sim), 'food');
    assert.ok(spoiling.food.soon > 0);
    assert.equal(spoiling.food.lasting, 0);
    h.inventory.meat_raw = 0;
    h.foodAges = {};
    c.basket.items = { log: 100 };
    l = buildLedger(sim);
    for (const id of ['walls', 'torches', 'fire', 'food', 'water', 'storage']) assert.equal(line(l, id).status, 'red', id);
    assert.equal(line(l, 'food').foodDays, 0);

    h.needs.thirst = 90;
    const p = generatePlan(sim, 'test');
    assert.ok(p.tasks.some(t => t.ledgerJob === 'wallRepair'), 'wall repair comes from ledger');
    assert.ok(p.tasks.some(t => t.ledgerJob === 'repair:spear'), 'tool repair comes from ledger');
  });

  test('Planner picks up a red ledger job after a survival interruption and then resumes', () => {
    const sim = make();
    const h = sim.human, c = sim.world.camp;
    h.inventory = { spear: 1, knife: 1, meat_dried: 4, stick: 3, flint: 1 };
    h.durability = { spear: 100, knife: 100 };
    const fibre = { id: 'a', kind: 'gather', label: 'Gather fibre', cond: { type: 'stock', item: 'fibre', min: 2 }, status: 'active', items: ['fibre'], recipes: [], actions: [], workTicks: 0, activeTicks: 0, createdTick: 0 };
    h.plan = { day: sim.day, createdTick: sim.tick, reason: 'test', tier: 'high', horizon: 'today', tasks: [fibre], currentId: 'a', interrupted: { taskId: 'a', by: 'drink', tick: 0 }, detour: null, foodDays: 2 };
    c.walls = [{ tx: Math.floor(c.x) + 1, ty: Math.floor(c.y), kind: 'fence', state: 'broken', hp: 0 }];
    sim.ledger = null;
    const inputs = gatherPerceptions(sim);
    const d = decideAction(inputs, sim.memory, tuning, createRng(7));
    applyPlannerDecision(sim, d, inputs);
    assert.equal(currentTask(sim)?.ledgerJob, 'wallRepair');
    assert.equal(currentTask(sim).resumeAfter, 'a');
  });

  test('Stages gate planner tasks, AI actions and player suggestions', () => {
    const sim = make(8);
    const h = sim.human;
    h.inventory = { spear: 1, knife: 1, stick: 6, fibre: 4, fat: 2, meat_dried: 4 };
    for (const id of ['fence', 'basket', 'torch']) sim.memory.discoveries[id] = { day: 1, tick: 1, label: id };
    const recipes = () => decideAction(gatherPerceptions(sim), sim.memory, tuning, createRng(3)).candidates.map(c => c.recipeId).filter(Boolean);

    assert.equal(sim.stage.level, 1);
    assert.ok(!recipes().includes('fence'));
    assert.ok(!recipes().includes('drying_rack'));
    assert.ok(!generatePlan(sim, 'test').tasks.some(t => t.kind === 'walls' || t.recipes.includes('basket')));
    assert.equal(suggestTask(sim, 'walls').reason, 'locked by stage');
    assert.ok(suggestionUnlocked(sim, 'hunt'));

    sim.stage.level = 2;
    assert.ok(recipes().includes('drying_rack'));
    assert.ok(!recipes().includes('fence'));
    assert.ok(suggestionUnlocked(sim, 'storage'));

    sim.stage.level = 3;
    assert.ok(recipes().includes('fence'));
    assert.ok(suggestionUnlocked(sim, 'walls'));

    // Survival remains available at every stage.
    sim.stage.level = 1;
    h.needs.thirst = 5;
    const inputs = gatherPerceptions(sim);
    const d = decideAction(inputs, sim.memory, tuning, createRng(3));
    assert.ok(d.candidates.some(c => c.type === 'drink') || inputs.nearestWaterShore == null);
    h.needs.hunger = 5;
    const hungry = decideAction(gatherPerceptions(sim), sim.memory, tuning, createRng(3));
    assert.ok(hungry.candidates.some(c => c.type === 'eat_item'), 'eating remains available');
    assert.equal(tuning.stages.list.find(s => s.level === 4).locked, false);
    assert.equal(suggestionUnlocked(sim, 'delve'), false);
  });

  test('Stage-up needs key builds and enough good ledger days, writes a journal entry, and waits for a full perimeter', () => {
    const sim = make(8);
    const h = sim.human, c = sim.world.camp;
    h.inventory = { spear: 1, knife: 1, meat_dried: 6 };
    h.durability = { spear: 100, knife: 100 };
    c.tent = { x: c.x, y: c.y };
    const advance = ticks => {
      for (let i = 0; i < ticks; i += 20) {
        sim.tick += 20;
        sim.world.fires[0].ttl = tuning.sim.fireDurationTicks;
        h.needs.thirst = 96;
        updateStages(sim);
      }
    };
    const day = tuning.sim.dayLengthTicks;
    advance(day);
    assert.equal(sim.stage.level, 1);
    advance(day + 40);
    assert.equal(sim.stage.level, 2);
    assert.ok(sim.memory.planner.journal.some(j => /Reached stage 2: Settle/.test(j.text)));

    advance(day * 3);
    assert.equal(sim.stage.level, 2, 'cannot advance without storage and more tools');
    c.rack = { x: c.x, y: c.y, slots: [] };
    h.inventory.hammer = 1;
    advance(40);
    assert.equal(sim.stage.level, 3);
    advance(day * 4);
    assert.equal(sim.stage.level, 3, 'Delve requires a complete camp perimeter');
    assert.equal(stageProgress(sim).next.locked, false);

    const low = make(3);
    assert.ok(stageProgress(low).need > stageProgress(make(8)).need);
    low.human.inventory = { spear: 1, meat_dried: 6 };
    for (let i = 0; i < day * 3 + 40; i += 20) {
      low.tick += 20;
      low.human.needs.thirst = 96;
      updateStages(low);
    }
    assert.equal(low.stage.level, 2, 'low intelligence can still progress');
  });
}
