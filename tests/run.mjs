import { registerTreeHealthTests } from './tree-health.mjs';
import { registerStockpileTests } from './stockpile.mjs';
import { registerReviveTests } from './revive.mjs';
import { registerAiFixTests } from './ai-fixes.mjs';
import { registerSocialTests } from './social.mjs';
import { registerLabTests } from './lab.mjs';
import { registerNightFuelTests } from './night-fuel.mjs';
import { registerAudioTests } from './audio.mjs';
import { registerJournalItemsTests } from './journal-items.mjs';
import { registerCaveTests } from './caves.mjs';
// Headless seeded test suite & balance report for the Hunter-Gatherer AI game.
import { registerAnims2Tests } from './anims2.mjs';
import { registerCombatTests } from './combat.mjs';
// Run: node tests/run.mjs

import { registerLedgerTests } from './ledger.mjs';
import assert from 'node:assert/strict';
import { registerPlannerTests } from './planner.mjs';
import { registerMasteryTests } from './mastery.mjs';
import { temperaturePosition, temperatureText, inventoryCount, randomSeed } from '../js/ui-format.js';
import { WEAR_TOOLS } from '../js/tools.js';
import { loadTuning } from '../js/tuning.js';
import { createRng } from '../js/rng.js';
import {
  createMemory, recordObservation, recordDiscovery, hasDiscovery,
  decayMemory, formatBelief, listLearnedBeliefs, getBelief,
  markSeen, hasSeen, markBerryTasted, getBerryJournalEntries, confidenceToPips, getRecipeState
} from '../js/memory.js';
import { decideAction, computeUrgencies } from '../js/ai.js';
import { LOOP_SEEDS, LOOP_ANIMALS, MAX_TICKS as LOOP_MAX_TICKS, MAX_FLIPS, runLoop, loopPassed } from './pathfinding-loop.mjs';
import { createSim, stepSim, tempAtTile, applyNudge, resolveEventChoice, triggerRandomEvent, craftDurationTicks, craftSuccessChance, recipeIntelBlocked, craftSafeguardBlocks, gatherPerceptions } from '../js/sim.js';
import { TILE, BIOME, PLAYABLE_BIOMES, isWalkable, biomeAt } from '../js/world.js';
import {
  carryWeight, carryCapacity, canCarry, enforceCarryLimit, depositSurplus, withdrawNeeded,
  updateSpoilage, placeCampOutput, updateTorches, wallBlocksAnimal, wallBlocksHuman,
  updateWallDamage, repairWall, ringTiles, tileLitByTorch, predatorLightResponse
} from '../js/camp2.js';
import * as journalModule from '../js/journal.js';
import {
  markCarcass, finishSkin, wearTool, repairTool, fillWaterskin, drinkWaterskin,
  fishingSuccess, hammerSpeed, needleFactor, rootBonus, toolsItemArtKey, carcassSpriteKey,
  durabilityBarKey, updateCarcasses
} from '../js/tools.js';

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
test('tuning.json contains all required sections and 7 animals', () => {
  assert.deepEqual(Object.keys(tuning.animals).sort(), ['bear', 'boar', 'chicken', 'deer', 'fish', 'rabbit', 'wolf']);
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
  for (const id of ['spear', 'knife', 'fire', 'string', 'bow', 'arrows', 'axe', 'cooking', 'clothing', 'bed', 'tent']) {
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


// ---- Campsite, Items2, and Journal tests ----

test('Camp is set at first fire and tent/bed build within camp radius', () => {
  const sim = createSim({ seed: 2026, climate: 'temperate', tuning, enableEvents: false });
  assert.equal(sim.world.camp, null);
  sim.human.inventory.stick = 8;
  sim.human.inventory.flint = 4;
  sim.human.inventory.hide = 6;
  sim.human.stats.intelligence = 10;
  // Trigger fire craft via direct action
  for (let i = 0; i < 200 && !sim.world.camp; i++) {
    if (!sim.human.crafting) sim.human.action = { type: 'craft', recipeId: 'fire', targetPos: { x: sim.human.x, y: sim.human.y }, label: 'Craft Fire' };
    stepSim(sim);
  }
  assert.ok(sim.world.camp, 'first fire should establish home camp');
  assert.ok(sim.world.camp.markerPos, 'camp should place a hide flag marker');
  assert.ok(getBelief(sim.memory, 'camp', 'is', 'safe'), 'camp should create (camp, is, safe) belief');

  // Build tent and bed at camp
  sim.human.x = sim.world.camp.x;
  sim.human.y = sim.world.camp.y;
  for (let i = 0; i < 220 && !sim.world.camp.tent; i++) {
    sim.human.inventory.hide = Math.max(sim.human.inventory.hide || 0, 4);
    sim.human.inventory.stick = Math.max(sim.human.inventory.stick || 0, 4);
    if (!sim.human.crafting || sim.human.crafting.recipeId !== 'tent') sim.human.action = { type: 'craft', recipeId: 'tent', targetPos: { x: sim.world.camp.x, y: sim.world.camp.y }, label: 'Build Tent' };
    stepSim(sim);
  }
  assert.ok(sim.world.camp.tent, 'tent should be built at camp');
  const dTent = Math.hypot(sim.world.camp.tent.x - sim.world.camp.x, sim.world.camp.tent.y - sim.world.camp.y);
  assert.ok(dTent <= tuning.camp.radius + 0.5, 'tent must be within camp radius, got ' + dTent);

  for (let i = 0; i < 220 && !sim.world.camp.bed; i++) {
    if (!sim.human.crafting) sim.human.action = { type: 'craft', recipeId: 'bed', targetPos: { x: sim.world.camp.x, y: sim.world.camp.y }, label: 'Build Bed' };
    stepSim(sim);
  }
  assert.ok(sim.world.camp.bed, 'bed should be built at camp');
  const dBed = Math.hypot(sim.world.camp.bed.x - sim.world.camp.x, sim.world.camp.bed.y - sim.world.camp.y);
  assert.ok(dBed <= tuning.camp.radius + 0.5, 'bed must be within camp radius, got ' + dBed);
});

test('Tent blocks rain wetness and adds warmth', () => {
  const simOut = createSim({ seed: 2027, climate: 'cold', tuning, enableEvents: false });
  const simIn = createSim({ seed: 2027, climate: 'cold', tuning, enableEvents: false });
  simOut.weather = 'rain';
  simIn.weather = 'rain';
  simOut.human.needs.temp = 35;
  simIn.human.needs.temp = 35;
  simIn.world.camp = { x: simIn.human.x, y: simIn.human.y, setTick: 0, establishedDay: 1, markerPos: { x: simIn.human.x + 1, y: simIn.human.y }, tent: { x: simIn.human.x, y: simIn.human.y }, bed: null, nightsSurvived: 0 };
  simIn.human.inTent = true;
  simIn.human.action = { type: 'sleep', targetPos: { x: simIn.human.x, y: simIn.human.y }, label: 'Sleep in tent' };
  simOut.human.action = { type: 'sleep', targetPos: { x: simOut.human.x, y: simOut.human.y }, label: 'Sleep' };
  for (let i = 0; i < 40; i++) {
    simOut.weather = 'rain';
    simIn.weather = 'rain';
    simIn.human.decisionTimer = 50;
    simOut.human.decisionTimer = 50;
    simIn.human.needs.sleep = 30;
    simOut.human.needs.sleep = 30;
    stepSim(simOut);
    stepSim(simIn);
  }
  assert.ok(simIn.human.wetness < simOut.human.wetness, 'tent should block rain wetness');
  assert.ok(simIn.human.needs.temp > simOut.human.needs.temp, 'tent should keep human warmer than exposed rain');
});

test('Bed speeds up sleep recovery and stacks with tent and fire', () => {
  const makeRestSim = (withBed, withTent, withFire) => {
    const sim = createSim({ seed: 2028, climate: 'temperate', tuning, enableEvents: false });
    sim.human.needs.sleep = 20;
    sim.human.needs.stamina = 20;
    const x = sim.human.x, y = sim.human.y;
    if (withBed || withTent) {
      sim.world.camp = {
        x, y, setTick: 0, establishedDay: 1, markerPos: { x: x + 1, y },
        tent: withTent ? { x, y } : null,
        bed: withBed ? { x, y } : null,
        nightsSurvived: 0
      };
    }
    if (withFire) {
      sim.world.fires.push({ id: 999, x, y, lifeTicks: 1000, isCampFire: true });
    }
    sim.human.action = { type: 'sleep', targetPos: { x, y }, label: 'Sleep' };
    for (let i = 0; i < 30; i++) stepSim(sim);
    return sim.human.needs.sleep;
  };
  const bare = makeRestSim(false, false, false);
  const bedOnly = makeRestSim(true, false, false);
  const stacked = makeRestSim(true, true, true);
  assert.ok(bedOnly > bare, 'bed should speed up sleep recovery (' + bedOnly + ' > ' + bare + ')');
  assert.ok(stacked > bedOnly, 'bed + tent + fire should stack (' + stacked + ' > ' + bedOnly + ')');
});

test('All 11 crafting recipes work and knife is not consumed when making string', () => {
  const sim = createSim({ seed: 2029, climate: 'temperate', tuning, enableEvents: false });
  const h = sim.human;
  h.inventory = { stick: 6, flint: 6, stone: 4, hide: 5, feather: 3, meat_raw: 1 };
  h.stats.intelligence = 10;
  sim.world.animals = [];
  const runCraft = (id) => {
    const tp = (id === 'tent' || id === 'bed') && sim.world.camp ? { x: sim.world.camp.x, y: sim.world.camp.y } : { x: h.x, y: h.y };
    if (sim.world.camp && (id === 'tent' || id === 'bed')) { h.x = sim.world.camp.x; h.y = sim.world.camp.y; }
    for (let i = 0; i < 400; i++) {
      if (sim.memory.discoveries[id]) break;
      if (!h.crafting || h.crafting.recipeId !== id) h.action = { type: 'craft', recipeId: id, targetPos: tp, label: 'Craft ' + id };
      stepSim(sim);
    }
  };
  runCraft('fire');
  assert.ok(sim.world.fires.length >= 1 && sim.world.camp, 'fire recipe lights fire & sets camp');
  runCraft('knife');
  assert.ok((h.inventory.knife || 0) >= 1, 'knife crafted');
  const knivesBefore = h.inventory.knife;
  runCraft('string');
  assert.ok((h.inventory.string || 0) >= 1, 'string crafted');
  assert.equal(h.inventory.knife, knivesBefore, 'knife must not be consumed by string recipe');
  runCraft('spear');
  assert.ok((h.inventory.spear || 0) >= 1, 'spear crafted');
  h.inventory.string = (h.inventory.string || 0) + 2;
  h.inventory.stick = (h.inventory.stick || 0) + 2;
  runCraft('bow');
  assert.ok((h.inventory.bow || 0) >= 1, 'bow crafted');
  runCraft('arrows');
  assert.ok((h.inventory.arrow || 0) >= 3, 'arrows crafted (3 per batch)');
  h.inventory.string = (h.inventory.string || 0) + 3;
  runCraft('axe');
  assert.ok((h.inventory.axe || 0) >= 1, 'stone axe crafted');
  // The human may have eaten or scorched the first piece; keep meat available to cook.
  if (!(h.inventory.meat_cooked >= 1)) h.inventory.meat_raw = Math.max(3, h.inventory.meat_raw || 0);
  h.action = { type: 'cook', targetPos: { x: sim.world.fires[0].x, y: sim.world.fires[0].y }, label: 'Cook' };
  h.x = sim.world.fires[0].x; h.y = sim.world.fires[0].y;
  for (let i = 0; i < 240 && !(h.inventory.meat_cooked >= 1); i++) {
    if (!h.crafting) h.action = { type: 'craft', recipeId: 'cooking', targetPos: { x: sim.world.fires[0].x, y: sim.world.fires[0].y }, label: 'Cook' };
    stepSim(sim);
  }
  assert.ok((h.inventory.meat_cooked || 0) >= 1, 'cooking produces cooked meat');
  h.inventory.hide = (h.inventory.hide || 0) + 2;
  runCraft('clothing');
  assert.ok(h.wearingClothing, 'clothing crafted & worn');
  // Supply enough hide for the bed and a possible crafting failure.
  h.inventory.hide = Math.max(h.inventory.hide || 0, 3);
  runCraft('bed');
  assert.ok(sim.world.camp.bed, 'bed built at camp');
  h.inventory.hide = (h.inventory.hide || 0) + 3;
  h.inventory.stick = (h.inventory.stick || 0) + 3;
  runCraft('tent');
  assert.ok(sim.world.camp && sim.world.camp.tent, 'tent built at camp');
});

test('Chicken drops raw meat and 2 to 3 feathers on kill', () => {
  const sim = createSim({ seed: 2030, climate: 'temperate', tuning, enableEvents: false });
  const chicken = sim.world.animals.find(a => a.kind === 'chicken');
  assert.ok(chicken, 'world should spawn chickens');
  sim.human.inventory.spear = 1;
  sim.human.x = chicken.x + 0.5;
  sim.human.y = chicken.y;
  const meatBefore = sim.human.inventory.meat_raw || 0;
  const featBefore = sim.human.inventory.feather || 0;
  chicken.hp = 1;
  for (let i = 0; i < 80 && chicken.alive; i++) {
    chicken.x = sim.human.x + 0.5;
    chicken.y = sim.human.y;
    sim.human.decisionTimer = 50;
    sim.human.action = { type: 'hunt', targetId: chicken.id, targetPos: { x: chicken.x, y: chicken.y }, label: 'Hunt chicken' };
    stepSim(sim);
  }
  assert.equal(chicken.alive, false, 'chicken should be killed');
  assert.ok(chicken.carcass, 'chicken kill should leave a carcass');
  assert.equal((sim.human.inventory.meat_raw || 0), meatBefore, 'meat waits until the carcass is skinned');
  sim.human.inventory.knife = 1;
  finishSkin(sim, chicken);
  assert.ok((sim.human.inventory.meat_raw || 0) > meatBefore, 'chicken should drop raw meat');
  assert.ok(chicken.skeleton, 'skinning leaves a skeleton');
  const gained = (sim.human.inventory.feather || 0) - featBefore;
  assert.ok(gained >= 2 && gained <= 3, 'chicken should drop 2-3 feathers, got ' + gained);
});

test('Arrow recovery chance is higher on kill than on miss and drops ground arrows', () => {
  const killChance = tuning.skills.archery.recoverChanceOnKill;
  const missChance = tuning.skills.archery.recoverChanceOnMiss;
  assert.ok(killChance > missChance, 'recoverOnKillChance (' + killChance + ') must exceed recoverOnMissChance (' + missChance + ')');
  // Fire arrows in a controlled sim until at least one ground arrow is recovered
  let recovered = 0;
  for (let s = 0; s < 12; s++) {
    const sim = createSim({ seed: 3000 + s, climate: 'temperate', tuning, enableEvents: false });
    const prey = sim.world.animals.find(a => a.kind === 'rabbit' || a.kind === 'chicken');
    sim.human.x = prey.x - 3;
    sim.human.y = prey.y;
    sim.human.inventory.bow = 1;
    sim.human.inventory.arrow = 5;
    prey.hp = 1;
    const beforeGround = sim.world.items.filter(i => i.kind === 'arrow').length;
    sim.human.action = { type: 'hunt', targetId: prey.id, targetPos: { x: prey.x, y: prey.y }, label: 'Shoot prey' };
    for (let t = 0; t < 45; t++) {
      sim.human.decisionTimer = 50;
      stepSim(sim);
    }
    const afterGround = sim.world.items.filter(i => i.kind === 'arrow').length;
    if (afterGround > beforeGround) recovered++;
  }
  assert.ok(recovered > 0, 'arrow recovery should drop ground arrow items');
});

test('Journal seen flag unlocks on first sighting within vision radius', () => {
  const sim = createSim({ seed: 2031, climate: 'temperate', tuning, enableEvents: false });
  const farBear = sim.world.animals.find(a => a.kind === 'bear');
  // Move bear far outside vision radius and clear seen
  sim.memory.seen.animals = {};
  farBear.x = sim.human.x + 25;
  farBear.y = sim.human.y + 25;
  stepSim(sim);
  assert.equal(hasSeen(sim.memory, 'animals', 'bear'), false, 'bear outside vision radius must not be seen');
  farBear.x = sim.human.x + 2;
  farBear.y = sim.human.y;
  sim.human.decisionTimer = 0;
  for (let i = 0; i < 6; i++) stepSim(sim);
  assert.equal(hasSeen(sim.memory, 'animals', 'bear'), true, 'bear entering vision radius must set seen flag');
});

test('Journal berry split: mystery before tasting, splits with warning badge after tasting', () => {
  const mem = createMemory(tuning);
  markSeen(mem, 'plants', 'berry_good', 1);
  const before = getBerryJournalEntries(mem);
  assert.equal(before.length, 1, 'before tasting, berries share one mystery entry');
  assert.equal(before[0].artKey, 'plant_berry_mystery');
  assert.equal(before[0].warning, false);

  markBerryTasted(mem, 'berry_bad', 10);
  const after = getBerryJournalEntries(mem);
  assert.equal(after.length, 2, 'after tasting, berries split into two entries');
  const bad = after.find(e => e.id === 'berry_bad');
  const good = after.find(e => e.id === 'berry_good');
  assert.equal(bad.state, 'known');
  assert.equal(bad.warning, true, 'tasted bad berry must show warning badge');
  assert.equal(good.state, 'seen');
});

test('Journal recipe states: unknown, locked (missing prerequisite), and known', () => {
  const mem = createMemory(tuning);
  assert.equal(getRecipeState('tent', mem, {}, { camp: null }).state, 'unknown', 'unseen recipe starts unknown');
  markSeen(mem, 'items', 'hide', 1);
  markSeen(mem, 'items', 'stick', 1);
  const lockedTent = getRecipeState('tent', mem, {}, { camp: null });
  assert.equal(lockedTent.state, 'locked', 'tent with seen materials but no camp should be locked');
  assert.equal(lockedTent.missingPrereq, 'camp');

  mem.discoveries.tent = { day: 2, tick: 500, label: 'Hide Tent' };
  assert.equal(getRecipeState('tent', mem, {}, { camp: { x: 1, y: 1 } }).state, 'known', 'discovered recipe is known');
});

test('Journal knowledge pip mapping follows approved confidence thresholds', () => {
  assert.equal(confidenceToPips(0.05), 1);
  assert.equal(confidenceToPips(0.24), 1);
  assert.equal(confidenceToPips(0.25), 2);
  assert.equal(confidenceToPips(0.44), 2);
  assert.equal(confidenceToPips(0.45), 3);
  assert.equal(confidenceToPips(0.71), 3);
  assert.equal(confidenceToPips(0.72), 4);
  assert.equal(confidenceToPips(0.85), 4);
  assert.equal(confidenceToPips(0.86), 5);
  assert.equal(confidenceToPips(0.99), 5);
});


function journalAnimalData(sim, id) {
  if (typeof journalModule.getAnimalJournalData === 'function') return journalModule.getAnimalJournalData(sim, id);
  // 092cfc1 has no journal data helper: read the same fields the journal UI reads.
  return {
    attempts: sim.human.animalAttempts?.[id] || 0,
    kills: sim.human.animalKills?.[id] || 0,
    filledRows: []
  };
}

test('Journal animal entry reflects real hunts: attempts, caught, and filled stat rows', () => {
  const sim = createSim({ seed: 4242, climate: 'temperate', tuning, enableEvents: false });
  const boar = sim.world.animals.find(a => a.kind === 'boar' && a.alive);
  assert.ok(boar, 'boar exists');
  sim.human.inventory.spear = 1;
  boar.hp = 1;
  let killed = false;
  for (let i = 0; i < 120 && boar.alive; i++) {
    boar.x = sim.human.x + 0.6;
    boar.y = sim.human.y;
    sim.human.action = { type: 'hunt', targetId: boar.id, targetPos: { x: boar.x, y: boar.y }, label: 'Hunt Boar (spear)' };
    stepSim(sim);
  }
  killed = !boar.alive;
  assert.ok(killed, 'spear hunt should kill the boar');

  // Bow kill on a chicken
  const chicken = sim.world.animals.find(a => a.kind === 'chicken' && a.alive);
  assert.ok(chicken, 'chicken exists');
  sim.human.inventory.bow = 1;
  sim.human.inventory.arrow = 6;
  chicken.hp = 1;
  for (let i = 0; i < 160 && chicken.alive; i++) {
    chicken.x = sim.human.x + 2.4;
    chicken.y = sim.human.y;
    sim.human.action = { type: 'hunt', targetId: chicken.id, targetPos: { x: chicken.x, y: chicken.y }, label: 'Hunt Chicken (bow)' };
    stepSim(sim);
  }
  assert.equal(chicken.alive, false, 'bow hunt should kill the chicken');

  // Event kill: Limping Deer, encourage a hunt
  const deerEvent = tuning.events.find(e => e.id === 'wounded_deer');
  sim.activeEvent = deerEvent;
  resolveEventChoice(sim, 0);

  const boarJ = journalAnimalData(sim, 'boar');
  assert.ok(boarJ.attempts > 0, 'boar attempts should be nonzero, got ' + boarJ.attempts);
  assert.ok(boarJ.kills > 0, 'boar caught should be nonzero, got ' + boarJ.kills);
  assert.ok(boarJ.filledRows.length > 0, 'boar should have at least one filled stat row');

  const chickenJ = journalAnimalData(sim, 'chicken');
  assert.ok(chickenJ.attempts > 0, 'chicken attempts should be nonzero, got ' + chickenJ.attempts);
  assert.ok(chickenJ.kills > 0, 'chicken caught should be nonzero, got ' + chickenJ.kills);
  assert.ok(chickenJ.filledRows.length > 0, 'chicken should have at least one filled stat row');

  const deerJ = journalAnimalData(sim, 'deer');
  assert.ok(deerJ.attempts > 0, 'event deer attempts should be nonzero, got ' + deerJ.attempts);
  assert.ok(deerJ.kills > 0, 'event deer caught should be nonzero, got ' + deerJ.kills);
  assert.ok(deerJ.filledRows.length > 0, 'event deer should have at least one filled stat row');
});


test('Craft duration falls with skill', () => {
  const slow = craftDurationTicks(tuning, 'tent', 0);
  const fast = craftDurationTicks(tuning, 'tent', 3);
  assert.ok(fast < slow, 'tent duration should fall with skill (' + fast + ' < ' + slow + ')');
  assert.ok(craftDurationTicks(tuning, 'spear', 0) < craftDurationTicks(tuning, 'tent', 0), 'spear should be quicker than tent');
});

test('Craft fail rate falls with skill and intel', () => {
  const low = craftSuccessChance(tuning, 'bow', 0, 5, false);
  const skilled = craftSuccessChance(tuning, 'bow', 3, 5, false);
  const smart = craftSuccessChance(tuning, 'bow', 0, 10, false);
  assert.ok(skilled > low, 'skill should raise success');
  assert.ok(smart > low, 'intel should raise success');
});

test('Failed craft loses only consumedOnFail materials and gives partial XP', () => {
  let failed = null;
  for (let seed = 1; seed < 80 && !failed; seed++) {
    const sim = createSim({ seed, climate: 'temperate', tuning, enableEvents: false });
    const h = sim.human;
    h.stats.intelligence = 8;
    h.inventory = { stick: 3, string: 2 };
    sim.world.animals = [];
    for (let i = 0; i < 80; i++) {
      if (!h.crafting) h.action = { type: 'craft', recipeId: 'bow', targetPos: { x: h.x, y: h.y }, label: 'Craft Bow' };
      stepSim(sim);
      if (sim.log.some(e => /Fumbled the bow/.test(e.text))) { failed = sim; break; }
      if ((h.inventory.bow || 0) > 0) break;
    }
  }
  assert.ok(failed, 'expected a failed bow craft');
  const h = failed.human;
  assert.equal(h.inventory.string || 0, 1, 'failed bow should lose the string');
  assert.equal(h.inventory.stick || 0, 3, 'failed bow should keep the stick');
  const xp = h.skills.knapping.uses;
  assert.ok(xp > 0 && xp < (tuning.crafting.successXp ?? 1), 'failure should give partial XP, got ' + xp);
});

test('Intel minimum blocks complex recipes', () => {
  assert.equal(recipeIntelBlocked(tuning, 'bow', 5), true);
  assert.equal(recipeIntelBlocked(tuning, 'bow', 8), false);
  assert.equal(recipeIntelBlocked(tuning, 'spear', 1), false);
  const sim = createSim({ seed: 77, climate: 'temperate', tuning, enableEvents: false });
  sim.human.stats.intelligence = 5;
  sim.human.inventory.stick = 2;
  sim.human.inventory.string = 2;
  sim.memory.discoveries.bow = { day: 1, tick: 1, label: 'Bow' };
  sim.stage.level = 3; // bows unlock in the Fortify stage
  const base = gatherPerceptions(sim);
  const low = decideAction({ ...base, stats: { ...base.stats, intelligence: 5 }, inventory: { ...base.inventory, stick: 2, string: 2 } }, sim.memory, tuning, sim.rng);
  const high = decideAction({ ...base, stats: { ...base.stats, intelligence: 9 }, inventory: { ...base.inventory, stick: 2, string: 2 } }, sim.memory, tuning, sim.rng);
  const hasBow = (res) => res.candidates.some(c => c.recipeId === 'bow');
  assert.equal(hasBow(low), false, 'low intel should not consider the bow');
  assert.equal(hasBow(high), true, 'high intel should consider the bow');
});

test('Last-hide safeguard blocks risky hide crafts unless success is high', () => {
  const sim = createSim({ seed: 88, climate: 'temperate', tuning, enableEvents: false });
  sim.human.inventory.hide = 1;
  sim.human.stats.intelligence = 5;
  sim.human.skills.sewing = { uses: 0, level: 0 };
  assert.equal(craftSafeguardBlocks(sim, 'string'), true, 'last hide should be protected');
  sim.human.inventory.hide = 3;
  sim.human.needs.temp = 80;
  assert.equal(craftSafeguardBlocks(sim, 'string'), false, 'spare hides may be risked when warm');
  sim.human.needs.temp = 20;
  sim.human.inventory.stick = 1;
  sim.human.skills.firemaking = { uses: 0, level: 0 };
  sim.human.inventory.stick = 1;
  sim.human.inventory.string = 1;
  sim.human.skills.knapping = { uses: 0, level: 0 };
  sim.human.inventory.flint = 1;
  sim.human.inventory.stone = 1;
  assert.equal(craftSafeguardBlocks(sim, 'knife'), true, 'freezing should not risk flint on a non-warmth craft at low success');
  assert.equal(craftSafeguardBlocks(sim, 'fire'), false, 'freezing should still allow lighting a fire');
});


test('Camp routing does not give up when a soft route exists', () => {
  const sim = createSim({ seed: 91, climate: 'temperate', tuning, enableEvents: false });
  const W = sim.world;
  for (let y = 0; y < W.height; y++) for (let x = 0; x < W.width; x++) W.tiles[y * W.width + x] = 'rock';
  const cy = 6;
  for (let x = 2; x <= 14; x++) W.tiles[cy * W.width + x] = 'grass';
  W.animals = []; W.items = []; W.plants = []; W.fires = [];
  const h = sim.human;
  h.x = 3.5; h.y = cy + 0.5;
  h.needs.sleep = 20;
  h.needs.temp = 30;
  h.inventory.spear = 1;
  W.camp = { x: 12.5, y: cy + 0.5, setTick: 0, establishedDay: 1, markerPos: { x: 13.2, y: cy + 0.5 }, tent: { x: 12.5, y: cy + 0.5 }, bed: null, nightsSurvived: 1, wasAtCampThisNight: false };
  W.fires.push({ id: W.nextId++, x: 12.5, y: cy + 0.5, ttl: 2000, isCampFire: true });
  const wolf = {
    id: W.nextId++, kind: 'wolf', x: 8.5, y: cy + 0.5, vx: 0, vy: 0, facing: 'left',
    hp: tuning.animals.wolf.hp, maxHp: tuning.animals.wolf.hp, alive: true, deadAtTick: 0,
    state: 'idle', targetX: 8.5, targetY: cy + 0.5, stateTimer: 1e9, attackCooldown: 99, frozen: true
  };
  W.animals.push(wolf);
  let gaveUp = false;
  for (let i = 0; i < 180; i++) {
    h.action = { type: 'return_camp', targetPos: { x: W.camp.tent.x, y: W.camp.tent.y }, label: 'Head back to camp' };
    stepSim(sim);
    wolf.x = 8.5; wolf.y = cy + 0.5;
    if (sim.log.some(e => /Gave up on "Head back to camp"/.test(e.text) || /Gave up on "Sleep in tent"/.test(e.text))) gaveUp = true;
  }
  assert.equal(gaveUp, false, 'camp routing should not abandon when a soft route through the corridor exists');
  assert.ok(h.x > 6, 'human should make progress toward camp, x=' + h.x.toFixed(2));
});


function makeCamp(sim) {
  const h = sim.human;
  sim.world.camp = {
    x: h.x, y: h.y, setTick: 0, establishedDay: 1,
    markerPos: { x: h.x + 1, y: h.y }, tent: null, bed: null,
    nightsSurvived: 0, wasAtCampThisNight: false,
    basket: null, rack: null, torches: [], walls: [], farmPlot: null,
    animalIntrusions: 0, nightFear: 0
  };
  return sim.world.camp;
}

test('Carry limit is real and drops excess', () => {
  const sim = createSim({ seed: 41, climate: 'temperate', tuning, enableEvents: false });
  const h = sim.human;
  h.inventory = {};
  const cap = carryCapacity(tuning);
  assert.ok(cap < 18, 'carry capacity should be tighter than the old loose inventory cap');
  h.inventory.stone = 0;
  let added = 0;
  while (canCarry(tuning, h.inventory, 'stone', 1) && added < 400) {
    h.inventory.stone = (h.inventory.stone || 0) + 1;
    added++;
  }
  assert.equal(canCarry(tuning, h.inventory, 'stone', 1), false, 'cannot carry past capacity');
  h.inventory.stone += 3;
  enforceCarryLimit(sim);
  assert.ok(carryWeight(tuning, h.inventory) <= cap + 1e-6, 'excess is dropped, weight=' + carryWeight(tuning, h.inventory));
  assert.ok(sim.world.items.some(i => i.kind === 'stone'), 'dropped stones land on the ground');
});

test('Basket stores surplus and gives it back', () => {
  const sim = createSim({ seed: 42, climate: 'temperate', tuning, enableEvents: false });
  const camp = makeCamp(sim);
  assert.equal(placeCampOutput(sim, 'basket'), true);
  sim.human.inventory = { stick: 4, hide: 3, spear: 1 };
  assert.equal(depositSurplus(sim), true, 'surplus should be stored');
  assert.ok((camp.basket.items.stick || 0) >= 1, 'extra sticks stored');
  assert.ok((sim.human.inventory.stick || 0) <= 2, 'keeps a small reserve of sticks');
  sim.human.inventory.hide = 0;
  assert.equal(withdrawNeeded(sim, 'hide'), true, 'can withdraw stored hide');
  assert.ok((sim.human.inventory.hide || 0) >= 1);
});

test('Food spoils, and the drying rack preserves meat', () => {
  const sim = createSim({ seed: 43, climate: 'temperate', tuning, enableEvents: false });
  const camp = makeCamp(sim);
  sim.human.inventory = { meat_raw: 1 };
  sim.human.foodAges = { meat_raw: [0] };
  const spoil = tuning.camp2.spoilTicks.meat_raw;
  for (let i = 0; i < spoil + 2; i++) updateSpoilage(sim);
  assert.equal(sim.human.inventory.meat_raw || 0, 0, 'raw meat should spoil');

  placeCampOutput(sim, 'drying_rack');
  camp.rack.slots = [{ kind: 'meat_raw', dry: 0, age: 0 }];
  const dryNeed = tuning.camp2.dryTicks;
  for (let i = 0; i < dryNeed + 2; i++) updateSpoilage(sim);
  assert.equal(camp.rack.slots[0].kind, 'meat_dried', 'rack turns meat into dried meat');
  for (let i = 0; i < spoil + 2; i++) updateSpoilage(sim);
  assert.equal(camp.rack.slots.length, 1, 'dried meat should still be there after raw meat would have spoiled');
});

test('Torches burn out and lit torches make predators avoid the light', () => {
  const sim = createSim({ seed: 44, climate: 'temperate', tuning, enableEvents: false });
  const camp = makeCamp(sim);
  placeCampOutput(sim, 'torch');
  assert.equal(camp.torches[0].state, 'lit');
  sim.isNight = true;
  assert.equal(tileLitByTorch(sim, camp.torches[0].x, camp.torches[0].y), true);
  const wolf = { kind: 'wolf', x: camp.torches[0].x + 0.4, y: camp.torches[0].y, state: 'hunt', targetX: sim.human.x, targetY: sim.human.y };
  assert.equal(predatorLightResponse(sim, wolf), true, 'predator in torchlight should turn away');
  assert.equal(wolf.state, 'flee');
  camp.torches[0].fuel = 1;
  updateTorches(sim);
  assert.equal(camp.torches[0].state, 'burnt', 'torch burns out when fuel is gone');
  assert.equal(tileLitByTorch(sim, camp.torches[0].x, camp.torches[0].y), false);
});

test('Walls block animals, gate lets the human through, damage and repair work', () => {
  const sim = createSim({ seed: 45, climate: 'temperate', tuning, enableEvents: false });
  const camp = makeCamp(sim);
  const ring = ringTiles(sim);
  assert.ok(ring.length >= 8, 'camp ring should have sections');
  for (const slot of ring) {
    camp.walls.push({
      tx: slot.tx, ty: slot.ty, kind: 'palisade', state: 'intact',
      gate: Boolean(slot.gate), hp: 3, dx: slot.dx, dy: slot.dy
    });
  }
  const wall = camp.walls.find(w => !w.gate);
  const gate = camp.walls.find(w => w.gate);
  assert.ok(wall && gate, 'ring includes a gate');
  assert.equal(wallBlocksAnimal(sim, wall.tx, wall.ty, 'wolf'), true);
  assert.equal(wallBlocksAnimal(sim, gate.tx, gate.ty, 'wolf'), true, 'animals cannot use the gate');
  assert.equal(wallBlocksHuman(sim, wall.tx, wall.ty), true, 'palisade blocks the human');
  assert.equal(wallBlocksHuman(sim, gate.tx, gate.ty), false, 'human can pass the gate');

  camp.walls = [{ tx: wall.tx, ty: wall.ty, kind: 'fence', state: 'intact', gate: false, hp: 3 }];
  assert.equal(wallBlocksAnimal(sim, wall.tx, wall.ty, 'chicken'), true, 'fence puts off chickens');
  assert.equal(wallBlocksAnimal(sim, wall.tx, wall.ty, 'wolf'), false, 'fence does not stop wolves');

  camp.walls = [{ tx: wall.tx, ty: wall.ty, kind: 'palisade', state: 'intact', gate: false, hp: 3 }];
  sim.world.animals = [{
    id: 999, kind: 'wolf', x: wall.tx + 0.5, y: wall.ty + 0.5, alive: true, state: 'hunt'
  }];
  const oldChance = tuning.camp2.wallDamageChance;
  tuning.camp2.wallDamageChance = 1;
  for (let i = 0; i < 6 && camp.walls[0].state !== 'broken'; i++) updateWallDamage(sim);
  tuning.camp2.wallDamageChance = oldChance;
  assert.ok(camp.walls[0].state === 'damaged' || camp.walls[0].state === 'broken', 'wolf damages the wall, state=' + camp.walls[0].state);
  camp.walls[0].state = 'broken';
  camp.walls[0].hp = 0;
  assert.equal(wallBlocksAnimal(sim, wall.tx, wall.ty, 'wolf'), false, 'broken section no longer blocks');
  sim.human.x = wall.tx + 0.5;
  sim.human.y = wall.ty + 0.5;
  sim.human.inventory.log = 1;
  assert.equal(repairWall(sim), true);
  assert.equal(camp.walls[0].state, 'intact');
  assert.equal(wallBlocksAnimal(sim, wall.tx, wall.ty, 'wolf'), true);
});


test('Skinning with a knife yields meat, hide, fat and 1-3 bones and leaves a skeleton', () => {
  const sim = createSim({ seed: 11, climate: 'temperate', tuning, enableEvents: false });
  const deer = sim.world.animals.find(a => a.kind === 'deer');
  assert.ok(deer, 'deer');
  deer.alive = false;
  deer.deadAtTick = sim.tick;
  markCarcass(sim, deer);
  sim.human.inventory.knife = 1;
  const meat = sim.human.inventory.meat_raw || 0;
  finishSkin(sim, deer);
  assert.ok((sim.human.inventory.meat_raw || 0) > meat, 'meat from skinning');
  assert.ok((sim.human.inventory.hide || 0) >= 1, 'hide from knife skinning');
  assert.ok((sim.human.inventory.bone || 0) >= 1 && (sim.human.inventory.bone || 0) <= 3, '1-3 bones');
  assert.ok(deer.skeleton, 'skeleton remains');
  assert.equal(carcassSpriteKey(deer), 'animal_deer_skeleton');
});

test('Skinning without a knife gives a reduced yield', () => {
  const sim = createSim({ seed: 12, climate: 'temperate', tuning, enableEvents: false });
  const deer = sim.world.animals.find(a => a.kind === 'deer');
  deer.alive = false;
  deer.deadAtTick = sim.tick;
  markCarcass(sim, deer);
  sim.human.inventory.knife = 0;
  finishSkin(sim, deer);
  assert.ok((sim.human.inventory.meat_raw || 0) >= 1, 'meat without knife');
  assert.equal(sim.human.inventory.bone || 0, 0, 'no bones without knife');
  assert.equal(sim.human.inventory.fat || 0, 0, 'no fat without knife');
});

test('Carcasses spoil and skeletons fade', () => {
  const sim = createSim({ seed: 13, climate: 'temperate', tuning, enableEvents: false });
  const rabbit = sim.world.animals.find(a => a.kind === 'rabbit');
  rabbit.alive = false;
  rabbit.deadAtTick = sim.tick;
  markCarcass(sim, rabbit);
  rabbit.carcassTick = sim.tick - (tuning.tools.carcassSpoilTicks + 1);
  updateCarcasses(sim);
  assert.equal(rabbit.spoiled, true, 'carcass spoils');
  rabbit.carcass = false;
  rabbit.skeleton = true;
  rabbit.skeletonTick = sim.tick - tuning.tools.skeletonFadeTicks - 1;
  updateCarcasses(sim);
  assert.equal(rabbit.skeletonGone, true, 'skeleton is cleaned up');
});

test('Hammer recipe and palisade requires hammer and axe', () => {
  const r = tuning.recipes.hammer;
  assert.deepEqual(r.inputs, { stone: 1, stick: 1, string: 1 });
  assert.deepEqual(tuning.recipes.palisade.requiresTools, ['axe', 'hammer']);
  const sim = createSim({ seed: 14, climate: 'temperate', tuning, enableEvents: false });
  sim.human.inventory.hammer = 1;
  assert.ok(hammerSpeed(sim) < 1, 'hammer speeds building');
});

test('Fishing rod uses a bone hook and success rises with nearby fish', () => {
  assert.deepEqual(tuning.recipes.fishing_rod.inputs, { stick: 1, string: 1, bone: 1 });
  assert.equal(tuning.recipes.bone_hook.inputs.bone, 1);
  const sim = createSim({ seed: 15, climate: 'temperate', tuning, enableEvents: false });
  sim.human.inventory.fishing_rod = 1;
  const fish = sim.world.animals.filter(a => a.kind === 'fish');
  const x = fish[0]?.x ?? sim.human.x;
  const y = fish[0]?.y ?? sim.human.y;
  const withFish = fishingSuccess(sim, x, y);
  for (const f of fish) f.alive = false;
  const without = fishingSuccess(sim, x, y);
  assert.ok(withFish > without, 'nearby fish improve success ' + withFish + ' vs ' + without);
});

test('Bone needle speeds clothing and string and improves success', () => {
  assert.equal(tuning.recipes.bone_needle.inputs.bone, 1);
  assert.equal(tuning.recipes.bone_needle.requiresTool, 'knife');
  const sim = createSim({ seed: 16, climate: 'temperate', tuning, enableEvents: false });
  const before = needleFactor(sim);
  sim.human.inventory.bone_needle = 1;
  const after = needleFactor(sim);
  assert.ok(after.duration < before.duration || after.duration < 1, 'needle is faster');
  assert.ok(after.success > 0, 'needle improves success');
});

test('Waterskin fills at water and can be drunk away from the river', () => {
  assert.deepEqual(tuning.recipes.waterskin.inputs, { hide: 1, string: 1 });
  const sim = createSim({ seed: 17, climate: 'temperate', tuning, enableEvents: false });
  sim.human.inventory.waterskin = 1;
  assert.equal(fillWaterskin(sim), true);
  assert.ok(sim.human.waterskinWater > 0, 'filled');
  sim.human.needs.thirst = 20;
  assert.equal(drinkWaterskin(sim), true);
  assert.ok(sim.human.needs.thirst > 20, 'drank from waterskin');
});

test('Digging stick improves root yield', () => {
  assert.equal(tuning.recipes.digging_stick.requiresTool, 'knife');
  const sim = createSim({ seed: 18, climate: 'temperate', tuning, enableEvents: false });
  assert.equal(rootBonus(sim, 'root'), 0);
  sim.human.inventory.digging_stick = 1;
  assert.ok(rootBonus(sim, 'root') > 0, 'better roots');
  assert.equal(rootBonus(sim, 'berry_good'), 0);
});

test('Tool wear breaks a tool and camp repair restores it', () => {
  const sim = createSim({ seed: 19, climate: 'temperate', tuning, enableEvents: false });
  sim.human.inventory.knife = 1;
  sim.human.durability = { knife: 3 };
  wearTool(sim, 'knife', 3);
  assert.equal(sim.human.inventory.knife || 0, 0, 'knife breaks at zero');
  assert.ok(sim.log.some(l => l.text.includes('broke')), 'breakage logged');
  sim.world.camp = { x: sim.human.x, y: sim.human.y, markerPos: { x: sim.human.x, y: sim.human.y } };
  sim.human.inventory.flint = 1;
  assert.equal(repairTool(sim, 'knife'), true);
  assert.equal(sim.human.inventory.knife, 1);
  assert.equal(sim.human.durability.knife, 100);
  assert.ok(sim.log.some(l => l.text.includes('Repaired the knife')), 'repair logged');
  assert.equal(durabilityBarKey(100), 'ui_durability_full');
  assert.equal(durabilityBarKey(50), 'ui_durability_mid');
  assert.equal(durabilityBarKey(10), 'ui_durability_low');
  assert.equal(durabilityBarKey(0), 'ui_durability_empty');
  assert.equal(toolsItemArtKey('hammer', 20), 'item_hammer_stone_worn');
  assert.equal(toolsItemArtKey('fishing_rod', 100), 'item_rod');
});



test('Hammer stays a palisade requirement and is easier to discover', () => {
  assert.deepEqual(tuning.recipes.palisade.requiresTools, ['axe', 'hammer']);
  assert.ok(tuning.crafting.minIntel.hammer <= 4.6, 'hammer intel gate lowered');
  assert.ok(tuning.tools.skinSeconds <= 1.4, 'skinning is shorter');
  assert.ok(tuning.tools.predatorSmellChance <= 0.05, 'carcass predator pull stays a light touch');
});

console.log('\n=== BALANCE REPORT (' + RUNS_PER_CLIMATE + ' seeded runs per climate, max 12d) ===');
console.log(JSON.stringify({ temperate: tempSum, cold: coldSum }, null, 2));

// ---- BIOME MAP EXPANSION TESTS ----

test('Biome generation produces 48x36 map with all 4 biomes and snow strictly in uplands', () => {
  for (const seed of [1000, 1037, 1074, 2026]) {
    const sim = createSim({ seed, biome: 'meadow', tuning, enableEvents: false });
    const W = sim.world;
    assert.equal(W.width, 48, 'map width should be 48');
    assert.equal(W.height, 36, 'map height should be 36');
    const counts = { meadow: 0, woodland: 0, shore: 0, uplands: 0 };
    let snowOutsideUplands = 0;
    let snowInUplands = 0;
    for (let y = 0; y < W.height; y++) {
      for (let x = 0; x < W.width; x++) {
        const idx = y * W.width + x;
        const b = W.biomes[idx];
        const t = W.tiles[idx];
        if (counts[b] != null && isWalkable(W, x, y)) counts[b]++;
        if (t === TILE.SNOW) {
          if (b === BIOME.UPLANDS) snowInUplands++;
          else snowOutsideUplands++;
        }
      }
    }
    for (const b of PLAYABLE_BIOMES) {
      assert.ok(counts[b] >= 60, `seed ${seed}: biome ${b} too small (${counts[b]})`);
    }
    assert.equal(snowOutsideUplands, 0, `seed ${seed}: snow appeared outside uplands`);
    assert.ok(snowInUplands > 0, `seed ${seed}: uplands should contain snow tiles`);
  }
});

test('Map borders are impassable (mountains north+1 side, water south+other side) with 1-2 sealed cave mouths', () => {
  for (const seed of [1000, 1037, 1074, 2026]) {
    const sim = createSim({ seed, biome: 'meadow', tuning, enableEvents: false });
    const W = sim.world;
    for (let x = 0; x < W.width; x++) {
      assert.equal(isWalkable(W, x, 0), false, `seed ${seed}: north edge (${x},0) walkable`);
      assert.equal(isWalkable(W, x, W.height - 1), false, `seed ${seed}: south edge (${x},${W.height - 1}) walkable`);
    }
    for (let y = 0; y < W.height; y++) {
      assert.equal(isWalkable(W, 0, y), false, `seed ${seed}: west edge (0,${y}) walkable`);
      assert.equal(isWalkable(W, W.width - 1, y), false, `seed ${seed}: east edge (${W.width - 1},${y}) walkable`);
    }
    assert.ok(W.mountainSide === 'west' || W.mountainSide === 'east', 'mountainSide should be west or east');
    assert.ok(W.caveMouths.length >= 1 && W.caveMouths.length <= 2, `expected 1-2 cave mouths, got ${W.caveMouths.length}`);
    for (const cm of W.caveMouths) {
      assert.equal(W.tiles[cm.ty * W.width + cm.tx], TILE.CAVE_MOUTH, 'cave mouth tile should be TILE.CAVE_MOUTH');
      assert.equal(isWalkable(W, cm.tx, cm.ty), false, 'cave mouth must be impassable');
    }
  }
});

test('Spawn biome picker places human in chosen biome and maps legacy climate params', () => {
  for (const b of PLAYABLE_BIOMES) {
    const sim = createSim({ seed: 1000, biome: b, tuning, enableEvents: false });
    assert.equal(sim.spawnBiome, b);
    assert.equal(biomeAt(sim.world, sim.human.x, sim.human.y), b, `human should start inside ${b}`);
  }
  const legTemp = createSim({ seed: 1000, climate: 'temperate', tuning, enableEvents: false });
  assert.equal(legTemp.spawnBiome, BIOME.MEADOW, 'temperate should map to meadow');
  const legCold = createSim({ seed: 1000, climate: 'cold', tuning, enableEvents: false });
  assert.equal(legCold.spawnBiome, BIOME.UPLANDS, 'cold should map to uplands');
});

test('Per-tile temperature is colder in uplands than in meadow', () => {
  const sim = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false });
  const mTile = sim.world.biomeTiles.meadow[0];
  const uTile = sim.world.biomeTiles.uplands[0];
  const tM = tempAtTile(sim, mTile.x, mTile.y);
  const tU = tempAtTile(sim, uTile.x, uTile.y);
  assert.ok(tU < tM - 5, `expected uplands (${tU}C) much colder than meadow (${tM}C)`);
});

test('Animals spawn in home biomes and stay mostly inside them (soft leash)', () => {
  const sim = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false });
  let samples = 0;
  let inHome = 0;
  for (let t = 0; t < 1200; t++) {
    stepSim(sim);
    if (t % 60 === 0) {
      for (const a of sim.world.animals) {
        const def = tuning.animals[a.kind];
        if (!a.alive || def.inWater || !def.homeBiomes) continue;
        samples++;
        if (def.homeBiomes.includes(biomeAt(sim.world, a.x, a.y))) inHome++;
      }
    }
  }
  const ratio = samples ? inHome / samples : 0;
  assert.ok(ratio >= 0.65, `expected >=65% of land animal samples in home biomes, got ${(ratio * 100).toFixed(1)}%`);
});

test('UI temperature gauge uses a fixed scale and the air temperature at the current tile', () => {
  assert.equal(temperaturePosition(-10), 0);
  assert.equal(temperaturePosition(35), 100);
  assert.equal(temperaturePosition(-30), 0);
  assert.equal(temperaturePosition(50), 100);
  assert.ok(Math.abs(temperaturePosition(5) - 100 / 3) < 1e-9);
  assert.equal(temperatureText(11.6), '12°C');
  assert.equal(temperatureText(-3.2), '-3°C');
  assert.equal(temperatureText(-0.2), '0°C');

  const sim = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false });
  sim.weather = 'clear';
  sim.isNight = false;
  sim.dayProgress = 0;
  const found = {};
  for (let y = 0; y < sim.world.height; y++) for (let x = 0; x < sim.world.width; x++) {
    const b = biomeAt(sim.world, x + 0.5, y + 0.5);
    if (b && !found[b]) found[b] = { x: x + 0.5, y: y + 0.5 };
  }
  assert.ok(found.meadow && found.uplands);
  assert.ok(tempAtTile(sim, found.uplands.x, found.uplands.y) < tempAtTile(sim, found.meadow.x, found.meadow.y));
});

test('UI hides single counts for non-stackable items and keeps counts for stackable ones', () => {
  for (const k of [...WEAR_TOOLS, 'waterskin', 'bone_hook', 'clothing']) {
    assert.equal(inventoryCount(k, 1, tuning), '', k);
    assert.equal(inventoryCount(k, 2, tuning), ' ×2', k);
  }
  for (const k of ['stick', 'flint', 'fibre', 'meat_raw', 'arrow', 'hide']) {
    assert.equal(inventoryCount(k, 1, tuning), ' ×1', k);
    assert.equal(inventoryCount(k, 3, tuning), ' ×3', k);
  }
  const a = randomSeed(1000, () => 0);
  assert.equal(a, 1);
  assert.notEqual(randomSeed(1, () => 0), 1);
  assert.equal(randomSeed(1, () => 0.9999999), 999999);
});

test('Tools remain a single inventory entry per tool during normal play', () => {
  const seen = new Set();
  for (const biome of ['meadow', 'woodland']) {
    const sim = createSim({ seed: 1000, biome, tuning, enableEvents: false });
    for (let t = 0; t < tuning.sim.dayLengthTicks * 4 && sim.human.alive; t++) {
      stepSim(sim);
      if (t % 20 !== 0) continue;
      for (const k of [...WEAR_TOOLS, 'waterskin']) {
        const n = sim.human.inventory[k] || 0;
        if (n > 0) seen.add(k);
        assert.ok(n <= 1, k + ' count ' + n);
      }
    }
  }
  assert.ok(seen.size > 0);
});

registerPlannerTests(test, tuning);
registerLedgerTests(test, tuning);
registerMasteryTests(test, tuning);
registerAnims2Tests(test, tuning);
registerCombatTests(test, tuning);
registerJournalItemsTests(test, tuning);
registerCaveTests(test, tuning);
registerAudioTests(test, tuning);
await registerNightFuelTests(test, tuning);
registerLabTests(test, tuning);
registerAiFixTests(test, tuning);
registerSocialTests(test, tuning);
registerReviveTests(test, tuning);
registerTreeHealthTests(test, tuning);
registerStockpileTests(test, tuning);

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
