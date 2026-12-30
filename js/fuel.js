import { isMultiAgent, anotherAgentOnFuelRun, isReservedByOther } from './coop.js';
// Committed dusk/night fuel runs: gather near camp, bring the fuel back and light or refuel.
import { TILE } from './world.js';
import { treesEnabled, damagedTree } from './trees.js';
import { canCarry, humanCanStand } from './camp2.js';
import { bestTool } from './tools.js';
import { hasDiscovery } from './memory.js';
import { stageLevel, actionUnlocked } from './stages.js';

const DEFAULTS = {
  enabled: true,
  safeRadius: 9,
  leashRadius: 10.5,
  lowFuelPct: 35,
  refuelSticks: 2,
  targetSticks: 2,
  refuelTicksPerStick: 600,
  baseWeight: 0.9,
  tempWeight: 1.4,
  lowHealthFraction: 0.35,
  criticalTemp: 20,
  abandonCooldownTicks: 200,
  maxTicks: 500,
  settleTicks: 300
};

export function fuelConfig(T) {
  return { ...DEFAULTS, ...(T.fuelRun || {}) };
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export function isDuskOrNight(T, isNight, dayProgress = 0.5) {
  return Boolean(isNight) || dayProgress >= (T.camp?.duskStartProgress ?? 0.7);
}

export function findCampFire(sim) {
  const c = sim.world.camp;
  if (!c) return null;
  const r = sim.tuning.camp?.relightRadius ?? 1.6;
  return (sim.world.fires || []).find(f => dist(f, c) <= r && (f.ttl === undefined || f.ttl > 0)) || null;
}

export function isLowFire(T, fire) {
  if (!fire) return false;
  const F = fuelConfig(T);
  return (fire.ttl || 0) < (T.sim.fireDurationTicks || 1800) * F.lowFuelPct / 100;
}

// What the hunter must carry to light an unlit fire or refuel a burning one.
export function fuelRequirements(T, lit = false) {
  const r = T.recipes?.fire?.inputs || {};
  if (lit) return { stick: fuelConfig(T).refuelSticks, flint: 0 };
  return { stick: r.stick ?? 1, flint: r.flint ?? 1 };
}

export function canFuelCamp(T, inv, lit = false) {
  const need = fuelRequirements(T, lit);
  return (inv.stick || 0) >= need.stick && (inv.flint || 0) >= need.flint;
}

export function campHasWarmth(inputs, T) {
  const camp = inputs.camp;
  if (!camp) return false;
  if (camp.tent) return true;
  if (inputs.campFireLit) return true;
  return canFuelCamp(T, inputs.inventory || {}, false);
}

export function fuelWeight(T, needs) {
  const F = fuelConfig(T);
  const raw = needs.temp < 48 ? Math.max(0, Math.min(1, (48 - needs.temp) / 48)) : 0;
  const urgency = Math.pow(raw, T.ai?.tempUrgencyPower ?? 1.7);
  return F.baseWeight + F.tempWeight * urgency;
}

function keyOf(a) {
  if (a.targetId !== undefined) return a.type + '#' + a.targetId;
  if (a.recipeId) return a.type + '#' + a.recipeId;
  return a.type;
}

function predatorNear(sim, pos, radius) {
  const T = sim.tuning;
  return sim.world.animals.some(a => {
    if (!a.alive || a.retreatingUntil > sim.tick) return false;
    const def = T.animals[a.kind];
    if (!def || def.inWater || def.behavior === 'prey' || !(def.attack > 0)) return false;
    if (def.behavior === 'defensive' && a.state !== 'hunt' && a.state !== 'attack') return false;
    return dist(a, pos) < radius;
  });
}

function cooled(sim, a, h) {
  const c = h.goalCooldowns;
  return Boolean(c && c[keyOf(a)] > sim.tick);
}

function dangerous(sim, pos) {
  const T = sim.tuning, P = T.ai.path || {};
  const r = P.hardBlockRadiusTiles ?? 3.2;
  return sim.world.animals.some(a => {
    if (!a.alive) return false;
    const def = T.animals[a.kind];
    if (!def || def.inWater || def.behavior === 'prey' || !(def.attack > 0)) return false;
    if (a.retreatingUntil > sim.tick) return false;
    return dist(a, pos) < r;
  });
}

function action(sim, c, h) {
  const needWeight = fuelWeight(sim.tuning, h.needs);
  return {
    expectedValue: 0.85, confidence: 0.6, curiosity: 0, noise: 0,
    beliefKey: 'instinct|fuel|-', ...c,
    needWeight, total: needWeight * 0.85, fuelRun: true
  };
}

function targets(sim, kind, h) {
  const T = sim.tuning, F = fuelConfig(T), w = sim.world, c = w.camp;
  const out = [];
  const perception = T.ai.perceptionRadius ?? 9.5;
  const visible = p => dist(h, p) <= perception;
  if (canCarry(T, h.inventory, kind, 1)) {
    for (const it of w.items) {
      if (it.kind !== kind || dist(it, c) > F.safeRadius || !visible(it)) continue;
      if (!humanCanStand(sim, Math.floor(it.x), Math.floor(it.y)) && dist(h, it) > 0.9) continue;
      if (dangerous(sim, it)) continue;
      const a = action(sim, {
        type: 'gather', targetId: it.id, itemKind: kind, targetPos: { x: it.x, y: it.y },
        label: 'Pick up ' + (T.items[kind]?.label || kind) + ' for camp fire',
        beliefKey: kind + '|gather|-'
      }, h);
      if (!cooled(sim, a, h)) out.push(a);
    }
  }
  if (kind === 'stick' && !out.length && bestTool(h.inventory, 'axe') && h.needs.stamina > 20) {
    const R = Math.ceil(F.safeRadius);
    const cx = Math.floor(c.x), cy = Math.floor(c.y);
    for (let y = Math.max(0, cy - R); y <= Math.min(w.height - 1, cy + R); y++) {
      for (let x = Math.max(0, cx - R); x <= Math.min(w.width - 1, cx + R); x++) {
        if (w.tiles[y * w.width + x] !== TILE.TREE) continue;
        const p = { x: x + 0.5, y: y + 0.5 };
        if (dist(p, c) > F.safeRadius || !visible(p) || dangerous(sim, p)) continue;
        const a = action(sim, {
          type: 'chop', treeTx: x, treeTy: y, targetPos: p,
          label: 'Chop wood for camp fire', beliefKey: 'axe|chop|tree'
        }, h);
        if (treesEnabled(sim) && isReservedByOther(sim, 'tree:' + x + ',' + y, h)) continue;
        if (!cooled(sim, a, h) && actionUnlocked(T, stageLevel(sim), a)) out.push(a);
      }
    }
  }
  const score = a => {
    const d = dist(h, a.targetPos);
    if (a.type === 'chop' && treesEnabled(sim) && damagedTree(sim, a.treeTx, a.treeTy)) return d - T.trees.damagedTreeDetourTiles;
    return d;
  };
  out.sort((a, b) => score(a) - score(b));
  return out;
}

function sameTarget(a, b) {
  return a && b && a.type === b.type && a.targetId === b.targetId && a.treeTx === b.treeTx && a.treeTy === b.treeTy;
}

// Next gathering action for the current fire state, or null when gathering is finished.
function nextGather(sim, run, h) {
  const T = sim.tuning, F = fuelConfig(T), c = sim.world.camp;
  const inv = h.inventory;
  const fire = findCampFire(sim);
  const lit = Boolean(fire);
  const need = fuelRequirements(T, lit);
  const goal = Math.max(need.stick, F.targetSticks);
  const sticks = inv.stick || 0;

  const pick = list => {
    if (!list.length) return null;
    const prev = run && run.target;
    return list.find(a => sameTarget(a, prev)) || list[0];
  };

  // Flint first only if sticks are already sufficient; otherwise get fuel first.
  if (sticks < goal) {
    const s = pick(targets(sim, 'stick', h));
    if (s) return s;
  }
  if (!lit && (inv.flint || 0) < need.flint) {
    const f = pick(targets(sim, 'flint', h));
    if (f) return f;
  }
  return null;
}

function warmOptions(sim) {
  const c = sim.world.camp;
  const out = sim.world.fires.filter(f => f.ttl === undefined || f.ttl > 0).map(f => ({ x: f.x, y: f.y, type: 'warm', targetId: f.id, label: 'Warm by fire' }));
  if (c?.tent) out.push({ x: c.tent.x, y: c.tent.y, type: 'warm', label: 'Shelter in tent' });
  return out;
}

function criticalWarmth(sim, target, h) {
  const T = sim.tuning, F = fuelConfig(T);
  if (h.needs.temp >= F.criticalTemp) return null;
  const options = warmOptions(sim).sort((a, b) => dist(h, a) - dist(h, b));
  if (!options.length) return null;
  const best = options[0];
  const targetDist = target ? dist(h, target) : Infinity;
  return dist(h, best) < targetDist ? best : null;
}

function lowHealth(sim, h) {
  return h.needs.health < (h.stats.maxHealth || 100) * fuelConfig(sim.tuning).lowHealthFraction;
}

function abandon(sim, reason, warm = null, h = sim.human) {
  const c = sim.world.camp, F = fuelConfig(sim.tuning);
  h.fuelRun = null;
  h.fuelCooldownUntil = sim.tick + F.abandonCooldownTicks;
  h.lastFuelExit = { reason, tick: sim.tick };
  h.committed = null;
  if (h.crafting && h.crafting.recipeId === 'fire') {
    h.crafting = null;
    h.craftProgress = null;
  }
  if (warm) {
    return {
      type: 'warm', ...(warm.targetId !== undefined ? { targetId: warm.targetId } : {}),
      targetPos: { x: warm.x, y: warm.y }, label: warm.label,
      beliefKey: 'fire|warm|-', needWeight: 1, expectedValue: 0.9, confidence: 0.6, curiosity: 0, noise: 0, total: 0.9,
      fuelExit: reason
    };
  }
  const p = c.tent || c;
  return {
    type: 'return_camp', targetPos: { x: p.x, y: p.y }, label: 'Head back to camp',
    beliefKey: 'camp|is|safe', needWeight: 1, expectedValue: 0.8, confidence: 0.6, curiosity: 0, noise: 0, total: 0.8,
    fuelExit: reason
  };
}

function alternativeFuel(sim, h) {
  const c = sim.world.camp, inv = h.inventory;
  return Boolean(c?.firePit && ((inv.coal || 0) > 0 || (inv.log || 0) > 0));
}

function canStart(sim, h) {
  const T = sim.tuning, F = fuelConfig(T), c = sim.world.camp, inv = h.inventory;
  if (!F.enabled || !c || h.caveIndex != null) return false;
  // Lab co-op: one hunter per camp fire fuel run.
  if (isMultiAgent(sim) && anotherAgentOnFuelRun(sim, h)) return false;
  if (!isDuskOrNight(T, sim.isNight, sim.dayProgress)) return false;
  if (h.fuelCooldownUntil > sim.tick) return false;
  if (h.crafting || h.delveAction || h.action?.type === 'delve') return false;
  if (dist(h, c) > F.leashRadius || lowHealth(sim, h)) return false;
  if (h.needs.thirst < 30 || h.needs.hunger < 30) return false;
  if (h.fleeing || h.action?.type === 'flee' || h.action?.type === 'fight') return false;
  if (predatorNear(sim, h, 7) || predatorNear(sim, c, 5)) return false;
  if (!actionUnlocked(T, stageLevel(sim), { type: 'craft', recipeId: 'fire' })) return false;

  const fire = findCampFire(sim);
  if (fire && !isLowFire(T, fire)) return false;
  if (alternativeFuel(sim, h)) return false;
  const lit = Boolean(fire);
  if (canFuelCamp(T, inv, lit)) return false;

  const need = fuelRequirements(T, lit);
  const sticks = inv.stick || 0;
  // Only suppress the night return when there is a safe way to get the missing materials.
  if (sticks < need.stick && !targets(sim, 'stick', h).length) return false;
  if (!lit && (inv.flint || 0) < need.flint && !targets(sim, 'flint', h).length) return false;
  const first = nextGather(sim, null, h);
  if (!first) return false;
  if (criticalWarmth(sim, first.targetPos, h)) return false;
  return true;
}

// Called once per decision, before scoring, so the AI and planner see the same fuel state.
export function prepareFuelRun(sim, agent = sim.human) {
  const h = agent;
  if (!h.fuelRun && canStart(sim, h)) {
    h.fuelRun = { phase: 'gather', startTick: sim.tick, target: null, campX: sim.world.camp.x, campY: sim.world.camp.y };
  }
  return fuelContext(sim, h);
}

export function fuelContext(sim, agent = sim.human) {
  const h = agent;
  const run = h.fuelRun;
  if (!run) return null;
  return { active: true, phase: run.phase, suppressReturn: run.phase === 'gather' };
}

function finish(sim, settled = false, h = sim.human) {
  h.fuelRun = null;
  h.committed = null;
  if (settled && isDuskOrNight(sim.tuning, sim.isNight, sim.dayProgress)) {
    h.fuelSettled = true;
    h.fuelSettledUntil = sim.tick + fuelConfig(sim.tuning).settleTicks;
  }
}

function threatResponse(sim, decision, decided, h) {
  const T = sim.tuning;
  const combat = a => a && (a.type === 'flee' || a.type === 'fight');
  if (combat(decided)) return decided;
  if (combat(decision.chosen)) return decision.chosen;
  if (h.fleeing) return decided;
  if (h.action?.recover && decided?.recover) return decided;
  if (decided?.recover) return decided;
  const candidates = decision.candidates || [];
  const fight = candidates.find(c => c.type === 'fight');
  if (fight) return fight;
  const flee = candidates.find(c => {
    if (c.type !== 'flee') return false;
    const a = sim.world.animals.find(x => x.id === c.targetId && x.alive);
    return a && dist(h, a) < (T.ai.dangerFleeRadius ?? 4.6);
  });
  return flee || null;
}

// Final override after planning and legacy commitment.
// After bringing fuel home, stay at camp for a while instead of
// alternating between optional gathering and returning to camp.
function settle(sim, decision, decided, trace, h) {
  const T = sim.tuning, c = sim.world.camp;
  if (!h.fuelSettled) return decided;
  if (!c || h.caveIndex != null || !fuelConfig(T).enabled || !isDuskOrNight(T, sim.isNight, sim.dayProgress) || sim.tick > (h.fuelSettledUntil || 0)) {
    h.fuelSettled = false;
    return decided;
  }
  if (!decided || decided.type === 'flee' || decided.type === 'fight' || decided.recover || h.fleeing) return decided;
  const radius = T.camp?.radius ?? 3.4;
  const optional = ['gather', 'chop', 'explore'].includes(decided.type);
  if (!optional) return decided;
  if (decided.targetPos && decided.type !== 'explore' && dist(decided.targetPos, c) <= radius * 0.8) return decided;
  // Recovering a lost weapon is not optional gathering.
  if (decided.type === 'gather' && decided.itemKind && !['stick', 'stone', 'flint', 'fibre', 'feather', 'log'].includes(decided.itemKind)) return decided;

  const fire = findCampFire(sim);
  const candidates = decision.candidates || [];
  let a = null;
  if (dist(h, c) > radius * 0.8) {
    const p = c.tent || c.bed || c;
    a = { type: 'return_camp', targetPos: { x: p.x, y: p.y }, label: 'Head back to camp', beliefKey: 'camp|is|safe' };
  } else {
    a = candidates.find(x => x.type === 'sleep' && x.targetPos && dist(x.targetPos, c) <= radius && h.needs.sleep < 80)
      || candidates.find(x => x.type === 'warm' && x.targetPos && dist(x.targetPos, c) <= radius)
      || null;
    if (!a) {
      if (fire && h.needs.temp < 56) a = { type: 'warm', targetId: fire.id, targetPos: { x: fire.x, y: fire.y }, label: 'Warm by fire', beliefKey: 'fire|warm|-' };
      else a = { type: 'rest', targetPos: { x: h.x, y: h.y }, label: 'Rest at camp', beliefKey: 'camp|is|safe', planStay: true };
    }
  }
  a = { needWeight: 0.5, expectedValue: 0.8, confidence: 0.6, curiosity: 0, noise: 0, total: 0.4, ...a };
  if (trace) {
    trace.chosen = { type: a.type, label: a.label, total: Math.round((a.total || 0) * 1000) / 1000 };
    trace.commitment = { ...(trace.commitment || {}), fuelRun: 'stay at camp after fuel run' };
  }
  return a;
}

export function applyFuelRun(sim, decision, decided, trace, agent = sim.human) {
  if (!agent.fuelRun) return settle(sim, decision, decided, trace, agent);
  return applyActiveFuelRun(sim, decision, decided, trace, agent);
}

function applyActiveFuelRun(sim, decision, decided, trace, h) {
  const T = sim.tuning, F = fuelConfig(T), c = sim.world.camp;
  const run = h.fuelRun;
  if (!run) return decided;

  let threat = threatResponse(sim, decision, decided, h);
  // After a threat interrupts the run, wait until predators are well clear before resuming.
  if (threat) run.threatened = true;
  if (run.threatened) {
    if (predatorNear(sim, h, 7) || predatorNear(sim, c, 5)) {
      if (!threat) threat = decided;
    } else run.threatened = false;
  }
  const set = (a, reason) => {
    if (trace) {
      trace.chosen = { type: a.type, label: a.label, total: Math.round((a.total || 0) * 1000) / 1000 };
      trace.commitment = { ...(trace.commitment || {}), fuelRun: reason };
    }
    return a;
  };

  if (!F.enabled || !c || h.caveIndex != null || c.x !== run.campX || c.y !== run.campY) {
    finish(sim, false, h);
    return decided;
  }

  const fire = findCampFire(sim);
  const lit = Boolean(fire);
  const inv = h.inventory;

  // The fire is now well supplied: finish the run once he is back at camp.
  if (lit && !isLowFire(T, fire) && run.phase !== 'return') {
    if (dist(h, c) <= (T.camp?.radius ?? 3.4)) {
      finish(sim, true, h);
      return settle(sim, decision, decided, trace, h);
    }
    run.phase = 'return';
    run.done = true;
  }

  let exit = null;
  if (dist(h, c) > F.leashRadius) exit = abandon(sim, 'beyond leash', null, h);
  else if (lowHealth(sim, h)) exit = abandon(sim, 'low health', null, h);
  else if (h.needs.thirst < 25 || h.needs.hunger < 25) {
    h.fuelRun = null;
    h.fuelCooldownUntil = sim.tick + F.abandonCooldownTicks;
    h.lastFuelExit = { reason: 'critical food or water', tick: sim.tick };
    return decided;
  } else if (sim.tick - run.startTick > F.maxTicks) exit = abandon(sim, 'timed out', null, h);

  if (exit) return threat ? threat : set(exit, 'abandoned: ' + h.lastFuelExit.reason);

  if (run.phase === 'gather') {
    if (!isDuskOrNight(T, sim.isNight, sim.dayProgress)) {
      finish(sim, false, h);
      return decided;
    }
    const next = nextGather(sim, run, h);
    if (next) {
      const warm = criticalWarmth(sim, next.targetPos, h);
      if (warm) {
        const a = abandon(sim, 'critical temperature', warm, h);
        return threat ? threat : set(a, 'abandoned: critical temperature');
      }
      run.target = { type: next.type, targetId: next.targetId, treeTx: next.treeTx, treeTy: next.treeTy };
      if (threat) return threat;
      return set(next, 'gather fuel');
    }

    // No more safe fuel, or enough has been collected.
    const enough = lit ? (inv.stick || 0) >= 1 : canFuelCamp(T, inv, false);
    if (!enough) {
      const a = abandon(sim, 'no safe fuel left', null, h);
      return threat ? threat : set(a, 'abandoned: no safe fuel left');
    }
    run.phase = 'return';
    run.target = null;
    h.committed = null;
  }

  if (threat) return threat;

  // Return phase: never turn back for more fuel unless a failed lighting attempt used it up.
  if (run.done) {
    if (dist(h, c) <= (T.camp?.radius ?? 3.4)) {
      finish(sim, true, h);
      return settle(sim, decision, decided, trace, h);
    }
    return set(action(sim, { type: 'return_camp', targetPos: { x: c.x, y: c.y }, label: 'Return to camp', beliefKey: 'camp|is|safe' }, h), 'return to camp');
  }

  if (lit && !isLowFire(T, fire)) {
    if (dist(h, c) <= (T.camp?.radius ?? 3.4)) {
      finish(sim, true, h);
      return settle(sim, decision, decided, trace, h);
    }
    return set(action(sim, { type: 'return_camp', targetPos: { x: c.x, y: c.y }, label: 'Return to camp', beliefKey: 'camp|is|safe' }, h), 'return to camp');
  }

  const enough = lit ? (inv.stick || 0) >= 1 : canFuelCamp(T, inv, false);
  if (!enough) {
    if (isDuskOrNight(T, sim.isNight, sim.dayProgress) && nextGather(sim, null, h)) {
      run.phase = 'gather';
      const next = nextGather(sim, run, h);
      run.target = { type: next.type, targetId: next.targetId, treeTx: next.treeTx, treeTy: next.treeTy };
      return set(next, 'gather more fuel after failed attempt');
    }
    const a = abandon(sim, 'not enough fuel', null, h);
    return set(a, 'abandoned: not enough fuel');
  }

  const spot = lit ? fire : c;
  if (dist(h, spot) > (T.camp?.relightRadius ?? 1.6)) {
    return set(action(sim, {
      type: 'return_camp', targetPos: { x: spot.x, y: spot.y },
      label: lit ? 'Bring fuel back to camp fire' : 'Bring fuel back to camp',
      beliefKey: 'camp|is|safe'
    }, h), 'return with fuel');
  }

  if (lit) {
    return set(action(sim, {
      type: 'return_camp', refuelFire: true, targetPos: { x: fire.x, y: fire.y },
      label: 'Refuel camp fire', beliefKey: 'stick|fuel|fire'
    }, h), 'refuel camp fire');
  }

  const known = hasDiscovery(h.memory, 'fire');
  const craft = action(sim, {
    type: known ? 'craft' : 'experiment', recipeId: 'fire',
    targetPos: { x: c.x, y: c.y }, craftSpot: null,
    label: known ? 'Relight camp fire' : 'Relight fire at camp?',
    beliefKey: 'fire|craft|-'
  }, h);
  if (cooled(sim, craft, h)) {
    const a = abandon(sim, 'cannot light fire', null, h);
    return set(a, 'abandoned: cannot light fire');
  }
  return set(craft, 'light camp fire');
}

// Add carried sticks to a burning camp fire.
export function refuelCampFire(sim, agent = sim.human) {
  const T = sim.tuning, F = fuelConfig(T), h = agent;
  const fire = findCampFire(sim);
  if (!fire || !((h.inventory.stick || 0) > 0)) return false;
  const count = Math.min(h.inventory.stick, F.refuelSticks);
  const mult = fire.kind === 'coal_pit' ? (T.caves?.firePit?.burnMultiplier ?? 1) : 1;
  const cap = Math.max(fire.ttl, T.sim.fireDurationTicks * 1.5 * mult);
  h.inventory.stick -= count;
  fire.ttl = Math.min(cap, fire.ttl + count * F.refuelTicksPerStick * mult);
  return true;
}
