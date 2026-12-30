import assert from 'node:assert/strict';
import { createSim } from '../js/sim.js';
import { foodTargetDays, generatePlan } from '../js/planner.js';
import { buildLedger, updateLedger } from '../js/ledger.js';

export function registerStockpileTests(test, tuning) {
  const make = (level) => {
    const sim = createSim({ seed: 1000, biome: 'meadow', genes: { intelligence: 5 }, tuning: structuredClone(tuning), enableEvents: false });
    sim.stage.level = level;
    return sim;
  };

  test('Stockpile: food target is about 2 days early and rises to about 4 by Stage 3', () => {
    const t1 = foodTargetDays(make(1));
    const t2 = foodTargetDays(make(2));
    const t3 = foodTargetDays(make(3));
    assert.ok(t1 >= 1.8 && t1 <= 2.6, 'stage 1 target ' + t1);
    assert.ok(t2 > t1, 'stage 2 target grows');
    assert.ok(t3 >= 3.8 && t3 <= 4.6, 'stage 3 target ' + t3);
    assert.ok(tuning.planner.maxFoodDays >= 4.5, 'maxFoodDays allows the Stage 3 target');
  });

  test('Stockpile: spoilage times are unchanged', () => {
    assert.equal(tuning.camp2.spoilTicks.meat_raw, 9600);
    assert.equal(tuning.camp2.spoilTicks.meat_cooked, 16800);
    assert.equal(tuning.camp2.spoilTicks.meat_dried, 48000);
  });

  const withCamp = (level) => {
    const sim = make(level);
    const h = sim.human;
    sim.world.camp = { x: h.x, y: h.y, setTick: 0, establishedDay: 1, markerPos: { x: h.x + 1, y: h.y }, tent: null, bed: null, nightsSurvived: 0 };
    return sim;
  };

  test('Stockpile: ledger Food line shows the stage target', () => {
    const sim = withCamp(3);
    const L = buildLedger(sim, sim.human);
    const food = L.lines.find(l => l.id === 'food');
    assert.ok(food, 'food line exists');
    assert.match(food.text, /of 4\.[0-9]d target/, food.text);
    const sim1 = withCamp(1);
    const food1 = buildLedger(sim1, sim1.human).lines.find(l => l.id === 'food');
    assert.match(food1.text, /of 2\.[0-9]d target/, food1.text);
  });

  test('Stage 3 upkeep: low camp fire with sticks on hand creates a refuel job', () => {
    const sim = withCamp(3);
    const c = sim.world.camp;
    sim.world.fires.push({ id: 9999, x: c.x, y: c.y, ttl: 200, kind: 'camp' });
    sim.human.inventory.stick = 3;
    const L = buildLedger(sim, sim.human);
    assert.ok(L.jobs.some(j => j.id === 'refuel'), 'refuel job: ' + JSON.stringify(L.jobs.map(j => j.id)));
    const early = withCamp(2);
    early.world.fires.push({ id: 9999, x: early.world.camp.x, y: early.world.camp.y, ttl: 200, kind: 'camp' });
    early.human.inventory.stick = 3;
    assert.ok(!buildLedger(early, early.human).jobs.some(j => j.id === 'refuel'), 'no refuel job before Stage 3');
  });

  test('Stage 3 upkeep: established walled camps are not abandoned', () => {
    assert.ok((tuning.camp.abandonKeepWallsFraction ?? 0.5) <= 0.75);
  });

  test('Stage 3 upkeep: fibre stockpile is gathered in small batches', () => {
    assert.ok((tuning.planner.fibreStockpileMax ?? 4) <= 6);
    assert.ok((tuning.planner.stage3StickReserve ?? 5) >= 3);
  });
}
