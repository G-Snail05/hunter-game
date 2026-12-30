// Downed-and-revive: Lab / multi-agent only.
// When a hunter would die (animal attack, combat, starvation, dehydration,
// hypothermia, heatstroke, poison, misadventure) and a partner is still on his
// feet, he goes DOWN into critical condition instead, with a bleed-out timer.
// The partner drops his work (unless he is in immediate danger himself), runs
// over and revives him: stitching with a bone needle + fibre/string is quick and
// reliable; a fibre bandage is slower and can fail; bare hands are the last
// resort. He shares water and food while he works. Revived hunters get up weak
// with a short recovery, and each later down bleeds out faster. Being saved
// gives a solid trust boost toward the rescuer in every domain.
// If nobody is left standing (all living hunters are down), the run ends.
// Every entry point is a no-op unless sim.agents.length > 1, and nothing here
// draws from sim.rng in normal mode, so single-hunter runs are untouched.

import { isMultiAgent } from './coop.js';
import { wearTool } from './tools.js';
import { boostTrustAllDomains } from './social.js';

export const REVIVE_DEFAULTS = {
  enabled: true,
  bleedOutTicks: 1200,          // half an in-game day (2400 ticks)
  repeatBleedMultiplier: 0.65,  // each earlier down multiplies the next timer
  minBleedOutTicks: 300,
  rescueReach: 1.4,
  needleTicks: 70,
  bandageTicks: 130,
  handsTicks: 170,
  needleSuccess: 0.92,
  bandageSuccess: 0.6,
  handsSuccess: 0.35,
  needleWear: 6,
  bindingCost: 1,
  threatRadius: 4.5,
  rescuerCriticalThirst: 15,
  rescuerCriticalHunger: 10,
  rescuerCriticalTemp: 22,
  rescuerCriticalHealthFraction: 0.25,
  lowThirst: 45,
  lowHunger: 45,
  foodShareBelow: 60,
  reviveHealthFraction: 0.3,
  minReviveHealth: 15,
  reviveMinNeed: 45,
  reviveMinTemp: 40,
  recoveryTicks: 900,
  recoverySpeedMult: 0.7,
  trustBoost: 0.2,
  treatThroughDangerHealthFraction: 0.45,
  rescuerDrinkFirstThirst: 12,
  reviveMinNeed: 30,
  careHunger: 35,
  careThirst: 30,
  careShareRadius: 3.5,
  careWindowTicks: 2400
};

const FOODS = ['meat_cooked', 'fish_cooked', 'meat_dried', 'meat_raw', 'fish_raw'];
const HEAVY_WORK = new Set(['chop', 'hunt', 'fight', 'mine', 'skin', 'build', 'delve']);

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function reviveConfig(T) {
  return { ...REVIVE_DEFAULTS, ...((T && T.revive) || {}) };
}

export function reviveActive(sim) {
  return Boolean(isMultiAgent(sim) && reviveConfig(sim.tuning).enabled);
}

export function isDowned(h) {
  return Boolean(h && h.alive && h.downed);
}

// Alive and on his feet.
export function isStanding(h) {
  return Boolean(h && h.alive && !h.downed);
}

// The run goes on while at least one hunter is alive and not down.
export function runOngoing(sim) {
  if (!sim.agents.some(a => a.alive)) return false;
  if (!reviveActive(sim)) return true;
  return sim.agents.some(a => a.alive && !a.downed);
}

function stats(sim) {
  if (!sim.reviveStats) {
    sim.reviveStats = { downs: 0, revives: 0, needleRevives: 0, bandageRevives: 0, handsRevives: 0, failedAttempts: 0, bleedOuts: 0, gameOvers: 0, waterShared: 0, foodShared: 0, downCauses: {} };
  }
  return sim.reviveStats;
}

export function bleedOutTicksFor(h, R) {
  const prior = Math.max(0, (h.downCount || 1) - 1);
  return Math.max(R.minBleedOutTicks, Math.round(R.bleedOutTicks * Math.pow(R.repeatBleedMultiplier, prior)));
}

// Would this death become a down? Only if a partner is still standing.
export function canGoDown(sim, h) {
  if (!reviveActive(sim) || !h || !h.alive || h.downed) return false;
  return sim.agents.some(o => o !== h && o.alive && !o.downed);
}

export function downHuman(sim, h, cause, hooks) {
  const R = reviveConfig(sim.tuning);
  const st = stats(sim);
  h.downed = true;
  h.downCount = (h.downCount || 0) + 1;
  h.downCause = cause;
  h.downedAtTick = sim.tick;
  h.bleedOutTotal = bleedOutTicksFor(h, R);
  h.bleedOutLeft = h.bleedOutTotal;
  h.needs.health = 0;
  h.action = null;
  h.crafting = null;
  h.fuelRun = null;
  h.socializing = false;
  h.socialPose = null;
  h.path = null;
  h.pose = 'sleep';
  h.reviveProgress = 0;
  h.rescuerId = null;
  st.downs++;
  st.downCauses[cause] = (st.downCauses[cause] || 0) + 1;
  const partner = sim.agents.find(o => o !== h && o.alive && !o.downed);
  const secs = (h.bleedOutTotal / sim.tuning.sim.ticksPerSecond).toFixed(0);
  hooks.log(sim, `${h.name} went down (${cause}) on Day ${sim.day} and is bleeding out${partner ? '. ' + partner.name + ' must reach him in time' : ''}! (${secs}s)`, 'death');
  hooks.popup(sim, 'DOWN!', '#ff6b6b', h);
  hooks.sound(sim, 'sfx_human_hurt');
  endIfNobodyStanding(sim, hooks);
}

export function endIfNobodyStanding(sim, hooks) {
  if (!reviveActive(sim)) return;
  const living = sim.agents.filter(a => a.alive);
  if (!living.length || living.some(a => !a.downed)) return;
  // Nobody left standing: the downed hunters cannot be saved.
  const st = stats(sim);
  st.gameOvers++;
  for (const h of living) {
    hooks.kill(sim, h.downCause ? `Bled out after going down (${h.downCause})` : 'Bled out', h, true);
  }
  hooks.log(sim, 'No one is left standing to help. The run is over.', 'death');
}

function bleedOut(sim, h, hooks) {
  const st = stats(sim);
  st.bleedOuts++;
  hooks.kill(sim, `Bled out after going down (${h.downCause || 'critical condition'})`, h, true);
  endIfNobodyStanding(sim, hooks);
}

// Per-tick bleed-out countdown. Called once per step in multi-agent runs.
export function updateDowned(sim, hooks) {
  if (!reviveActive(sim)) return;
  for (const h of sim.agents) {
    if (!isDowned(h)) continue;
    h.bleedOutLeft -= 1;
    if (h.bleedOutLeft <= 0) bleedOut(sim, h, hooks);
  }
}

function dangerNear(sim, h, radius) {
  const T = sim.tuning;
  for (const a of sim.world.animals) {
    if (!a.alive || a.caveIndex != null) continue;
    const def = T.animals[a.kind];
    if (!def || def.attack <= 0 || def.behavior === 'prey') continue;
    if (a.retreatingUntil > sim.tick) continue;
    if (def.behavior === 'defensive' && a.state !== 'hunt' && a.state !== 'attack') continue;
    if (dist(a, h) <= radius) return true;
  }
  return false;
}

export function rescuerInDanger(sim, h) {
  const R = reviveConfig(sim.tuning);
  // Only a predator right on top of the rescuer stops a rescue. Before, merely
  // fleeing with a predator within 6.5 tiles cancelled it, so the rescuer
  // flip-flopped between fleeing and rescuing and never reached his partner.
  if (h.action?.type === 'fight' && dangerNear(sim, h, R.threatRadius)) return true;
  return dangerNear(sim, h, R.rescueFleeRadius ?? 2.2);
}

export function rescuerCritical(sim, h) {
  const R = reviveConfig(sim.tuning);
  const n = h.needs;
  return n.thirst < R.rescuerCriticalThirst || n.hunger < R.rescuerCriticalHunger
    || n.temp < R.rescuerCriticalTemp || n.health < h.stats.maxHealth * R.rescuerCriticalHealthFraction;
}

function findDownedAlly(sim, h) {
  let best = null, bd = Infinity;
  for (const o of sim.agents) {
    if (o === h || !isDowned(o)) continue;
    if ((o.caveIndex ?? null) !== (h.caveIndex ?? null)) continue;
    const d = dist(o, h);
    if (d < bd) { bd = d; best = o; }
  }
  return best;
}

// Choose the rescue method from what the rescuer (or the downed hunter) carries.
function bindingSource(rescuer, victim) {
  for (const owner of [rescuer, victim]) {
    if ((owner.inventory.fibre || 0) > 0) return { owner, kind: 'fibre' };
    if ((owner.inventory.string || 0) > 0) return { owner, kind: 'string' };
  }
  return null;
}

export function rescueMethod(rescuer, victim) {
  const needleOwner = (rescuer.inventory.bone_needle || 0) > 0 ? rescuer : ((victim.inventory.bone_needle || 0) > 0 ? victim : null);
  const binding = bindingSource(rescuer, victim);
  if (needleOwner && binding) return { method: 'needle', needleOwner, binding };
  if (binding) return { method: 'bandage', needleOwner: null, binding };
  return { method: 'hands', needleOwner: null, binding: null };
}

function methodTicks(m, R) {
  return m === 'needle' ? R.needleTicks : m === 'bandage' ? R.bandageTicks : R.handsTicks;
}

// Override the rescuer's chosen action with a rescue, unless he is in danger.
// Called after combat control so flee/fight decisions are respected.
export function applyRescueDecision(sim, h) {
  if (!reviveActive(sim) || !isStanding(h)) return;
  const R = reviveConfig(sim.tuning);
  const ally = findDownedAlly(sim, h);
  if (!ally) {
    if (h.action?.type === 'rescue') h.action = null;
    if (h.rescuing) h.rescuing = null;
    return;
  }
  const beside = dist(h, ally) <= R.rescueReach + 0.3;
  // Beside his partner and part-way through treatment, a healthy rescuer keeps working
  // through a nearby threat instead of dropping the rescue and losing the progress.
  const treating = beside && (ally.treatProgress || 0) > 0 && h.needs.health >= h.stats.maxHealth * R.treatThroughDangerHealthFraction;
  if (rescuerInDanger(sim, h) && !treating) {
    if (h.action?.type === 'rescue') h.action = null;
    return;
  }
  // Critical thirst: drink first unless he is already beside his partner.
  if (h.needs.thirst < R.rescuerDrinkFirstThirst && !beside && h.action && (h.action.type === 'drink' || h.action.type === 'drink_waterskin')) {
    return;
  }
  // Don't die on the way: a rescuer who is himself critical first drinks, eats or warms up,
  // unless he is already beside his partner.
  if (rescuerCritical(sim, h) && !beside) {
    if (h.action?.type === 'rescue') h.action = null;
    return;
  }
  if (h.caveIndex != null) return; // cave rescues are not handled yet
  if (h.fuelRun) h.fuelRun = null;
  if (h.crafting && h.action?.type !== 'rescue') h.crafting = null;
  h.socializing = false;
  h.socialPose = null;
  const prev = h.action;
  h.action = {
    type: 'rescue',
    targetId: ally.id,
    targetPos: { x: ally.x, y: ally.y },
    label: 'Rescue ' + ally.name,
    startedTick: prev?.type === 'rescue' ? prev.startedTick : sim.tick
  };
  h.thought = `${ally.name} is down! Going to help him.`;
  ally.rescuerId = h.id;
}

function shareSupplies(sim, rescuer, victim, hooks) {
  const R = reviveConfig(sim.tuning);
  const st = stats(sim);
  const gave = [];
  if (victim.needs.thirst < R.lowThirst) {
    if ((rescuer.inventory.waterskin || 0) > 0 && (rescuer.waterskinWater || 0) > 0) {
      rescuer.waterskinWater -= 1;
      victim.needs.thirst = clamp(victim.needs.thirst + (sim.tuning.tools?.waterskinDrink ?? 28), 0, 100);
      gave.push('water from his waterskin');
      st.waterShared++;
    } else if ((victim.inventory.waterskin || 0) > 0 && (victim.waterskinWater || 0) > 0) {
      victim.waterskinWater -= 1;
      victim.needs.thirst = clamp(victim.needs.thirst + (sim.tuning.tools?.waterskinDrink ?? 28), 0, 100);
      gave.push('water from ' + victim.name + "'s own waterskin");
      st.waterShared++;
    }
  }
  if (victim.needs.hunger < R.lowHunger) {
    let done = false;
    for (const owner of [rescuer, victim]) {
      if (owner === rescuer && rescuer.needs.hunger < R.foodShareBelow && owner !== victim) {
        // A hungry rescuer keeps his food unless the victim carries none.
        if (FOODS.some(f => (victim.inventory[f] || 0) > 0)) continue;
      }
      for (const f of FOODS) {
        if ((owner.inventory[f] || 0) > 0) {
          owner.inventory[f] -= 1;
          const def = sim.tuning.items[f] || {};
          victim.needs.hunger = clamp(victim.needs.hunger + (def.food || 25), 0, 100);
          gave.push('some ' + (def.label || f).toLowerCase());
          st.foodShared++;
          done = true;
          break;
        }
      }
      if (done) break;
    }
  }
  if (victim.needs.temp < R.reviveMinTemp) {
    victim.needs.temp = clamp(victim.needs.temp + 12, 0, 100);
    gave.push('warmth');
  }
  if (gave.length) {
    hooks.log(sim, `${rescuer.name} gave ${victim.name} ${gave.join(' and ')}.`, 'info');
    hooks.sound(sim, 'sfx_give');
  }
}

function finishRevive(sim, rescuer, victim, method, hooks) {
  const R = reviveConfig(sim.tuning);
  const st = stats(sim);
  victim.downed = false;
  victim.bleedOutLeft = 0;
  victim.rescuerId = null;
  victim.reviveProgress = 0;
  victim.treatProgress = 0;
  victim.treatShared = false;
  victim.needs.health = Math.max(R.minReviveHealth, Math.round(victim.stats.maxHealth * R.reviveHealthFraction));
  victim.needs.hunger = Math.max(victim.needs.hunger, R.reviveMinNeed);
  victim.needs.thirst = Math.max(victim.needs.thirst, R.reviveMinNeed);
  victim.needs.temp = Math.max(victim.needs.temp, R.reviveMinTemp);
  victim.recoverUntil = sim.tick + R.recoveryTicks;
  victim.lastReviveTick = sim.tick;
  victim.action = null;
  victim.pose = 'idle';
  victim.causeOfDeath = null;
  rescuer.action = null;
  rescuer.reviveWork = null;
  st.revives++;
  if (method === 'needle') st.needleRevives++;
  else if (method === 'bandage') st.bandageRevives++;
  else st.handsRevives++;
  const how = method === 'needle' ? 'with a bone needle' : method === 'bandage' ? 'with a fibre bandage' : 'with his bare hands';
  boostTrustAllDomains(victim, rescuer.id, R.trustBoost, sim.tuning);
  hooks.log(sim, `${rescuer.name} revived ${victim.name} ${how}. ${victim.name} owes ${rescuer.name} his life.`, 'social');
  hooks.popup(sim, 'Revived!', '#a5e887', victim);
  hooks.sound(sim, 'sfx_hug');
}

// Execute a rescue action: walk to the downed ally, then treat him.
export function executeRescue(sim, dt, h, hooks) {
  const R = reviveConfig(sim.tuning);
  const victim = sim.agents.find(a => a.id === h.action?.targetId);
  if (!victim || !isDowned(victim)) { h.action = null; h.reviveWork = null; return; }
  const d = dist(h, victim);
  if (d > R.rescueReach) {
    h.reviveWork = null;
    hooks.move(sim, victim.x, victim.y, dt, h.recoverUntil > sim.tick ? R.recoverySpeedMult : 1, h);
    return;
  }
  if (!h.reviveWork || h.reviveWork.victimId !== victim.id) {
    const m = rescueMethod(h, victim);
    // Treatment progress lives on the downed hunter, so a rescue interrupted by a
    // threat (or a drink) resumes where it stopped instead of starting over.
    h.reviveWork = { victimId: victim.id, method: m.method, ticks: 0, shared: Boolean(victim.treatShared), attempt: 1 };
  }
  const w = h.reviveWork;
  // Re-evaluate method if supplies changed (e.g. he picked up fibre).
  if (w.ticks === 0) w.method = rescueMethod(h, victim).method;
  if (!w.shared) {
    w.shared = true;
    shareSupplies(sim, h, victim, hooks);
  }
  w.ticks++;
  victim.treatProgress = (victim.treatProgress || 0) + 1;
  victim.treatShared = true;
  h.pose = w.method === 'needle' ? 'sew' : 'skin';
  h.facing = victim.x < h.x ? 'left' : 'side';
  const need = methodTicks(w.method, R);
  victim.reviveProgress = clamp(victim.treatProgress / need, 0, 1);
  if (victim.treatProgress < need) return;
  victim.reviveMethod = w.method;

  const m = rescueMethod(h, victim);
  const method = m.method === w.method ? w.method : m.method;
  if (m.binding) m.binding.owner.inventory[m.binding.kind] -= R.bindingCost;
  if (method === 'needle' && m.needleOwner) wearTool(sim, 'bone_needle', R.needleWear, m.needleOwner);
  const chance = method === 'needle' ? R.needleSuccess : method === 'bandage' ? R.bandageSuccess : R.handsSuccess;
  if (sim.rng.chance(chance)) {
    finishRevive(sim, h, victim, method, hooks);
  } else {
    stats(sim).failedAttempts++;
    hooks.log(sim, `${h.name}'s ${method === 'needle' ? 'stitches' : method === 'bandage' ? 'bandage' : 'efforts'} failed to revive ${victim.name}. He tries again.`, 'info');
    h.reviveWork = { victimId: victim.id, method: rescueMethod(h, victim).method, ticks: 0, shared: true, attempt: w.attempt + 1 };
    victim.reviveProgress = 0;
    victim.treatProgress = 0;
  }
}

// Recovery debuff: slower, and no heavy work for a while.
export function applyRecovery(sim, h) {
  if (!reviveActive(sim) || !isStanding(h)) return;
  if (!(h.recoverUntil > sim.tick)) return;
  const t = h.action?.type;
  if (t && HEAVY_WORK.has(t) && t !== 'fight') {
    h.action = { type: 'rest', label: 'Recovering from being downed' };
  }
}

export function recoverySpeed(sim, h, mult) {
  if (!h || !(h.recoverUntil > sim.tick) || !reviveActive(sim)) return mult;
  return mult * reviveConfig(sim.tuning).recoverySpeedMult;
}

export function reviveSummary(sim) {
  if (!reviveActive(sim) && !sim.reviveStats) return null;
  const s = sim.reviveStats || {};
  return {
    downs: s.downs || 0,
    revives: s.revives || 0,
    needleRevives: s.needleRevives || 0,
    bandageRevives: s.bandageRevives || 0,
    handsRevives: s.handsRevives || 0,
    failedAttempts: s.failedAttempts || 0,
    bleedOuts: s.bleedOuts || 0,
    gameOvers: s.gameOvers || 0,
    waterShared: s.waterShared || 0,
    foodShared: s.foodShared || 0,
    downCauses: s.downCauses || {}
  };
}

const CARE_FOODS = ['meat_cooked', 'fish_cooked', 'meat_dried', 'berries', 'meat_raw', 'fish_raw'];

function foodCount(h) {
  return CARE_FOODS.reduce((s, f) => s + (h.inventory[f] || 0), 0);
}

function giveFood(sim, from, to) {
  for (const f of CARE_FOODS) {
    if ((from.inventory[f] || 0) > 0) {
      from.inventory[f] -= 1;
      to.inventory[f] = (to.inventory[f] || 0) + 1;
      return f;
    }
  }
  return null;
}

function giveWater(sim, from, to) {
  if ((from.inventory.waterskin || 0) > 0 && (from.waterskinWater || 0) > 0 && (to.inventory.waterskin || 0) > 0) {
    from.waterskinWater -= 1;
    to.waterskinWater = Math.min(sim.tuning.tools?.waterskinCapacity ?? 3, (to.waterskinWater || 0) + 1);
    return true;
  }
  if ((from.inventory.waterskin || 0) > 0 && (from.waterskinWater || 0) > 0) {
    from.waterskinWater -= 1;
    to.needs.thirst = clamp(to.needs.thirst + (sim.tuning.tools?.waterskinDrink ?? 28), 0, 100);
    return true;
  }
  return false;
}

// After a revive, a hunter who is still hungry or thirsty does not sleep through it,
// eats or drinks what he carries, and a partner standing next to him shares food or water.
export function applyPostReviveCare(sim, h, hooks) {
  if (!reviveActive(sim) || !isStanding(h)) return;
  const R = reviveConfig(sim.tuning);
  if (!(h.lastReviveTick != null && sim.tick - h.lastReviveTick <= R.careWindowTicks)) return;
  const hungry = h.needs.hunger < R.careHunger;
  const thirsty = h.needs.thirst < R.careThirst;
  if (!hungry && !thirsty) return;
  if (h.action?.type === 'sleep' || h.action?.type === 'rest') {
    h.action = null;
    if (h.pose === 'sleep') h.pose = 'idle';
  }
  if (hungry && foodCount(h) === 0) {
    const partner = sim.agents.find(o => o !== h && isStanding(o) && dist(o, h) <= R.careShareRadius && foodCount(o) >= 2 && o.needs.hunger > 25);
    if (partner) {
      const f = giveFood(sim, partner, h);
      if (f) {
        stats(sim).foodShared++;
        hooks.log(sim, `${partner.name} shared some ${(sim.tuning.items[f]?.label || f).toLowerCase()} with ${h.name}, who is still recovering.`, 'info');
      }
    }
  }
  if (thirsty && !((h.inventory.waterskin || 0) > 0 && (h.waterskinWater || 0) > 0)) {
    const partner = sim.agents.find(o => o !== h && isStanding(o) && dist(o, h) <= R.careShareRadius && (o.waterskinWater || 0) >= 1 && o.needs.thirst > 30);
    if (partner && giveWater(sim, partner, h)) {
      stats(sim).waterShared++;
      hooks.log(sim, `${partner.name} shared water with ${h.name}, who is still recovering.`, 'info');
    }
  }
}
