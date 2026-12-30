// Pure fixed-timestep simulation (10 ticks/sec) for the Hunter-Gatherer AI game.

import { emitSound, craftSound } from './audio.js';
import { createRng } from './rng.js';
import { chooseDelveAction, delveReady, controlDelve, executeDelve, updateDelve, delveRecipeLock, placeWorkshop } from './delve.js';
import * as Combat from './combat.js';
import { animalReceiveDamage, provokeAnimal, retaliationChance as animalRetaliationChance, animalName } from './animal-combat.js';
import { isPlacementRecipe, approachPlacement, approachTree, chopTree, updateFelledTrees, } from './placement.js';
import { treesEnabled, hitTree, damagedTree, preferredDamagedTree, keepDamagedTree } from './trees.js';
import {
  TILE, BIOME, normalizeBiome, biomeAt, createWorld, dist, isWalkable, isWater, findNearestWaterShore,
  spawnPlant, spawnGroundItem, spawnAnimal, randomPassablePos, randomBiomePos, randomWaterPos, findPath, findPathAStar, findCampSpot
} from './world.js';
import {
  createMemory, getBelief, recordObservation, recordDiscovery, hasDiscovery,
  decayMemory, formatBelief, listLearnedBeliefs, prettyName, markSeen, markBerryTasted
} from './memory.js';
import { decideAction, bestHeldWeapon, goalKeyOf } from './ai.js';
import { prepareFuelRun, applyFuelRun, refuelCampFire } from './fuel.js';
import { generatePlan } from './planner.js';
import { boardActive, briefingBlocks, initBriefing, onNewDay, applyRoleBias } from './board.js';
import { updateSocial } from './social.js';
import {
  canGoDown, downHuman, updateDowned, endIfNobodyStanding, applyRescueDecision, executeRescue, applyRecovery, recoverySpeed, applyPostReviveCare,
  isDowned, runOngoing
} from './revive.js';
import { isMultiAgent, reservationKey, pruneReservations, isReservedByOther, syncReservation, perceivePeers } from './coop.js';
import { updatePlanner, computeStock, applyPlannerDecision, recordPlanWork, planThought, plannerEnabled, plannerTier, isUrgent, recordPlanRouteFailure } from './planner.js';
export { suggestTask } from './planner.js';
import { stagesEnabled, stageLevel, actionUnlocked, initStages } from './stages.js';
import {
  seedFibre, spawnCampResources, updateSpoilage, enforceCarryLimit, canCarry, carryWeight, carryCapacity,
  grantKillExtras, grantLogFromChop, placeCampOutput, recipeAlreadyBuilt, updateTorches, updateWallDamage,
  noteCampPressure, predatorLightResponse, animalStepBlocked, routeAnimalAroundWalls, humanCanStand,
  wallBlocksHuman, executeCamp2Action, ringTiles, ensureCampStructures, perimeterProgress
} from './camp2.js';
import {
  ensureToolState, markCarcass, updateCarcasses, wearTool, noteToolMade, wearPenalty,
  hammerSpeed, needleFactor, rootBonus, executeToolsAction, fishNearby, WEAR_TOOLS, bestTool
} from './tools.js';

export function deriveStats(genes, tuning) {
  const g = { ...tuning.genes.defaults, ...genes };
  const e = tuning.genes.effects;
  return {
    strength: g.strength,
    stamina: g.stamina,
    intelligence: g.intelligence,
    speed: g.speed,
    size: g.size,
    maxHealth: Math.round(e.baseHealthMax + g.size * e.healthPerSize),
    baseAttack: e.baseAttack + g.strength * e.attackPerStrength,
    moveSpeed: e.baseSpeedTilesPerSec + g.speed * e.speedPerPoint
  };
}

const AGENT_PRESETS = [
  { name: 'Aelric', tint: null, badgeColor: '#f4d35e' },
  { name: 'Bram', tint: '#7dd3fc', badgeColor: '#38bdf8' },
  { name: 'Cora', tint: '#d8b4fe', badgeColor: '#c084fc' },
  { name: 'Dain', tint: '#86efac', badgeColor: '#4ade80' }
];

const SPAWN_OFFSETS = [
  [0, 0], [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]
];

function agentSpawnPos(world, index, taken) {
  if (index === 0) return { x: world.spawn.x, y: world.spawn.y };
  const bx = Math.floor(world.spawn.x), by = Math.floor(world.spawn.y);
  for (const [dx, dy] of SPAWN_OFFSETS) {
    const tx = bx + dx, ty = by + dy;
    if (tx < 1 || ty < 1 || tx >= world.width - 1 || ty >= world.height - 1) continue;
    if (!isWalkable(world, tx, ty)) continue;
    const key = tx + ',' + ty;
    if (taken.has(key)) continue;
    taken.add(key);
    return { x: tx + 0.5, y: ty + 0.5 };
  }
  return { x: world.spawn.x, y: world.spawn.y };
}

export function createAgent({ id = 0, name = 'Hunter', tint = null, badgeColor = '#f4d35e', spawn, spawnBiome, genes = {}, tuning, ambientTempC }) {
  const stats = deriveStats(genes, tuning);
  const startNeeds = { ...tuning.needs.start, health: stats.maxHealth };
  if (spawnBiome === BIOME.UPLANDS) startNeeds.temp = 60;
  return {
    id,
    name,
    tint,
    badgeColor,
    memory: createMemory(tuning),
    decisionTraces: [],
    delveAction: undefined,
    deathSummary: null,
    nudgeBias: {},
    currentBiome: spawnBiome,
    ambientTempC,
    x: spawn.x,
    y: spawn.y,
    prevX: spawn.x,
    prevY: spawn.y,
    facing: 'right',
    pose: 'idle',
    poseTimer: 0,
    genes: { ...tuning.genes.defaults, ...genes },
    stats,
    needs: startNeeds,
    inventory: {},
    wearingClothing: false,
    action: null,
    actionCooldown: 0,
    thought: 'Waking up with only instincts...',
    alive: true,
    causeOfDeath: null,
    cookedMealsEaten: 0,
    huntsWon: 0,
    animalAttempts: {},
    animalKills: {},
    animalHarm: {},
    huntAttemptMemo: {},
    wetness: 0,
    inTent: false,
    skills: {
      spear_hunting: { uses: 0, level: 0 },
      knapping: { uses: 0, level: 0 },
      firemaking: { uses: 0, level: 0 },
      cooking: { uses: 0, level: 0 },
      sewing: { uses: 0, level: 0 },
      archery: { uses: 0, level: 0 },
      woodcutting: { uses: 0, level: 0 },
      fishing: { uses: 0, level: 0 },
      skinning: { uses: 0, level: 0 }
    }
  };
}

export function agentById(sim, id) {
  if (!sim?.agents?.length) return sim?.human || null;
  if (id == null) return sim.agents[0];
  return sim.agents.find(a => a.id === id) || sim.agents[0];
}

export function selectedAgent(sim) {
  if (!sim?.agents?.length) return sim?.human || null;
  const idx = Math.max(0, Math.min(sim.agents.length - 1, sim.selectedAgentIndex || 0));
  return sim.agents[idx] || sim.agents[0];
}

export function createSim({ seed = 42, biome = null, climate = null, genes = {}, tuning, enableEvents = true, mode = 'normal', agentCount = null, agentGenes = null, enableBriefing = false }) {
  const rng = createRng(seed);
  const spawnBiome = normalizeBiome(biome || climate || 'meadow');
  const climateId = spawnBiome === BIOME.UPLANDS ? 'cold' : 'temperate';
  const biomeCfg = tuning.biomes?.[spawnBiome] || tuning.climates[climateId] || tuning.climates.temperate;
  const world = createWorld(tuning, spawnBiome, rng);
  const initialWeather = rng.weightedPick(biomeCfg.weatherWeights);

  const count = Math.max(1, agentCount ?? (mode === 'lab' ? 2 : 1));
  const taken = new Set([Math.floor(world.spawn.x) + ',' + Math.floor(world.spawn.y)]);
  const agents = [];
  for (let i = 0; i < count; i++) {
    const preset = AGENT_PRESETS[i % AGENT_PRESETS.length];
    const g = (Array.isArray(agentGenes) && agentGenes[i]) ? { ...genes, ...agentGenes[i] } : genes;
    const pos = agentSpawnPos(world, i, taken);
    agents.push(createAgent({
      id: i,
      name: count === 1 ? 'Hunter' : (i < AGENT_PRESETS.length ? preset.name : 'Hunter ' + (i + 1)),
      tint: count === 1 ? null : preset.tint,
      badgeColor: preset.badgeColor,
      spawn: pos,
      spawnBiome,
      genes: g,
      tuning,
      ambientTempC: biomeCfg.baseTempC
    }));
  }

  const sim = {
    seed: rng.seed,
    mode,
    tuning,
    rng,
    spawnBiome,
    biomeId: spawnBiome,
    currentBiome: spawnBiome,
    climateId,
    enableEvents,
    tick: 0,
    day: 1,
    dayProgress: 0.25, // start at morning (6:00)
    isNight: false,
    weather: initialWeather,
    weatherTimer: rng.int(tuning.weather.minDurationTicks, tuning.weather.maxDurationTicks),
    ambientTempC: biomeCfg.baseTempC,
    world,
    agents,
    selectedAgentIndex: 0,
    reservations: new Map(),
    nudgeCooldowns: {},
    activeEvent: null,
    lastEventTick: 0,
    seenEvents: [],
    log: [],
    popups: [],
    soundQueue: []
  };

  Object.defineProperties(sim, {
    human: {
      enumerable: true, configurable: true,
      get() { return sim.agents[0]; },
      set(v) { sim.agents[0] = v; }
    },
    memory: {
      enumerable: true, configurable: true,
      get() { return sim.agents[0]?.memory; },
      set(v) { if (sim.agents[0]) sim.agents[0].memory = v; }
    },
    decisionTraces: {
      enumerable: true, configurable: true,
      get() { return sim.agents[0]?.decisionTraces; },
      set(v) { if (sim.agents[0]) sim.agents[0].decisionTraces = v; }
    },
    delveAction: {
      enumerable: true, configurable: true,
      get() { return sim.agents[0]?.delveAction; },
      set(v) { if (sim.agents[0]) sim.agents[0].delveAction = v; }
    },
    deathSummary: {
      enumerable: true, configurable: true,
      get() { return sim.agents[0]?.deathSummary ?? null; },
      set(v) { if (sim.agents[0]) sim.agents[0].deathSummary = v; }
    }
  });

  seedFibre(sim);
  if (stagesEnabled(sim.tuning)) initStages(sim);
  if (mode === 'lab' && count > 1) {
    sim.enableBriefing = Boolean(enableBriefing);
    sim.autoRunMornings = false;
    sim.morningBriefing = null;
    sim.campBoard = null;
    for (const a of sim.agents) a.role = 'allrounder';
  }
  for (const a of sim.agents) updatePlanner(sim, a);
  if (boardActive(sim)) initBriefing(sim, generatePlan);
  pushLog(sim, count > 1
    ? `Day 1: ${count} hunters arrived in the ${biomeCfg.label.toLowerCase()} (Lab mode).`
    : `Day 1: Born in the ${biomeCfg.label.toLowerCase()} with instincts only.`, 'milestone');
  return sim;
}

export function pushLog(sim, text, kind = 'info') {
  sim.log.unshift({ tick: sim.tick, day: sim.day, text, kind });
  if (sim.log.length > sim.tuning.sim.logHistoryLimit) {
    sim.log.length = sim.tuning.sim.logHistoryLimit;
  }
}

export function pushPopup(sim, text, color = '#ffe58f', agent = sim.human) {
  sim.popups.push({
    x: agent.x,
    y: agent.y - 0.8,
    text,
    color,
    ttl: 28
  });
}

function bumpAnimal(map, kind) {
  if (!kind) return;
  map[kind] = (map[kind] || 0) + 1;
}

// One journal attempt per hunt engagement (a chase or attack on one animal), whatever the weapon.
function tuningGap(sim) {
  return Math.round((sim.tuning.sim.dayLengthTicks || 1200) * 0.08);
}

export function noteAnimalAttempt(sim, kind, agent = sim.human) {
  if (!kind) return;
  bumpAnimal(agent.animalAttempts, kind);
  markSeen(agent.memory, 'animals', kind, sim.tick);
}

export function addSkillUse(sim, skillId, agent = sim.human) {
  const sk = agent.skills && agent.skills[skillId];
  if (!sk) return;
  const cfg = sim.tuning.skills && sim.tuning.skills[skillId];
  const maxLevel = cfg?.maxLevel ?? 3;
  const perLevel = cfg?.usesPerLevel ?? 3;
  sk.uses += 1;
  sk.level = Math.min(maxLevel, Math.floor(sk.uses / perLevel));
  sk.lastUsedTick = sim.tick;
}


function craftTimeFactor(sim, recipeId, agent = sim.human) {
  let f = 1;
  if (recipeId === 'fence' || recipeId === 'palisade') f *= hammerSpeed(sim, agent);
  if (recipeId === 'clothing' || recipeId === 'string') f *= needleFactor(sim, agent).duration;
  const tool = sim.tuning.recipes[recipeId]?.requiresTool;
  if (tool) f *= 1 + wearPenalty(sim, tool, agent);
  return f;
}

function craftSuccessBonus(sim, recipeId, agent = sim.human) {
  if (recipeId === 'clothing' || recipeId === 'string') return needleFactor(sim, agent).success;
  return 0;
}

export function craftSkillId(tuning, recipeId) {
  return tuning.crafting?.skillByRecipe?.[recipeId] || 'knapping';
}

export function craftSkillLevel(sim, recipeId, agent = sim.human) {
  const id = craftSkillId(sim.tuning, recipeId);
  return agent.skills?.[id]?.level || 0;
}

export function craftDurationTicks(tuning, recipeId, skillLevel = 0) {
  const C = tuning.crafting || {};
  const base = C.durationSec?.[recipeId] ?? 2;
  const red = C.durationSkillReductionPerLevel ?? 0.14;
  const sec = Math.max(C.minDurationSec ?? 0.6, base * (1 - skillLevel * red));
  return Math.max(1, Math.round(sec * tuning.sim.ticksPerSecond));
}

export function craftSuccessChance(tuning, recipeId, skillLevel = 0, intelligence = 5, known = false) {
  const C = tuning.crafting || {};
  const base = C.baseSuccess?.[recipeId] ?? 0.55;
  const v = base
    + skillLevel * (C.successPerSkillLevel ?? 0.13)
    + (intelligence - 5) * (C.successPerIntelPoint ?? 0.04)
    + (known ? (C.knownSuccessBonus ?? 0.1) : 0);
  return Math.max(C.minSuccess ?? 0.16, Math.min(C.maxSuccess ?? 0.97, v));
}

export function recipeIntelBlocked(tuning, recipeId, intelligence) {
  const min = tuning.crafting?.minIntel?.[recipeId];
  return min !== undefined && intelligence < min;
}

function addSkillXp(sim, skillId, amount, agent = sim.human) {
  const sk = agent.skills && agent.skills[skillId];
  if (!sk) return;
  const cfg = sim.tuning.skills && sim.tuning.skills[skillId];
  const maxLevel = cfg?.maxLevel ?? 3;
  const perLevel = cfg?.usesPerLevel ?? 3;
  sk.uses = Math.round((sk.uses + amount) * 100) / 100;
  sk.level = Math.min(maxLevel, Math.floor(sk.uses / perLevel));
  sk.lastUsedTick = sim.tick;
}

export function craftSafeguardBlocks(sim, recipeId, agent = sim.human) {
  const T = sim.tuning;
  const C = T.crafting || {};
  const h = agent;
  const recipe = T.recipes[recipeId];
  if (!recipe) return false;
  const known = hasDiscovery(h.memory, recipeId);
  const chance = craftSuccessChance(T, recipeId, craftSkillLevel(sim, recipeId, h), h.stats.intelligence, known);
  if (chance >= (C.safeguardSuccessThreshold ?? 0.78)) return false;
  const failLoss = C.consumedOnFail?.[recipeId] || {};
  const hideLoss = failLoss.hide || 0;
  if (hideLoss > 0 && (h.inventory.hide || 0) <= hideLoss) return true;
  const freezing = h.needs.temp < (C.freezingTemp ?? 40);
  if (!freezing) return false;
  // Don't block the warmth crafts themselves; only other crafts that would spend warmth materials.
  if (recipe.category === 'warmth') return false;
  const warmthMats = ['hide', 'stick', 'flint'];
  return Object.keys(failLoss).some(k => warmthMats.includes(k) && (failLoss[k] || 0) > 0);
}

export function tempAtTile(sim, x, y) {
  const T = sim.tuning;
  const bId = biomeAt(sim.world, x, y);
  const b = (T.biomes && T.biomes[bId]) || (T.biomes && T.biomes[sim.spawnBiome]) || T.climates[sim.climateId] || T.climates.temperate;
  const wState = T.weather.states[sim.weather] || T.weather.states.clear;
  const sunCurve = Math.sin((sim.dayProgress - 0.25) * Math.PI * 2);
  const nightDrop = sim.isNight ? b.nightDropC : 0;
  return b.baseTempC + wState.tempDeltaC - nightDrop + (sunCurve > 0 ? sunCurve * 3 : 0);
}

export function stepSim(sim) {
  // Lab: a team that walked away from a dangerous camp reclaims it once a hunter comes back to it.
  if (sim.abandonedLabCamp && !sim.world.camp) {
    const ac = sim.abandonedLabCamp;
    const r = (sim.tuning.camp?.radius ?? 3.4) + 1;
    if (sim.agents.some(a => a.alive && !a.downed && Math.hypot(a.x - ac.x, a.y - ac.y) <= r)) {
      sim.world.camp = ac;
      sim.abandonedLabCamp = null;
      pushLog(sim, 'The hunters returned to their old camp and settled there again.', 'camp');
    }
  }
  // Lab: a partner who died some other way can leave only downed hunters behind.
  if (sim.agents.length > 1 && sim.agents.some(a => a.alive && a.downed) && !runOngoing(sim)) endIfNobodyStanding(sim, REVIVE_HOOKS);
  if (!runOngoing(sim) || sim.activeEvent) return;
  if (briefingBlocks(sim)) return;
  const T = sim.tuning;
  const dt = 1 / T.sim.ticksPerSecond;

  sim.tick += 1;
  // Day & time
  const dayLen = T.sim.dayLengthTicks;
  const totalDayFloat = 0.25 + sim.tick / dayLen;
  const newDay = Math.floor(totalDayFloat) + 1;
  if (newDay > sim.day) {
    sim.day = newDay;
    pushLog(sim, `Dawn of Day ${sim.day}.`, 'day');
    if (sim.world.camp && sim.world.camp.wasAtCampThisNight) {
      sim.world.camp.wasAtCampThisNight = false;
      sim.world.camp.nightsSurvived = (sim.world.camp.nightsSurvived || 0) + 1;
      for (const h of sim.agents) {
        if (!h.alive) continue;
        recordObservation(h.memory, {
          subject: 'camp', relation: 'is', object: 'safe',
          success: true, value: T.camp?.nightSafeOutcome ?? 0.85,
          tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
        });
      }
    }
    if (boardActive(sim)) {
      onNewDay(sim, generatePlan);
      // Morning briefing pauses the new day before anyone acts.
      if (briefingBlocks(sim)) return;
    }
  }
  sim.dayProgress = totalDayFloat % 1;
  sim.isNight = sim.dayProgress < 0.22 || sim.dayProgress > 0.78;

  // Weather state machine
  sim.weatherTimer -= 1;
  if (sim.weatherTimer <= 0) {
    const nextW = sim.rng.weightedPick(T.climates[sim.climateId].weatherWeights);
    if (nextW !== sim.weather) {
      sim.weather = nextW;
      pushLog(sim, `Weather shifted to ${T.weather.states[nextW].label}.`, 'weather');
    }
    sim.weatherTimer = sim.rng.int(T.weather.minDurationTicks, T.weather.maxDurationTicks);
  }

  // Ambient temperature
  const clim = T.climates[sim.climateId];
  const wState = T.weather.states[sim.weather];
  const sunCurve = Math.sin((sim.dayProgress - 0.25) * Math.PI * 2); // peak at noon (0.5), trough at midnight (0.0)
  const nightDrop = sunCurve < 0 ? (-sunCurve) * clim.nightDropC : 0;
  sim.ambientTempC = clim.baseTempC + wState.tempDeltaC - nightDrop + (sunCurve > 0 ? sunCurve * 3 : 0);

  // Decrement nudge cooldowns
  for (const k of Object.keys(sim.nudgeCooldowns)) {
    if (sim.nudgeCooldowns[k] > 0) sim.nudgeCooldowns[k] -= 1;
  }

  // Update popups
  for (let i = sim.popups.length - 1; i >= 0; i--) {
    sim.popups[i].ttl -= 1;
    sim.popups[i].y -= 0.018;
    if (sim.popups[i].ttl <= 0) sim.popups.splice(i, 1);
  }

  updateSpoilage(sim);
  for (const h of sim.agents) if (h.alive) ensureToolState(sim, h);
  updateCarcasses(sim);
  updateTorches(sim);
  updateWallDamage(sim);
  noteCampPressure(sim);
  spawnCampResources(sim);
  for (const h of sim.agents) if (h.alive) enforceCarryLimit(sim, h);

  updateFelledTrees(sim);
  for (const h of sim.agents) if (h.alive) updateDelve(sim, h);

  // Update fires
  for (let i = sim.world.fires.length - 1; i >= 0; i--) {
    sim.world.fires[i].ttl -= 1;
    if (sim.world.fires[i].ttl <= 0) {
      sim.world.fires.splice(i, 1);
      pushLog(sim, 'A campfire burned down to embers.', 'info');
    }
  }

  // Regrow plants & respawn resources/animals periodically
  updateRespawns(sim);

  // Memory decay & needs per agent
  for (const h of sim.agents) {
    if (!h.alive || h.downed) continue;
    decayMemory(h.memory, sim.tick, h.stats.intelligence, T);
    updateNeeds(sim, dt, h);
  }
  if (!runOngoing(sim)) return;

  // Track whether any agent spent part of the night near home camp
  if (sim.isNight && sim.world.camp) {
    const campRad = (T.camp?.radius ?? 3.4) + 1.5;
    for (const h of sim.agents) {
      if (h.alive && h.caveIndex == null && dist(h.x, h.y, sim.world.camp.x, sim.world.camp.y) <= campRad) {
        sim.world.camp.wasAtCampThisNight = true;
      }
    }
  }

  // Update arrows in flight
  updateProjectiles(sim, dt);

  // Update animals
  updateAnimals(sim, dt);
  if (!runOngoing(sim)) return;

  // Check multiple-choice event trigger
  if (
    sim.enableEvents &&
    sim.agents.some(a => a.alive && a.caveIndex == null) &&
    sim.tick - sim.lastEventTick >= T.sim.eventMinIntervalTicks &&
    sim.tick % T.sim.eventCheckIntervalTicks === 0 &&
    sim.rng.chance(T.sim.eventChancePerCheck)
  ) {
    triggerRandomEvent(sim);
    if (sim.activeEvent) return;
  }

  pruneReservations(sim);
  for (const h of sim.agents) {
    if (!h.alive || h.downed) continue;
    stepAgent(sim, h, dt);
  }
  // Downed-and-revive (no-op unless more than one hunter).
  if (sim.agents.length > 1) updateDowned(sim, REVIVE_HOOKS);
  // Campfire talk and trust (no-op unless more than one hunter).
  if (sim.agents.length > 1) updateSocial(sim);
}

function stepAgent(sim, h, dt) {
  const T = sim.tuning;
  updatePlanner(sim, h);

  // AI decision every decisionIntervalTicks or if idle
  h.prevX = h.x;
  h.prevY = h.y;
  if (h.poseTimer > 0) h.poseTimer -= 1;
  if (h.actionCooldown > 0) h.actionCooldown -= 1;

  const underground = h.caveIndex != null;
  if (underground) {
    controlDelve(sim, h);
  } else if (!h.action || sim.tick % T.sim.decisionIntervalTicks === 0) {
    const fuel = prepareFuelRun(sim, h);
    const inputs = gatherPerceptions(sim, h);
    if (fuel) inputs.fuel = fuel;
    const decision = decideAction(inputs, h.memory, T, sim.rng);
    const { trace, candidates } = decision;
    let chosen = applyPlannerDecision(sim, decision, inputs, h);
    if (boardActive(sim)) chosen = applyRoleBias(sim, h, decision, chosen);
    let decided = applyCommitment(sim, chosen, trace, inputs, candidates, h);
    // The legacy post-flee commitment must not override the daily plan or an urgent need.
    if (plannerEnabled(T) && h.plan && decided !== chosen && decided.type !== 'flee') {
      if (trace.plan?.interruptedBy || trace.plan?.task) {
        if (!(chosen.type === 'flee') && !goalOnCooldown(sim, goalKeyOf(chosen), h)) decided = chosen;
        if (trace.plan?.task && !trace.plan.interruptedBy && decided === chosen) {
          trace.commitment = { ...(trace.commitment || {}), resumed: trace.plan.task.label, reason: 'resume daily plan' };
        }
      }
    }
    // Legacy commitment must not restore an action locked by the current stage.
    if (stagesEnabled(T) && decided && !actionUnlocked(T, stageLevel(sim), decided)) decided = chosen;
    decided = applyFuelRun(sim, decision, decided, trace, h);
    // Critical thirst beats every other goal except fleeing or fighting a close threat.
    decided = applyCriticalThirst(sim, decided, candidates, trace, h);
    decided = keepDamagedTree(sim, decided, h, inputs, trace);
    if (isMultiAgent(sim)) {
      const rk = reservationKey(decided);
      if (rk && isReservedByOther(sim, rk, h)) {
        const alt = (candidates || []).find(c => {
          const ck = reservationKey(c);
          return !ck || !isReservedByOther(sim, ck, h);
        });
        decided = alt ? { ...alt } : { type: 'explore', label: 'Explore (yielding reserved target)' };
      }
    }
    h.decisionTraces.push(trace);
    if (h.decisionTraces.length > T.sim.traceHistoryLimit) {
      h.decisionTraces.shift();
    }
    // Keep explore target if continuing to explore
    if (decided.type === 'explore' && h.action && h.action.type === 'explore' && h.action.targetPos) {
      if (dist(h.x, h.y, h.action.targetPos.x, h.action.targetPos.y) > 0.7) {
        decided.targetPos = h.action.targetPos;
      } else {
        decided.targetPos = randomPassablePos(sim.world, sim.rng, 0);
      }
    } else if (decided.type === 'explore' && !decided.targetPos) {
      decided.targetPos = randomPassablePos(sim.world, sim.rng, 0);
    }
    // Finish a tree already under the axe unless a survival need or the planner interrupts.
    if (treesEnabled(sim) && h.action?.type === 'chop' && h.action.targetPos && decided) {
      const cur = h.action;
      const t = damagedTree(sim, cur.treeTx ?? Math.floor(cur.targetPos.x), cur.treeTy ?? Math.floor(cur.targetPos.y));
      const optional = ['explore', 'gather', 'forage', 'chop'];
      if (t && !cur.fuelRun && !decided.fuelRun && optional.includes(decided.type)
          && !decided.criticalThirst && !decided.recover && !h.fleeing
          && !isUrgent(decided, inputs, T, sim)
          && bestTool(h.inventory, 'axe') && h.needs.stamina > 20
          && !goalOnCooldown(sim, goalKeyOf(cur, h), h)
          && !isReservedByOther(sim, reservationKey(cur), h)
          && Math.hypot(t.tx + .5 - h.x, t.ty + .5 - h.y) <= 2) {
        if (decided.type !== 'chop') trace.commitment = { kept: cur.label, insteadOf: decided.label, reason: 'finish damaged tree' };
        decided = { ...cur };
      }
    }
    const prevCraft = h.action;
    const craftingNow = h.crafting && prevCraft && (prevCraft.type === 'craft' || prevCraft.type === 'experiment');
    const continuingCombat = Combat.combatOn(T) && prevCraft && (
      ((prevCraft.type === 'fight' || prevCraft.type === 'flee') && (decided.type === 'fight' || decided.type === 'flee'))
      || (prevCraft.recover && decided.type !== 'flee' && decided.type !== 'fight'
          && h.needs.thirst >= 20 && h.needs.hunger >= 15 && h.needs.temp >= 25)
    );
    if (continuingCombat) {
      // The combat controller reassesses this action immediately below.
      h.action = prevCraft;
    } else if (craftingNow && decided.type !== 'flee' && decided.type !== 'fight' && !decided.criticalThirst) {
      h.action = prevCraft;
    } else {
      if (h.crafting && decided.type === 'flee') h.crafting = null;
      if (Combat.combatOn(T) && prevCraft?.type === 'hunt' && decided.type === 'hunt' && prevCraft.targetId === decided.targetId) {
        decided.combatWeapon = prevCraft.combatWeapon;
        decided.throwRoll = prevCraft.throwRoll;
      }
      h.action = decided;
      h.thought = plannerEnabled(T) ? planThought(sim, h) : decided.label;
    }
  }

  if (!underground && stageLevel(sim) >= 4) {
    // Preserve an ongoing expedition unless the latest decision is an emergency.
    const decidedNow = h.action;
    if (h.delveAction && h.delveAction.type === 'delve' && decidedNow !== h.delveAction) {
      const emergency = decidedNow && (decidedNow.type === 'flee' || decidedNow.type === 'fight');
      if (!emergency) h.action = h.delveAction;
      else h.delveAction = null;
    }
    controlDelve(sim, h);
    h.delveAction = h.action?.type === 'delve' ? h.action : null;
  }
  if (Combat.combatOn(T) && h.caveIndex == null) {
    const before = h.action;
    Combat.controlCombat(sim, combatHooks, h);
    const after = h.action;
    if (after !== before && after && (after.type === 'fight' || after.type === 'flee' || after.recover)) {
      const tr = h.decisionTraces[h.decisionTraces.length - 1];
      if (tr && tr.tick === sim.tick) tr.chosen = { type: after.type, label: after.label, total: 1 };
    }
  }
  if (sim.agents.length > 1) {
    applyRescueDecision(sim, h);
    applyRecovery(sim, h);
    applyPostReviveCare(sim, h, REVIVE_HOOKS);
  }
  syncReservation(sim, h);
  executeHumanAction(sim, dt, h);
  if (h.delveAction !== undefined) h.delveAction = h.action?.type === 'delve' ? h.action : null;
  recordPlanWork(sim, dt, h);
  const plannedRoute = plannerEnabled(T) && h.action && h.action.type !== 'rescue' && (h.action.planTaskId || (h.plan && h.action.type !== 'flee'));
  if (h.noRoute && h.noRoute.tick === sim.tick && h.action && (GOAL_TYPES.has(h.action.type) || plannedRoute) && !isCampRouteGoal(sim, h.action)) {
    const act = h.action;
    if (act.type === 'delve') {
      h.delveCooldownUntil = sim.tick + 100;
      h.delveCheckUntil = sim.tick + 100;
      h.delveAction = null;
      if (act.mode === 'travel') {
        h.caveAvoid ||= {};
        h.caveAvoid[act.caveIndex] = sim.tick + 300;
      }
    }
    if (plannedRoute) recordPlanRouteFailure(sim, act, h);
    abandonGoal(sim, act, 'no safe route around a dangerous animal', h);
    const tr = h.decisionTraces[h.decisionTraces.length - 1];
    if (tr) tr.commitment = { abandoned: act.label, goalKey: goalKeyOf(act), reason: 'no safe route; goal on cooldown' };
  }
  h.noRoute = null;
}

const survivalScratch = new WeakMap();
function updateNeeds(sim, dt, agent = sim.human) {
  const T = sim.tuning;
  const h = agent;
  const n = h.needs;
  const s = h.stats;
  const wState = T.weather.states[sim.weather];
  const camp = sim.world.camp;
  const tentCfg = T.camp?.tent || { shelterRadius: 1.6, warmthRecoverPerSec: 1.8, warmthTargetTemp: 55, coldLossMult: 0.35, sleepRecoverMult: 1.2 };
  const bedCfg = T.camp?.bed || { useRadius: 1.6, sleepRecoverMult: 1.55, staminaRecoverMult: 1.5 };
  const underground = h.caveIndex != null;
  const nearFire = !underground && sim.world.fires.some(f => dist(h.x, h.y, f.x, f.y) <= (f.kind === 'coal_pit' ? (T.caves?.firePit?.warmthRadius ?? 5.5) : T.sim.fireWarmthRadius));
  const nearTent = Boolean(!underground && camp && camp.tent && dist(h.x, h.y, camp.tent.x, camp.tent.y) <= tentCfg.shelterRadius);
  const isSleeping = Boolean(h.action && h.action.type === 'sleep' && (!h.action.targetPos || dist(h.x, h.y, h.action.targetPos.x, h.action.targetPos.y) <= 1.8));
  const atBed = Boolean(!underground && camp && camp.bed && (dist(h.x, h.y, camp.bed.x, camp.bed.y) <= bedCfg.useRadius || (nearTent && isSleeping)));
  h.inTent = Boolean(nearTent && isSleeping);
  const sheltered = nearTent;
  const isMoving = h.pose === 'walk' || h.pose === 'hunt' || h.pose === 'chop' || h.pose === 'shoot' || h.pose === 'mine';

  // Wetness from rain / snow (blocked by tent)
  const isPrecip = sim.weather === 'rain' || sim.weather === 'snow';
  if (isPrecip && !sheltered && !underground) {
    h.wetness = clamp((h.wetness || 0) + (T.needs.temp.wetnessGainPerSec ?? 0.08) * dt * (Combat.combatOn(T) ? (T.combat.survival?.[sim.spawnBiome]?.wetness ?? 1) : 1), 0, 1);
  } else {
    const dryRate = nearFire ? (T.needs.temp.wetnessDryAtFirePerSec ?? 0.35) : (T.needs.temp.wetnessDryPerSec ?? 0.14);
    h.wetness = clamp((h.wetness || 0) - dryRate * dt, 0, 1);
  }

  // Hunger (larger size slightly increases hunger)
  const sizeHungerMult = 1 + (s.size - 5) * T.genes.effects.hungerExtraPerSize;
  const baseSurvival = Combat.combatOn(T) ? T.combat.survival?.[sim.spawnBiome] : null;
  let survival = baseSurvival;
  const survivalRamp = T.combat?.survivalRamp;
  if (baseSurvival && survivalRamp) {
    const day = sim.tick / T.sim.dayLengthTicks;
    const progress = clamp((day - survivalRamp.startDay) / Math.max(0.01, survivalRamp.fullDay - survivalRamp.startDay), 0, 1);
    const mult = survivalRamp.earlyMult + (1 - survivalRamp.earlyMult) * clamp(day / Math.max(0.01, survivalRamp.startDay), 0, 1) + (survivalRamp.lateMult - 1) * progress;
    survival = survivalScratch.get(sim);
    if (!survival) { survival = {}; survivalScratch.set(sim, survival); }
    for (const key in baseSurvival) {
      survival[key] = key === 'healing' ? baseSurvival[key] : 1 + (baseSurvival[key] - 1) * mult;
    }
  }
  n.hunger = clamp(n.hunger - T.needs.decayPerSec.hunger * sizeHungerMult * (isSleeping ? 0.55 : 1) * dt * (survival?.hunger ?? 1), 0, 100);

  // Thirst
  n.thirst = clamp(n.thirst - T.needs.decayPerSec.thirst * (isSleeping ? 0.6 : 1) * dt * (survival?.thirst ?? 1), 0, 100);

  // Sleep energy (bed + tent + fire bonuses stack)
  const fireRestMult = nearFire ? (T.camp?.fireRestBonusMult ?? 1.15) : 1;
  const sleepBonusMult = (atBed ? bedCfg.sleepRecoverMult : 1) * (nearTent ? tentCfg.sleepRecoverMult : 1) * fireRestMult;
  if (isSleeping) {
    n.sleep = clamp(n.sleep + T.needs.decayPerSec.sleepRecover * sleepBonusMult * dt, 0, 100);
  } else {
    n.sleep = clamp(n.sleep - T.needs.decayPerSec.sleepAwake * dt, 0, 100);
  }

  // Stamina (bed + fire boost idle/sleep recovery; tent blocks rain/snow movement drag)
  const stamResist = Math.max(0.55, 1 - (s.stamina - 5) * T.genes.effects.staminaDecayReducePerPoint);
  const wetStamExtra = sheltered ? 0 : (h.wetness || 0) * (T.needs.temp.wetnessStaminaMult ?? 0.25);
  const weatherStamMult = sheltered ? 1 : (wState.staminaMult + wetStamExtra);
  if (isMoving) {
    n.stamina = clamp(n.stamina - T.needs.decayPerSec.staminaMove * weatherStamMult * stamResist * dt, 0, 100);
  } else {
    const restMult = (isSleeping ? 1.5 : 1) * (atBed ? bedCfg.staminaRecoverMult : 1) * fireRestMult;
    n.stamina = clamp(n.stamina + T.needs.decayPerSec.staminaIdleRecover * restMult * dt, 0, 100);
  }

  // Body temperature (fire warms fastest; tent adds warmth and shields from wind/wetness)
  if (nearFire) {
    const targetTemp = 58 + (nearTent ? 4 : 0);
    if (n.temp < targetTemp) {
      const fireRate = T.needs.temp.warmthRecoverAtFirePerSec + (nearTent ? tentCfg.warmthRecoverPerSec * 0.5 : 0);
      n.temp = clamp(n.temp + fireRate * dt, 0, 100);
    }
  } else if (nearTent) {
    const targetTemp = tentCfg.warmthTargetTemp ?? 55;
    if (n.temp < targetTemp) {
      n.temp = clamp(n.temp + tentCfg.warmthRecoverPerSec * dt, 0, 100);
    } else {
      const diff = sim.ambientTempC - T.needs.temp.comfortAmbientC;
      if (diff < -2) {
        const sizeWarmth = Math.max(0.65, 1 - (s.size - 5) * T.genes.effects.warmthRetentionPerSize);
        const clothMult = h.wearingClothing ? (1 - T.needs.temp.clothingInsulation) : 1;
        n.temp = clamp(n.temp + diff * T.needs.temp.ratePerDegreePerSec * sizeWarmth * clothMult * (tentCfg.coldLossMult ?? 0.35) * dt, 0, 100);
      }
    }
  } else {
    const diff = sim.ambientTempC - T.needs.temp.comfortAmbientC;
    const sizeWarmth = Math.max(0.65, 1 - (s.size - 5) * T.genes.effects.warmthRetentionPerSize);
    const clothMult = h.wearingClothing ? (1 - T.needs.temp.clothingInsulation) : 1;
    const rate = diff < 0
      ? diff * T.needs.temp.ratePerDegreePerSec * sizeWarmth * clothMult
      : diff * T.needs.temp.ratePerDegreePerSec * 0.6;
    const target = clamp(50 + diff * 1.8, 0, 100);
    if (diff < -2) {
      n.temp = clamp(n.temp + rate * dt * (survival?.cold ?? 1), 0, 100);
    } else {
      n.temp = clamp(n.temp + Math.sign(target - n.temp) * Math.min(Math.abs(target - n.temp), 0.35 * dt), 0, 100);
    }
    if (h.wetness > 0.01) {
      n.temp = clamp(n.temp - h.wetness * (T.needs.temp.wetnessChillPerSec ?? 0.55) * dt, 0, 100);
    }
  }

  // Health damage / recovery
  let killer = null;
  if (n.hunger <= 0) {
    n.health -= T.needs.damagePerSec.starving * dt * (survival?.hungerDamage ?? 1);
    killer = 'Starvation';
  }
  if (n.thirst <= 0) {
    n.health -= T.needs.damagePerSec.dehydrated * dt * (survival?.thirstDamage ?? 1);
    killer = 'Dehydration';
  }
  if (n.temp <= T.needs.temp.freezeThreshold) {
    n.health -= T.needs.damagePerSec.freezing * dt * (survival?.coldDamage ?? 1);
    killer = 'Hypothermia';
  } else if (n.temp >= T.needs.temp.hotThreshold) {
    n.health -= T.needs.damagePerSec.overheated * dt;
    killer = 'Heatstroke';
  }

  if (!killer && n.hunger >= T.needs.naturalHealMinNeed && n.thirst >= T.needs.naturalHealMinNeed && n.temp > T.needs.temp.coldThreshold) {
    n.health = Math.min(s.maxHealth, n.health + T.needs.damagePerSec.naturalHealWhenFed * dt * (survival?.healing ?? 1));
  }

  n.health = clamp(n.health, 0, s.maxHealth);
  if (n.health <= 0) {
    killHuman(sim, killer || 'Exhaustion', h);
  }
}

const REVIVE_HOOKS = {
  log: (sim, text, kind) => pushLog(sim, text, kind),
  popup: (sim, text, color, h) => pushPopup(sim, text, color, h),
  sound: (sim, key) => emitSound(sim, key),
  kill: (sim, cause, h, final) => killHuman(sim, cause, h, final),
  move: (sim, x, y, dt, mult, h) => moveToward(sim, x, y, dt, mult, h)
};

function killHuman(sim, cause, agent = sim.human, final = false) {
  const h = agent;
  if (!h.alive) return;
  // Lab: a lethal blow downs a hunter while a partner is still standing.
  if (!final && canGoDown(sim, h)) {
    downHuman(sim, h, cause, REVIVE_HOOKS);
    return;
  }
  h.downed = false;
  h.alive = false;
  h.diedAtTick = sim.tick;
  h.causeOfDeath = cause;
  h.survivedTicks = sim.tick;
  h.pose = 'sleep';
  const beliefs = listLearnedBeliefs(h.memory);
  h.deathSummary = {
    daysSurvived: Number((sim.tick / sim.tuning.sim.dayLengthTicks).toFixed(2)),
    dayReached: sim.day,
    causeOfDeath: cause,
    climate: sim.tuning.biomes?.[sim.spawnBiome]?.label || sim.tuning.climates[sim.climateId].label,
    biome: sim.tuning.biomes?.[sim.spawnBiome]?.label || sim.spawnBiome,
    discoveries: h.memory.discoveryOrder.map(d => ({ ...d })),
    topBeliefs: beliefs.slice(0, 12).map(b => ({
      text: formatBelief(b),
      confidence: b.confidence,
      trials: b.trials,
      avgOutcome: b.avgOutcome
    })),
    huntsWon: h.huntsWon,
    cookedMealsEaten: h.cookedMealsEaten,
    finalIntelligence: Number(h.stats.intelligence.toFixed(2))
  };
  const prefix = sim.agents.length > 1 ? h.name + ' died' : 'Died';
  pushLog(sim, `${prefix} on Day ${sim.day}: ${cause}.`, 'death');
  // Lab: if the only hunters left alive are downed, nobody can save them.
  if (sim.agents.length > 1) endIfNobodyStanding(sim, REVIVE_HOOKS);
}

export function gatherPerceptions(sim, agent = sim.human) {
  const T = sim.tuning;
  const h = agent;
  const rad = T.ai.perceptionRadius;

  // Record experienced weather
  markSeen(h.memory, 'weather', sim.weather, sim.tick);
  if (sim.isNight && sim.ambientTempC <= 5) {
    markSeen(h.memory, 'weather', 'cold_night', sim.tick);
  }

  // Record seen terrain places & find nearest tree within perception radius
  let nearestTree = null;
  const x0 = Math.max(0, Math.floor(h.x - rad));
  const x1 = Math.min(sim.world.width - 1, Math.ceil(h.x + rad));
  const y0 = Math.max(0, Math.floor(h.y - rad));
  const y1 = Math.min(sim.world.height - 1, Math.ceil(h.y + rad));
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const d = dist(h.x, h.y, tx + 0.5, ty + 0.5);
      if (d > rad) continue;
      const tile = sim.world.tiles[ty * sim.world.width + tx];
      markSeen(h.memory, 'places', tile, sim.tick);
      if (tile === TILE.TREE && (!nearestTree || d < nearestTree.dist) && !isReservedByOther(sim, 'tree:' + tx + ',' + ty, h)) {
        nearestTree = { tx, ty, x: tx + 0.5, y: ty + 0.5, dist: d };
      }
    }
  }

  const partial = preferredDamagedTree(sim, h, nearestTree ? nearestTree.dist : Infinity);
  if (partial) {
    const x = partial.tx + 0.5, y = partial.ty + 0.5;
    nearestTree = { tx: partial.tx, ty: partial.ty, x, y, dist: dist(h.x, h.y, x, y) };
  }

  const nearestWaterShore = findNearestWaterShore(sim.world, h.x, h.y);

  let nearestFire = null;
  let nearFire = false;
  let campFireLit = false;
  const camp = sim.world.camp;
  if (camp) markSeen(h.memory, 'places', 'camp', sim.tick);
  for (const f of sim.world.fires) {
    const d = dist(h.x, h.y, f.x, f.y);
    if (d <= rad) markSeen(h.memory, 'places', 'fire', sim.tick);
    if (d <= T.sim.fireWarmthRadius) nearFire = true;
    if (camp && dist(f.x, f.y, camp.x, camp.y) <= (T.camp?.relightRadius ?? 1.6)) campFireLit = true;
    if (!nearestFire || d < nearestFire.dist) nearestFire = { ...f, dist: d };
  }

  const nearbyPlants = [];
  for (const p of sim.world.plants) {
    if (!p.available) continue;
    if (isReservedByOther(sim, 'plant:' + p.id, h)) continue;
    const d = dist(h.x, h.y, p.x, p.y);
    if (d <= rad) {
      markSeen(h.memory, 'plants', p.kind, sim.tick);
      nearbyPlants.push({ ...p, dist: d });
    }
  }

  const nearbyItems = [];
  for (const it of sim.world.items) {
    if (isReservedByOther(sim, 'item:' + it.id, h)) continue;
    const d = dist(h.x, h.y, it.x, it.y);
    if (d <= rad) {
      markSeen(h.memory, 'items', it.kind, sim.tick);
      nearbyItems.push({ ...it, dist: d });
    }
  }

  const nearbyAnimals = [];
  for (const a of sim.world.animals) {
    if (!a.alive) continue;
    const d = dist(h.x, h.y, a.x, a.y);
    if (d <= rad) {
      markSeen(h.memory, 'animals', a.kind, sim.tick);
      nearbyAnimals.push({ ...a, dist: d });
    }
  }

  return {
    tick: sim.tick,
    ...(stageLevel(sim) >= 4 && h.caveIndex == null && !sim.isNight && delveReady(sim, h) ? { delveAction: chooseDelveAction(sim, h) } : {}),
    goalCooldowns: h.goalCooldowns || null,
    blockedCrafts: Object.keys(T.recipes).filter(id => craftSafeguardBlocks(sim, id, h)),
    isNight: sim.isNight,
    dayProgress: sim.dayProgress,
    climateId: sim.climateId,
    spawnBiome: sim.spawnBiome,
    currentBiome: sim.currentBiome,
    ambientTempC: sim.ambientTempC,
    weather: sim.weather,
    needs: h.needs,
    stats: h.stats,
    pos: { x: h.x, y: h.y },
    inventory: h.inventory,
    wearingClothing: h.wearingClothing,
    wetness: h.wetness || 0,
    camp,
    campFireLit,
    campDesire: camp ? { storage: Math.min(1, carryWeight(T, h.inventory) / (T.camp2?.storageDesireWeight ?? 24)) } : {},
    nudgeBias: h.nudgeBias || {},
    torchTendCooldownUntil: h.torchTendCooldownUntil || 0,
    wallRepairCooldownUntil: h.wallRepairCooldownUntil || 0,
    ringCount: camp ? ringTiles(sim).length : 0,
    perimeterRemaining: camp ? perimeterProgress(sim).remaining : 0,
    nearestWaterShore,
    nearestFire,
    nearFire,
    nearestTree,
    nearbyPlants,
    nearbyItems,
    nearbyAnimals,
    peers: isMultiAgent(sim) ? perceivePeers(sim, h, rad) : [],
    nearbyCarcasses: sim.world.animals.filter(a => a.carcass && !a.skinned).map(a => ({
      id: a.id, kind: a.kind, x: a.x, y: a.y, spoiled: Boolean(a.spoiled),
      dist: dist(h.x, h.y, a.x, a.y)
    })).filter(a => a.dist <= (T.sim.perceptionRadius ?? 12) + 4),
    durability: { ...(h.durability || {}) },
    waterskinWater: h.waterskinWater || 0,
    toolBroke: h.toolBroke || null,
    fishNearShore: nearestWaterShore ? fishNearby(sim, nearestWaterShore.x, nearestWaterShore.y) : 0,
    storageHas: sim.world.camp?.basket?.items || {},
    stage: stagesEnabled(T) ? stageLevel(sim) : null,
    stock: plannerEnabled(T) && plannerTier(h.stats.intelligence, T) !== 'low' ? computeStock(sim, h) : null
  };
}

function stepDirect(sim, tx, ty, step, agent = sim.human) {
  const h = agent;
  const dx = tx - h.x;
  const dy = ty - h.y;
  const d = Math.hypot(dx, dy);
  if (d < 0.001) return;
  const nx = h.x + (dx / d) * Math.min(step, d);
  const ny = h.y + (dy / d) * Math.min(step, d);
  // Standing on a tile he cannot stand on (e.g. a palisade built under him):
  // let him walk off it instead of freezing in place.
  const stuckOnBlocked = !humanCanStand(sim, Math.floor(h.x), Math.floor(h.y))
    && isWalkable(sim.world, Math.floor(nx), Math.floor(ny));
  if (humanCanStand(sim, Math.floor(nx), Math.floor(ny)) || stuckOnBlocked) {
    h.x = nx;
    h.y = ny;
  } else if (humanCanStand(sim, Math.floor(nx), Math.floor(h.y))) {
    h.x = nx;
  } else if (humanCanStand(sim, Math.floor(h.x), Math.floor(ny))) {
    h.y = ny;
  }
}

const GOAL_TYPES = new Set(['drink', 'eat_item', 'forage', 'gather', 'hunt', 'warm', 'sleep', 'craft', 'experiment', 'explore', 'return_camp', 'chop']);

// How dangerous the human currently believes an animal to be, 0..1.
function believedDanger(sim, a, weapon, agent = sim.human) {
  const P = sim.tuning.ai.path;
  const b = getBelief(agent.memory, weapon, 'vs', a.kind);
  let danger;
  if (b && b.trials > 0) {
    const learned = clamp((0.35 - b.avgOutcome) / 1.0, 0, 1) * P.beliefDangerWeight;
    danger = learned * b.confidence + (P.unknownDanger[a.kind] ?? 0.3) * (1 - b.confidence);
  } else {
    danger = P.unknownDanger[a.kind] ?? 0.3;
  }
  return clamp(danger, 0, 1);
}

// Cells near animals cost more; animals believed dangerous hard-block a small radius.
// Hard blocks are relaxed in two places so routing never declares a reachable goal impossible:
//  - around the human's own cell, so it can always walk out of a block it is standing in;
//  - around the destination cell, so a goal that happens to lie near a dangerous animal can still be reached.
// The animal being hunted never blocks or costs anything.
function makeAnimalCost(sim, act, gx, gy, softenHard = false, agent = sim.human) {
  const P = sim.tuning.ai.path;
  const h = agent;
  const weapon = bestHeldWeapon(h.inventory);
  if (act && act.type === 'flee') return null; // fleeing is about getting away; handled by chooseFleeSpot
  const huntId = act && (act.type === 'hunt' || act.type === 'fight') ? act.targetId : undefined;
  const list = [];
  for (const a of sim.world.animals) {
    if (!a.alive) continue;
    if (sim.tuning.animals[a.kind].inWater) continue;
    if (a.id === huntId) continue; // closing in on prey it means to hunt is fine
    const danger = believedDanger(sim, a, weapon, h);
    if (danger <= 0.02) continue;
    list.push({ a, danger });
  }
  if (!list.length) return null;
  const startClear = P.startClearRadiusTiles ?? 1.0;
  const goalClear = P.goalClearRadiusTiles ?? 1.0;
  // Index dangerous animals into coarse buckets, preserving their original order.
  // Rebuild if a retained path checks this cost on a later tick.
  const W = sim.world.width, H = sim.world.height;
  const radius = Math.max(P.avoidRadiusTiles, P.hardBlockRadiusTiles);
  const B = 4;
  const BW = Math.ceil(W / B), BH = Math.ceil(H / B);
  let buckets = null, builtTick = -1;
  const build = () => {
    buckets = new Array(BW * BH);
    for (const entry of list) {
      const a = entry.a;
      const x0 = Math.max(0, Math.floor((a.x - radius) / B)), x1 = Math.min(BW - 1, Math.floor((a.x + radius) / B));
      const y0 = Math.max(0, Math.floor((a.y - radius) / B)), y1 = Math.min(BH - 1, Math.floor((a.y + radius) / B));
      for (let by = y0; by <= y1; by++) for (let bx = x0; bx <= x1; bx++) {
        const i = by * BW + bx;
        if (buckets[i]) buckets[i].push(entry); else buckets[i] = [entry];
      }
    }
    builtTick = sim.tick;
  };
  return (x, y) => {
    const cx = x + 0.5, cy = y + 0.5;
    let candidates = list;
    if (x >= 0 && y >= 0 && x < W && y < H) {
      if (!buckets) build();
      // A retained path checks only one waypoint on later ticks; scan live positions then.
      if (builtTick === sim.tick) {
        candidates = buckets[Math.floor(y / B) * BW + Math.floor(x / B)];
        if (!candidates) return 0;
      }
    }
    let cost = 0;
    let nearEnds = -1;
    for (let i = 0; i < candidates.length; i++) {
      const a = candidates[i].a, danger = candidates[i].danger;
      const dx = cx - a.x, dy = cy - a.y;
      if (dx >= radius || dx <= -radius || dy >= radius || dy <= -radius) continue;
      const d = dist(cx, cy, a.x, a.y);
      if (danger >= P.hardBlockDanger && d < P.hardBlockRadiusTiles) {
        if (nearEnds < 0) nearEnds = (dist(cx, cy, h.x, h.y) <= startClear || (gx !== undefined && dist(cx, cy, gx + 0.5, gy + 0.5) <= goalClear)) ? 1 : 0;
        if (!nearEnds) {
          if (softenHard) { cost += P.campSoftRouteCost ?? 18; continue; }
          return Infinity;
        }
      }
      if (d < P.avoidRadiusTiles) cost += P.avoidCostScale * danger * (1 - d / P.avoidRadiusTiles);
    }
    return cost;
  };
}

// Critical thirst: below this, drinking wins over sleep, the night camp pull, crafting,
// fuel runs, board jobs and planner tasks. Only flee/fight (handled by combat) come first.
const CRITICAL_THIRST = 30;

function applyCriticalThirst(sim, decided, candidates, trace, h) {
  if (!h || h.downed || h.caveIndex != null) return decided;
  if (!(h.needs.thirst < CRITICAL_THIRST)) return decided;
  if (decided && (decided.type === 'flee' || decided.type === 'fight')) return decided;
  if (decided && (decided.type === 'drink' || decided.type === 'drink_waterskin')) return decided;
  const list = candidates || [];
  const skin = (h.inventory.waterskin || 0) > 0 && (h.waterskinWater || 0) > 0;
  let pick = null;
  if (skin) {
    pick = list.find(c => c.type === 'drink_waterskin') || { type: 'drink_waterskin', label: 'Drink from waterskin' };
  } else {
    pick = list.filter(c => c.type === 'drink').sort((a, b) => b.total - a.total)[0] || null;
  }
  if (!pick) return decided;
  const out = { ...pick, criticalThirst: true };
  if (h.crafting) h.crafting = null;
  if (h.fuelRun) h.fuelRun = null;
  if (trace) trace.criticalThirst = { picked: out.label || out.type, insteadOf: decided?.label || decided?.type || null };
  h.thought = 'Desperate for water';
  return out;
}

function goalOnCooldown(sim, key, agent = sim.human) {
  const h = agent;
  return Boolean(key && h.goalCooldowns && h.goalCooldowns[key] > sim.tick);
}

function abandonGoal(sim, act, reason, agent = sim.human) {
  const T = sim.tuning;
  const h = agent;
  const key = goalKeyOf(act);
  h.goalCooldowns ||= {};
  if (key) h.goalCooldowns[key] = sim.tick + T.ai.path.noRouteCooldownTicks;
  h.abandoned = { key, label: act.label, reason, tick: sim.tick };
  pushLog(sim, `Gave up on "${act.label}": ${reason}.`, 'info');
  h.action = null;
  h.path = null;
  h.committed = null;
}

function isCampRouteGoal(sim, act) {
  const camp = sim.world.camp;
  if (!act || !camp) return false;
  if (act.type === 'return_camp') return true;
  if (act.type === 'rescue') return true; // Lab rescue: brave the soft-avoid zone to reach a downed partner
  if (act.type !== 'sleep' && act.type !== 'warm') return false;
  const tp = act.targetPos;
  if (!tp) return false;
  const rad = (sim.tuning.camp?.radius ?? 3.4) + 1.2;
  if (dist(tp.x, tp.y, camp.x, camp.y) <= rad) return true;
  if (camp.tent && dist(tp.x, tp.y, camp.tent.x, camp.tent.y) <= 1.6) return true;
  if (camp.bed && dist(tp.x, tp.y, camp.bed.x, camp.bed.y) <= 1.6) return true;
  return false;
}

// Walk toward a destination along a grid A* route that avoids animals it believes are dangerous.
// Falls back to the straight line only for very short moves. Returns true on arrival.
function moveToward(sim, tx, ty, dt, speedMult = 1, agent = sim.human) {
  const T = sim.tuning;
  const P = T.ai.path;
  const h = agent;
  const dx = tx - h.x;
  const dy = ty - h.y;
  const d = Math.hypot(dx, dy);
  if (d < 0.08) { h.path = null; return true; }
  const step = h.stats.moveSpeed * (sim.agents.length > 1 ? recoverySpeed(sim, h, speedMult) : speedMult) * dt;
  h.pose = 'walk';

  const act = h.action;
  const hx = Math.floor(h.x), hy = Math.floor(h.y);
  let p = h.path;
  const sameGoal = p && Math.abs(p.gx - tx) < 1.0 && Math.abs(p.gy - ty) < 1.0 && p.actType === (act && act.type);
  let replan = !sameGoal;
  if (sameGoal) {
    if (sim.tick - p.plannedAt >= P.replanIntervalTicks) replan = true;
    // Replan when a relevant animal moved enough to matter.
    if (!replan && p.animals) {
      for (const a of sim.world.animals) {
        const was = p.animals[a.id];
        if (was) {
          const mx = a.x - was[0], my = a.y - was[1];
          if (mx * mx + my * my >= P.animalMoveReplanDist * P.animalMoveReplanDist) { replan = true; break; }
        }
      }
    }
    // Replan if the next waypoint is no longer walkable or is hard-blocked.
    if (!replan && p.i < p.nodes.length) {
      const n = p.nodes[p.i];
      if (!isWalkable(sim.world, n.x, n.y)) replan = true;
      else if (p.costAt && !Number.isFinite(p.costAt(n.x, n.y))) replan = true;
    }
    if (!replan && p.i >= p.nodes.length && d > 0.6) replan = true;
  }

  if (replan) {
    const animalCost = makeAnimalCost(sim, act, Math.floor(tx), Math.floor(ty));
    const costAt = (x, y) => {
      if (wallBlocksHuman(sim, x, y)) return Infinity;
      return animalCost ? animalCost(x, y) : 0;
    };
    const res = findPathAStar(sim.world, hx, hy, Math.floor(tx), Math.floor(ty), costAt, P.maxNodeExpansions);
    h.pathStats = { expansions: res.expansions, tick: sim.tick, found: Boolean(res.path) };
    if (!res.path) {
      // No safe route: try a plain terrain route only if nothing dangerous is in the way.
      const plain = findPath(sim.world, hx, hy, Math.floor(tx), Math.floor(ty));
      const plainBlocked = !plain || (costAt && plain.some(n => !Number.isFinite(costAt(n.x, n.y))));
      if (plainBlocked && isCampRouteGoal(sim, act)) {
        // Camp and tent routes: accept a higher-cost path through the soft-avoid zone.
        const softCost = makeAnimalCost(sim, act, Math.floor(tx), Math.floor(ty), true);
        const soft = findPathAStar(sim.world, hx, hy, Math.floor(tx), Math.floor(ty), softCost, P.maxNodeExpansions);
        if (soft.path) {
          res.path = soft.path;
        } else if (plain) {
          res.path = plain;
        } else {
          h.path = null;
          h.campRouteWaitUntil = sim.tick + (P.campWaitRetryTicks ?? 12);
          h.thought = 'Waiting for a way back to camp';
          return false;
        }
      } else if (plainBlocked && act && act.type === 'rescue' && plain) {
        // Lab rescue: a partner's life is worth a risky route.
        res.path = plain;
      } else if (plainBlocked && act && act.type === 'drink' && h.needs.thirst < CRITICAL_THIRST && plain) {
        // Dying of thirst: take the risky route to water rather than stand still.
        res.path = plain;
      } else if (plainBlocked) {
        h.path = null;
        h.noRoute = { tx, ty, tick: sim.tick };
        return false;
      } else {
        res.path = plain;
      }
    }
    const animals = {};
    for (const a of sim.world.animals) if (a.alive) animals[a.id] = [a.x, a.y];
    p = h.path = { nodes: res.path, i: 0, gx: tx, gy: ty, plannedAt: sim.tick, animals, costAt, actType: act && act.type };
  }

  // Follow waypoints.
  while (p.i < p.nodes.length) {
    const n = p.nodes[p.i];
    const last = p.i === p.nodes.length - 1 && Math.floor(tx) === n.x && Math.floor(ty) === n.y;
    const wx = last ? tx : n.x + 0.5, wy = last ? ty : n.y + 0.5;
    if (Math.hypot(wx - h.x, wy - h.y) < 0.18) { p.i++; continue; }
    if (Math.abs(wx - h.x) >= Math.abs(wy - h.y)) Combat.setHumanFacing(h, wx < h.x ? 'left' : 'right');
    else Combat.setHumanFacing(h, wy < h.y ? 'up' : 'down');
    stepDirect(sim, wx, wy, step, h);
    break;
  }
  if (p.i >= p.nodes.length) {
    if (d > 0.1) stepDirect(sim, tx, ty, step, h);
  }
  return Math.hypot(tx - h.x, ty - h.y) <= 0.25;
}

// Commitment + flee hysteresis. Keeps a destination across a flee, and stops approach/flee flicker.
function applyCommitment(sim, chosen, trace, inputs, candidates = [], agent = sim.human) {
  const T = sim.tuning;
  const H = T.ai.fleeHysteresis;
  const h = agent;
  const prev = h.action;
  trace.commitment = null;

  // Track the current destination goal.
  if (prev && GOAL_TYPES.has(prev.type) && prev.type !== 'explore') h.committed = { act: { ...prev }, tick: sim.tick };
  if (h.committed && sim.tick - h.committed.tick > H.goalResumeTicks && !(prev && GOAL_TYPES.has(prev.type))) h.committed = null;

  const threats = inputs.nearbyAnimals.filter(a => {
    const def = T.animals[a.kind];
    if (Combat.combatOn(T) && a.retreatingUntil > sim.tick) return false;
    return a.alive && def.attack > 0 && def.behavior !== 'prey';
  });
  const nearestThreat = threats.reduce((m, a) => Math.min(m, a.dist), Infinity);
  const trigger = T.ai.dangerFleeRadius * H.triggerRadiusFactor;
  const end = T.ai.dangerFleeRadius * H.endRadiusFactor;

  // Goal commitment: keep heading for a destination unless something urgent overrides it.
  const commitTicks = H.goalCommitTicks ?? 150;
  let pick = chosen;
  const resumeWindow = h.lastFleeEndTick !== undefined && sim.tick - h.lastFleeEndTick <= (H.afterFleeCommitTicks ?? 60);
  if (resumeWindow && h.committed && h.committed.act.type !== 'explore' && GOAL_TYPES.has(h.committed.act.type) && sim.tick - h.committed.tick <= commitTicks
      && chosen.type !== 'flee' && goalKeyOf(chosen) !== goalKeyOf(h.committed.act)
      && !['sleep', 'drink'].includes(chosen.type) && goalStillValid(sim, h.committed.act, h)
      && !goalOnCooldown(sim, goalKeyOf(h.committed.act, h))) {
    const urgent = chosen.type === 'flee';
    if (!urgent) {
      pick = { ...h.committed.act };
      trace.commitment = { kept: pick.label, insteadOf: chosen.label, reason: 'goal commitment' };
    }
  }

  if (pick.type === 'flee') {
    // Flee hysteresis: only start fleeing once the threat is inside the trigger distance.
    if (!h.fleeing && nearestThreat >= trigger) {
      const resume = h.committed && goalStillValid(sim, h.committed.act, h) && !goalOnCooldown(sim, goalKeyOf(h.committed.act, h))
        ? { ...h.committed.act }
        : (pick !== chosen ? pick : null);
      const alt = resume || (prev && GOAL_TYPES.has(prev.type) && !goalOnCooldown(sim, goalKeyOf(prev, h)) ? { ...prev } : null);
      if (alt) {
        trace.commitment = { kept: alt.label, reason: 'threat outside flee trigger distance' };
        return alt;
      }
      const best = candidates.find(c => c.type !== 'flee' && c.type !== 'explore' && !goalOnCooldown(sim, goalKeyOf(c, h)))
        || candidates.find(c => c.type === 'explore' && !goalOnCooldown(sim, goalKeyOf(c, h)));
      if (best) {
        trace.commitment = { kept: best.label, reason: 'threat outside flee trigger distance' };
        return { ...best };
      }
      return chosen;
    }
    if (!h.fleeing) { h.fleeing = true; h.fleeStartTick = sim.tick; }
    if (prev && GOAL_TYPES.has(prev.type)) h.committed = { act: { ...prev }, tick: sim.tick };
    return pick;
  }

  if (h.fleeing) {
    const minDone = sim.tick - h.fleeStartTick >= H.minFleeTicks;
    // Also release a flee that can no longer get farther away, once the threat is back outside the trigger distance.
    const stuckRelease = h.fleeStuck && nearestThreat >= trigger && minDone;
    const done = (nearestThreat > end && minDone) || stuckRelease;
    if (done) h.fleeStuck = false;
    if (!done && nearestThreat < Infinity) {
      const threat = threats.sort((a, b) => a.dist - b.dist)[0];
      trace.commitment = { kept: 'flee', reason: 'flee hysteresis: threat still within end distance' };
      return { type: 'flee', targetId: threat.id, targetPos: { x: threat.x, y: threat.y }, label: 'Flee ' + T.animals[threat.kind].label };
    }
    h.fleeing = false;
    h.lastFleeEndTick = sim.tick;
    // After fleeing, go back to the committed destination; routing will go around the animal.
    if (h.committed && goalStillValid(sim, h.committed.act, h) && !goalOnCooldown(sim, goalKeyOf(h.committed.act, h))) {
      trace.commitment = { resumed: h.committed.act.label, reason: 'resume destination after fleeing, route around the animal' };
      h.path = null;
      return { ...h.committed.act };
    }
  }

  return pick;
}

function goalStillValid(sim, act, agent = sim.human) {
  if (!act) return false;
  if (act.type === 'forage') return sim.world.plants.some(p => p.id === act.targetId && p.available);
  if (act.type === 'gather') return sim.world.items.some(i => i.id === act.targetId);
  if (act.type === 'hunt') return sim.world.animals.some(a => a.id === act.targetId && a.alive);
  if (act.type === 'chop' && act.treeTx !== undefined && treesEnabled(sim)) {
    return sim.world.tiles[act.treeTy * sim.world.width + act.treeTx] === TILE.TREE
      && !isReservedByOther(sim, reservationKey(act), agent);
  }
  if (act.type === 'eat_item') return (agent.inventory[act.itemKind] || 0) > 0;
  return true;
}

function executeHumanAction(sim, dt, agent = sim.human) {
  const T = sim.tuning;
  const h = agent;
  const act = h.action;
  if (!act) {
    if (h.poseTimer <= 0) h.pose = 'idle';
    return;
  }

  if (act.type === 'rescue') {
    executeRescue(sim, dt, h, REVIVE_HOOKS);
    return;
  }

  if (act.type === 'delve') {
    executeDelve(sim, dt, moveToward, h);
    return;
  }

  if (act.type === 'deposit' || act.type === 'withdraw' || act.type === 'tend_torch' || act.type === 'repair_wall') {
    executeCamp2Action(sim, act, dt, moveToward, h);
    return;
  }

  if (act.type === 'skin' || act.type === 'fish_rod' || act.type === 'fill_waterskin' || act.type === 'drink_waterskin' || act.type === 'repair_tool') {
    executeToolsAction(sim, act, dt, moveToward, h);
    return;
  }

  if (act.type === 'return_camp' && act.refuelFire) {
    if (act.targetPos && dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.6) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 1.0, h);
    } else {
      if (refuelCampFire(sim, h)) {
        pushPopup(sim, 'Fire refuelled', '#f4d35e', h);
        pushLog(sim, 'Added sticks to the camp fire.', 'info');
      }
      h.action = null;
      h.path = null;
    }
    return;
  }

  if (act.type === 'return_camp') {
    if (act.targetPos && dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.3) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 1.0, h);
    } else {
      h.action = null;
      if (h.poseTimer <= 0) h.pose = 'idle';
    }
    return;
  }

  if (act.type === 'sleep') {
    if (act.targetPos && dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.8) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 0.85, h);
    } else {
      h.pose = 'sleep';
    }
    return;
  }

  if (act.type === 'rest') {
    if (act.targetPos && dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.5) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 0.9, h);
    } else if (h.poseTimer <= 0) {
      h.pose = 'idle';
    }
    return;
  }

  if (act.type === 'warm') {
    if (act.targetPos && dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.5) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 1.0, h);
    } else {
      h.pose = 'idle';
      if (sim.tick % 40 === 0) {
        recordObservation(h.memory, {
          subject: 'fire', relation: 'warm', object: '-',
          success: true, value: 0.9, tick: sim.tick,
          intelligence: h.stats.intelligence, tuning: T
        });
      }
    }
    return;
  }

  if (act.type === 'fight') {
    Combat.executeFight(sim, dt, combatHooks, h);
    return;
  }

  if (act.type === 'flee') {
    // React to whichever dangerous animal is closest, not only the one that triggered the flee.
    let threat = sim.world.animals.find(a => a.id === act.targetId && a.alive && (!Combat.combatOn(T) || Combat.isThreat(sim, a)));
    let threatD = threat ? dist(h.x, h.y, threat.x, threat.y) : Infinity;
    for (const a of sim.world.animals) {
      if (!a.alive || T.animals[a.kind].attack <= 0 || T.animals[a.kind].behavior === 'prey') continue;
      if (Combat.combatOn(T) && !Combat.isThreat(sim, a)) continue;
      const dd = dist(h.x, h.y, a.x, a.y);
      if (dd < threatD && dd < T.ai.dangerFleeRadius + 1) { threat = a; threatD = dd; }
    }
    const fleeAct = threat ? { ...act, targetId: threat.id, targetPos: { x: threat.x, y: threat.y } } : act;
    const spot = chooseFleeSpot(sim, fleeAct, h);
    if (!spot || dist(h.x, h.y, spot.x, spot.y) < 0.4) {
      if (Combat.combatOn(T) && threat && threatD <= T.combat.decision.disengageRadius) {
        Combat.startFight(sim, threat, 'cornered', h);
        Combat.executeFight(sim, dt, combatHooks, h);
        return;
      }
      h.pose = 'idle';
      h.fleeStuck = true; // nowhere safer to go; hysteresis may release the flee if the threat is outside the trigger
    } else {
      h.fleeStuck = false;
      const ox = h.x, oy = h.y;
      moveToward(sim, spot.x, spot.y, dt, 1.25, h);
      if (Combat.combatOn(T) && threat && threatD <= T.combat.decision.engageRadius && h.x === ox && h.y === oy) {
        h.fleeBlockedTicks = (h.fleeBlockedTicks || 0) + 1;
        if (h.fleeBlockedTicks >= 3) {
          h.fleeBlockedTicks = 0;
          h.fleeCache = null;
          Combat.startFight(sim, threat, 'cornered');
          Combat.executeFight(sim, dt, combatHooks, h);
        }
      } else h.fleeBlockedTicks = 0;
    }
    return;
  }

  if (act.type === 'drink') {
    if (!act.targetPos) return;
    if (dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.0) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 1.0, h);
    } else {
      h.pose = 'eat';
      h.needs.thirst = clamp(h.needs.thirst + 34, 0, 100);
      emitSound(sim, 'sfx_drink');
      recordObservation(h.memory, {
        subject: 'water', relation: 'drink', object: '-',
        success: true, value: 0.9, tick: sim.tick,
        intelligence: h.stats.intelligence, tuning: T
      });
      pushPopup(sim, '+Thirst', '#6ec6ff', h);
      h.action = null;
    }
    return;
  }

  if (act.type === 'eat_item') {
    const kind = act.itemKind;
    if ((h.inventory[kind] || 0) <= 0) { h.action = null; return; }
    h.inventory[kind] -= 1;
    const def = T.items[kind];
    emitSound(sim, 'sfx_eat');
    h.pose = 'eat';
    h.poseTimer = 8;
    h.needs.hunger = clamp(h.needs.hunger + (def.food || 20), 0, 100);
    h.needs.health = clamp(h.needs.health + (def.healthDelta || 0), 0, h.stats.maxHealth);
    h.needs.stamina = clamp(h.needs.stamina + (def.staminaDelta || 0), 0, 100);
    if (def.intelligenceBoost) {
      h.cookedMealsEaten += 1;
      const cap = T.genes.effects.intelligenceCap;
      if (h.stats.intelligence < cap) {
        h.stats.intelligence = Math.min(cap, Number((h.stats.intelligence + def.intelligenceBoost).toFixed(2)));
        pushPopup(sim, '+Intel!', '#d8a8ff', h);
        pushLog(sim, `Cooked meat sharpened its mind (Intelligence ${h.stats.intelligence.toFixed(1)}).`, 'discovery');
      }
    } else {
      pushPopup(sim, `+${def.food} Food`, '#a5e887', h);
    }
    recordObservation(h.memory, {
      subject: kind, relation: 'eat', object: '-',
      success: true, value: kind === 'meat_cooked' ? 0.95 : 0.6,
      tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
    });
    h.action = null;
    return;
  }

  if (act.type === 'forage') {
    const plant = sim.world.plants.find(p => p.id === act.targetId && p.available);
    if (!plant) { h.action = null; return; }
    if (dist(h.x, h.y, plant.x, plant.y) > 0.9) {
      moveToward(sim, plant.x, plant.y, dt, 1.0, h);
    } else {
      plant.available = false;
      const def = T.plants[plant.kind];
      plant.regrowAt = sim.tick + def.regrowTicks;
      h.pose = 'eat';
      h.poseTimer = 8;
      const dug = rootBonus(sim, plant.kind, h);
      if (dug > 0) {
        wearTool(sim, 'digging_stick', T.tools?.wearDig ?? 2, h);
        h.pose = 'dig';
        emitSound(sim, 'sfx_dig');
      } else {
        emitSound(sim, 'sfx_eat');
      }
      h.needs.hunger = clamp(h.needs.hunger + def.food + dug, 0, 100);
      h.needs.thirst = clamp(h.needs.thirst + def.thirst, 0, 100);
      h.needs.health = clamp(h.needs.health + def.healthDelta, 0, h.stats.maxHealth);
      h.needs.stamina = clamp(h.needs.stamina + def.staminaDelta, 0, 100);
      markBerryTasted(h.memory, plant.kind);
      const val = def.poisonous ? -0.85 : 0.72;
      const res = recordObservation(h.memory, {
        subject: plant.kind, relation: 'eat', object: '-',
        success: !def.poisonous, value: val,
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
      });
      if (def.poisonous) {
        pushPopup(sim, 'Poison!', '#ff6b6b', h);
        pushLog(sim, `Ate bitter berries and fell sick! (${formatBelief(res.belief)})`, 'belief');
        if (h.needs.health <= 0) killHuman(sim, 'Poisoned by Bitter Berries');
      } else {
        pushPopup(sim, `+${def.food} Food`, '#a5e887', h);
        if (res.isNew || res.belief.trials === 3) {
          pushLog(sim, `Learned: ${formatBelief(res.belief)}`, 'belief');
        }
      }
      h.action = null;
    }
    return;
  }

  if (act.type === 'gather') {
    const idx = sim.world.items.findIndex(i => i.id === act.targetId);
    if (idx < 0) { h.action = null; return; }
    const it = sim.world.items[idx];
    if (Combat.duplicateTool(sim, it, h)) {
      h.action = null;
      h.path = null;
      return;
    }
    if (dist(h.x, h.y, it.x, it.y) > 0.9) {
      moveToward(sim, it.x, it.y, dt, 1.0, h);
    } else {
      if (!canCarry(T, h.inventory, it.kind, 1)) {
        h.thought = 'Too much to carry';
        h.action = null;
        return;
      }
      sim.world.items.splice(idx, 1);
      emitSound(sim, 'sfx_pickup');
      const hadItem = h.inventory[it.kind] || 0;
      h.inventory[it.kind] = hadItem + 1;
      if (Combat.combatOn(T)) {
        Combat.restoreDurability(sim, it, hadItem, h);
        if (h.recoverables) h.recoverables = h.recoverables.filter(id => id !== it.id);
      }
      markSeen(h.memory, 'items', it.kind, sim.tick);
      pushPopup(sim, `+${T.items[it.kind].label}`, '#f4d35e', h);
      h.action = null;
    }
    return;
  }

  if (act.type === 'chop') {
    const axeId = bestTool(h.inventory, 'axe');
    if (!axeId || !act.targetPos) { h.action = null; return; }
    if (treesEnabled(sim) && isReservedByOther(sim, reservationKey(act), h)) {
      h.action = null;
      h.chopPlan = null;
      syncReservation(sim, h);
      return;
    }
    if (!approachTree(sim, act, dt, moveToward, abandonGoal, h)) return;
    if (h.actionCooldown > 0) {
      // Keep swinging between hits while finishing a damaged tree.
      if (treesEnabled(sim) && h.chopHitTick !== undefined && damagedTree(sim,
          act.treeTx ?? Math.floor(act.targetPos.x), act.treeTy ?? Math.floor(act.targetPos.y))) {
        h.pose = 'chop';
        h.poseTimer = Math.max(h.poseTimer, 1);
      }
      return;
    }
    const wc = T.skills?.woodcutting || { baseSticks: 2, bonusStickChancePerLevel: 0.28, campFireFuelTicks: 600, staminaCost: 7, chopCooldownTicks: 10 };
    h.actionCooldown = axeId === 'axe_iron' ? Math.max(1, Math.round(wc.chopCooldownTicks * .7)) : wc.chopCooldownTicks;
    h.pose = 'chop';
    h.poseTimer = 8;
    Combat.faceToward(h, act.targetPos);
    const treeX = act.treeTx ?? Math.floor(act.targetPos.x);
    const treeY = act.treeTy ?? Math.floor(act.targetPos.y);
    const treeIdx = treeY * sim.world.width + treeX;
    let costShare = 1;
    const multiHit = treesEnabled(sim) && sim.world.tiles[treeIdx] === TILE.TREE;
    if (multiHit) {
      const C = T.trees;
      h.actionCooldown = axeId === 'axe_iron' ? Math.max(1, Math.round(C.hitCooldownTicks * C.ironCooldownMultiplier)) : C.hitCooldownTicks;
      h.poseTimer = C.poseTicks;
      h.chopHitTick = sim.tick;
      const hit = hitTree(sim, treeIdx, h, axeId);
      costShare = hit.fraction * C.costMultiplier;
      if (!hit.final) {
        h.needs.stamina = clamp(h.needs.stamina - wc.staminaCost * costShare, 0, 100);
        wearTool(sim, axeId, (T.tools?.wearChop ?? 3) * costShare, h);
        emitSound(sim, 'sfx_chop_wood');
        return;
      }
    }
    h.needs.stamina = clamp(h.needs.stamina - wc.staminaCost * costShare, 0, 100);
    addSkillUse(sim, 'woodcutting', h);
    wearTool(sim, axeId, (T.tools?.wearChop ?? 3) * costShare, h);
    const level = h.skills.woodcutting.level;
    const sticks = wc.baseSticks + (sim.rng.chance(level * wc.bonusStickChancePerLevel) ? 1 : 0) + (axeId === 'axe_iron' ? 1 : 0);
    h.inventory.stick = (h.inventory.stick || 0) + sticks;
    const logs = grantLogFromChop(sim, h);
    const felled = chopTree(sim, act, logs, h);
    emitSound(sim, 'sfx_chop_wood');
    if (multiHit && felled && T.trees.snapSound) emitSound(sim, T.trees.snapSound);
    if (logs) pushPopup(sim, '+Log', '#d2a36a', h);
    markSeen(h.memory, 'items', 'stick', sim.tick);
    if (sim.world.camp) {
      const campFire = sim.world.fires.find(f => dist(f.x, f.y, sim.world.camp.x, sim.world.camp.y) <= (T.camp?.relightRadius ?? 1.6));
      if (campFire) {
        if (campFire.kind === 'coal_pit') campFire.ttl = Math.max(campFire.ttl, Math.min(T.sim.fireDurationTicks * 1.5 * T.caves.firePit.burnMultiplier, campFire.ttl + wc.campFireFuelTicks * T.caves.firePit.burnMultiplier));
        else campFire.ttl = Math.min(T.sim.fireDurationTicks * 1.5, campFire.ttl + wc.campFireFuelTicks);
      }
    }
    recordObservation(h.memory, {
      subject: axeId, relation: 'chop', object: 'tree',
      success: true, value: 0.85,
      tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
    });
    pushPopup(sim, `+${sticks} Sticks`, '#f4d35e', h);
    h.action = null;
    return;
  }

  if (act.type === 'hunt') {
    const animal = sim.world.animals.find(a => a.id === act.targetId && a.alive);
    if (!animal) { h.action = null; return; }
    // One attempt per continuous hunt of the same animal. Brief interruptions
    // (fleeing, foraging, picking something up) do not start a new attempt.
    if (!h.huntAttemptMemo) h.huntAttemptMemo = {};
    const last = h.huntAttemptMemo[animal.id];
    const gap = tuningGap(sim);
    if (last === undefined || (sim.tick - last) > gap) {
      noteAnimalAttempt(sim, animal.kind, h);
    }
    h.huntAttemptMemo[animal.id] = sim.tick;
    const def = T.animals[animal.kind];
    let weapon = (def.requiresSpear && (h.inventory.spear || 0) > 0) ? 'spear' : bestHeldWeapon(h.inventory);
    if (Combat.combatOn(T)) {
      if (def.requiresSpear) {
        weapon = Object.keys(T.combat.weapons).find(id => T.combat.weapons[id].type === 'spear' && (h.inventory[id] || 0) > 0) || Combat.chooseWeapon(h, h.memory, T);
      } else {
        // Choose once per hunt so the weapon stays consistent while approaching.
        if (!act.combatWeapon || (act.combatWeapon !== 'barehanded' && !((h.inventory[act.combatWeapon] || 0) > 0))
            || (act.combatWeapon === 'bow' && !((h.inventory.arrow || 0) > 0 || (h.inventory.arrow_obsidian || 0) > 0))) {
          h.weaponTrials = (h.weaponTrials || 0) + 1;
          act.combatWeapon = Combat.chooseWeapon(h, h.memory, T, { explore: def.behavior === 'prey' });
        }
        weapon = act.combatWeapon;
      }
      if (!def.inWater && Combat.canThrow(sim, animal, weapon, h)) {
        if (act.throwRoll === undefined) act.throwRoll = sim.rng.chance(T.combat.throwing.huntChance);
        if (act.throwRoll) {
          act.throwRoll = false;
          Combat.throwSpear(sim, animal, weapon, h);
          act.combatWeapon = null;
          return;
        }
      }
      if (sim.world.projectiles.some(p => p.kind === 'spear' && p.targetId === animal.id)) return;
    }

    // Ranged bow hunt
    if (weapon === 'bow' && ((h.inventory.arrow || 0) > 0 || (Combat.combatOn(T) && (h.inventory.arrow_obsidian || 0) > 0)) && !def.inWater) {
      const bowDef = T.items.bow;
      const dTo = dist(h.x, h.y, animal.x, animal.y);
      if (dTo > bowDef.range) {
        moveToward(sim, animal.x, animal.y, dt, 1.08, h);
        return;
      }
      if (h.actionCooldown > 0) return;
      const arch = T.skills?.archery || { hitBonusPerLevel: 0.08, damageBonusPerLevel: 3, arrowSpeedTilesPerSec: 12 };
      const level = h.skills?.archery?.level || 0;
      h.actionCooldown = 10;
      h.pose = 'shoot';
      h.poseTimer = 8;
      h.shotObsidian = (h.inventory.arrow_obsidian || 0) > 0 || (h.inventory.arrows_obsidian || 0) > 0 || h.toolMaterials?.arrow === 'obsidian';
      Combat.faceToward(h, animal);
      h.needs.stamina = clamp(h.needs.stamina - 5, 0, 100);
      const ammo = Combat.combatOn(T) && (h.inventory.arrow_obsidian || 0) > 0 ? 'arrow_obsidian' : 'arrow';
      h.inventory[ammo] -= 1;

      const hitChance = clamp(0.46 + bowDef.hitBonus + level * arch.hitBonusPerLevel, 0.25, 0.95);
      const hit = sim.rng.chance(hitChance);
      const arrowBonus = ammo === 'arrow_obsidian' ? (T.items.arrow_obsidian?.weaponDamageBonus || 0) : 0;
      const dmg = Math.round((h.stats.baseAttack + bowDef.weaponDamageBonus + arrowBonus + level * arch.damageBonusPerLevel) * sim.rng.range(0.85, 1.2));
      const dx = animal.x - h.x;
      const dy = animal.y - h.y;
      const len = Math.hypot(dx, dy) || 1;
      const spd = arch.arrowSpeedTilesPerSec || 12;
      sim.world.projectiles.push({
        id: sim.world.nextId++,
        kind: 'arrow',
        x: h.x,
        y: h.y,
        vx: (dx / len) * spd,
        vy: (dy / len) * spd,
        targetId: animal.id,
        targetX: animal.x,
        targetY: animal.y,
        hit,
        dmg,
        ttl: 30,
        ammo,
        obsidian: h.shotObsidian, ownerId: h.id
      });
      emitSound(sim, 'sfx_bow_release');
      return;
    }

    const range = Combat.combatOn(T) ? Combat.weaponDef(T, weapon).reach : weapon === 'spear'
      ? T.items.spear.range
      : (weapon === 'axe' ? T.items.axe.range : (weapon === 'knife' ? T.items.knife.range : 1.15));
    const reach = def.inWater ? range + 0.9 : range;

    if (dist(h.x, h.y, animal.x, animal.y) > reach) {
      if (def.inWater) {
        const shore = findNearestWaterShore(sim.world, animal.x, animal.y);
        if (shore && dist(h.x, h.y, shore.x, shore.y) > 0.7) {
          moveToward(sim, shore.x, shore.y, dt, 1.05, h);
          return;
        }
      } else {
        moveToward(sim, animal.x, animal.y, dt, 1.12, h);
        return;
      }
    }

    if (h.actionCooldown > 0) return;
    let exhaustedSwing = false;
    if (Combat.combatOn(T)) {
      exhaustedSwing = Combat.beginSwing(sim, weapon, animal, h).exhausted;
    } else {
      h.actionCooldown = 6;
      h.pose = 'hunt';
      h.poseTimer = 6;
      h.huntWeapon = weapon;
      h.facing = animal.x < h.x ? 'left' : 'right';
      h.needs.stamina = clamp(h.needs.stamina - 6, 0, 100);
      emitSound(sim, 'sfx_swing_melee');
    }

    // Fish requires a spear
    const wType = Combat.combatOn(T) ? Combat.weaponType(T, weapon) : weapon;
    if (def.requiresSpear && wType !== 'spear') {
      const res = recordObservation(h.memory, {
        subject: weapon, relation: 'vs', object: animal.kind,
        success: false, value: -0.65,
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
      });
      pushPopup(sim, 'Too slippery!', '#ff9f68', h);
      if (res.isNew) pushLog(sim, `Learned: ${formatBelief(res.belief)}`, 'belief');
      h.action = null;
      return;
    }

    // Combat roll
    const weaponDmg = Combat.combatOn(T) ? Combat.weaponDef(T, weapon).damage : weapon === 'spear'
      ? T.items.spear.weaponDamageBonus
      : (weapon === 'axe' ? T.items.axe.weaponDamageBonus : (weapon === 'knife' ? T.items.knife.weaponDamageBonus : 0));
    const hitBonus = Combat.combatOn(T)
      ? (Combat.weaponDef(T, weapon).hitBonus || 0) + (wType === 'spear' ? (h.skills?.spear_hunting?.level || 0) * 0.04 : 0)
      : weapon === 'spear'
      ? T.items.spear.hitBonus + (h.skills?.spear_hunting?.level || 0) * 0.04
      : (weapon === 'axe' ? T.items.axe.hitBonus : (weapon === 'knife' ? T.items.knife.hitBonus : 0));
    const speedRatio = h.stats.moveSpeed / ((Combat.combatOn(T) && animal.combat ? animal.combat.moveSpeed : def.speed) + 0.5);
    const hitChance = clamp(0.42 + hitBonus + (speedRatio - 1) * 0.2, 0.2, 0.94);

    let damageTaken = 0;
    let huntHit = false;
    let huntDmg = 0;
    if (sim.rng.chance(hitChance)) {
      let dmg = Math.round((h.stats.baseAttack + weaponDmg) * sim.rng.range(0.85, 1.2));
      if (exhaustedSwing) dmg = Math.max(1, Math.round(dmg * 0.7));
      const received = animalReceiveDamage(sim, animal, dmg);
      if (received !== null) { huntHit = true; huntDmg = received; }
    }
    if (huntHit) {
      const dmg = huntDmg;
      animal.hp -= dmg;
      provokeAnimal(sim, animal, h);
      if (wType === 'spear') addSkillUse(sim, 'spear_hunting', h);
      if (!Combat.combatOn(T)) Combat.emitHitSound(sim, weapon, dmg);
      if (Combat.combatOn(T)) {
        Combat.addHitFx(sim, animal, weapon, dmg);
        Combat.learnWeaponFit(sim, weapon, animal, true, dmg);
        Combat.holdAtBay(sim, animal, weapon, h);
      }
    } else {
      if (Combat.combatOn(T)) Combat.learnWeaponFit(sim, weapon, animal, false, 0, h);
      // Missed strike: remember the failed attempt so the journal can fill speed/catch.
      recordObservation(h.memory, {
        subject: weapon, relation: 'vs', object: animal.kind,
        success: false, value: -0.18,
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
      });
    }

    const retreated = Combat.combatOn(T) && Combat.checkWolfRetreat(sim, animal, weapon, h);
    // Animal retaliates if still alive and has attack
    const individual = Combat.combatOn(T) ? animal.combat : null;
    const canRetaliate = individual ? Boolean(def.combat?.retaliates && individual.damage > 0) : def.attack > 0;
    if (animal.hp > 0 && canRetaliate && !retreated && !(Combat.combatOn(T) && animal.heldUntil > sim.tick)) {
      const retaliationChance = individual
        ? animalRetaliationChance(sim, animal, Combat.weaponDef(T, weapon).reach, dist(h.x, h.y, animal.x, animal.y))
        : wType === 'spear' ? 0.42 : (wType === 'axe' ? 0.58 : 0.78);
      if (sim.rng.chance(retaliationChance)) {
        if (!(Combat.combatOn(T) && Combat.tryDodge(sim, animal))) {
          damageTaken = Math.round((individual ? individual.damage : def.attack) * sim.rng.range(0.75, 1.15));
          h.needs.health = clamp(h.needs.health - damageTaken, 0, h.stats.maxHealth);
          if (damageTaken > 0) emitSound(sim, 'sfx_human_hurt');
        }
      }
      animal.state = 'attack';
    }

    if (animal.hp <= 0) {
      grantAnimalKill(sim, animal, weapon, damageTaken, false, h);
      h.action = null;
    } else if (h.needs.health <= 0) {
      killHuman(sim, `Killed by ${def.label}`, h);
    } else if (retreated) {
      h.action = null;
    } else if (damageTaken > 0) {
      const res = recordObservation(h.memory, {
        subject: weapon, relation: 'vs', object: animal.kind,
        success: false, value: clamp(-0.25 - damageTaken * 0.025, -0.95, -0.15),
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
      });
      pushPopup(sim, `-${damageTaken} HP`, '#ff6b6b', h);
      if (res.isNew) pushLog(sim, `Learned: ${formatBelief(res.belief)}`, 'belief');
      if (h.needs.health < 45) h.action = null;
      bumpAnimal(h.animalHarm, animal.kind);
    }
    return;
  }

  if (act.type === 'craft' || act.type === 'experiment') {
    const recipe = T.recipes[act.recipeId];
    if (!recipe) { h.action = null; return; }
    if (recipe.requiresCamp && !sim.world.camp) { h.action = null; return; }
    if ((recipe.requiresDiscovery || recipe.requiresStructure || recipe.category === 'delve') && delveRecipeLock(sim, recipe.id, h)) {
      h.action = null; h.crafting = null; h.craftProgress = null; return;
    }
    const placing = isPlacementRecipe(recipe);
    if (placing) {
      if (!approachPlacement(sim, act, recipe, dt, moveToward, abandonGoal, h)) return;
    } else {
    if (recipe.requiresNearFire && act.targetPos && dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.8) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 1.0, h);
      return;
    }
    if (recipe.output === 'fire_tile' && sim.world.camp) {
      const litAtCamp = sim.world.fires.some(f => dist(f.x, f.y, sim.world.camp.x, sim.world.camp.y) <= (T.camp?.relightRadius ?? 1.6));
      if (!litAtCamp && dist(h.x, h.y, sim.world.camp.x, sim.world.camp.y) > (T.camp?.relightRadius ?? 1.6)) {
        moveToward(sim, sim.world.camp.x, sim.world.camp.y, dt, 1.0, h);
        return;
      }
    }
    if (recipe.requiresCamp && sim.world.camp) {
      if (dist(h.x, h.y, sim.world.camp.x, sim.world.camp.y) > (T.camp?.radius ?? 3.4)) {
        moveToward(sim, sim.world.camp.x, sim.world.camp.y, dt, 1.0, h);
        return;
      }
    }

    // Walk to a preferred crafting spot (camp or nearby fire) before starting.
    if (!h.crafting && act.craftSpot && dist(h.x, h.y, act.craftSpot.x, act.craftSpot.y) > 1.2) {
      moveToward(sim, act.craftSpot.x, act.craftSpot.y, dt, 1.0, h);
      return;
    }
    }

    const threatR = T.crafting?.interruptThreatRadius ?? 3.4;
    const threatened = sim.world.animals.some(a => {
      if (!a.alive) return false;
      const def = T.animals[a.kind];
      return def && def.attack > 0 && def.behavior !== 'prey' && dist(h.x, h.y, a.x, a.y) < threatR && (a.state === 'hunt' || a.state === 'attack' || a.state === 'charge');
    });
    if (threatened && h.crafting && h.crafting.recipeId === recipe.id) {
      pushLog(sim, `Stopped crafting ${recipe.label}; a threat came close.`, 'info');
      h.crafting = null;
      h.craftProgress = null;
      h.action = null;
      return;
    }

    if (!h.crafting || h.crafting.recipeId !== recipe.id) {
      if (recipeIntelBlocked(T, recipe.id, h.stats.intelligence) && act.type === 'experiment') {
        h.action = null;
        return;
      }
      if (craftSafeguardBlocks(sim, recipe.id, h)) {
        h.action = null;
        return;
      }
      if (recipeAlreadyBuilt(sim, recipe.id)) { h.action = null; return; }
      let inputsToUse = recipe.inputs;
      if (recipe.altInputs && (recipe.category === 'delve' || recipe.id === 'carry_torch') &&
          !Object.entries(recipe.inputs).every(([k, q]) => (h.inventory[k] || 0) >= q)) {
        inputsToUse = [recipe.altInputs, ...(recipe.moreInputs || [])].find(o => Object.entries(o).every(([k, q]) => (h.inventory[k] || 0) >= q)) || recipe.inputs;
      }
      if (recipe.id === 'drying_rack' && (h.inventory.fibre || 0) < (recipe.inputs.fibre || 0) && (h.inventory.string || 0) >= 1) {
        inputsToUse = { stick: recipe.inputs.stick || 3, string: 1 };
      }
      if (recipe.requiresTool && (h.inventory[recipe.requiresTool] || 0) <= 0) {
        if (recipe.altInputs) inputsToUse = recipe.altInputs;
        else { h.action = null; return; }
      }
      if (recipe.requiresTools) {
        for (const tool of recipe.requiresTools) {
          if ((h.inventory[tool] || 0) <= 0) { h.action = null; return; }
        }
      }
      if (recipe.id === 'cooking' && (h.inventory.meat_raw || 0) <= 0 && (h.inventory.fish_raw || 0) > 0) {
        inputsToUse = { fish_raw: 1 };
      }
      for (const [k, qty] of Object.entries(inputsToUse)) {
        if ((h.inventory[k] || 0) < qty) { h.action = null; return; }
      }
      h.crafting = {
        recipeId: recipe.id,
        inputs: inputsToUse,
        ticks: 0,
        duration: Math.max(1, Math.round(craftDurationTicks(T, recipe.id, craftSkillLevel(sim, recipe.id, h)) * craftTimeFactor(sim, recipe.id, h)))
      };
    }

    h.pose = 'idle';
    h.crafting.ticks += 1;
    if (recipe.id === 'iron_ingot' && sim.world.camp?.furnace) sim.world.camp.furnace.smelting = true;
    const pct = Math.min(100, Math.round((h.crafting.ticks / h.crafting.duration) * 100));
    h.craftProgress = { recipeId: recipe.id, label: recipe.label, pct };
    h.thought = `Crafting ${recipe.label}… ${pct}%`;
    if (h.crafting.ticks < h.crafting.duration) return;

    const skillId = craftSkillId(T, recipe.id);
    const known = hasDiscovery(h.memory, recipe.id);
    let successChance = craftSuccessChance(T, recipe.id, craftSkillLevel(sim, recipe.id, h), h.stats.intelligence, known);
    successChance = Math.min(0.97, successChance + craftSuccessBonus(sim, recipe.id, h));
    const inputsToUse = h.crafting.inputs || recipe.inputs;

    if (sim.rng.chance(successChance)) {
      for (const [k, qty] of Object.entries(inputsToUse)) {
        h.inventory[k] = (h.inventory[k] || 0) - qty;
      }

      if (recipe.output === 'fire_tile') {
        const camp = sim.world.camp;
        const litAtCamp = camp && sim.world.fires.some(f => dist(f.x, f.y, camp.x, camp.y) <= (T.camp?.relightRadius ?? 1.6));
        const planned = h.buildPlan?.recipeId === recipe.id ? h.buildPlan.target : null;
        const fx = planned ? planned.x : (camp && !litAtCamp) ? camp.x : h.x;
        const fy = planned ? planned.y : (camp && !litAtCamp) ? camp.y : h.y;
        if (camp?.firePit && !litAtCamp && Math.hypot(fx - camp.firePit.x, fy - camp.firePit.y) < 1.6) {
          sim.world.fires.push({
            id: sim.world.nextId++, x: camp.firePit.x, y: camp.firePit.y, kind: 'coal_pit',
            ttl: T.sim.fireDurationTicks * T.caves.firePit.burnMultiplier, isCampFire: true
          });
        } else sim.world.fires.push({
          id: sim.world.nextId++,
          x: fx,
          y: fy,
          ttl: T.sim.fireDurationTicks,
          isCampFire: Boolean(!camp || !litAtCamp)
        });
        markSeen(h.memory, 'places', 'fire', sim.tick);
        if (!sim.world.camp) {
          const markerPos = findCampSpot(sim.world, fx, fy, 1.2, 2.2, [{ x: fx, y: fy }]);
          sim.world.camp = {
            x: fx,
            y: fy,
            setTick: sim.tick,
            establishedDay: sim.day,
            markerPos,
            tent: null,
            bed: null,
            nightsSurvived: 0,
            wasAtCampThisNight: false
          };
          markSeen(h.memory, 'places', 'camp', sim.tick);
          recordObservation(h.memory, {
            subject: 'camp', relation: 'is', object: 'safe',
            success: true, value: 0.72,
            tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
          });
          pushLog(sim, `Established home camp around the fire on Day ${sim.day}.`, 'camp');
        }
      } else if (recipe.output === 'tent_placeable') {
        const c = sim.world.camp;
        const avoid = [{ x: c.x, y: c.y }, c.markerPos, c.bed].filter(Boolean);
        const planned = h.buildPlan?.recipeId === recipe.id ? h.buildPlan.target : null;
        c.tent = planned ? { x: planned.x, y: planned.y } : findCampSpot(sim.world, c.x, c.y, 1.4, (T.camp?.radius ?? 3.4) - 0.3, avoid);
        markSeen(h.memory, 'items', 'tent', sim.tick);
      } else if (recipe.output === 'bed_placeable') {
        const c = sim.world.camp;
        const avoid = [{ x: c.x, y: c.y }, c.markerPos, c.tent].filter(Boolean);
        const planned = h.buildPlan?.recipeId === recipe.id ? h.buildPlan.target : null;
        c.bed = planned ? { x: planned.x, y: planned.y } : findCampSpot(sim.world, c.x, c.y, 1.2, (T.camp?.radius ?? 3.4) - 0.3, avoid);
        markSeen(h.memory, 'items', 'bed', sim.tick);
      } else if (recipe.output === 'clothing') {
        h.wearingClothing = true;
        markSeen(h.memory, 'items', 'clothing', sim.tick);
      } else if (['fire_pit_coal_placeable', 'furnace_placeable', 'anvil_placeable'].includes(recipe.output)) {
        placeWorkshop(sim, recipe.id, h);
      } else if (['basket_placeable', 'rack_placeable', 'torch_placeable', 'fence_section', 'palisade_section'].includes(recipe.output)) {
        placeCampOutput(sim, recipe.id);
        if (sim.world.camp) ensureCampStructures(sim.world.camp);
        markSeen(h.memory, 'items', recipe.id, sim.tick);
      } else {
        const qty = recipe.outputCount || 1;
        const out = (recipe.id === 'cooking' && inputsToUse.fish_raw) ? 'fish_cooked' : recipe.output;
        h.inventory[out] = (h.inventory[out] || 0) + qty;
        markSeen(h.memory, 'items', out, sim.tick);
        noteToolMade(sim, out, h);
      }

      if (recipe.requiresTool) wearTool(sim, recipe.requiresTool, T.tools?.wearSew ?? 3, h);
      if (recipe.id === 'clothing' || recipe.id === 'string') wearTool(sim, 'bone_needle', T.tools?.wearSew ?? 3, h);
      if (recipe.id === 'fence' || recipe.id === 'palisade' || recipe.id === 'basket') {
        if (bestTool(h.inventory, 'hammer')) wearTool(sim, bestTool(h.inventory, 'hammer', h), T.tools?.wearBuild ?? 4);
      }
      if (recipe.requiresTools) {
        for (const tool of recipe.requiresTools) wearTool(sim, tool, T.tools?.wearBuild ?? 4, h);
      }
      addSkillXp(sim, skillId, T.crafting?.successXp ?? 1, h);
      const newlyDiscovered = recordDiscovery(h.memory, recipe.id, recipe.label, sim.tick, sim.day);
      emitSound(sim, craftSound(recipe));
      if (newlyDiscovered) emitSound(sim, 'sfx_discovery');
      const obsRel = recipe.id === 'cooking' ? 'cook' : 'craft';
      const obsSub = recipe.id === 'cooking' ? 'meat_raw' : recipe.id;
      const obsObj = recipe.id === 'cooking' ? 'fire' : '-';
      recordObservation(h.memory, {
        subject: obsSub, relation: obsRel, object: obsObj,
        success: true, value: 0.92,
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
      });

      if (newlyDiscovered) {
        pushPopup(sim, `Discovered ${recipe.label}!`, '#ffd166', h);
        pushLog(sim, `Discovery on Day ${sim.day}: ${recipe.label}!`, 'discovery');
      } else {
        pushPopup(sim, `Made ${recipe.label}`, '#f4d35e', h);
      }
    } else {
      const loss = T.crafting?.consumedOnFail?.[recipe.id] || {};
      for (const [k, qty] of Object.entries(loss)) {
        h.inventory[k] = Math.max(0, (h.inventory[k] || 0) - qty);
      }
      addSkillXp(sim, skillId, T.crafting?.failXp ?? 0.4, h);
      h.craftFailures = (h.craftFailures || 0) + 1;
      emitSound(sim, recipe.requiresStructure === 'anvil' ? 'sfx_anvil_forge' : 'sfx_craft_knap');
      const msg = T.crafting?.failLog?.[recipe.id] || `Fumbled the ${recipe.label}.`;
      pushPopup(sim, 'Fumbled...', '#cccccc', h);
      pushLog(sim, msg, 'craft');
      recordObservation(h.memory, {
        subject: recipe.id === 'cooking' ? 'meat_raw' : recipe.id,
        relation: recipe.id === 'cooking' ? 'cook' : 'craft',
        object: recipe.id === 'cooking' ? 'fire' : '-',
        success: false, value: -0.25,
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
      });
    }
    h.crafting = null;
    h.craftProgress = null;
    h.buildPlan = null;
    h.action = null;
    // A completed craft must not be resumed after a later fight or flight.
    if (Combat.combatOn(T) && h.committed && ['craft', 'experiment'].includes(h.committed.act?.type)) h.committed = null;
    return;
  }

  if (act.type === 'explore') {
    if (!act.targetPos) act.targetPos = randomPassablePos(sim.world, sim.rng, 0);
    const arrived = moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 0.85, h);
    if (arrived) h.action = null;
  }
}


function grantAnimalKill(sim, animal, weapon, damageTaken = 0, skipWear = false, agent = sim.human) {
  const T = sim.tuning;
  const h = agent;
  const def = T.animals[animal.kind];
  animal.alive = false;
  animal.deadAtTick = sim.tick;
  h.huntsWon += 1;
  bumpAnimal(h.animalKills, animal.kind);
  if (damageTaken > 0) bumpAnimal(h.animalHarm, animal.kind);
  markSeen(h.memory, 'animals', animal.kind, sim.tick);
  if (animal.kind === 'fish') {
    h.inventory.meat_raw = (h.inventory.meat_raw || 0) + def.meatCount;
    grantKillExtras(sim, animal, h);
    enforceCarryLimit(sim, h);
    markSeen(h.memory, 'items', 'meat_raw', sim.tick);
  } else {
    markCarcass(sim, animal);
    pushLog(sim, 'A ' + def.label + ' carcass is left to skin.', 'hunt');
    h.action = { type: 'skin', targetId: animal.id, targetPos: { x: animal.x, y: animal.y }, label: 'Skin carcass' };
    h.decisionTimer = 0;
  }
  if (!skipWear && (weapon === 'spear' || weapon === 'bow' || weapon === 'knife' || (Combat.combatOn(T) && T.combat.weapons[weapon] && weapon !== 'barehanded'))) wearTool(sim, weapon, T.tools?.wearHunt ?? 3, h);
  if (def.featherMin > 0) {
    const feathers = sim.rng.int(def.featherMin, def.featherMax || def.featherMin);
    h.inventory.feather = (h.inventory.feather || 0) + feathers;
    markSeen(h.memory, 'items', 'feather', sim.tick);
  }
  const outcomeVal = clamp(0.88 - damageTaken * 0.015, 0.15, 0.95);
  const res = recordObservation(h.memory, {
    subject: weapon, relation: 'vs', object: animal.kind,
    success: true, value: outcomeVal,
    tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
  });
  pushPopup(sim, `Caught ${def.label}!`, '#90ee90', h);
  if (res.isNew || res.belief.trials === 3 || res.belief.trials === 5) {
    pushLog(sim, `Learned: ${formatBelief(res.belief)}`, 'belief');
  }
}

function updateProjectiles(sim, dt) {
  const T = sim.tuning;
  const arch = T.skills?.archery || { recoverChanceOnKill: 0.72, recoverChanceOnMiss: 0.35 };
  const list = sim.world.projectiles;
  if (!list || !list.length) return;
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    if (p.pending && Combat.releasePendingSpear(sim, p)) continue;
    p.ttl -= 1;
    const target = sim.world.animals.find(a => a.id === p.targetId && a.alive);
    if (p.hit && target) {
      p.targetX = target.x;
      p.targetY = target.y;
    }
    const dx = p.targetX - p.x;
    const dy = p.targetY - p.y;
    const d = Math.hypot(dx, dy);
    const speed = Math.hypot(p.vx, p.vy) || (arch.arrowSpeedTilesPerSec || 12);
    const step = speed * dt;
    if (d > step + 0.25 && p.ttl > 0) {
      p.vx = (dx / d) * speed;
      p.vy = (dy / d) * speed;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      continue;
    }
    p.x = p.targetX;
    p.y = p.targetY;
    if (p.kind === 'spear') {
      Combat.landSpear(sim, p, combatHooks);
      list.splice(i, 1);
      continue;
    }
    const owner = agentById(sim, p.ownerId);
    const arrowDamage = p.hit && target && target.alive ? animalReceiveDamage(sim, target, p.dmg) : null;
    if (p.hit && target && target.alive && arrowDamage !== null) {
      p.dmg = arrowDamage;
      target.hp -= p.dmg;
      provokeAnimal(sim, target, owner);
      addSkillUse(sim, 'archery');
      if (!Combat.combatOn(T)) Combat.emitHitSound(sim, 'bow', p.dmg);
      if (Combat.combatOn(T)) {
        Combat.addHitFx(sim, target, 'bow', p.dmg);
        Combat.learnWeaponFit(sim, 'bow', target, true, p.dmg, owner);
      }
      if (target.hp <= 0) {
        grantAnimalKill(sim, target, 'bow', 0, false, owner);
        for (const a of sim.agents) if (a.action && a.action.targetId === target.id) a.action = null;
        if (Combat.combatOn(T)) Combat.dropArrow(sim, p, 'kill', owner);
        else if (sim.rng.chance(arch.recoverChanceOnKill)) {
          spawnGroundItem(sim.world, 'arrow', sim.rng, { x: target.x, y: target.y });
        }
      } else {
        const def = T.animals[target.kind];
        if (def.behavior === 'prey') target.state = 'flee';
        else if (def.attack > 0) target.state = 'hunt';
        recordObservation(owner.memory, {
          subject: 'bow', relation: 'vs', object: target.kind,
          success: true, value: 0.45,
          tick: sim.tick, intelligence: owner.stats.intelligence, tuning: T
        });
        if (Combat.combatOn(T)) {
          Combat.checkWolfRetreat(sim, target, 'bow', owner);
          Combat.dropArrow(sim, p, 'hit', owner);
        } else if (sim.rng.chance(arch.recoverChanceOnMiss)) {
          spawnGroundItem(sim.world, 'arrow', sim.rng, { x: p.x, y: p.y });
        }
      }
    } else {
      if (target) {
        recordObservation(owner.memory, {
          subject: 'bow', relation: 'vs', object: target.kind,
          success: false, value: -0.15,
          tick: sim.tick, intelligence: owner.stats.intelligence, tuning: T
        });
      }
      if (Combat.combatOn(T)) Combat.dropArrow(sim, p, 'miss', owner);
      else if (sim.rng.chance(arch.recoverChanceOnMiss)) {
        spawnGroundItem(sim.world, 'arrow', sim.rng, { x: p.x, y: p.y });
      }
    }
    list.splice(i, 1);
  }
}

const combatHooks = {
  chooseFleeSpot: (sim, act, agent) => chooseFleeSpot(sim, act, agent),
  moveToward: (...args) => moveToward(...args),
  grantAnimalKill: (...args) => grantAnimalKill(...args)
};

// Pick a reachable tile that gets away from the threat without being pinned in a corner or on the map edge.
export function chooseFleeSpot(sim, act, agent = sim.human) {
  const T = sim.tuning;
  if (Combat.combatOn(T)) return Combat.smartFleeSpot(sim, act, agent);
  const h = agent;
  const threat = sim.world.animals.find(a => a.id === act.targetId && a.alive);
  const tx = threat ? threat.x : act.targetPos.x;
  const ty = threat ? threat.y : act.targetPos.y;
  const f = T.ai.flee || {};
  const radius = f.searchRadiusTiles || 6;
  const margin = f.edgeMarginTiles || 2;
  const hx = Math.floor(h.x), hy = Math.floor(h.y);
  const thirstW = h.needs.thirst < (f.thirstBiasBelow || 45) ? (f.thirstBias || 0.6) : 0;
  const shore = thirstW ? findNearestWaterShore(sim.world, h.x, h.y) : null;
  let best = null, bestScore = -Infinity;
  for (let y = Math.max(0, hy - radius); y <= Math.min(sim.world.height - 1, hy + radius); y++) {
    for (let x = Math.max(0, hx - radius); x <= Math.min(sim.world.width - 1, hx + radius); x++) {
      if (!isWalkable(sim.world, x, y)) continue;
      const cx = x + 0.5, cy = y + 0.5;
      const fromThreat = dist(cx, cy, tx, ty);
      const fromSelf = dist(cx, cy, h.x, h.y);
      if (fromSelf > radius + 0.5) continue;
      const edge = Math.min(x, y, sim.world.width - 1 - x, sim.world.height - 1 - y);
      let score = fromThreat - fromSelf * 0.15;
      if (edge < margin) score -= (margin - edge) * (f.edgePenalty || 2.5);
      if (shore) score -= dist(cx, cy, shore.x, shore.y) * thirstW;
      if (score > bestScore) { bestScore = score; best = { x: cx, y: cy }; }
    }
  }
  // Only move if the best spot is meaningfully safer than standing still.
  if (best && dist(best.x, best.y, tx, ty) < dist(h.x, h.y, tx, ty) + 0.5 && dist(best.x, best.y, h.x, h.y) > 0.5) {
    return null;
  }
  return best;
}


// Predator pressure over time: 0 before arriveDay, then ramps to 1 at fullStrengthDay.
function rampMult(sim, def, what) {
  if (def.arriveDay === undefined) return 1;
  const r = predatorRamp(sim, def);
  const cap = what[0].toUpperCase() + what.slice(1);
  const early = def['early' + cap + 'Mult'] ?? 1;
  const late = def['late' + cap + 'Mult'] ?? 1;
  return early + (late - early) * r;
}

export function predatorRamp(sim, def) {
  const day = sim.tick / sim.tuning.sim.dayLengthTicks;
  const arrive = def.arriveDay || 0;
  const full = def.fullStrengthDay ?? arrive;
  if (day < arrive) return 0;
  if (full <= arrive) return 1;
  return Math.max(0, Math.min(1, (day - arrive) / (full - arrive)));
}

function predatorCount(sim, kind) {
  return sim.world.animals.filter(a => a.kind === kind).length;
}

function updatePredatorArrivals(sim) {
  const T = sim.tuning;
  for (const [kind, def] of Object.entries(T.animals)) {
    if (def.arriveDay === undefined && def.lateExtraCount === undefined) continue;
    const day = sim.tick / T.sim.dayLengthTicks;
    if (day < (def.arriveDay || 0)) continue;
    let want = def.spawnCount + (Combat.combatOn(T) && kind === 'wolf' ? (T.combat.pressure?.extraWolvesByBiome?.[sim.spawnBiome] ?? 0) : 0);
    if (def.lateExtraCount && day >= (def.lateExtraDay ?? def.fullStrengthDay ?? 0)) want += def.lateExtraCount;
    if (predatorCount(sim, kind) < want) {
      spawnAnimal(sim.world, kind, def, sim.rng);
      if (def.behavior === 'predator') pushLog(sim, `A ${def.label.toLowerCase()} has been prowling the edges of the clearing.`, 'info');
    }
  }
}

function updateExtraBears(sim) {
  const T = sim.tuning, P = T.combat?.pressure;
  if (!Combat.combatOn(T) || !P?.extraBearsByBiome) return;
  const extra = P.extraBearsByBiome[sim.spawnBiome] ?? 0;
  if (extra <= 0 || sim.tick % 100 !== 0) return;
  if (sim.tick / T.sim.dayLengthTicks < (P.extraBearsArriveDay ?? 1.5)) return;
  const want = T.animals.bear.spawnCount + extra;
  if (predatorCount(sim, 'bear') < want) spawnAnimal(sim.world, 'bear', T.animals.bear, sim.rng);
}

function nearestSurfaceAgent(sim, x, y) {
  let best = null, bd = Infinity;
  for (const a of sim.agents) {
    if (!a.alive || a.downed || a.caveIndex != null) continue;
    const d = dist(x, y, a.x, a.y);
    if (d < bd) { bd = d; best = a; }
  }
  return best;
}

const OFFMAP_AGENT = { x: -1000, y: -1000, alive: false, needs: { health: 0 }, stats: { maxHealth: 100, intelligence: 5 }, inventory: {}, animalHarm: {} };

function updateAnimals(sim, dt) {
  const T = sim.tuning;
  const combat = Combat.combatOn(T);
  const sources = combat ? Combat.deterrentSources(sim) : [];
  if (combat) updateExtraBears(sim);
  for (const a of sim.world.animals) {
    if (!a.alive) continue;
    const h = nearestSurfaceAgent(sim, a.x, a.y) || OFFMAP_AGENT;
    const def = T.animals[a.kind];
    if (a.attackCooldown > 0) a.attackCooldown -= 1;
    const dToHuman = dist(a.x, a.y, h.x, h.y);
    const deterredWolf = combat && T.combat.fire.deterKinds.includes(a.kind) && sources.length > 0
      && Boolean(Combat.deterrentAt(sim, h.x, h.y, sources));

    if (combat && (a.kind === 'wolf' || a.retreatingUntil || a.heldUntil > sim.tick || (sources.length && T.combat.fire.deterKinds.includes(a.kind))) && Combat.wolfSpecialResponse(sim, a, sources, h)) {
      // wounded wolves retreat; fire and torches keep wolves back; spears hold them at bay
    } else if (predatorLightResponse(sim, a)) {
      // lit torches drive predators off; movement below carries them away
    } else if (def.behavior === 'prey' && dToHuman < def.fleeDist) {
      a.state = 'flee';
      const dx = a.x - h.x;
      const dy = a.y - h.y;
      const len = Math.hypot(dx, dy) || 1;
      const fleeStep = def.fleeStepDist || 4;
      a.targetX = clamp(a.x + (dx / len) * fleeStep, 1.5, sim.world.width - 1.5);
      a.targetY = clamp(a.y + (dy / len) * fleeStep, 1.5, sim.world.height - 1.5);
    } else if (!deterredWolf && (((def.behavior === 'predator' || def.behavior === 'territorial') && (dToHuman < def.aggroDist * rampMult(sim, def, 'aggro') * (plannerEnabled(T) ? (T.planner.predatorAggroByBiome?.[sim.spawnBiome] ?? 1) : 1) * (combat ? ((a.kind === 'bear' ? T.combat.pressure?.bearAggroByBiome : T.combat.pressure?.aggroByBiome)?.[sim.spawnBiome] ?? 1) : 1)
      || (combat && a.pursueUntil > sim.tick && dToHuman < (T.combat.pressure?.pursuitRadius ?? 0))))
      || (combat && a.chargeUntil > sim.tick && dToHuman < (def.combat?.charge?.giveUpDistance ?? 7)))) {
      a.state = 'hunt';
      if (combat && dToHuman < def.aggroDist * rampMult(sim, def, 'aggro') * (((a.kind === 'bear' ? T.combat.pressure?.bearAggroByBiome : T.combat.pressure?.aggroByBiome)?.[sim.spawnBiome]) ?? 1)) a.pursueUntil = sim.tick + (a.kind === 'bear' ? (T.combat.pressure?.bearPursuitTicks ?? T.combat.pressure?.pursuitTicks ?? 0) : (T.combat.pressure?.pursuitTicks ?? 0));
      a.targetX = h.x;
      a.targetY = h.y;
      const ac = combat ? a.combat : null;
      if (dToHuman < (ac ? ac.reach : 1.05) && a.attackCooldown <= 0) {
        a.attackCooldown = ac ? ac.attackIntervalTicks : combat && a.kind === 'bear' ? (T.combat.pressure?.bearAttackCooldownTicks ?? T.combat.pressure?.attackCooldownTicks ?? 14) : combat && a.kind === 'wolf' ? (T.combat.pressure?.attackCooldownTicks ?? 14) : 14;
        const pressure = !combat ? 1 : a.kind === 'wolf' ? (T.combat.pressure?.attackByBiome?.[sim.spawnBiome] ?? 1) : a.kind === 'bear' ? (T.combat.pressure?.bearAttackByBiome?.[sim.spawnBiome] ?? 1) : 1;
        const charge = ac && a.chargeUntil > sim.tick && a.chargeReady ? def.combat.charge : null;
        if (charge) a.chargeReady = false;
        if (!(combat && Combat.tryDodge(sim, a, h))) {
          const dmg = Math.round((ac ? ac.damage : def.attack) * rampMult(sim, def, 'attack') * pressure * (charge ? charge.damageMult : 1) * sim.rng.range(0.75, 1.1));
          h.needs.health = clamp(h.needs.health - dmg, 0, h.stats.maxHealth);
          if (dmg > 0) emitSound(sim, 'sfx_human_hurt');
          bumpAnimal(h.animalHarm, a.kind);
          markSeen(h.memory, 'animals', a.kind, sim.tick);
          pushPopup(sim, `${ac ? animalName(a, def) : def.label} -${dmg} HP`, '#ff6b6b', h);
          const weapon = combat ? Combat.chooseWeapon(h, h.memory, T, { melee: true }) : bestHeldWeapon(h.inventory);
          const fightingBack = combat && (h.action?.type === 'fight' || h.packStrikeTick === sim.tick || (h.combatAnim && sim.tick - h.combatAnim.tick <= 20));
          recordObservation(h.memory, {
            subject: weapon, relation: 'vs', object: a.kind,
            success: false, value: fightingBack ? T.combat.learning.hurtValue : -0.7,
            tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
          });
          if (sim.world.camp && dist(h.x, h.y, sim.world.camp.x, sim.world.camp.y) <= (T.camp?.radius ?? 3.4) + 1) {
            const cb = recordObservation(h.memory, {
              subject: 'camp', relation: 'is', object: 'safe',
              success: false, value: T.camp?.campAttackOutcome ?? -0.65,
              tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
            }).belief;
            const pp = perimeterProgress(sim);
            const builtFrac = pp.total ? pp.filled / pp.total : 0;
            const established = builtFrac >= (T.camp?.abandonKeepWallsFraction ?? 0.5);
            if (!established && cb.avgOutcome < (T.camp?.abandonOutcomeThreshold ?? -0.15) && cb.confidence >= (T.camp?.abandonMinConfidence ?? 0.35)) {
              pushLog(sim, 'The old camp proved too dangerous — abandoning it.', 'camp');
              // Lab: remember the abandoned shared camp so the team can reclaim it on returning.
              if (sim.mode === 'lab' && sim.agents.length > 1) sim.abandonedLabCamp = sim.world.camp;
              sim.world.camp = null;
            }
          }
          if (h.needs.health <= 0) {
            killHuman(sim, `Killed by ${def.label}`, h);
            return;
          }
        }
      }
    } else {
      a.stateTimer -= 1;
      if (a.stateTimer <= 0) {
        if (a.kind === 'chicken' && sim.rng.chance(0.32)) {
          a.state = 'peck';
        } else {
          a.state = sim.rng.chance(0.45) ? 'idle' : 'wander';
        }
        a.stateTimer = sim.rng.int(20, 65);
        if (a.state === 'wander') {
          let dest;
          if (def.inWater) {
            dest = randomWaterPos(sim.world, sim.rng);
          } else {
            const homeList = def.homeBiomes || (a.homeBiome ? [a.homeBiome] : null);
            const curB = biomeAt(sim.world, a.x, a.y);
            const inHome = !homeList || homeList.includes(curB);
            const stayChance = inHome ? 0.86 : 0.92;
            if (homeList && sim.rng.chance(stayChance)) {
              dest = randomBiomePos(sim.world, sim.rng, def.biomeWeights || null, 0, Boolean(def.preferEdge));
            } else {
              dest = randomPassablePos(sim.world, sim.rng, 0);
            }
          }
          const curB = biomeAt(sim.world, a.x, a.y);
          const returning = !def.inWater && def.homeBiomes && !def.homeBiomes.includes(curB);
          const frac = returning ? 0.65 : 0.42;
          a.targetX = clamp(a.x + (dest.x - a.x) * frac, 1.5, sim.world.width - 1.5);
          a.targetY = clamp(a.y + (dest.y - a.y) * frac, 1.5, sim.world.height - 1.5);
        }
      }
    }

    if (a.state !== 'idle' && a.state !== 'peck') {
      const dx = a.targetX - a.x;
      const dy = a.targetY - a.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.1) {
        const mult = a.state === 'retreat' ? (T.combat?.wolf.retreatSpeedMult ?? 1.25) : a.state === 'flee' ? 1.15 : (a.state === 'hunt' ? 1.05 : 0.6);
        const chargeSpeed = combat && a.chargeUntil > sim.tick && a.state === 'hunt' ? (def.combat?.charge?.speedMult ?? 1) : 1;
        const step = (combat && a.combat ? a.combat.moveSpeed : def.speed) * chargeSpeed * (a.state === 'hunt' ? rampMult(sim, def, 'speed') * (combat && (a.kind === 'wolf' || a.kind === 'bear') ? ((a.kind === 'bear' ? T.combat.pressure?.bearSpeedByBiome?.[sim.spawnBiome] : undefined) ?? T.combat.pressure?.speedByBiome?.[sim.spawnBiome] ?? 1) : 1) : 1) * mult * dt;
        let nx = a.x + (dx / d) * Math.min(step, d);
        let ny = a.y + (dy / d) * Math.min(step, d);
        a.facing = dx < 0 ? 'left' : 'right';
        let ok = def.inWater
          ? isWater(sim.world, Math.floor(nx), Math.floor(ny))
          : isWalkable(sim.world, Math.floor(nx), Math.floor(ny));
        if (ok && !def.inWater && (animalStepBlocked(sim, a, nx, ny) || (combat && Combat.wolfStepBlocked(sim, a, nx, ny, sources)))) {
          const fireBlocked = combat && Combat.wolfStepBlocked(sim, a, nx, ny, sources);
          const around = fireBlocked ? null : routeAnimalAroundWalls(sim, a);
          if (around) {
            const ddx = around.x - a.x, ddy = around.y - a.y;
            const dd = Math.hypot(ddx, ddy) || 1;
            nx = a.x + (ddx / dd) * Math.min(step, dd);
            ny = a.y + (ddy / dd) * Math.min(step, dd);
            ok = isWalkable(sim.world, Math.floor(nx), Math.floor(ny)) && !animalStepBlocked(sim, a, nx, ny)
              && !(combat && Combat.wolfStepBlocked(sim, a, nx, ny, sources));
          } else ok = false;
        }
        if (ok) {
          a.x = nx;
          a.y = ny;
        } else {
          a.stateTimer = 0;
        }
      }
    }
  }
}

function updateRespawns(sim) {
  const T = sim.tuning;
  for (const p of sim.world.plants) {
    if (!p.available && sim.tick >= p.regrowAt) p.available = true;
  }
  if (sim.tick % 180 === 0) {
    for (const kind of ['stone', 'stick', 'flint']) {
      const count = sim.world.items.filter(i => i.kind === kind).length;
      if (count < Math.ceil(T.items[kind].spawnCount * 0.6)) {
        spawnGroundItem(sim.world, kind, sim.rng, null, T.items[kind]?.biomeWeights || null);
      }
    }
  }
  // Remove old corpses and respawn animals
  for (let i = sim.world.animals.length - 1; i >= 0; i--) {
    const a = sim.world.animals[i];
    if (!a.alive && sim.tick - a.deadAtTick > T.animals[a.kind].respawnTicks) {
      const kind = a.kind;
      sim.world.animals.splice(i, 1);
      if (sim.tick / T.sim.dayLengthTicks >= (T.animals[kind].arriveDay || 0)) {
        spawnAnimal(sim.world, kind, T.animals[kind], sim.rng);
      }
    }
  }
  if (sim.tick % 50 === 0) updatePredatorArrivals(sim);
}

export function applyNudge(sim, nudgeId, agent = selectedAgent(sim)) {
  const T = sim.tuning;
  const def = T.nudges[nudgeId];
  if (!def || !agent || !agent.alive) return { ok: false, reason: 'invalid' };
  if ((sim.nudgeCooldowns[nudgeId] || 0) > 0) {
    return { ok: false, reason: 'cooldown', remaining: sim.nudgeCooldowns[nudgeId] };
  }
  sim.nudgeCooldowns[nudgeId] = def.cooldownTicks;

  if (def.kind === 'weather') {
    sim.weather = def.value;
    sim.weatherTimer = T.weather.minDurationTicks;
    pushLog(sim, `Player nudge: weather turned to ${T.weather.states[def.value].label}.`, 'nudge');
    return { ok: true };
  }
  if (def.kind === 'spawn_animal') {
    const aDef = T.animals[def.value];
    const near = aDef.inWater
      ? randomWaterPos(sim.world, sim.rng)
      : findPosNearHuman(sim, 3.0, 5.5, agent);
    spawnAnimal(sim.world, def.value, aDef, sim.rng, near);
    pushLog(sim, `Player nudge: a ${aDef.label} wandered into the clearing.`, 'nudge');
    return { ok: true };
  }
  if (def.kind === 'suggest_camp') {
    agent.nudgeBias ||= {};
    agent.nudgeBias[def.value] = (agent.nudgeBias[def.value] || 0) + 0.55;
    pushLog(sim, 'Player nudge: suggested building a ' + (T.recipes[def.value]?.label || def.value) + '.', 'nudge');
    return { ok: true };
  }
  if (def.kind === 'remove_predator') {
    const idx = sim.world.animals.findIndex(a => a.alive && (a.kind === 'wolf' || a.kind === 'bear'));
    if (idx >= 0) {
      const removed = sim.world.animals.splice(idx, 1)[0];
      pushLog(sim, `Player nudge: drove away a ${T.animals[removed.kind].label}.`, 'nudge');
      return { ok: true };
    }
    pushLog(sim, 'Player nudge: no nearby predators to shoo.', 'nudge');
    return { ok: true };
  }
  return { ok: false, reason: 'unknown' };
}

function findPosNearHuman(sim, minD, maxD, agent = selectedAgent(sim)) {
  for (let i = 0; i < 30; i++) {
    const ang = sim.rng.next() * Math.PI * 2;
    const r = sim.rng.range(minD, maxD);
    const tx = Math.floor(clamp(agent.x + Math.cos(ang) * r, 1, sim.world.width - 2));
    const ty = Math.floor(clamp(agent.y + Math.sin(ang) * r, 1, sim.world.height - 2));
    if (isWalkable(sim.world, tx, ty)) return { x: tx + 0.5, y: ty + 0.5 };
  }
  return randomPassablePos(sim.world, sim.rng, 2.0);
}

export function triggerRandomEvent(sim) {
  const events = sim.tuning.events;
  if (!events || !events.length) return null;
  const unseen = events.filter(e => !sim.seenEvents.includes(e.id));
  const pool = unseen.length ? unseen : events;
  const ev = sim.rng.pick(pool);
  sim.activeEvent = ev;
  sim.lastEventTick = sim.tick;
  if (!sim.seenEvents.includes(ev.id)) sim.seenEvents.push(ev.id);
  return ev;
}

export function resolveEventChoice(sim, choiceIndex, agent = selectedAgent(sim)) {
  const ev = sim.activeEvent;
  if (!ev) return null;
  const choice = ev.choices[choiceIndex] || ev.choices[0];
  const h = agent;
  const eff = choice.effects || {};

  if (eff.addItem) h.inventory[eff.addItem] = (h.inventory[eff.addItem] || 0) + 1;
  if (eff.addItem2) h.inventory[eff.addItem2] = (h.inventory[eff.addItem2] || 0) + 1;
  if (eff.needDelta) {
    for (const [k, delta] of Object.entries(eff.needDelta)) {
      const max = k === 'health' ? h.stats.maxHealth : 100;
      h.needs[k] = clamp((h.needs[k] || 0) + delta, 0, max);
    }
  }
  if (eff.intelligenceDelta) {
    h.stats.intelligence = Math.min(sim.tuning.genes.effects.intelligenceCap, Number((h.stats.intelligence + eff.intelligenceDelta).toFixed(2)));
  }
  if (eff.belief) {
    recordObservation(h.memory, {
      ...eff.belief,
      tick: sim.tick,
      intelligence: h.stats.intelligence,
      tuning: sim.tuning
    });
    const animals = sim.tuning.animals || {};
    if (eff.belief.relation === 'hunt' && animals[eff.belief.object]) {
      noteAnimalAttempt(sim, eff.belief.object, h);
      if (eff.belief.success) {
        bumpAnimal(h.animalKills, eff.belief.object);
        h.huntsWon += 1;
      }
    } else if (eff.belief.relation === 'vs' && animals[eff.belief.object]) {
      noteAnimalAttempt(sim, eff.belief.object, h);
    }
    const tasted = /taste|bitter|ate /i.test(String(choice.outcome || '') + ' ' + String(choice.label || ''));
    if (tasted && (eff.belief.subject === 'berry_bad' || eff.belief.subject === 'berry_good')) {
      markBerryTasted(h.memory, eff.belief.subject);
      markSeen(h.memory, 'plants', eff.belief.subject, sim.tick);
    }
  }

  pushLog(sim, `Event "${ev.title}": ${choice.outcome}`, 'event');
  pushPopup(sim, ev.title, '#ffe58f');
  sim.activeEvent = null;
  if (h.needs.health <= 0) killHuman(sim, 'Misadventure');
  return choice;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
