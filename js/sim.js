// Pure fixed-timestep simulation (10 ticks/sec) for the Hunter-Gatherer AI game.

import { createRng } from './rng.js';
import {
  createWorld, dist, isWalkable, isWater, findNearestWaterShore,
  spawnPlant, spawnGroundItem, spawnAnimal, randomPassablePos, randomWaterPos, findPath
} from './world.js';
import {
  createMemory, recordObservation, recordDiscovery, hasDiscovery,
  decayMemory, formatBelief, listLearnedBeliefs, prettyName
} from './memory.js';
import { decideAction, bestHeldWeapon } from './ai.js';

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

export function createSim({ seed = 42, climate = 'temperate', genes = {}, tuning, enableEvents = true }) {
  const rng = createRng(seed);
  const climateId = tuning.climates[climate] ? climate : 'temperate';
  const world = createWorld(tuning, climateId, rng);
  const stats = deriveStats(genes, tuning);
  const mem = createMemory(tuning);

  const startNeeds = { ...tuning.needs.start, health: stats.maxHealth };
  if (climateId === 'cold') {
    startNeeds.temp = 42;
  }

  const initialWeather = rng.weightedPick(tuning.climates[climateId].weatherWeights);

  const sim = {
    seed: rng.seed,
    tuning,
    rng,
    climateId,
    enableEvents,
    tick: 0,
    day: 1,
    dayProgress: 0.25, // start at morning (6:00)
    isNight: false,
    weather: initialWeather,
    weatherTimer: rng.int(tuning.weather.minDurationTicks, tuning.weather.maxDurationTicks),
    ambientTempC: tuning.climates[climateId].baseTempC,
    world,
    memory: mem,
    human: {
      x: world.spawn.x,
      y: world.spawn.y,
      prevX: world.spawn.x,
      prevY: world.spawn.y,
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
      huntsWon: 0
    },
    nudgeCooldowns: {},
    activeEvent: null,
    lastEventTick: 0,
    seenEvents: [],
    decisionTraces: [],
    log: [],
    popups: [],
    deathSummary: null
  };

  pushLog(sim, `Day 1: Born in a ${tuning.climates[climateId].label.toLowerCase()} land with instincts only.`, 'milestone');
  return sim;
}

export function pushLog(sim, text, kind = 'info') {
  sim.log.unshift({ tick: sim.tick, day: sim.day, text, kind });
  if (sim.log.length > sim.tuning.sim.logHistoryLimit) {
    sim.log.length = sim.tuning.sim.logHistoryLimit;
  }
}

export function pushPopup(sim, text, color = '#ffe58f') {
  sim.popups.push({
    x: sim.human.x,
    y: sim.human.y - 0.8,
    text,
    color,
    ttl: 28
  });
}

export function stepSim(sim) {
  if (!sim.human.alive || sim.activeEvent) return;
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

  // Memory decay
  decayMemory(sim.memory, sim.tick, sim.human.stats.intelligence, T);

  // Update human needs
  updateNeeds(sim, dt);
  if (!sim.human.alive) return;

  // Update animals
  updateAnimals(sim, dt);
  if (!sim.human.alive) return;

  // Check multiple-choice event trigger
  if (
    sim.enableEvents &&
    sim.tick - sim.lastEventTick >= T.sim.eventMinIntervalTicks &&
    sim.tick % T.sim.eventCheckIntervalTicks === 0 &&
    sim.rng.chance(T.sim.eventChancePerCheck)
  ) {
    triggerRandomEvent(sim);
    if (sim.activeEvent) return;
  }

  // AI decision every decisionIntervalTicks or if idle
  sim.human.prevX = sim.human.x;
  sim.human.prevY = sim.human.y;
  if (sim.human.poseTimer > 0) sim.human.poseTimer -= 1;
  if (sim.human.actionCooldown > 0) sim.human.actionCooldown -= 1;

  if (!sim.human.action || sim.tick % T.sim.decisionIntervalTicks === 0) {
    const inputs = gatherPerceptions(sim);
    const { chosen, trace } = decideAction(inputs, sim.memory, T, sim.rng);
    sim.decisionTraces.push(trace);
    if (sim.decisionTraces.length > T.sim.traceHistoryLimit) {
      sim.decisionTraces.shift();
    }
    // Keep explore target if continuing to explore
    if (chosen.type === 'explore' && sim.human.action && sim.human.action.type === 'explore' && sim.human.action.targetPos) {
      if (dist(sim.human.x, sim.human.y, sim.human.action.targetPos.x, sim.human.action.targetPos.y) > 0.7) {
        chosen.targetPos = sim.human.action.targetPos;
      } else {
        chosen.targetPos = randomPassablePos(sim.world, sim.rng, 0);
      }
    } else if (chosen.type === 'explore' && !chosen.targetPos) {
      chosen.targetPos = randomPassablePos(sim.world, sim.rng, 0);
    }
    sim.human.action = chosen;
    sim.human.thought = chosen.label;
  }

  executeHumanAction(sim, dt);
}

function updateNeeds(sim, dt) {
  const T = sim.tuning;
  const h = sim.human;
  const n = h.needs;
  const s = h.stats;
  const wState = T.weather.states[sim.weather];
  const isSleeping = h.action && h.action.type === 'sleep';
  const isMoving = h.pose === 'walk' || h.pose === 'hunt';

  // Hunger (larger size slightly increases hunger)
  const sizeHungerMult = 1 + (s.size - 5) * T.genes.effects.hungerExtraPerSize;
  n.hunger = clamp(n.hunger - T.needs.decayPerSec.hunger * sizeHungerMult * (isSleeping ? 0.55 : 1) * dt, 0, 100);

  // Thirst
  n.thirst = clamp(n.thirst - T.needs.decayPerSec.thirst * (isSleeping ? 0.6 : 1) * dt, 0, 100);

  // Sleep energy
  if (isSleeping) {
    n.sleep = clamp(n.sleep + T.needs.decayPerSec.sleepRecover * dt, 0, 100);
  } else {
    n.sleep = clamp(n.sleep - T.needs.decayPerSec.sleepAwake * dt, 0, 100);
  }

  // Stamina
  const stamResist = Math.max(0.55, 1 - (s.stamina - 5) * T.genes.effects.staminaDecayReducePerPoint);
  if (isMoving) {
    n.stamina = clamp(n.stamina - T.needs.decayPerSec.staminaMove * wState.staminaMult * stamResist * dt, 0, 100);
  } else {
    n.stamina = clamp(n.stamina + T.needs.decayPerSec.staminaIdleRecover * (isSleeping ? 1.5 : 1) * dt, 0, 100);
  }

  // Body temperature
  const nearFire = sim.world.fires.some(f => dist(h.x, h.y, f.x, f.y) <= T.sim.fireWarmthRadius);
  if (nearFire) {
    const targetTemp = 58;
    if (n.temp < targetTemp) {
      n.temp = clamp(n.temp + T.needs.temp.warmthRecoverAtFirePerSec * dt, 0, 100);
    }
  } else {
    const diff = sim.ambientTempC - T.needs.temp.comfortAmbientC;
    const sizeWarmth = Math.max(0.65, 1 - (s.size - 5) * T.genes.effects.warmthRetentionPerSize);
    const clothMult = h.wearingClothing ? (1 - T.needs.temp.clothingInsulation) : 1;
    const rate = diff < 0
      ? diff * T.needs.temp.ratePerDegreePerSec * sizeWarmth * clothMult
      : diff * T.needs.temp.ratePerDegreePerSec * 0.6;
    // Gently pull toward comfortable 52 if ambient is mild
    const target = clamp(50 + diff * 1.8, 0, 100);
    if (diff < -2) {
      n.temp = clamp(n.temp + rate * dt, 0, 100);
    } else {
      n.temp = clamp(n.temp + Math.sign(target - n.temp) * Math.min(Math.abs(target - n.temp), 0.35 * dt), 0, 100);
    }
  }

  // Health damage / recovery
  let killer = null;
  if (n.hunger <= 0) {
    n.health -= T.needs.damagePerSec.starving * dt;
    killer = 'Starvation';
  }
  if (n.thirst <= 0) {
    n.health -= T.needs.damagePerSec.dehydrated * dt;
    killer = 'Dehydration';
  }
  if (n.temp <= T.needs.temp.freezeThreshold) {
    n.health -= T.needs.damagePerSec.freezing * dt;
    killer = 'Hypothermia';
  } else if (n.temp >= T.needs.temp.hotThreshold) {
    n.health -= T.needs.damagePerSec.overheated * dt;
    killer = 'Heatstroke';
  }

  if (!killer && n.hunger >= T.needs.naturalHealMinNeed && n.thirst >= T.needs.naturalHealMinNeed && n.temp > T.needs.temp.coldThreshold) {
    n.health = Math.min(s.maxHealth, n.health + T.needs.damagePerSec.naturalHealWhenFed * dt);
  }

  n.health = clamp(n.health, 0, s.maxHealth);
  if (n.health <= 0) {
    killHuman(sim, killer || 'Exhaustion');
  }
}

function killHuman(sim, cause) {
  if (!sim.human.alive) return;
  sim.human.alive = false;
  sim.human.causeOfDeath = cause;
  sim.human.pose = 'sleep';
  const beliefs = listLearnedBeliefs(sim.memory);
  sim.deathSummary = {
    daysSurvived: Number((sim.tick / sim.tuning.sim.dayLengthTicks).toFixed(2)),
    dayReached: sim.day,
    causeOfDeath: cause,
    climate: sim.tuning.climates[sim.climateId].label,
    discoveries: sim.memory.discoveryOrder.map(d => ({ ...d })),
    topBeliefs: beliefs.slice(0, 12).map(b => ({
      text: formatBelief(b),
      confidence: b.confidence,
      trials: b.trials,
      avgOutcome: b.avgOutcome
    })),
    huntsWon: sim.human.huntsWon,
    cookedMealsEaten: sim.human.cookedMealsEaten,
    finalIntelligence: Number(sim.human.stats.intelligence.toFixed(2))
  };
  pushLog(sim, `Died on Day ${sim.day}: ${cause}.`, 'death');
}

function gatherPerceptions(sim) {
  const T = sim.tuning;
  const h = sim.human;
  const rad = T.ai.perceptionRadius;

  const nearestWaterShore = findNearestWaterShore(sim.world, h.x, h.y);

  let nearestFire = null;
  let nearFire = false;
  for (const f of sim.world.fires) {
    const d = dist(h.x, h.y, f.x, f.y);
    if (d <= T.sim.fireWarmthRadius) nearFire = true;
    if (!nearestFire || d < nearestFire.dist) nearestFire = { ...f, dist: d };
  }

  const nearbyPlants = [];
  for (const p of sim.world.plants) {
    if (!p.available) continue;
    const d = dist(h.x, h.y, p.x, p.y);
    if (d <= rad) nearbyPlants.push({ ...p, dist: d });
  }

  const nearbyItems = [];
  for (const it of sim.world.items) {
    const d = dist(h.x, h.y, it.x, it.y);
    if (d <= rad) nearbyItems.push({ ...it, dist: d });
  }

  const nearbyAnimals = [];
  for (const a of sim.world.animals) {
    if (!a.alive) continue;
    const d = dist(h.x, h.y, a.x, a.y);
    if (d <= rad) nearbyAnimals.push({ ...a, dist: d });
  }

  return {
    tick: sim.tick,
    isNight: sim.isNight,
    climateId: sim.climateId,
    needs: h.needs,
    stats: h.stats,
    pos: { x: h.x, y: h.y },
    inventory: h.inventory,
    wearingClothing: h.wearingClothing,
    nearestWaterShore,
    nearestFire,
    nearFire,
    nearbyPlants,
    nearbyItems,
    nearbyAnimals
  };
}

function stepDirect(sim, tx, ty, step) {
  const h = sim.human;
  const dx = tx - h.x;
  const dy = ty - h.y;
  const d = Math.hypot(dx, dy);
  if (d < 0.001) return;
  const nx = h.x + (dx / d) * Math.min(step, d);
  const ny = h.y + (dy / d) * Math.min(step, d);
  if (isWalkable(sim.world, Math.floor(nx), Math.floor(ny))) {
    h.x = nx;
    h.y = ny;
  } else if (isWalkable(sim.world, Math.floor(nx), Math.floor(h.y))) {
    h.x = nx;
  } else if (isWalkable(sim.world, Math.floor(h.x), Math.floor(ny))) {
    h.y = ny;
  }
}

// Walk straight when the way is clear; otherwise follow a BFS path around obstacles.
function moveToward(sim, tx, ty, dt, speedMult = 1) {
  const h = sim.human;
  const dx = tx - h.x;
  const dy = ty - h.y;
  const d = Math.hypot(dx, dy);
  if (d < 0.08) { h.path = null; return true; }
  const step = h.stats.moveSpeed * speedMult * dt;
  if (Math.abs(dx) >= Math.abs(dy)) {
    h.facing = dx < 0 ? 'left' : 'right';
  } else {
    h.facing = dy < 0 ? 'up' : 'down';
  }
  h.pose = 'walk';

  const hx = Math.floor(h.x), hy = Math.floor(h.y);
  const p = h.path;
  const fresh = p && sim.tick - p.tick <= 1 && Math.abs(p.gx - tx) < 1.2 && Math.abs(p.gy - ty) < 1.2;

  if (!fresh) {
    // Try the direct line first.
    const bx = h.x, by = h.y;
    stepDirect(sim, tx, ty, step);
    const moved = Math.hypot(h.x - bx, h.y - by);
    if (moved >= Math.min(step, d) * 0.6 || d <= step + 0.15) {
      h.path = null;
      return Math.hypot(tx - h.x, ty - h.y) <= 0.2 || d <= step + 0.15;
    }
    // Blocked: plan a route.
    const route = findPath(sim.world, hx, hy, Math.floor(tx), Math.floor(ty));
    if (!route || !route.length) {
      h.path = null;
      h.unreachable = { x: tx, y: ty, tick: sim.tick };
      return false;
    }
    h.path = { nodes: route, i: 0, gx: tx, gy: ty, tick: sim.tick };
  }

  const path = h.path;
  path.tick = sim.tick;
  // Skip waypoints already reached.
  while (path.i < path.nodes.length) {
    const n = path.nodes[path.i];
    const last = path.i === path.nodes.length - 1;
    const wx = last ? tx : n.x + 0.5, wy = last ? ty : n.y + 0.5;
    if (Math.hypot(wx - h.x, wy - h.y) < 0.18) { path.i++; continue; }
    stepDirect(sim, wx, wy, step);
    break;
  }
  if (path.i >= path.nodes.length) h.path = null;
  return Math.hypot(tx - h.x, ty - h.y) <= 0.25;
}

function executeHumanAction(sim, dt) {
  const T = sim.tuning;
  const h = sim.human;
  const act = h.action;
  if (!act) {
    h.pose = 'idle';
    return;
  }

  if (act.type === 'sleep') {
    if (act.targetPos && dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.8) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 0.85);
    } else {
      h.pose = 'sleep';
    }
    return;
  }

  if (act.type === 'rest') {
    h.pose = 'idle';
    return;
  }

  if (act.type === 'warm') {
    if (act.targetPos && dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.5) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 1.0);
    } else {
      h.pose = 'idle';
      if (sim.tick % 40 === 0) {
        recordObservation(sim.memory, {
          subject: 'fire', relation: 'warm', object: '-',
          success: true, value: 0.9, tick: sim.tick,
          intelligence: h.stats.intelligence, tuning: T
        });
      }
    }
    return;
  }

  if (act.type === 'flee') {
    // React to whichever dangerous animal is closest, not only the one that triggered the flee.
    let threat = sim.world.animals.find(a => a.id === act.targetId && a.alive);
    let threatD = threat ? dist(h.x, h.y, threat.x, threat.y) : Infinity;
    for (const a of sim.world.animals) {
      if (!a.alive || T.animals[a.kind].attack <= 0 || T.animals[a.kind].behavior === 'prey') continue;
      const dd = dist(h.x, h.y, a.x, a.y);
      if (dd < threatD && dd < T.ai.dangerFleeRadius + 1) { threat = a; threatD = dd; }
    }
    const fleeAct = threat ? { ...act, targetId: threat.id, targetPos: { x: threat.x, y: threat.y } } : act;
    const spot = chooseFleeSpot(sim, fleeAct);
    if (!spot || dist(h.x, h.y, spot.x, spot.y) < 0.4) {
      h.pose = 'idle';
    } else {
      moveToward(sim, spot.x, spot.y, dt, 1.25);
    }
    return;
  }

  if (act.type === 'drink') {
    if (!act.targetPos) return;
    if (dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.0) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 1.0);
    } else {
      h.pose = 'eat';
      h.needs.thirst = clamp(h.needs.thirst + 34, 0, 100);
      recordObservation(sim.memory, {
        subject: 'water', relation: 'drink', object: '-',
        success: true, value: 0.9, tick: sim.tick,
        intelligence: h.stats.intelligence, tuning: T
      });
      pushPopup(sim, '+Thirst', '#6ec6ff');
      h.action = null;
    }
    return;
  }

  if (act.type === 'eat_item') {
    const kind = act.itemKind;
    if ((h.inventory[kind] || 0) <= 0) { h.action = null; return; }
    h.inventory[kind] -= 1;
    const def = T.items[kind];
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
        pushPopup(sim, '+Intel!', '#d8a8ff');
        pushLog(sim, `Cooked meat sharpened its mind (Intelligence ${h.stats.intelligence.toFixed(1)}).`, 'discovery');
      }
    } else {
      pushPopup(sim, `+${def.food} Food`, '#a5e887');
    }
    recordObservation(sim.memory, {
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
      moveToward(sim, plant.x, plant.y, dt, 1.0);
    } else {
      plant.available = false;
      const def = T.plants[plant.kind];
      plant.regrowAt = sim.tick + def.regrowTicks;
      h.pose = 'eat';
      h.poseTimer = 8;
      h.needs.hunger = clamp(h.needs.hunger + def.food, 0, 100);
      h.needs.thirst = clamp(h.needs.thirst + def.thirst, 0, 100);
      h.needs.health = clamp(h.needs.health + def.healthDelta, 0, h.stats.maxHealth);
      h.needs.stamina = clamp(h.needs.stamina + def.staminaDelta, 0, 100);
      const val = def.poisonous ? -0.85 : 0.72;
      const res = recordObservation(sim.memory, {
        subject: plant.kind, relation: 'eat', object: '-',
        success: !def.poisonous, value: val,
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
      });
      if (def.poisonous) {
        pushPopup(sim, 'Poison!', '#ff6b6b');
        pushLog(sim, `Ate bitter berries and fell sick! (${formatBelief(res.belief)})`, 'belief');
        if (h.needs.health <= 0) killHuman(sim, 'Poisoned by Bitter Berries');
      } else {
        pushPopup(sim, `+${def.food} Food`, '#a5e887');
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
    if (dist(h.x, h.y, it.x, it.y) > 0.9) {
      moveToward(sim, it.x, it.y, dt, 1.0);
    } else {
      sim.world.items.splice(idx, 1);
      h.inventory[it.kind] = (h.inventory[it.kind] || 0) + 1;
      pushPopup(sim, `+${T.items[it.kind].label}`, '#f4d35e');
      h.action = null;
    }
    return;
  }

  if (act.type === 'hunt') {
    const animal = sim.world.animals.find(a => a.id === act.targetId && a.alive);
    if (!animal) { h.action = null; return; }
    const def = T.animals[animal.kind];
    const weapon = bestHeldWeapon(h.inventory);
    const range = weapon === 'spear' ? T.items.spear.range : (weapon === 'knife' ? T.items.knife.range : 1.15);
    const reach = def.inWater ? range + 0.9 : range;

    if (dist(h.x, h.y, animal.x, animal.y) > reach) {
      // For water animals, move to nearest shore near the fish
      if (def.inWater) {
        const shore = findNearestWaterShore(sim.world, animal.x, animal.y);
        if (shore && dist(h.x, h.y, shore.x, shore.y) > 0.7) {
          moveToward(sim, shore.x, shore.y, dt, 1.05);
          return;
        }
      } else {
        moveToward(sim, animal.x, animal.y, dt, 1.12);
        return;
      }
    }

    if (h.actionCooldown > 0) return;
    h.actionCooldown = 6;
    h.pose = 'hunt';
    h.poseTimer = 6;
    h.facing = animal.x < h.x ? 'left' : 'right';
    h.needs.stamina = clamp(h.needs.stamina - 6, 0, 100);

    // Fish requires a spear
    if (def.requiresSpear && weapon !== 'spear') {
      const res = recordObservation(sim.memory, {
        subject: weapon, relation: 'vs', object: animal.kind,
        success: false, value: -0.65,
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
      });
      pushPopup(sim, 'Too slippery!', '#ff9f68');
      if (res.isNew) pushLog(sim, `Learned: ${formatBelief(res.belief)}`, 'belief');
      h.action = null;
      return;
    }

    // Combat roll
    const weaponDmg = weapon === 'spear' ? T.items.spear.weaponDamageBonus : (weapon === 'knife' ? T.items.knife.weaponDamageBonus : 0);
    const hitBonus = weapon === 'spear' ? T.items.spear.hitBonus : (weapon === 'knife' ? T.items.knife.hitBonus : 0);
    const speedRatio = h.stats.moveSpeed / (def.speed + 0.5);
    const hitChance = clamp(0.42 + hitBonus + (speedRatio - 1) * 0.2, 0.2, 0.94);

    let damageTaken = 0;
    if (sim.rng.chance(hitChance)) {
      const dmg = Math.round((h.stats.baseAttack + weaponDmg) * sim.rng.range(0.85, 1.2));
      animal.hp -= dmg;
    }

    // Animal retaliates if still alive and has attack
    if (animal.hp > 0 && def.attack > 0) {
      const retaliationChance = weapon === 'spear' ? 0.42 : 0.78;
      if (sim.rng.chance(retaliationChance)) {
        damageTaken = Math.round(def.attack * sim.rng.range(0.75, 1.15));
        h.needs.health = clamp(h.needs.health - damageTaken, 0, h.stats.maxHealth);
      }
      animal.state = 'attack';
    }

    if (animal.hp <= 0) {
      animal.alive = false;
      animal.deadAtTick = sim.tick;
      h.huntsWon += 1;
      h.inventory.meat_raw = (h.inventory.meat_raw || 0) + def.meatCount;
      if (def.hide > 0) {
        h.inventory.hide = (h.inventory.hide || 0) + def.hide;
      }
      const outcomeVal = clamp(0.88 - damageTaken * 0.015, 0.15, 0.95);
      const res = recordObservation(sim.memory, {
        subject: weapon, relation: 'vs', object: animal.kind,
        success: true, value: outcomeVal,
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
      });
      pushPopup(sim, `Caught ${def.label}!`, '#90ee90');
      if (res.isNew || res.belief.trials === 3 || res.belief.trials === 5) {
        pushLog(sim, `Learned: ${formatBelief(res.belief)}`, 'belief');
      }
      h.action = null;
    } else if (h.needs.health <= 0) {
      killHuman(sim, `Killed by ${def.label}`);
    } else if (damageTaken > 0) {
      const res = recordObservation(sim.memory, {
        subject: weapon, relation: 'vs', object: animal.kind,
        success: false, value: clamp(-0.25 - damageTaken * 0.025, -0.95, -0.15),
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
      });
      pushPopup(sim, `-${damageTaken} HP`, '#ff6b6b');
      if (res.isNew) pushLog(sim, `Learned: ${formatBelief(res.belief)}`, 'belief');
      if (h.needs.health < 45) h.action = null;
    }
    return;
  }

  if (act.type === 'craft' || act.type === 'experiment') {
    const recipe = T.recipes[act.recipeId];
    if (!recipe) { h.action = null; return; }
    if (recipe.requiresNearFire && act.targetPos && dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.8) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 1.0);
      return;
    }
    if (h.actionCooldown > 0) return;
    h.actionCooldown = 8;

    const alreadyKnown = hasDiscovery(sim.memory, recipe.id);
    const intelBonus = (h.stats.intelligence - 5) * T.learning.intelligenceExperimentSlope;
    const coldBoost = (recipe.category === 'warmth' && sim.climateId === 'cold') ? 0.22 : 0;
    const successChance = alreadyKnown ? 0.96 : clamp(recipe.baseDiscoverChance + intelBonus + coldBoost, 0.2, 0.92);

    if (sim.rng.chance(successChance)) {
      // Consume inputs
      let inputsToUse = recipe.inputs;
      if (recipe.requiresTool && (h.inventory[recipe.requiresTool] || 0) <= 0 && recipe.altInputs) {
        inputsToUse = recipe.altInputs;
      }
      for (const [k, qty] of Object.entries(inputsToUse)) {
        if ((h.inventory[k] || 0) < qty) { h.action = null; return; }
      }
      for (const [k, qty] of Object.entries(inputsToUse)) {
        h.inventory[k] -= qty;
      }

      if (recipe.output === 'fire_tile') {
        sim.world.fires.push({
          id: sim.world.nextId++,
          x: h.x,
          y: h.y,
          ttl: T.sim.fireDurationTicks
        });
      } else if (recipe.output === 'clothing') {
        h.wearingClothing = true;
      } else {
        h.inventory[recipe.output] = (h.inventory[recipe.output] || 0) + 1;
      }

      const newlyDiscovered = recordDiscovery(sim.memory, recipe.id, recipe.label, sim.tick, sim.day);
      const obsRel = recipe.id === 'cooking' ? 'cook' : 'craft';
      const obsSub = recipe.id === 'cooking' ? 'meat_raw' : recipe.id;
      const obsObj = recipe.id === 'cooking' ? 'fire' : '-';
      recordObservation(sim.memory, {
        subject: obsSub, relation: obsRel, object: obsObj,
        success: true, value: 0.92,
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
      });

      if (newlyDiscovered) {
        pushPopup(sim, `Discovered ${recipe.label}!`, '#ffd166');
        pushLog(sim, `Discovery on Day ${sim.day}: ${recipe.label}!`, 'discovery');
      } else {
        pushPopup(sim, `Made ${recipe.label}`, '#f4d35e');
      }
    } else {
      pushPopup(sim, 'Tried & fumbled...', '#cccccc');
    }
    h.action = null;
    return;
  }

  if (act.type === 'explore') {
    if (!act.targetPos) act.targetPos = randomPassablePos(sim.world, sim.rng, 0);
    const arrived = moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 0.85);
    if (arrived) h.action = null;
  }
}


// Pick a reachable tile that gets away from the threat without being pinned in a corner or on the map edge.
function chooseFleeSpot(sim, act) {
  const T = sim.tuning;
  const h = sim.human;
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
    let want = def.spawnCount;
    if (def.lateExtraCount && day >= (def.lateExtraDay ?? def.fullStrengthDay ?? 0)) want += def.lateExtraCount;
    if (predatorCount(sim, kind) < want) {
      spawnAnimal(sim.world, kind, def, sim.rng);
      if (def.behavior === 'predator') pushLog(sim, `A ${def.label.toLowerCase()} has been prowling the edges of the clearing.`, 'info');
    }
  }
}

function updateAnimals(sim, dt) {
  const T = sim.tuning;
  const h = sim.human;
  for (const a of sim.world.animals) {
    if (!a.alive) continue;
    const def = T.animals[a.kind];
    if (a.attackCooldown > 0) a.attackCooldown -= 1;
    const dToHuman = dist(a.x, a.y, h.x, h.y);

    if (def.behavior === 'prey' && dToHuman < def.fleeDist) {
      a.state = 'flee';
      const dx = a.x - h.x;
      const dy = a.y - h.y;
      const len = Math.hypot(dx, dy) || 1;
      a.targetX = clamp(a.x + (dx / len) * 4, 1.5, sim.world.width - 1.5);
      a.targetY = clamp(a.y + (dy / len) * 4, 1.5, sim.world.height - 1.5);
    } else if ((def.behavior === 'predator' || def.behavior === 'territorial') && dToHuman < def.aggroDist * rampMult(sim, def, 'aggro')) {
      a.state = 'hunt';
      a.targetX = h.x;
      a.targetY = h.y;
      if (dToHuman < 1.05 && a.attackCooldown <= 0) {
        a.attackCooldown = 14;
        const dmg = Math.round(def.attack * rampMult(sim, def, 'attack') * sim.rng.range(0.75, 1.1));
        h.needs.health = clamp(h.needs.health - dmg, 0, h.stats.maxHealth);
        pushPopup(sim, `${def.label} -${dmg} HP`, '#ff6b6b');
        const weapon = bestHeldWeapon(h.inventory);
        recordObservation(sim.memory, {
          subject: weapon, relation: 'vs', object: a.kind,
          success: false, value: -0.7,
          tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
        });
        if (h.needs.health <= 0) {
          killHuman(sim, `Killed by ${def.label}`);
          return;
        }
      }
    } else {
      a.stateTimer -= 1;
      if (a.stateTimer <= 0) {
        a.state = sim.rng.chance(0.45) ? 'idle' : 'wander';
        a.stateTimer = sim.rng.int(20, 65);
        if (a.state === 'wander') {
          const dest = def.inWater ? randomWaterPos(sim.world, sim.rng) : randomPassablePos(sim.world, sim.rng, 0);
          a.targetX = clamp(a.x + (dest.x - a.x) * 0.45, 1.5, sim.world.width - 1.5);
          a.targetY = clamp(a.y + (dest.y - a.y) * 0.45, 1.5, sim.world.height - 1.5);
        }
      }
    }

    if (a.state !== 'idle') {
      const dx = a.targetX - a.x;
      const dy = a.targetY - a.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.1) {
        const mult = a.state === 'flee' ? 1.15 : (a.state === 'hunt' ? 1.05 : 0.6);
        const step = def.speed * (a.state === 'hunt' ? rampMult(sim, def, 'speed') : 1) * mult * dt;
        const nx = a.x + (dx / d) * Math.min(step, d);
        const ny = a.y + (dy / d) * Math.min(step, d);
        a.facing = dx < 0 ? 'left' : 'right';
        const ok = def.inWater
          ? isWater(sim.world, Math.floor(nx), Math.floor(ny))
          : isWalkable(sim.world, Math.floor(nx), Math.floor(ny));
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
        spawnGroundItem(sim.world, kind, sim.rng);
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

export function applyNudge(sim, nudgeId) {
  const T = sim.tuning;
  const def = T.nudges[nudgeId];
  if (!def || !sim.human.alive) return { ok: false, reason: 'invalid' };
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
      : findPosNearHuman(sim, 3.0, 5.5);
    spawnAnimal(sim.world, def.value, aDef, sim.rng, near);
    pushLog(sim, `Player nudge: a ${aDef.label} wandered into the clearing.`, 'nudge');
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

function findPosNearHuman(sim, minD, maxD) {
  for (let i = 0; i < 30; i++) {
    const ang = sim.rng.next() * Math.PI * 2;
    const r = sim.rng.range(minD, maxD);
    const tx = Math.floor(clamp(sim.human.x + Math.cos(ang) * r, 1, sim.world.width - 2));
    const ty = Math.floor(clamp(sim.human.y + Math.sin(ang) * r, 1, sim.world.height - 2));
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

export function resolveEventChoice(sim, choiceIndex) {
  const ev = sim.activeEvent;
  if (!ev) return null;
  const choice = ev.choices[choiceIndex] || ev.choices[0];
  const h = sim.human;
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
    recordObservation(sim.memory, {
      ...eff.belief,
      tick: sim.tick,
      intelligence: h.stats.intelligence,
      tuning: sim.tuning
    });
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
