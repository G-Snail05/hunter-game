// Per-species animal combat stats and seeded individual variation.
import { createRng } from './rng.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round2 = v => Math.round(v * 100) / 100;

// Every bracket in tuning is [minimum, maximum].
export const ANIMAL_STAT_KEYS = ['damage', 'reach', 'attackIntervalTicks', 'moveSpeed', 'health', 'toughness', 'dodgeChance', 'retaliationChance'];
const INVERSE = new Set(['attackIntervalTicks', 'dodgeChance']);

export function rollAnimalCombat(world, a, def) {
  const cfg = def.combat;
  if (!world.animalStatsEnabled || !cfg) return;
  const seed = ((world.animalStatsSeed ^ Math.imul(a.id, 0x9e3779b1)) >>> 0);
  const roll = createRng(seed).next();
  const V = world.animalVariation || {};
  const c = { roll: Math.round(roll * 1000) / 1000 };
  for (const key of ANIMAL_STAT_KEYS) {
    const range = cfg[key];
    if (!range) continue;
    const f = INVERSE.has(key) ? 1 - c.roll : c.roll;
    const v = range[0] + (range[1] - range[0]) * f;
    c[key] = key === 'health' || key === 'attackIntervalTicks' ? Math.round(v) : round2(v);
  }
  c.variant = c.roll <= (V.smallBelow ?? 0.33) ? 'small' : c.roll >= (V.largeAbove ?? 0.67) ? 'large' : 'average';
  const scales = V.spriteScale || [0.82, 1.22];
  c.spriteScale = round2(scales[0] + (scales[1] - scales[0]) * c.roll);
  a.combat = c;
  a.hp = c.health;
  a.maxHp = c.health;
}

export function animalName(a, def) {
  const label = def?.label || a.kind;
  if (a.combat?.variant === 'large') return 'Large ' + label.toLowerCase();
  if (a.combat?.variant === 'small') return 'Small ' + label.toLowerCase();
  return label;
}

// Returns damage after the animal's dodge and toughness, or null if it dodged.
export function animalReceiveDamage(sim, a, dmg) {
  const c = sim.tuning.combat?.enabled ? a.combat : null;
  if (!c) return dmg;
  if (c.dodgeChance > 0 && sim.rng.chance(c.dodgeChance)) {
    if (sim.popups.length < 30) {
      sim.popups.push({ x: a.x, y: a.y - 0.8, text: 'Evaded', color: '#e6e0f0', ttl: 16 });
    }
    return null;
  }
  if (c.toughness > 0 && dmg > 0) return Math.max(1, Math.round(dmg * (1 - c.toughness)));
  return dmg;
}

export function provokeAnimal(sim, a, agent = sim.human) {
  const cfg = sim.tuning.animals[a.kind]?.combat;
  if (!sim.tuning.combat?.enabled || !a.combat || !cfg?.charge || a.hp <= 0) return;
  if (!(a.chargeUntil > sim.tick)) {
    a.chargeReady = true;
  }
  a.chargeUntil = sim.tick + cfg.charge.durationTicks;
  a.state = 'hunt';
  a.targetX = agent.x;
  a.targetY = agent.y;
}

// Retaliation depends on the animal's own reach and aggression versus the weapon's reach.
export function retaliationChance(sim, a, weaponReach, distance) {
  const c = a.combat;
  const R = sim.tuning.combat.retaliation;
  const advantage = weaponReach - c.reach;
  let chance = c.retaliationChance - advantage * R.perReachDifference;
  if (distance > c.reach) chance -= R.outOfReachPenalty;
  return clamp(chance, R.minChance, R.maxChance);
}
