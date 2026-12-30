import { isMultiAgent, findAllyThreat, reservationKey, isReservedByOther } from './coop.js';
// Combat, defensive decisions, fleeing and projectile recovery. Knobs: tuning.combat.
import { emitSound } from './audio.js';
import { dist, isWalkable, spawnGroundItem } from './world.js';
import { animalReceiveDamage, provokeAnimal } from './animal-combat.js';
import { getBelief, recordObservation, formatBelief, markSeen } from './memory.js';
import { humanCanStand, litTorches, canCarry, wallBlocksAnimal, wallBlocksHuman } from './camp2.js';
import { wearTool, ensureToolState, WEAR_TOOLS, maxDurability } from './tools.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export function setHumanFacing(h, facing) {
  if (h.facing === 'left' || h.facing === 'right') h.horizontalFacing = h.facing;
  h.facing = facing;
  if (facing === 'left' || facing === 'right') h.horizontalFacing = facing;
}
export function faceToward(h, target) {
  const dx = target.x - h.x, dy = target.y - h.y;
  const facing = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
  setHumanFacing(h, facing);
  return facing;
}
function equippedMaterial(h, id) {
  if (id?.endsWith('_iron')) return 'iron';
  if (id?.endsWith('_obsidian')) return 'obsidian';
  const m = h.toolMaterials?.[id];
  return m === 'iron' || m === 'obsidian' ? m : 'stone';
}
export const combatOn = T => Boolean(T?.combat?.enabled);

function log(sim, text, kind = 'info') {
  sim.log.unshift({ tick: sim.tick, day: sim.day, text, kind });
  const limit = sim.tuning.sim.logHistoryLimit || 80;
  if (sim.log.length > limit) sim.log.length = limit;
}

export function weaponDef(T, id) {
  return T.combat?.weapons?.[id] || T.combat?.weapons?.barehanded || { type: 'barehanded', damage: 0, reach: 1.15, weight: 0.3, hitBonus: 0 };
}
export function weaponType(T, id) {
  if (id === 'bow') return 'bow';
  return weaponDef(T, id).type;
}
export function weaponLabel(T, id) {
  return id === 'barehanded' ? 'bare hands' : (T.items[id]?.label || id.replace(/_/g, ' '));
}

export function combatReserveMax(stats, T) {
  const S = T.combat.swing;
  return S.reserveBase + (stats.stamina ?? 5) * S.reservePerStamina;
}

export function swingStats(stats, T, id) {
  const S = T.combat.swing;
  const w = weaponDef(T, id);
  const strength = stats?.strength ?? 5;
  const speed = stats?.speed ?? 5;
  const stamina = stats?.stamina ?? 5;
  const lightPart = Math.min(w.weight, S.heavyAboveWeight);
  const heavyPart = Math.max(0, w.weight - S.heavyAboveWeight);
  const relief = clamp((strength - 5) * S.strengthReliefPerPoint, -0.6, 0.85);
  const effectiveWeight = lightPart + heavyPart * (1 - relief);
  const lightFactor = 1 / (1 + Math.max(0, w.weight - 0.3) * S.speedWeightFalloff);
  const speedFactor = Math.max(0.5, 1 + (speed - 5) * S.speedSwingPerPoint * lightFactor);
  const interval = Math.max(S.minIntervalTicks, Math.round((S.baseIntervalTicks + effectiveWeight * S.intervalPerWeight) / speedFactor));
  const reserve = S.reserveBase + stamina * S.reservePerStamina;
  const reference = S.reserveBase + 5 * S.reservePerStamina;
  const cost = (S.baseStamina + effectiveWeight * S.staminaPerWeight) * reference / reserve;
  return { interval, stamina: cost, effectiveWeight, speedFactor };
}

function heldMelee(inv, T) {
  const out = [];
  for (const id of Object.keys(T.combat.weapons)) {
    if (id !== 'barehanded' && (inv?.[id] || 0) > 0) out.push(id);
  }
  return out;
}

export function weaponScore(h, mem, T, id) {
  const C = T.combat;
  const w = weaponDef(T, id);
  const sw = swingStats(h.stats, T, id);
  const dps = ((h.stats?.baseAttack ?? 16) + w.damage) * (0.42 + (w.hitBonus || 0)) / sw.interval;
  const initial = dps / 2 + w.reach * C.learning.initialReachWeight - sw.stamina * 0.025;
  const fit = mem ? getBelief(mem, id, 'suits', 'me') : null;
  if (!fit || !fit.trials) return initial;
  return initial + fit.avgOutcome * fit.confidence * C.learning.learnedWeight;
}

export function chooseWeapon(h, mem, T, { melee = false, explore = false } = {}) {
  const inv = h.inventory || {};
  const held = heldMelee(inv, T);
  if (!melee && (inv.bow || 0) > 0 && ((inv.arrow || 0) > 0 || (inv.arrow_obsidian || 0) > 0)) {
    // Keep the bow for hunting unless experience shows a melee weapon suits him better.
    const bowFit = mem ? getBelief(mem, 'bow', 'suits', 'me') : null;
    let better = false;
    if (bowFit && bowFit.trials >= 3) {
      for (const id of held) {
        const f = getBelief(mem, id, 'suits', 'me');
        if (f && f.trials >= 3 && f.avgOutcome - bowFit.avgOutcome > 0.35) better = true;
      }
    }
    if (!better) return 'bow';
  }
  if (!held.length) return 'barehanded';
  let best = held[0], bestScore = weaponScore(h, mem, T, best);
  for (let i = 1; i < held.length; i++) {
    const s = weaponScore(h, mem, T, held[i]);
    if (s > bestScore) { best = held[i]; bestScore = s; }
  }
  if (explore && held.length > 1 && mem) {
    const every = T.combat.learning.exploreEvery;
    const n = h.weaponTrials || 0;
    if (every > 0 && n > 0 && n % every === 0) {
      const untried = held.find(id => {
        const f = getBelief(mem, id, 'suits', 'me');
        return !f || f.trials < 2;
      });
      if (untried) return untried;
    }
  }
  return best;
}

function agentFor(sim, id) {
  return (sim.agents && id != null) ? (sim.agents.find(a => a.id === id) || sim.human) : sim.human;
}

function observe(sim, subject, relation, object, success, value, agent = sim.human) {
  const h = agent;
  const res = recordObservation(h.memory, {
    subject, relation, object, success, value: clamp(value, -1, 1),
    tick: sim.tick, intelligence: h.stats.intelligence, tuning: sim.tuning
  });
  if (res.isNew && relation === 'vs') log(sim, 'Learned: ' + formatBelief(res.belief), 'belief');
  return res;
}

export function learnWeaponFit(sim, id, animal, hit, damage, agent = sim.human) {
  const T = sim.tuning, h = agent;
  if (!combatOn(T)) return;
  if (id === 'bow') {
    observe(sim, 'bow', 'suits', 'me', hit, hit ? 0.45 : -0.1, h);
    return;
  }
  const sw = swingStats(h.stats, T, id);
  const w = weaponDef(T, id);
  // Efficiency relative to a reference swing: fast, well-fitting weapons score higher.
  const efficiency = hit
    ? (damage / Math.max(1, sw.interval)) / 3 - sw.stamina / 30 + (w.reach >= 1.8 ? 0.1 : 0)
    : -0.15;
  observe(sim, id, 'suits', 'me', hit, clamp(efficiency - 0.15, -0.8, 0.95), h);
}

export function isThreat(sim, a) {
  if (!a || !a.alive) return false;
  const def = sim.tuning.animals[a.kind];
  if (!def || def.attack <= 0 || def.behavior === 'prey') return false;
  if (a.retreatingUntil > sim.tick) return false;
  return true;
}

export function deterrentSources(sim) {
  const F = sim.tuning.combat.fire;
  const out = [];
  for (const f of sim.world.fires || []) if (f.ttl > 0) out.push({ x: f.x, y: f.y, r: F.fireRadius });
  const agents = (sim.agents && sim.agents.length) ? sim.agents : [sim.human];
  for (const h of agents) {
    if (h.alive && h.caveIndex == null && ((h.heldTorchUntil || 0) > sim.tick || (h.inventory.torch || 0) > 0)) {
      out.push({ x: h.x, y: h.y, r: F.torchRadius });
    }
  }
  for (const t of litTorches(sim)) out.push({ x: t.x, y: t.y, r: F.campTorchRadius });
  return out;
}

export function deterrentAt(sim, x, y, sources = null) {
  const list = sources || deterrentSources(sim);
  for (const s of list) if (dist(x, y, s.x, s.y) < s.r) return s;
  return null;
}

function awayTarget(sim, a, x, y, distance) {
  let dx = a.x - x, dy = a.y - y;
  let len = Math.hypot(dx, dy);
  if (len < 0.001) { dx = 1; dy = 0; len = 1; }
  const base = Math.atan2(dy / len, dx / len);
  const offsets = [0, 0.6, -0.6, 1.2, -1.2, 1.8, -1.8, 2.5, -2.5];
  let best = null, bestScore = -Infinity;
  for (const off of offsets) {
    const ang = base + off;
    for (const frac of [1, 0.5, 0.25]) {
      const tx = a.x + Math.cos(ang) * distance * frac;
      const ty = a.y + Math.sin(ang) * distance * frac;
      if (!isWalkable(sim.world, Math.floor(tx), Math.floor(ty))) continue;
      if (wallBlocksAnimal(sim, Math.floor(tx), Math.floor(ty), a.kind)) continue;
      const score = dist(tx, ty, x, y) - Math.abs(off) * 0.8;
      if (score > bestScore) { bestScore = score; best = { x: tx, y: ty }; }
      break;
    }
  }
  return best || { x: a.x, y: a.y };
}

// Returns true when the animal's behaviour this tick was decided here.
export function wolfSpecialResponse(sim, a, sources, agent = sim.human) {
  const T = sim.tuning, C = T.combat, h = agent;
  if (!C) return false;
  if (a.kind === 'wolf' && !a.combatScaled) {
    a.combatScaled = true;
    const m = C.pressure?.wolfHpMult ?? 1;
    if (m !== 1) {
      a.maxHp = Math.round((a.maxHp || T.animals.wolf.hp) * m);
      a.hp = Math.round(a.hp * m);
    }
  }
  if (a.retreatingUntil) {
    if (a.retreatingUntil > sim.tick) {
      a.state = 'retreat';
      if (!a.retreatTargetTick || sim.tick - a.retreatTargetTick >= 15 || dist(a.x, a.y, a.targetX, a.targetY) < 0.3) {
        if (dist(a.x, a.y, h.x, h.y) < C.wolf.retreatDistance) {
          const t = awayTarget(sim, a, h.x, h.y, 3);
          a.targetX = t.x; a.targetY = t.y;
        } else {
          a.targetX = a.x; a.targetY = a.y;
        }
        a.retreatTargetTick = sim.tick;
      }
      return true;
    }
    a.retreatingUntil = 0;
    a.hp = Math.max(a.hp, Math.ceil((a.maxHp || T.animals[a.kind].hp) * C.wolf.recoverHealthFraction));
    a.state = 'idle';
    a.stateTimer = 10;
  }
  if (C.fire.deterKinds.includes(a.kind) && sources.length) {
    const s = deterrentAt(sim, a.x, a.y, sources);
    if (s) {
      a.state = 'flee';
      const t = awayTarget(sim, a, s.x, s.y, 2.5);
      a.targetX = t.x; a.targetY = t.y;
      a.deterred = true;
      return true;
    }
    a.deterred = false;
    // Don't chase a human who is protected by fire or a torch.
    const protectedHuman = deterrentAt(sim, h.x, h.y, sources);
    if (protectedHuman && (a.state === 'hunt' || a.state === 'attack')) {
      a.state = 'idle';
      a.targetX = a.x; a.targetY = a.y;
      a.stateTimer = 10;
      return true;
    }
  }
  if (a.heldUntil > sim.tick) {
    a.targetX = a.x; a.targetY = a.y;
    a.state = 'hunt';
    return true;
  }
  return false;
}

export function wolfStepBlocked(sim, a, nx, ny, sources) {
  const C = sim.tuning.combat;
  if (!C || !C.fire.deterKinds.includes(a.kind) || !sources.length) return false;
  for (const s of sources) {
    const next = dist(nx, ny, s.x, s.y);
    if (next < s.r && next < dist(a.x, a.y, s.x, s.y)) return true;
  }
  return false;
}

export function checkWolfRetreat(sim, a, weapon, agent = sim.human) {
  const T = sim.tuning, C = T.combat;
  if (!C || a.kind !== 'wolf' || !a.alive || a.hp <= 0) return false;
  if (a.retreatingUntil > sim.tick) return false;
  const max = a.maxHp || T.animals.wolf.hp;
  if (a.hp > max * C.wolf.retreatHealthFraction) return false;
  a.retreatingUntil = sim.tick + C.wolf.retreatTicks;
  a.retreatTargetTick = 0;
  a.state = 'retreat';
  const t = awayTarget(sim, a, agent.x, agent.y, 3);
  a.targetX = t.x; a.targetY = t.y;
  log(sim, 'The wounded wolf broke off and retreated.', 'hunt');
  if (weapon) observe(sim, weapon, 'vs', a.kind, true, C.learning.retreatValue, agent);
  return true;
}

export function addHitFx(sim, a, weapon, damage) {
  const T = sim.tuning;
  a.hurtUntil = sim.tick + (T.combat?.swing.animationTicks ?? 6);
  sim.world.combatFx ||= [];
  sim.world.combatFx.push({ x: a.x, y: a.y, tick: sim.tick, weapon, type: weaponType(T, weapon), damage });
  emitHitSound(sim, weapon, damage);
  if (sim.world.combatFx.length > 20) sim.world.combatFx.shift();
}

export function emitHitSound(sim, weapon, damage) {
  const type = sim.tuning.combat?.enabled ? weaponType(sim.tuning, weapon) : weapon;
  const heavy = damage >= 20 || ((type === 'hammer' || type === 'axe') && damage >= 14);
  emitSound(sim, heavy ? 'sfx_hit_heavy' : 'sfx_hit_flesh');
}

export function beginSwing(sim, id, animal, agent = sim.human) {
  const T = sim.tuning, h = agent, S = T.combat.swing;
  const sw = swingStats(h.stats, T, id);
  const max = combatReserveMax(h.stats, T);
  if (h.combatStamina == null) h.combatStamina = max;
  const exhausted = h.combatStamina < sw.stamina || h.needs.stamina <= 0;
  h.actionCooldown = exhausted ? Math.round(sw.interval * S.exhaustedIntervalMult) : sw.interval;
  const cost = exhausted ? sw.stamina * S.exhaustedStaminaMult : sw.stamina;
  h.combatStamina = Math.max(0, h.combatStamina - cost);
  h.needs.stamina = clamp(h.needs.stamina - cost * S.generalStaminaShare, 0, 100);
  h.pose = 'hunt';
  h.poseTimer = S.animationTicks;
  h.huntWeapon = id;
  const facing = faceToward(h, animal);
  const type = weaponType(T, id);
  let variant;
  if (type === 'knife') {
    h.knifeSwings = (h.knifeSwings || 0) + 1;
    variant = h.knifeSwings % 2 === 0 ? 'stab' : 'slash';
  }
  h.combatAnim = { kind: 'strike', weapon: id, type, material: equippedMaterial(h, id), facing, variant, tick: sim.tick, duration: S.animationTicks };
  emitSound(sim, type === 'bow' ? 'sfx_bow_release' : 'sfx_swing_melee');
  return { ...sw, exhausted };
}

export function holdAtBay(sim, a, id, agent = sim.human) {
  const T = sim.tuning, h = agent, S = T.combat.swing;
  if (weaponType(T, id) !== 'spear' || !a.alive) return;
  a.heldUntil = sim.tick + S.spearHoldTicks;
  const dx = a.x - h.x, dy = a.y - h.y, d = Math.hypot(dx, dy) || 1;
  const nx = a.x + dx / d * S.spearPushTiles, ny = a.y + dy / d * S.spearPushTiles;
  if (isWalkable(sim.world, Math.floor(nx), Math.floor(ny)) && !wallBlocksAnimal(sim, Math.floor(nx), Math.floor(ny), a.kind)) {
    a.x = nx; a.y = ny;
  }
}

export function nearbyThreats(sim, radius, agent = sim.human) {
  const h = agent;
  let out = null;
  for (const a of sim.world.animals) {
    if (!isThreat(sim, a)) continue;
    const dx = h.x - a.x, dy = h.y - a.y;
    if (dx > radius || dx < -radius || dy > radius || dy < -radius) continue;
    const d = dist(h.x, h.y, a.x, a.y);
    if (d <= radius) (out ||= []).push(a);
  }
  if (!out) return [];
  if (out.length > 1) out.sort((a, b) => dist(h.x, h.y, a.x, a.y) - dist(h.x, h.y, b.x, b.y));
  return out;
}

// Pure assessment, also used by the utility AI.
export function assessFight(h, mem, T, threats) {
  const C = T.combat, D = C.decision;
  const weapon = chooseWeapon(h, mem, T, { melee: true });
  const target = threats[0];
  if (!target) return { fight: false, weapon, score: 0, pack: false };
  const pack = threats.length >= D.packSize;
  const w = weaponDef(T, weapon);
  const sw = swingStats(h.stats, T, weapon);
  const power = ((h.stats.baseAttack || 16) + w.damage) / sw.interval / 4;
  const health = h.needs.health / Math.max(1, h.stats.maxHealth || 100);
  const b = mem ? getBelief(mem, weapon, 'vs', target.kind) : null;
  let score = D.baseScore
    + power * D.weaponWeight
    + health * D.healthWeight
    + ((h.stats.strength ?? 5) - 5) * D.strengthWeight
    + ((h.stats.stamina ?? 5) - 5) * D.staminaWeight
    + ((h.stats.speed ?? 5) - 5) * D.speedWeight
    + (b ? b.avgOutcome * b.confidence * D.beliefWeight : 0)
    - (D.animalPenalty?.[target.kind] || 0)
    - (target.combat ? (target.combat.roll - 0.5) * (D.individualSizeWeight ?? 0.16) : 0);
  if (h.needs.stamina < 10) score -= 0.2;
  // Respect a clearly learned bad matchup; contact or being cornered still makes him defend himself.
  const learnedRisk = Boolean(b && b.trials >= 2 && b.avgOutcome <= D.avoidBeliefBelow && b.confidence >= D.avoidBeliefConfidence);
  const fight = !pack && !learnedRisk && h.needs.health >= D.minHealth && score >= D.fightThreshold;
  return { fight, weapon, score, pack };
}

function setAction(sim, act, agent = sim.human) {
  const h = agent;
  const prev = h.action;
  if (prev && prev.type === act.type && prev.targetId === act.targetId) {
    prev.targetPos = act.targetPos;
    return;
  }
  if (h.crafting && (act.type === 'fight' || act.type === 'flee')) h.crafting = null;
  h.action = act;
  h.thought = act.label;
  h.path = null;
}

function wReach(T, id) { return weaponDef(T, id).reach; }

export function startFight(sim, target, reason = 'fight', agent = sim.human) {
  const h = agent, T = sim.tuning;
  const weapon = chooseWeapon(h, h.memory, T, { melee: true });
  if (h.action?.type !== 'fight') {
    if (h.action && h.action.type !== 'flee' && !h.action.recover) h.committed = { act: { ...h.action }, tick: sim.tick };
    h.fightStartedTick = sim.tick;
    log(sim, (reason === 'cornered' ? 'Cornered — turning to fight the ' : 'Fighting the ') + T.animals[target.kind].label.toLowerCase() + ' with ' + weaponLabel(T, weapon).toLowerCase() + '.', 'hunt');
  }
  h.fleeing = false;
  h.fightReason = reason;
  setAction(sim, { type: 'fight', targetId: target.id, targetPos: { x: target.x, y: target.y }, label: 'Fight ' + T.animals[target.kind].label }, h);
}

function startFlee(sim, target, agent = sim.human) {
  const h = agent, T = sim.tuning;
  if (h.action?.type === 'flee') {
    const current = sim.world.animals.find(a => a.id === h.action.targetId && isThreat(sim, a));
    if (current && dist(h.x, h.y, current.x, current.y) <= T.combat.decision.disengageRadius) target = current;
  }
  if (h.action && !['fight', 'flee'].includes(h.action.type) && !h.action.recover) h.committed = { act: { ...h.action }, tick: sim.tick };
  if (!h.fleeing) { h.fleeing = true; h.fleeStartTick = sim.tick; }
  setAction(sim, { type: 'flee', targetId: target.id, targetPos: { x: target.x, y: target.y }, label: 'Flee ' + T.animals[target.kind].label }, h);
}

function duplicateCraft(sim, a, agent = sim.human) {
  const T = sim.tuning, h = agent;
  const id = a.recipeId || a.recipe;
  const recipe = id && T.recipes?.[id];
  const out = recipe?.output || id;
  return Boolean(out && (WEAR_TOOLS.includes(out) || T.combat.weapons[out]) && (h.inventory[out] || 0) > 0);
}

function endCombat(sim, agent = sim.human) {
  const h = agent;
  const prev = h.action;
  h.fightReason = null;
  if (prev && (prev.type === 'fight' || prev.type === 'flee')) {
    h.action = null;
    h.path = null;
    h.fleeCache = null;
  }
  h.fleeing = false;
  h.lastFleeEndTick = sim.tick;
  const c = h.committed;
  if (c && c.act && sim.tick - c.tick <= (sim.tuning.ai.fleeHysteresis?.goalCommitTicks ?? 150)) {
    const a = c.act;
    let valid = a.type === 'hunt' ? sim.world.animals.some(x => x.id === a.targetId && x.alive)
      : a.type === 'gather' ? sim.world.items.some(x => x.id === a.targetId)
      : a.type === 'forage' ? sim.world.plants.some(x => x.id === a.targetId && x.available)
      : a.type === 'skin' ? sim.world.animals.some(x => x.id === a.targetId && x.carcass && !x.skinned)
      : (a.type === 'craft' || a.type === 'experiment')
        ? !duplicateCraft(sim, a, h)
      : a.type !== 'fight' && a.type !== 'flee';
    // Don't resume a goal another hunter has since claimed.
    if (valid && isMultiAgent(sim)) {
      const rk = reservationKey(a);
      if (rk && isReservedByOther(sim, rk, h)) valid = false;
    }
    if (valid) h.action = { ...a };
  }
}

// Called every tick before executing the human action.
export function controlCombat(sim, hooks, agent = sim.human) {
  const T = sim.tuning, C = T.combat, h = agent, D = C.decision;
  if (!h.alive) return;

  const max = combatReserveMax(h.stats, T);
  if (h.combatStamina == null) h.combatStamina = max;
  else if (h.combatStamina < max) h.combatStamina = Math.min(max, h.combatStamina + C.swing.reserveRecoverPerSec / T.sim.ticksPerSecond);

  if (sim.world.combatFx?.length) {
    sim.world.combatFx = sim.world.combatFx.filter(f => sim.tick - f.tick < C.swing.hitFxTicks);
  }

  // Light a stick from a nearby fire when danger approaches.
  if (sim.tick % 5 === 0 && !((h.heldTorchUntil || 0) > sim.tick) && (h.inventory.stick || 0) > 0) {
    const fire = sim.world.fires.find(f => f.ttl > 0 && dist(h.x, h.y, f.x, f.y) <= C.fire.lightFromFireRadius);
    if (fire && nearbyThreats(sim, C.fire.lightWhenThreatRadius, h).some(a => C.fire.deterKinds.includes(a.kind))) {
      h.inventory.stick -= 1;
      h.heldTorchUntil = sim.tick + C.fire.heldTorchTicks;
      log(sim, 'Lit a stick from the fire and held it up as a torch.', 'info');
    }
  }

  const threats = nearbyThreats(sim, Math.max(D.packRadius, D.disengageRadius), h);
  const target = threats[0];
  const d = target ? dist(h.x, h.y, target.x, target.y) : Infinity;
  const inCombat = h.action?.type === 'fight';

  if (target) {
    const def = T.animals[target.kind];
    const packThreats = threats.filter(a => dist(h.x, h.y, a.x, a.y) <= D.packRadius
      && (a === target || T.animals[a.kind].behavior === 'predator' || a.state === 'hunt' || a.state === 'attack'));
    const assessment = assessFight(h, h.memory, T, packThreats.length ? packThreats : [target]);
    if (assessment.pack) h.packUntil = sim.tick + D.packMemoryTicks;
    else if ((h.packUntil || 0) > sim.tick && h.action?.type === 'flee') {
      assessment.pack = true;
      assessment.fight = false;
    }
    const weapon = assessment.weapon;
    const reach = weaponDef(T, weapon).reach;
    const contact = Math.max(D.contactDistance, weaponType(T, weapon) === 'spear' ? reach : 0);
    const sources = deterrentSources(sim);
    const safeByFire = C.fire.deterKinds.includes(target.kind) && Boolean(deterrentAt(sim, h.x, h.y, sources)) && d >= 1.05;

    // A human deliberately hunting a boar or wolf may continue that hunt.
    const huntingTarget = h.action?.type === 'hunt' && h.action.targetId === target.id;

    if (!safeByFire) {
      const active = target.state === 'hunt' || target.state === 'attack' || d <= D.engageRadius;
      const mustDefend = def.behavior === 'predator' || target.state === 'hunt' || target.state === 'attack';
      if (d <= contact && active && mustDefend) {
        if (assessment.pack) {
          // Pack: strike the wolf in contact, then keep trying to escape between swings.
          const fleeAct = h.action?.type === 'flee' ? h.action : { type: 'flee', targetId: target.id, targetPos: { x: target.x, y: target.y } };
          const spot = hooks.chooseFleeSpot(sim, fleeAct, h);
          if (!spot) {
            if (h.action?.type !== 'fight') startFight(sim, target, 'cornered', h);
            return;
          }
          if (h.action?.type !== 'flee') startFlee(sim, target, h);
          if (h.actionCooldown <= 0) {
            if (d <= wReach(T, weapon)) {
              defensiveStrike(sim, target, hooks, h);
              h.packStrikeTick = sim.tick;
            }
          }
          return;
        }
        if (!inCombat || h.action.targetId !== target.id) {
          // Keep fighting the current target if it is still alive and close.
          const cur = inCombat ? sim.world.animals.find(a => a.id === h.action.targetId && isThreat(sim, a)) : null;
          if (!cur || dist(h.x, h.y, cur.x, cur.y) > contact) startFight(sim, target, assessment.fight ? 'fight' : 'cornered', h);
        }
        return;
      }

      if (inCombat) {
        const cur = sim.world.animals.find(a => a.id === h.action.targetId && isThreat(sim, a));
        const curD = cur ? dist(h.x, h.y, cur.x, cur.y) : Infinity;
        if (assessment.pack) {
          const spot = hooks.chooseFleeSpot(sim, { type: 'flee', targetId: target.id, targetPos: { x: target.x, y: target.y } });
          if (spot) { startFlee(sim, target, h); return; }
          if (cur) return;
        }
        if (cur && curD <= D.disengageRadius) {
          // Commit to a single-predator fight unless health becomes critical.
          if (h.needs.health >= D.breakOffHealth) return;
          const spot = hooks.chooseFleeSpot(sim, { type: 'flee', targetId: cur.id, targetPos: { x: cur.x, y: cur.y } });
          if (spot) { startFlee(sim, cur, h); return; }
          return;
        }
        endCombat(sim, h);
      }

      if (d <= D.engageRadius && active && !huntingTarget) {
        // Boars are defensive; only engage them if they are attacking or very close.
        const provoked = def.behavior === 'predator' || target.state === 'hunt' || target.state === 'attack' || d < 2;
        if (provoked) {
          if (assessment.fight) {
            // While already escaping from a bad fight, keep escaping unless the predator closes in.
            if (h.action?.type === 'flee' && h.needs.health < D.minHealth + 15) return;
            startFight(sim, target, 'fight', h);
            return;
          }
          if (h.action?.type === 'flee' || d <= T.ai.dangerFleeRadius) {
            if (h.action?.type !== 'flee') startFlee(sim, target, h);
            return;
          }
        }
      }
    } else if (inCombat || h.action?.type === 'flee') {
      const unprotected = threats.some(a => !C.fire.deterKinds.includes(a.kind) && dist(h.x, h.y, a.x, a.y) <= D.engageRadius);
      if (!unprotected) endCombat(sim, h);
    }
  }

  if (h.action?.type === 'fight') {
    const cur = sim.world.animals.find(a => a.id === h.action.targetId && isThreat(sim, a));
    if (!cur || dist(h.x, h.y, cur.x, cur.y) > D.disengageRadius) endCombat(sim, h);
    else return;
  }

  // Stop fleeing early only when the threat itself is gone, retreating or deterred.
  // Otherwise keep the normal flee hysteresis so he can return to his previous goal.
  if (h.action?.type === 'flee') {
    const a = sim.world.animals.find(x => x.id === h.action.targetId);
    const sources = deterrentSources(sim);
    const H = T.ai.fleeHysteresis || {};
    const endRadius = Math.max(D.disengageRadius, T.ai.dangerFleeRadius * (H.endRadiusFactor ?? 1.2));
    const threatGone = !a || !isThreat(sim, a)
      || (C.fire.deterKinds.includes(a.kind) && Boolean(deterrentAt(sim, h.x, h.y, sources)));
    const minDone = sim.tick - (h.fleeStartTick ?? sim.tick) >= (H.minFleeTicks ?? 0)
      && sim.tick % T.sim.decisionIntervalTicks === 0;
    const radius = threatGone ? D.disengageRadius : endRadius;
    const allSafe = !nearbyThreats(sim, radius).some(t => !(C.fire.deterKinds.includes(t.kind) && deterrentAt(sim, h.x, h.y, sources)));
    if (allSafe && (threatGone || minDone)) endCombat(sim, h);
  }

  controlRecovery(sim, h);
}

function controlRecovery(sim, agent = sim.human) {
  const T = sim.tuning, R = T.combat.recovery, h = agent;
  if (!R.enabled) return;
  const pending = h.recoverables;
  if (!pending || !pending.length) {
    if (h.action?.recover) { h.action = null; h.path = null; }
    return;
  }

  if (h.action?.type === 'flee' || h.action?.type === 'fight') return;
  const danger = nearbyThreats(sim, R.safeDistance, h).length > 0;

  // Pick up anything he is already standing next to.
  for (let i = pending.length - 1; i >= 0; i--) {
    const id = pending[i];
    const idx = sim.world.items.findIndex(it => it.id === id);
    if (idx < 0) { pending.splice(i, 1); continue; }
    const it = sim.world.items[idx];
    if (sim.tick - (it.recoveredTick || 0) > R.expireTicks) {
      pending.splice(i, 1);
      continue;
    }
    if (!danger && dist(h.x, h.y, it.x, it.y) <= R.pickupDistance) {
      if (collectRecoverable(sim, it, h)) pending.splice(i, 1);
    }
  }
  if (!pending.length) {
    if (h.action?.recover) { h.action = null; h.path = null; }
    return;
  }
  if (danger) return;

  if (h.action?.recover) {
    const it = sim.world.items.find(i => i.id === h.action.targetId);
    if (!it || sim.tick - h.action.startedTick > R.timeoutTicks) {
      if (it) {
        const j = pending.indexOf(it.id);
        if (j >= 0) pending.splice(j, 1);
      }
      h.action = null;
      h.path = null;
    } else return;
  }

  // Finish skinning a carcass before walking off, unless the spear itself is missing.
  const lostSpear = pending.some(id => {
    const it = sim.world.items.find(i => i.id === id);
    return it && weaponType(T, it.kind) === 'spear' && it.kind !== 'barehanded';
  });
  if (h.action?.type === 'skin' && !lostSpear) return;
  if (h.crafting) return;
  const n = h.needs;
  if (n.thirst < 20 || n.hunger < 15 || n.temp < 25) return;

  let best = null, bestD = Infinity;
  for (const id of pending) {
    const it = sim.world.items.find(i => i.id === id);
    if (!it) continue;
    if (duplicateTool(sim, it)) continue;
    const dd = dist(h.x, h.y, it.x, it.y);
    const priority = dd - (T.combat.weapons[it.kind]?.throwable ? 3 : 0);
    if (dd <= R.maxDistance && priority < bestD) {
      const unsafe = sim.world.animals.some(a => isThreat(sim, a) && dist(a.x, a.y, it.x, it.y) < 2);
      if (!unsafe) { best = it; bestD = priority; }
    }
  }
  if (!best) {
    // Forget items that are too far away.
    h.recoverables = pending.filter(id => {
      const it = sim.world.items.find(i => i.id === id);
      return it && dist(h.x, h.y, it.x, it.y) <= R.maxDistance;
    });
    return;
  }
  if (!canCarry(T, h.inventory, best.kind, 1) && !T.combat.weapons[best.kind]) {
    const j = pending.indexOf(best.id);
    if (j >= 0) pending.splice(j, 1);
    return;
  }
  setAction(sim, {
    type: 'gather', targetId: best.id, itemKind: best.kind,
    targetPos: { x: best.x, y: best.y },
    label: 'Recover ' + (T.items[best.kind]?.label || best.kind).toLowerCase(),
    recover: true, startedTick: sim.tick
  }, h);
}

// Tools are unique: if he already carries one, leave the spare on the ground.
export function duplicateTool(sim, it, agent = sim.human) {
  const T = sim.tuning, h = agent;
  if (!it || !combatOn(T)) return false;
  const unique = WEAR_TOOLS.includes(it.kind) || Boolean(T.combat.weapons[it.kind]) || it.kind === 'waterskin';
  return unique && (h.inventory[it.kind] || 0) > 0;
}

export function collectRecoverable(sim, it, agent = sim.human) {
  const T = sim.tuning, h = agent;
  const idx = sim.world.items.indexOf(it);
  if (idx < 0) return false;
  if (duplicateTool(sim, it)) {
    if (h.recoverables) h.recoverables = h.recoverables.filter(id => id !== it.id);
    if (h.action?.recover && h.action.targetId === it.id) { h.action = null; h.path = null; }
    return false;
  }
  if (!canCarry(T, h.inventory, it.kind, 1)) {
    if (!T.combat.weapons[it.kind]) return false;
    // Make room for his own weapon by setting down a less important item.
    const order = ['log', 'fibre', 'stone', 'feather', 'stick', 'flint', 'hide', 'bone'];
    let dropped = false;
    for (const k of order) {
      if ((h.inventory[k] || 0) > 0) {
        h.inventory[k] -= 1;
        sim.world.items.push({ id: sim.world.nextId++, kind: k, x: h.x, y: h.y, droppedTick: sim.tick });
        dropped = true;
        if (canCarry(T, h.inventory, it.kind, 1)) break;
      }
    }
    if (!dropped && !canCarry(T, h.inventory, it.kind, 1)) return false;
  }
  const at = sim.world.items.indexOf(it);
  sim.world.items.splice(at, 1);
  emitSound(sim, 'sfx_pickup');
  const had = h.inventory[it.kind] || 0;
  h.inventory[it.kind] = had + 1;
  restoreDurability(sim, it, had, h);
  markSeen(h.memory, 'items', it.kind, sim.tick);
  sim.popups.push({ x: h.x, y: h.y - 0.8, text: '+' + (T.items[it.kind]?.label || it.kind), color: '#f4d35e', ttl: 28 });
  if (h.recoverables) h.recoverables = h.recoverables.filter(id => id !== it.id);
  if (h.action?.recover && h.action.targetId === it.id) { h.action = null; h.path = null; }
  return true;
}

export function restoreDurability(sim, it, had, agent = sim.human) {
  if (it.durability == null) return;
  const h = agent;
  h.durability ||= {};
  if (!had || h.durability[it.kind] == null || h.durability[it.kind] <= 0) h.durability[it.kind] = it.durability;
  else h.durability[it.kind] = Math.min(h.durability[it.kind], it.durability);
}

function landingSpot(sim, x, y, agent = sim.human) {
  if (isWalkable(sim.world, Math.floor(x), Math.floor(y))) return { x, y };
  const h = agent;
  // Walk back along the flight line toward the thrower until land is found.
  const d = dist(x, y, h.x, h.y);
  for (let s = 0.25; s <= d; s += 0.25) {
    const px = x + (h.x - x) * s / (d || 1);
    const py = y + (h.y - y) * s / (d || 1);
    if (isWalkable(sim.world, Math.floor(px), Math.floor(py))) return { x: px, y: py };
  }
  return { x: h.x, y: h.y };
}

export function dropRecoverable(sim, kind, x, y, extra = {}, agent = sim.human) {
  const h = agent;
  const pos = landingSpot(sim, x, y, h);
  const it = spawnGroundItem(sim.world, kind, sim.rng, pos);
  Object.assign(it, { recoverable: true, recoveredTick: sim.tick }, extra);
  h.recoverables ||= [];
  h.recoverables.push(it.id);
  return it;
}

export function dropArrow(sim, p, outcome, agent = agentFor(sim, p?.ownerId)) {
  const A = sim.tuning.combat.arrows;
  const chance = outcome === 'kill' ? A.intactChanceOnKill : outcome === 'hit' ? A.intactChanceOnHit : A.intactChanceOnMiss;
  const intact = sim.rng.chance(chance);
  const kind = intact ? (p.ammo || 'arrow') : A.brokenItem;
  return dropRecoverable(sim, kind, p.x, p.y, { fromArrow: true }, agent);
}

export function canThrow(sim, animal, id, agent = sim.human) {
  const T = sim.tuning, C = T.combat, h = agent;
  if (!C?.throwing.enabled || !id) return false;
  const w = C.weapons[id];
  if (!w?.throwable || (h.inventory[id] || 0) <= 0) return false;
  if (T.animals[animal.kind].inWater) return false;
  if ((h.nextThrowTick || 0) > sim.tick || h.actionCooldown > 0) return false;
  if (sim.world.projectiles.some(p => p.kind === 'spear')) return false;
  const d = dist(h.x, h.y, animal.x, animal.y);
  return d >= C.throwing.minRange && d <= C.throwing.maxRange;
}

export function throwSpear(sim, animal, id, agent = sim.human) {
  const T = sim.tuning, C = T.combat, h = agent, W = C.throwing;
  const w = weaponDef(T, id);
  ensureToolState(sim, h);
  h.durability ||= {};
  const before = h.durability[id] ?? maxDurability(T, id);
  const after = Math.max(0, before - W.durabilityLoss * (T.tools?.wearMultiplierByItem?.[id] ?? 1));

  h.inventory[id] -= 1;
  if (h.inventory[id] > 0) h.durability[id] = maxDurability(T, id);
  else h.durability[id] = 0;

  const sw = swingStats(h.stats, T, id);
  h.actionCooldown = sw.interval;
  h.nextThrowTick = sim.tick + W.cooldownTicks;
  h.needs.stamina = clamp(h.needs.stamina - sw.stamina, 0, 100);
  h.pose = 'throw';
  h.poseTimer = C.swing.animationTicks;
  h.huntWeapon = id;
  const facing = faceToward(h, animal);
  const releaseTicks = Math.round((W.releaseFrame ?? 2) / (W.animationFps ?? 10) * T.sim.ticksPerSecond);
  h.combatAnim = { kind: 'throw', weapon: id, type: w.type, material: equippedMaterial(h, id), facing, releaseTicks, tick: sim.tick, duration: C.swing.animationTicks };

  const hit = sim.rng.chance(clamp(W.hitChance + ((h.stats.speed ?? 5) - 5) * 0.015, 0.2, 0.95));
  const dmg = Math.max(1, Math.round((h.stats.baseAttack + w.damage) * W.damageMult * sim.rng.range(0.85, 1.15)));
  let tx = animal.x, ty = animal.y;
  if (!hit) {
    const dx = animal.x - h.x, dy = animal.y - h.y, len = Math.hypot(dx, dy) || 1;
    tx += dx / len * 0.8 - dy / len * 0.5;
    ty += dy / len * 0.8 + dx / len * 0.5;
  }
  const dx = tx - h.x, dy = ty - h.y, len = Math.hypot(dx, dy) || 1;
  sim.world.projectiles.push({
    id: sim.world.nextId++, kind: 'spear', weapon: id,
    x: h.x, y: h.y,
    vx: dx / len * W.speedTilesPerSec, vy: dy / len * W.speedTilesPerSec,
    targetId: animal.id, targetX: tx, targetY: ty,
    hit, dmg, ttl: 40, durability: after, material: equippedMaterial(h, id),
    ownerId: h.id, pending: releaseTicks > 0, releaseTick: sim.tick + releaseTicks
  });
  if (releaseTicks <= 0) emitSound(sim, 'sfx_spear_throw');
  h.combatStats ||= {};
  h.combatStats.throws = (h.combatStats.throws || 0) + 1;
  log(sim, 'Threw a spear at the ' + T.animals[animal.kind].label.toLowerCase() + '.', 'hunt');
}

// Release a thrown spear when the throw animation reaches its release frame.
export function releasePendingSpear(sim, p) {
  if (!p.pending) return false;
  if (sim.tick < p.releaseTick) return true;
  const h = agentFor(sim, p.ownerId);
  p.pending = false;
  if (h.alive) {
    emitSound(sim, 'sfx_spear_throw');
    p.x = h.x;
    p.y = h.y;
    const dx = p.targetX - p.x, dy = p.targetY - p.y, len = Math.hypot(dx, dy) || 1;
    const speed = sim.tuning.combat.throwing.speedTilesPerSec;
    p.vx = dx / len * speed;
    p.vy = dy / len * speed;
  }
  return true;
}

export function landSpear(sim, p, hooks) {
  const T = sim.tuning, h = agentFor(sim, p.ownerId);
  const target = sim.world.animals.find(a => a.id === p.targetId && a.alive);
  const spearDamage = p.hit && target ? animalReceiveDamage(sim, target, p.dmg) : null;
  if (p.hit && target && spearDamage !== null) {
    p.dmg = spearDamage;
    target.hp -= p.dmg;
    provokeAnimal(sim, target, h);
    addHitFx(sim, target, p.weapon, p.dmg);
    if (target.hp <= 0) {
      hooks.grantAnimalKill(sim, target, p.weapon, 0, true);
      if (h.action?.type === 'hunt' && h.action.targetId === target.id) h.action = null;
    } else {
      const def = T.animals[target.kind];
      if (def.behavior === 'prey') target.state = 'flee';
      else if (def.attack > 0) target.state = 'hunt';
      observe(sim, p.weapon, 'vs', target.kind, true, 0.35);
      checkWolfRetreat(sim, target, p.weapon);
    }
  } else if (target) {
    observe(sim, p.weapon, 'vs', target.kind, false, -0.1);
  }
  if (p.durability > 0) dropRecoverable(sim, p.weapon, p.x, p.y, { durability: p.durability, thrown: true, material: p.material || equippedMaterial(h, p.weapon, h) });
  else {
    log(sim, 'The thrown spear broke on impact.', 'craft');
    h.toolBroke = p.weapon;
  }
}

export function defensiveStrike(sim, target, hooks, agent = sim.human) {
  const T = sim.tuning, C = T.combat, h = agent;
  if (h.actionCooldown > 0 || !target?.alive) return false;
  const id = chooseWeapon(h, h.memory, T, { melee: true });
  const w = weaponDef(T, id);
  const d = dist(h.x, h.y, target.x, target.y);
  if (d > w.reach) return false;
  const sw = beginSwing(sim, id, target, h);
  const def = T.animals[target.kind];
  const hitChance = clamp(0.58 + (w.hitBonus || 0) + ((h.stats.speed ?? 5) - 5) * 0.012, 0.3, 0.96);
  h.combatStats ||= {};
  h.combatStats.defensiveStrikes = (h.combatStats.defensiveStrikes || 0) + 1;
  let received = null;
  if (sim.rng.chance(hitChance)) {
    let dmg = Math.round((h.stats.baseAttack + w.damage) * sim.rng.range(0.85, 1.2));
    dmg = Math.max(1, Math.round(dmg * (C.pressure?.defensiveDamageMult ?? 1)));
    if (sw.exhausted) dmg = Math.max(1, Math.round(dmg * 0.7));
    received = animalReceiveDamage(sim, target, dmg);
  }
  if (received !== null) {
    const dmg = received;
    target.hp -= dmg;
    provokeAnimal(sim, target, h);
    addHitFx(sim, target, id, dmg);
    learnWeaponFit(sim, id, target, true, dmg, h);
    if (id !== 'barehanded' && WEAR_TOOLS.includes(id)) wearTool(sim, id, C.swing.meleeWear, h);
    if (target.hp <= 0) {
      hooks.grantAnimalKill(sim, target, id, 0, true, h);
      // Don't start skinning while other predators are close.
      if (nearbyThreats(sim, C.decision.engageRadius).length && h.action?.type === 'skin') h.action = null;
      return true;
    }
    observe(sim, id, 'vs', target.kind, true, C.learning.hitValue);
    holdAtBay(sim, target, id, h);
    if (!checkWolfRetreat(sim, target, id, h)) {
      if (def.attack > 0) target.state = 'hunt';
    }
  } else {
    observe(sim, id, 'vs', target.kind, false, C.learning.missValue);
    learnWeaponFit(sim, id, target, false, 0, h);
  }
  return true;
}

export function executeFight(sim, dt, hooks, agent = sim.human) {
  const T = sim.tuning, C = T.combat, h = agent, act = h.action;
  const target = sim.world.animals.find(a => a.id === act.targetId && a.alive);
  if (!target || !isThreat(sim, target)) {
    endCombat(sim, h);
    if (h.poseTimer <= 0) h.pose = 'idle';
    return;
  }
  const id = chooseWeapon(h, h.memory, T, { melee: true });
  const w = weaponDef(T, id);
  const d = dist(h.x, h.y, target.x, target.y);
  act.targetPos = { x: target.x, y: target.y };

  if (d > w.reach) {
    if (C.throwing.defend && canThrow(sim, target, id, h)) {
      throwSpear(sim, target, id, h);
      return;
    }
    // After throwing, wait briefly for the spear to land.
    if (sim.world.projectiles.some(p => p.kind === 'spear' && (p.ownerId == null || p.ownerId === h.id))) {
      if (h.poseTimer <= 0) h.pose = 'idle';
      return;
    }
    if (id === 'barehanded' && h.recoverables?.length) {
      const spear = sim.world.items.find(it => h.recoverables.includes(it.id) && T.combat.weapons[it.kind]?.throwable);
      if (spear && dist(h.x, h.y, spear.x, spear.y) < 3 && d > 1.3) {
        hooks.moveToward(sim, spear.x, spear.y, dt, 1.15, h);
        return;
      }
    }
    // Hold ground briefly if the predator is approaching into spear range.
    if (w.type === 'spear' && d <= w.reach + 0.8 && (target.state === 'hunt' || target.state === 'attack')) {
      faceToward(h, target);
      if (h.poseTimer <= 0) h.pose = 'idle';
      return;
    }
    hooks.moveToward(sim, target.x, target.y, dt, 1.1, h);
    return;
  }
  faceToward(h, target);
  if (h.actionCooldown > 0) {
    if (h.poseTimer <= 0) h.pose = 'idle';
    return;
  }
  defensiveStrike(sim, target, hooks, h);
}

// Breadth-first search over reachable tiles, with a further lookahead to reject dead ends.
export function smartFleeSpot(sim, act, agent = sim.human) {
  const T = sim.tuning, F = T.combat.flee, h = agent, world = sim.world;
  const threat = world.animals.find(a => a.id === act.targetId && a.alive);
  const tx = threat ? threat.x : act.targetPos.x;
  const ty = threat ? threat.y : act.targetPos.y;

  const cache = h.fleeCache;
  if (cache && cache.threatId === act.targetId) {
    const age = sim.tick - cache.tick;
    const threatStable = cache.tx !== undefined && Math.abs(tx - cache.tx) <= 1 && Math.abs(ty - cache.ty) <= 1
      && Math.hypot(tx - cache.tx, ty - cache.ty) <= 1;
    const extended = F.stableCacheTicks ?? F.cacheTicks;
    if (age < F.cacheTicks || (threatStable && age < extended)) {
      if (!cache.spot) return null;
      if (dist(h.x, h.y, cache.spot.x, cache.spot.y) > 0.6 && humanCanStand(sim, Math.floor(cache.spot.x), Math.floor(cache.spot.y))) {
        // Invalidate if the threat has moved into the escape route.
        if (dist(cache.spot.x, cache.spot.y, tx, ty) > dist(h.x, h.y, tx, ty) - 0.5) return cache.spot;
      }
    }
  }

  const threats = nearbyThreats(sim, F.searchRadiusTiles + 2);
  if (threat && !threats.includes(threat)) threats.push(threat);
  const threatPts = threats.length ? threats : [{ x: tx, y: ty }];

  const hx = Math.floor(h.x), hy = Math.floor(h.y);
  const R = F.searchRadiusTiles, L = F.lookaheadTiles;
  const B = R + L;
  const size = B * 2 + 1;
  const ox = hx - B, oy = hy - B;
  const total = size * size;
  const open = new Uint8Array(total);
  const camp = world.camp;
  const walls = new Set();
  if (camp?.walls) for (const w of camp.walls) {
    if (w.state !== 'broken') walls.add(w.tx + ',' + w.ty);
  }
  const blockingWalls = new Set();
  if (camp?.walls) for (const w of camp.walls) {
    if (wallBlocksHuman(sim, w.tx, w.ty)) blockingWalls.add(w.ty * world.width + w.tx);
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const wx = ox + x, wy = oy + y;
      if (wx < 0 || wy < 0 || wx >= world.width || wy >= world.height) continue;
      open[y * size + x] = isWalkable(world, wx, wy) && !blockingWalls.has(wy * world.width + wx) ? 1 : 0;
    }
  }

  const steps = new Int16Array(total).fill(-1);
  const danger = new Float32Array(total);
  const nearest = new Float64Array(total);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  const start = B * size + B;
  steps[start] = 0;
  queue[tail++] = start;
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % size, cy = (cur / size) | 0;
    for (let k = 0; k < 4; k++) {
      const nx = cx + dirs[k][0], ny = cy + dirs[k][1];
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const ni = ny * size + nx;
      if (!open[ni] || steps[ni] >= 0) continue;
      const wx = ox + nx + 0.5, wy = oy + ny + 0.5;
      let near2 = Infinity;
      for (let j = 0; j < threatPts.length; j++) {
        const t = threatPts[j];
        const dx = wx - t.x, dy = wy - t.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < near2) near2 = d2;
      }
      const near = Math.sqrt(near2);
      steps[ni] = steps[cur] + 1;
      nearest[ni] = near;
      danger[ni] = danger[cur] + (near < 1.5 ? (1.5 - near) : 0);
      queue[tail++] = ni;
    }
  }

  const hereSafety = Math.min(...threatPts.map(t => Math.hypot(h.x - t.x, h.y - t.y)));
  const fires = (world.fires || []).filter(f => f.ttl > 0 && dist(h.x, h.y, f.x, f.y) <= F.refugeRadius);
  const campOk = camp && dist(h.x, h.y, camp.x, camp.y) <= F.refugeRadius;
  const campHere = campOk ? dist(h.x, h.y, camp.x, camp.y) : 0;

  const candidates = [];
  for (let q = 1; q < tail; q++) {
    const i = queue[q];
    const x = i % size, y = (i / size) | 0;
    const wx = ox + x, wy = oy + y;
    const cx = wx + 0.5, cy = wy + 0.5;
    const fromSelf = Math.hypot(cx - h.x, cy - h.y);
    if (fromSelf > R + 0.5 || fromSelf < 1) continue;
    // Sample every other tile, plus refuge tiles, to keep scoring cheap.
    const sampled = ((wx + wy) & 1) === 0;
    if (!sampled) continue;

    const safety = nearest[i];
    if (safety < hereSafety + F.minSafetyGain) continue;

    let score = safety - fromSelf * F.travelWeight - danger[i] * F.pathDangerWeight;
    const ex = Math.min(wx, world.width - 1 - wx);
    const ey = Math.min(wy, world.height - 1 - wy);
    const edge = Math.min(ex, ey);
    if (edge < F.edgeMarginTiles) score -= (F.edgeMarginTiles - edge) * F.edgePenalty;
    if (ex < F.edgeMarginTiles + 2 && ey < F.edgeMarginTiles + 2) {
      score -= F.cornerPenalty * (1 - Math.max(ex, ey) / (F.edgeMarginTiles + 2));
    }

    if (campOk) {
      const cd = Math.hypot(cx - camp.x, cy - camp.y);
      score += F.campWeight * clamp((campHere - cd) / R, -1, 1);
      if (cd <= (T.camp?.radius ?? 3.4)) score += F.campWeight * 0.5;
    }
    for (const f of fires) {
      const fd = Math.hypot(cx - f.x, cy - f.y);
      if (fd <= T.combat.fire.fireRadius) { score += F.fireWeight; break; }
      const before = Math.hypot(h.x - f.x, h.y - f.y);
      if (before > fd) score += F.fireWeight * 0.15 * (before - fd) / R;
    }
    if (walls.size && camp) {
      // Prefer the camp side of a wall, with the wall between him and the predator.
      let nearWall = false;
      for (let ax = -1; ax <= 1 && !nearWall; ax++) for (let ay = -1; ay <= 1; ay++) {
        if (walls.has((wx + ax) + ',' + (wy + ay))) { nearWall = true; break; }
      }
      if (nearWall) {
        const inside = Math.hypot(cx - camp.x, cy - camp.y) <= (T.camp?.radius ?? 3.4);
        score += inside ? F.wallWeight : F.wallWeight * 0.25;
      }
    }
    candidates.push({ i, x: cx, y: cy, score });
  }

  candidates.sort((a, b) => b.score - a.score);
  let best = null, bestScore = -Infinity;
  const seen = new Int32Array(total);
  let stamp = 0;
  const limit = Math.min(candidates.length, 40);
  for (let c = 0; c < limit; c++) {
    const cand = candidates[c];
    if (cand.score <= bestScore) break;
    // Look ahead: count reachable tiles beyond this spot that also increase distance from threats.
    stamp++;
    let qh = 0, qt = 0;
    const local = [cand.i];
    const depth = [0];
    seen[cand.i] = stamp;
    qt = 1;
    let exits = 0;
    while (qh < qt) {
      const cur = local[qh], dep = depth[qh];
      qh++;
      if (dep >= L) continue;
      const x = cur % size, y = (cur / size) | 0;
      for (let k = 0; k < 4; k++) {
        const nx = x + dirs[k][0], ny = y + dirs[k][1];
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const ni = ny * size + nx;
        if (!open[ni] || seen[ni] === stamp) continue;
        seen[ni] = stamp;
        let safe;
        if (steps[ni] > 0) safe = nearest[ni] >= 1.5;
        else {
          const wx = ox + nx + 0.5, wy = oy + ny + 0.5;
          safe = true;
          for (const t of threatPts) {
            if (Math.hypot(wx - t.x, wy - t.y) < 1.5) { safe = false; break; }
          }
        }
        if (!safe) continue;
        local.push(ni); depth.push(dep + 1); qt++;
        if (dep + 1 === L) exits++;
      }
      // Further exploration cannot change the score once the maximum bonus is reached.
      if (exits >= 13 && local.length - 1 >= F.minEscapeArea) break;
    }
    let score = cand.score;
    const area = local.length - 1;
    if (area < F.minEscapeArea || exits === 0) score -= F.deadEndPenalty;
    else score += Math.min(1.5, exits * 0.12);
    if (score > bestScore) { bestScore = score; best = { x: cand.x, y: cand.y }; }
  }

  h.fleeCache = { tick: sim.tick, threatId: act.targetId, spot: best, tx, ty };
  return best;
}

export function dodgeChance(h, T) {
  const D = T.combat?.dodge;
  if (!D || !D.enabled) return 0;
  let chance = D.baseChance + (h.stats.speed ?? 5) * D.perSpeedPoint;
  if (h.needs.stamina < D.lowStaminaBelow) chance -= D.lowStaminaPenalty;
  return clamp(chance, 0, D.cap);
}

// Called when an animal attack would otherwise land.
export function tryDodge(sim, animal, agent = sim.human) {
  const T = sim.tuning, h = agent;
  const D = T.combat?.dodge;
  if (!D || !D.enabled) return false;
  h.combatStats ||= {};
  h.combatStats.incomingAttacks = (h.combatStats.incomingAttacks || 0) + 1;
  if (!sim.rng.chance(dodgeChance(h, T))) return false;
  h.combatStats.dodges = (h.combatStats.dodges || 0) + 1;
  h.dodgeTick = sim.tick;
  h.dodgeDir = h.x < animal.x ? -1 : 1;
  h.dodgeFacing = faceToward(h, animal);
  h.dodgeX = h.x;
  h.dodgeY = h.y;
  const ax = h.x - animal.x, ay = h.y - animal.y, al = Math.hypot(ax, ay) || 1;
  // Sidestep perpendicular to the attacker, choosing a walkable side.
  let vx = -ay / al, vy = ax / al;
  if (!al || (ax === 0 && ay === 0)) { vx = h.dodgeDir; vy = 0; }
  if (!humanCanStand(sim, Math.floor(h.x + vx * 0.4), Math.floor(h.y + vy * 0.4))) { vx = -vx; vy = -vy; }
  h.dodgeVX = vx;
  h.dodgeVY = vy;
  sim.popups.push({ x: h.x, y: h.y - 0.8, text: 'Dodge!', color: '#bfe6ff', ttl: 20 });
  log(sim, 'Dodged the ' + T.animals[animal.kind].label.toLowerCase() + "'s attack.", 'info');
  emitSound(sim, 'sfx_dodge');
  return true;
}
