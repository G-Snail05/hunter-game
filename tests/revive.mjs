import assert from 'node:assert/strict';
import { createSim, stepSim } from '../js/sim.js';
import { getTrust, DOMAIN_LABELS } from '../js/social.js';
import { bleedOutTicksFor, reviveConfig, rescueMethod, runOngoing } from '../js/revive.js';

// Lab sim with predators removed and both hunters placed side by side.
function labSim(tuning, { seed = 3, biome = 'meadow', mode = 'lab' } = {}) {
  const sim = createSim({ seed, biome, tuning, enableEvents: false, mode });
  for (const an of sim.world.animals) {
    const d = tuning.animals[an.kind];
    if (d && d.attack > 0 && d.behavior !== 'prey') an.alive = false;
  }
  if (sim.agents.length > 1) {
    sim.agents[1].x = sim.agents[0].x + 1.0;
    sim.agents[1].y = sim.agents[0].y;
  }
  return sim;
}

function downByStarvation(h) {
  h.needs.health = 0.01;
  h.needs.hunger = 0;
}

function runUntil(sim, pred, max = 3000) {
  for (let t = 0; t < max; t++) {
    if (pred(sim)) return t;
    if (!runOngoing(sim)) return -1;
    stepSim(sim);
  }
  return pred(sim) ? max : -1;
}

const logText = (sim) => sim.log.map(l => (typeof l === 'string' ? l : l.text || '')).join('\n');

export function registerReviveTests(test, tuning) {
  const R = reviveConfig(tuning);

  test('Revive: tuning.json has a revive block with all numbers', () => {
    assert.ok(tuning.revive, 'revive block present');
    for (const k of Object.keys(R)) assert.ok(k in tuning.revive, k);
    assert.equal(tuning.revive.bleedOutTicks, tuning.sim.dayLengthTicks / 2, 'half a day');
  });

  test('Revive: in Lab a lethal collapse downs the hunter instead of killing him', () => {
    const sim = labSim(tuning);
    const [a, b] = sim.agents;
    downByStarvation(a);
    stepSim(sim);
    assert.equal(a.alive, true);
    assert.equal(a.downed, true);
    assert.equal(a.downCount, 1);
    assert.ok(a.bleedOutLeft > R.bleedOutTicks - 5 && a.bleedOutLeft <= R.bleedOutTicks);
    assert.equal(b.action?.type, 'rescue');
    assert.match(logText(sim), /Aelric went down \(Starvation\)/);
  });

  test('Revive: a downed hunter cannot act and animals ignore him', () => {
    const sim = labSim(tuning);
    const [a] = sim.agents;
    downByStarvation(a);
    stepSim(sim);
    const x = a.x, y = a.y;
    for (let t = 0; t < 30 && a.downed; t++) stepSim(sim);
    assert.equal(a.action, null);
    assert.equal(a.x, x);
    assert.equal(a.y, y);
  });

  test('Revive: the partner revives a downed hunter, who gets up weak and recovering', () => {
    const sim = labSim(tuning);
    const [a, b] = sim.agents;
    b.inventory.bone_needle = 1;
    b.inventory.fibre = 2;
    downByStarvation(a);
    const t = runUntil(sim, s => s.reviveStats?.revives > 0, 1500);
    assert.ok(t >= 0, 'revived');
    assert.equal(a.downed, false);
    assert.equal(a.alive, true);
    assert.ok(a.needs.health <= a.stats.maxHealth * R.reviveHealthFraction + 1, 'low HP');
    assert.ok(a.needs.health > 0);
    assert.ok(a.recoverUntil > sim.tick, 'recovery debuff');
    assert.equal(sim.reviveStats.needleRevives, 1);
    assert.equal(b.inventory.fibre, 1, 'fibre used');
    assert.match(logText(sim), /Bram revived Aelric with a bone needle\. Aelric owes Bram his life\./);
  });

  test('Revive: needle stitch beats a fibre bandage, and a bandage beats bare hands', () => {
    const needle = { inventory: { bone_needle: 1, fibre: 1 } };
    const bandage = { inventory: { fibre: 1 } };
    const stringNeedle = { inventory: { bone_needle: 1, string: 1 } };
    const hands = { inventory: {} };
    const empty = { inventory: {} };
    assert.equal(rescueMethod(needle, empty).method, 'needle');
    assert.equal(rescueMethod(stringNeedle, empty).method, 'needle');
    assert.equal(rescueMethod(bandage, empty).method, 'bandage');
    assert.equal(rescueMethod(hands, empty).method, 'hands');
    // Supplies on the downed hunter count too.
    assert.equal(rescueMethod(hands, { inventory: { bone_needle: 1, fibre: 1 } }).method, 'needle');
    assert.ok(R.needleSuccess > R.bandageSuccess && R.bandageSuccess > R.handsSuccess);
    assert.ok(R.needleTicks < R.bandageTicks && R.bandageTicks < R.handsTicks);

    const sim = labSim(tuning);
    const [a, b] = sim.agents;
    b.inventory.fibre = 1;
    downByStarvation(a);
    stepSim(sim);
    assert.equal(a.downed, true);
    const t = runUntil(sim, s => (s.reviveStats?.revives || 0) + (s.reviveStats?.bleedOuts || 0) > 0 || !a.downed, 1500);
    assert.ok(t >= 0);
    assert.ok(sim.reviveStats.bandageRevives + sim.reviveStats.failedAttempts >= 1, 'bandage attempted');
  });

  test('Revive: the rescuer shares water from his waterskin and food when the downed hunter needs it', () => {
    const sim = labSim(tuning);
    const [a, b] = sim.agents;
    b.inventory.waterskin = 1;
    b.waterskinWater = 2;
    b.inventory.meat_cooked = 1;
    b.needs.hunger = 90;
    downByStarvation(a);
    a.needs.thirst = 5;
    stepSim(sim);
    runUntil(sim, s => (s.reviveStats?.waterShared || 0) > 0, 50);
    assert.equal(sim.reviveStats.waterShared, 1);
    assert.equal(b.waterskinWater, 1);
    assert.equal(sim.reviveStats.foodShared, 1);
    assert.equal(b.inventory.meat_cooked || 0, 0);
    assert.match(logText(sim), /Bram gave Aelric water from his waterskin and some/);
  });

  test('Revive: if the partner dies while a hunter is down, the downed hunter is lost and the run ends', () => {
    const sim = labSim(tuning);
    const [a, b] = sim.agents;
    downByStarvation(a);
    stepSim(sim);
    assert.equal(a.downed, true);
    b.alive = false;
    stepSim(sim);
    assert.equal(a.alive, false);
    assert.equal(runOngoing(sim), false);
    assert.equal(sim.reviveStats.gameOvers, 1);
  });

  test('Revive: an unrescued downed hunter bleeds out after the timer', () => {
    const sim = labSim(tuning);
    const [a, b] = sim.agents;
    downByStarvation(a);
    stepSim(sim);
    assert.equal(a.downed, true);
    // Keep the partner busy: put him in a cave so he cannot reach the surface ally.
    let died = -1;
    for (let t = 0; t < R.bleedOutTicks + 10; t++) {
      b.caveIndex = 0;
      b.x = a.x + 1;
      if (!a.alive) { died = t; break; }
      stepSim(sim);
    }
    assert.ok(died >= 0, 'bled out');
    assert.equal(a.downed, false);
    assert.match(a.causeOfDeath, /Bled out/);
    assert.equal(sim.reviveStats.bleedOuts, 1);
    assert.equal(b.alive, true);
    assert.equal(runOngoing(sim), true, 'partner still standing, run continues');
  });

  test('Revive: game over when both hunters are down', () => {
    const sim = labSim(tuning);
    const [a, b] = sim.agents;
    downByStarvation(a);
    stepSim(sim);
    downByStarvation(b);
    stepSim(sim);
    assert.equal(sim.agents.some(h => h.alive), false);
    assert.equal(sim.reviveStats.gameOvers, 1);
    assert.ok(a.deathSummary && b.deathSummary);
    assert.match(logText(sim), /No one is left standing/);
  });

  test('Revive: the last standing hunter dies normally when his partner is already dead', () => {
    const sim = labSim(tuning);
    const [a, b] = sim.agents;
    b.alive = false;
    downByStarvation(a);
    stepSim(sim);
    assert.equal(a.alive, false);
    assert.ok(!a.downed);
  });

  test('Revive: each repeated down shortens the bleed-out timer', () => {
    const sim = labSim(tuning);
    const [a, b] = sim.agents;
    b.inventory.bone_needle = 1;
    b.inventory.fibre = 5;
    const totals = [];
    for (let k = 0; k < 3; k++) {
      a.needs.health = 0.01; a.needs.hunger = 0; a.recoverUntil = 0;
      stepSim(sim);
      assert.equal(a.downed, true, 'down ' + k);
      totals.push(a.bleedOutTotal);
      const t = runUntil(sim, s => !a.downed, 1500);
      assert.ok(t >= 0 && a.alive, 'revived ' + k);
    }
    assert.equal(totals[0], R.bleedOutTicks);
    assert.equal(totals[1], Math.round(R.bleedOutTicks * R.repeatBleedMultiplier));
    assert.ok(totals[2] < totals[1] && totals[1] < totals[0]);
    assert.equal(bleedOutTicksFor({ downCount: 50 }, R), R.minBleedOutTicks, 'floor');
  });

  test('Revive: being rescued boosts trust in the rescuer across all domains', () => {
    const sim = labSim(tuning);
    const [a, b] = sim.agents;
    b.inventory.bone_needle = 1;
    b.inventory.fibre = 2;
    const before = Object.keys(DOMAIN_LABELS).map(d => getTrust(a, b.id, d));
    downByStarvation(a);
    const t = runUntil(sim, s => s.reviveStats?.revives > 0, 1500);
    assert.ok(t >= 0);
    Object.keys(DOMAIN_LABELS).forEach((d, i) => {
      const after = getTrust(a, b.id, d);
      assert.ok(after >= Math.min(0.95, before[i] + R.trustBoost) - 1e-9, d + ' ' + before[i] + ' -> ' + after);
    });
  });

  test('Revive: rescue yields to an immediate threat near the rescuer', () => {
    const sim = labSim(tuning);
    const [a, b] = sim.agents;
    downByStarvation(a);
    stepSim(sim);
    assert.equal(b.action?.type, 'rescue');
    // Drop a hunting wolf next to Bram.
    const wolf = sim.world.animals.find(an => an.kind === 'wolf');
    if (wolf) {
      wolf.alive = true; wolf.x = b.x + 2; wolf.y = b.y; wolf.state = 'attack';
      let sawNonRescue = false;
      for (let t = 0; t < 10 && a.downed; t++) {
        stepSim(sim);
        if (b.action?.type !== 'rescue') sawNonRescue = true;
      }
      assert.ok(sawNonRescue, 'rescuer reacts to the threat first');
    }
  });

  test('Revive: no downed state in normal single-hunter mode', () => {
    const sim = labSim(tuning, { mode: 'normal' });
    assert.equal(sim.agents.length, 1);
    const h = sim.agents[0];
    downByStarvation(h);
    stepSim(sim);
    assert.equal(h.alive, false);
    assert.ok(!h.downed);
    assert.equal(sim.reviveStats, undefined);
  });
}
