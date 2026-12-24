// Headless seeded test suite & balance report for the Hunter-Gatherer AI game.
// Run: node tests/run.mjs

import assert from 'node:assert/strict';
import { loadTuning } from '../js/tuning.js';
import { createRng } from '../js/rng.js';
import {
  createMemory, recordObservation, recordDiscovery, hasDiscovery,
  decayMemory, formatBelief, listLearnedBeliefs, getBelief
} from '../js/memory.js';
import { decideAction, computeUrgencies } from '../js/ai.js';
import { LOOP_SEEDS, LOOP_ANIMALS, MAX_TICKS as LOOP_MAX_TICKS, MAX_FLIPS, runLoop, loopPassed } from './pathfinding-loop.mjs';
import { createSim, stepSim, applyNudge, resolveEventChoice, triggerRandomEvent } from '../js/sim.js';

const tuning = await loadTuning();

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  PASS', name);
  } catch (err) {
    failed++;
    console.error('  FAIL', name, '->', err.message);
  }
}

console.log('Running Hunter-Gatherer AI tests...');

// 1. RNG determinism
test('RNG is deterministic for identical seeds', () => {
  const a = createRng(1337);
  const b = createRng(1337);
  for (let i = 0; i < 20; i++) {
    assert.equal(a.next(), b.next());
  }
});

// 2. Tuning completeness
test('tuning.json contains all required sections and 6 animals', () => {
  assert.deepEqual(Object.keys(tuning.animals).sort(), ['bear', 'boar', 'deer', 'fish', 'rabbit', 'wolf']);
  assert.ok(tuning.climates.temperate && tuning.climates.cold);
  assert.ok(tuning.recipes.spear && tuning.recipes.knife && tuning.recipes.fire && tuning.recipes.cooking && tuning.recipes.clothing);
  assert.ok(tuning.events.length >= 4);
  assert.equal(tuning.genes.pointBudget, 25);
});

// 3. Memory confidence grows with repetition & formats cleanly
test('Belief confidence grows with repetition and formats human-readably', () => {
  const mem = createMemory(tuning);
  let prev = 0;
  for (let i = 1; i <= 4; i++) {
    const { belief } = recordObservation(mem, {
      subject: 'spear', relation: 'vs', object: 'boar',
      success: true, value: 0.8, tick: i * 100, intelligence: 5, tuning
    });
    assert.ok(belief.confidence > prev, 'confidence should increase');
    prev = belief.confidence;
  }
  const b = getBelief(mem, 'spear', 'vs', 'boar');
  assert.equal(b.trials, 4);
  assert.equal(formatBelief(b), 'spear vs boar: works (seen 4 times)');
});

// 4. Memory decays when unused, slowed by intelligence
test('Unused beliefs decay and higher intelligence slows decay', () => {
  const mLow = createMemory(tuning);
  const mHigh = createMemory(tuning);
  recordObservation(mLow, { subject: 'spear', relation: 'vs', object: 'boar', success: true, value: 0.8, tick: 10, intelligence: 5, tuning });
  recordObservation(mHigh, { subject: 'spear', relation: 'vs', object: 'boar', success: true, value: 0.8, tick: 10, intelligence: 5, tuning });
  const startLow = getBelief(mLow, 'spear', 'vs', 'boar').confidence;
  const startHigh = getBelief(mHigh, 'spear', 'vs', 'boar').confidence;
  for (let t = 2500; t < 5500; t += 10) {
    decayMemory(mLow, t, 2, tuning);
    decayMemory(mHigh, t, 9, tuning);
  }
  const endLow = getBelief(mLow, 'spear', 'vs', 'boar').confidence;
  const endHigh = getBelief(mHigh, 'spear', 'vs', 'boar').confidence;
  assert.ok(endLow < startLow, 'low-intel belief should decay');
  assert.ok(endHigh > endLow, 'high-intel belief should decay slower than low-intel');
});

// 5. Pure AI scorer returns decision trace for brain-view hook
test('decideAction is pure and emits a structured decision trace', () => {
  const sim = createSim({ seed: 10, climate: 'temperate', tuning, enableEvents: false });
  for (let i = 0; i < 20; i++) stepSim(sim);
  assert.ok(sim.decisionTraces.length > 0, 'should record decision traces');
  const tr = sim.decisionTraces[sim.decisionTraces.length - 1];
  assert.ok(tr.inputs && tr.inputs.needs && tr.inputs.urgencies);
  assert.ok(Array.isArray(tr.candidates) && tr.candidates.length > 0);
  assert.ok(tr.chosen && tr.chosen.type && tr.chosen.label);
});

// 6. Needs decay and death happens
test('Needs decay over time and death happens when starved/dehydrated', () => {
  const sim = createSim({ seed: 7, climate: 'temperate', tuning, enableEvents: false });
  // Remove all plants, items, animals and water access by setting hunger & thirst low
  sim.human.needs.hunger = 5;
  sim.human.needs.thirst = 5;
  sim.world.plants = [];
  sim.world.animals = [];
  for (let i = 0; i < 4000 && sim.human.alive; i++) stepSim(sim);
  assert.equal(sim.human.alive, false, 'human should eventually die');
  assert.ok(sim.deathSummary && sim.deathSummary.causeOfDeath, 'deathSummary should record cause');
});

// 7. Player nudges enforce cooldowns
test('Player nudges work and enforce cooldowns', () => {
  const sim = createSim({ seed: 12, climate: 'temperate', tuning, enableEvents: false });
  const r1 = applyNudge(sim, 'weather_snow');
  assert.equal(r1.ok, true);
  assert.equal(sim.weather, 'snow');
  const r2 = applyNudge(sim, 'weather_snow');
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'cooldown');
  const countBefore = sim.world.animals.length;
  const r3 = applyNudge(sim, 'spawn_rabbit');
  assert.equal(r3.ok, true);
  assert.equal(sim.world.animals.length, countBefore + 1);
});

// 8. Multiple-choice events pause and resolve cleanly
test('Multiple-choice events pause sim and apply choice effects', () => {
  const sim = createSim({ seed: 19, climate: 'temperate', tuning, enableEvents: true });
  const ev = triggerRandomEvent(sim);
  assert.ok(ev && sim.activeEvent);
  const tBefore = sim.tick;
  stepSim(sim);
  assert.equal(sim.tick, tBefore, 'sim should stay paused while event is active');
  resolveEventChoice(sim, 0);
  assert.equal(sim.activeEvent, null);
  stepSim(sim);
  assert.equal(sim.tick, tBefore + 1, 'sim should resume after event choice');
});

// 9. Cooked meat gives intelligence boost
test('Eating cooked meat increases intelligence', () => {
  const sim = createSim({ seed: 22, climate: 'temperate', tuning, enableEvents: false });
  const intelBefore = sim.human.stats.intelligence;
  sim.human.inventory.meat_cooked = 1;
  sim.human.needs.hunger = 30;
  sim.human.action = { type: 'eat_item', itemKind: 'meat_cooked', label: 'Eat Cooked Meat' };
  stepSim(sim);
  assert.ok(sim.human.stats.intelligence > intelBefore, 'cooked meat should boost intelligence');
});

// 10. Multi-run learning & climate comparison + balance report
const RUNS_PER_CLIMATE = 20;
const MAX_TICKS = tuning.sim.dayLengthTicks * 12; // up to 12 days

function runBatch(climate) {
  const results = [];
  for (let i = 0; i < RUNS_PER_CLIMATE; i++) {
    const sim = createSim({ seed: 1000 + i * 37, climate, tuning, enableEvents: false });
    for (let t = 0; t < MAX_TICKS && sim.human.alive; t++) {
      stepSim(sim);
    }
    const beliefs = listLearnedBeliefs(sim.memory);
    const weaponVsAnimal = beliefs.filter(b => b.relation === 'vs');
    results.push({
      seed: 1000 + i * 37,
      aliveAtEnd: sim.human.alive,
      days: sim.tick / tuning.sim.dayLengthTicks,
      cause: sim.human.causeOfDeath || 'Survived 12d',
      beliefCount: beliefs.length,
      weaponBeliefCount: weaponVsAnimal.length,
      discoveries: sim.memory.discoveries
    });
  }
  return results;
}

const tempRuns = runBatch('temperate');
const coldRuns = runBatch('cold');

function summarize(label, runs) {
  const avgDays = runs.reduce((s, r) => s + r.days, 0) / runs.length;
  const medianDays = [...runs].sort((a, b) => a.days - b.days)[Math.floor(runs.length / 2)].days;
  const avgBeliefs = runs.reduce((s, r) => s + r.beliefCount, 0) / runs.length;
  const withWeaponBelief = runs.filter(r => r.weaponBeliefCount > 0).length;
  const discStats = {};
  for (const id of ['spear', 'knife', 'fire', 'cooking', 'clothing']) {
    const hit = runs.filter(r => r.discoveries[id]);
    const avgTick = hit.length ? hit.reduce((s, r) => s + r.discoveries[id].tick, 0) / hit.length : null;
    discStats[id] = {
      rate: hit.length / runs.length,
      count: hit.length,
      avgDay: avgTick !== null ? Number((avgTick / tuning.sim.dayLengthTicks).toFixed(2)) : null
    };
  }
  const causes = {};
  for (const r of runs) causes[r.cause] = (causes[r.cause] || 0) + 1;
  return { label, avgDays: Number(avgDays.toFixed(2)), medianDays: Number(medianDays.toFixed(2)), avgBeliefs: Number(avgBeliefs.toFixed(1)), withWeaponBelief, discStats, causes };
}

const tempSum = summarize('temperate', tempRuns);
const coldSum = summarize('cold', coldRuns);

test('Across N runs the human forms weapon vs animal beliefs', () => {
  assert.ok(tempSum.withWeaponBelief >= Math.floor(RUNS_PER_CLIMATE * 0.7), `expected >=70% weapon beliefs, got ${tempSum.withWeaponBelief}/${RUNS_PER_CLIMATE}`);
});

test('Across N runs fire and cooking get discovered', () => {
  assert.ok(tempSum.discStats.fire.count >= 5 || coldSum.discStats.fire.count >= 5, 'fire should be discovered in multiple runs');
  assert.ok(tempSum.discStats.cooking.count + coldSum.discStats.cooking.count >= 4, 'cooking should be discovered in multiple runs');
});

test('Cold runs discover fire earlier than temperate runs on average', () => {
  assert.ok(coldSum.discStats.fire.avgDay !== null && tempSum.discStats.fire.avgDay !== null, 'both climates should discover fire');
  assert.ok(
    coldSum.discStats.fire.avgDay < tempSum.discStats.fire.avgDay,
    `expected cold fire avgDay (${coldSum.discStats.fire.avgDay}) < temperate (${tempSum.discStats.fire.avgDay})`
  );
});

test('Typical temperate run survives long enough to visibly learn (>= 1.5 days avg)', () => {
  assert.ok(tempSum.avgDays >= 1.5, `temperate avgDays too low: ${tempSum.avgDays}`);
});

test('Pathfinding: human routes around an animal between it and its destination instead of looping', () => {
  const failures = [];
  for (const animal of LOOP_ANIMALS) {
    for (const seed of LOOP_SEEDS) {
      const r = runLoop(tuning, { seed, animal });
      if (!loopPassed(r)) failures.push(animal + ' seed ' + seed + ' flips ' + r.flips + ' reachedAt ' + r.reachedAt + ' abandons ' + r.abandons);
    }
  }
  assert.equal(failures.length, 0, 'loop not resolved within ' + LOOP_MAX_TICKS + ' ticks or flips > ' + MAX_FLIPS + ': ' + failures.join('; '));
});

console.log('\n=== BALANCE REPORT (' + RUNS_PER_CLIMATE + ' seeded runs per climate, max 12d) ===');
console.log(JSON.stringify({ temperate: tempSum, cold: coldSum }, null, 2));
console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
