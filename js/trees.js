// Persistent tree health. All balance numbers live in data/tuning.json -> trees.
import { TILE, BIOME } from './world.js';
import { isReservedByOther, reservationKey } from './coop.js';

export function treesEnabled(sim) {
  return Boolean(sim.tuning.trees && sim.tuning.trees.enabled !== false);
}

export function treeKind(w, idx) {
  if (w.props?.[idx] === 'thicket') return 'thicket';
  return w.biomes?.[idx] === BIOME.UPLANDS ? 'pine' : 'tree';
}

export function treeSize(sim, idx) {
  const C = sim.tuning.trees;
  const w = sim.world;
  const x = idx % w.width, y = Math.floor(idx / w.width);
  // Deterministic per-tree size; does not consume the simulation RNG.
  let n = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ Math.imul((sim.seed || 0) + 1, 2246822519);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = (n ^ (n >>> 16)) >>> 0;
  const roll = (n % 1000) / 1000;
  return roll < C.smallSizeChance ? 'small' : roll < C.smallSizeChance + C.mediumSizeChance ? 'medium' : 'large';
}

export function treeMaxHp(sim, idx) {
  const C = sim.tuning.trees;
  const hp = C.hp[treeKind(sim.world, idx)] ?? C.hp.tree;
  return hp[treeSize(sim, idx)];
}

export function chopDamage(sim, h, axeId) {
  const C = sim.tuning.trees;
  const base = C.damage[axeId] ?? C.damage.axe;
  const level = h.skills?.woodcutting?.level || 0;
  return base * (1 + level * C.skillDamagePerLevel);
}

export function damagedTree(sim, tx, ty) {
  const w = sim.world;
  if (!w.treeHealth || tx < 0 || ty < 0 || tx >= w.width || ty >= w.height) return null;
  const idx = ty * w.width + tx;
  const t = w.treeHealth[idx];
  return t && w.tiles[idx] === TILE.TREE && t.hp > 0 && t.hp < t.maxHp ? t : null;
}

export function hitTree(sim, idx, h, axeId) {
  const w = sim.world, C = sim.tuning.trees;
  w.treeHealth ||= {};
  let t = w.treeHealth[idx];
  if (!t) {
    const maxHp = treeMaxHp(sim, idx);
    t = w.treeHealth[idx] = {
      idx, tx: idx % w.width, ty: Math.floor(idx / w.width),
      hp: maxHp, maxHp, hits: 0, size: treeSize(sim, idx), tick: sim.tick
    };
  }
  const before = t.hp;
  let hp = Math.max(0, before - chopDamage(sim, h, axeId));
  if (hp < 1e-9) hp = 0;
  t.hp = hp;
  t.hits += 1;
  t.tick = sim.tick;
  const fraction = (before - hp) / t.maxHp;
  const final = hp <= 0;
  if (final) delete w.treeHealth[idx];
  else {
    w.treeShakes ||= [];
    w.treeShakes = w.treeShakes.filter(s => s.idx !== idx);
    w.treeShakes.push({ idx, tx: t.tx, ty: t.ty, kind: treeKind(w, idx), left: h.facing === 'left', tick: sim.tick });
  }
  return { final, fraction };
}

function available(sim, t, h) {
  return Boolean(t && !isReservedByOther(sim, 'tree:' + t.tx + ',' + t.ty, h));
}

// Prefer the tree this hunter is already working on, then the nearest damaged tree
// within a reasonable detour. A damaged tree is free for either hunter once released.
export function preferredDamagedTree(sim, h, nearestDist = Infinity, fuel = false) {
  const w = sim.world, C = sim.tuning.trees;
  if (!treesEnabled(sim) || !w.treeHealth) return null;
  const allowed = (t) => {
    if (!available(sim, t, h)) return false;
    if (fuel) {
      const c = w.camp;
      if (!c) return false;
      const r = sim.tuning.fuelRun?.safeRadius ?? 9;
      if (Math.hypot(t.tx + 0.5 - c.x, t.ty + 0.5 - c.y) > r) return false;
    }
    return true;
  };
  const a = h.action;
  if (a?.type === 'chop' && a.targetPos) {
    const cur = damagedTree(sim, a.treeTx ?? Math.floor(a.targetPos.x), a.treeTy ?? Math.floor(a.targetPos.y));
    if (cur && allowed(cur) && Math.hypot(cur.tx + .5 - h.x, cur.ty + .5 - h.y) <= C.returnRadius) return cur;
  }
  let best = null, bestD = Infinity;
  for (const raw of Object.values(w.treeHealth)) {
    const t = damagedTree(sim, raw.tx, raw.ty);
    if (!t || !allowed(t)) continue;
    const d = Math.hypot(t.tx + .5 - h.x, t.ty + .5 - h.y);
    if (d > C.returnRadius) continue;
    if (d > nearestDist + C.damagedTreeDetourTiles) continue;
    if (d < bestD) { best = t; bestD = d; }
  }
  return best;
}

// Keep any chopping decision (AI, planner, fuel run or resumed commitment) on a damaged tree.
export function keepDamagedTree(sim, decided, h, inputs, trace) {
  if (!treesEnabled(sim) || !decided || decided.type !== 'chop' || !decided.targetPos) return decided;
  const tx = decided.treeTx ?? Math.floor(decided.targetPos.x);
  const ty = decided.treeTy ?? Math.floor(decided.targetPos.y);
  const w = sim.world;
  const targetKey = reservationKey(decided);
  const targetReserved = isReservedByOther(sim, targetKey, h);
  const own = damagedTree(sim, tx, ty);
  if (own && !targetReserved) {
    // Already on a damaged tree: only switch if the hunter was mid-way through another one.
    const a = h.action;
    const cur = a?.type === 'chop' && a.targetPos
      ? damagedTree(sim, a.treeTx ?? Math.floor(a.targetPos.x), a.treeTy ?? Math.floor(a.targetPos.y)) : null;
    if (!cur || cur === own) return decided;
  }
  let d = Infinity;
  // Distance to the originally chosen tree is the detour baseline.
  if (!targetReserved && w.tiles[ty * w.width + tx] === TILE.TREE) d = Math.hypot(tx + .5 - h.x, ty + .5 - h.y);
  else if (inputs?.nearestTree) d = inputs.nearestTree.dist;

  let pref = preferredDamagedTree(sim, h, d, Boolean(decided.fuelRun));
  if (pref && decided.fuelRun) {
    const P = sim.tuning.ai.path || {};
    const r = P.hardBlockRadiusTiles ?? 3.2;
    const danger = w.animals.some(an => {
      if (!an.alive || an.retreatingUntil > sim.tick) return false;
      const def = sim.tuning.animals[an.kind];
      return def && def.attack > 0 && def.behavior !== 'prey' && Math.hypot(an.x - (pref.tx + .5), an.y - (pref.ty + .5)) < r;
    });
    if (danger) pref = null;
  }
  if (!pref && (targetReserved || w.tiles[ty * w.width + tx] !== TILE.TREE) && !decided.fuelRun && decided.treeTx !== undefined) {
    pref = inputs?.nearestTree || null;
  }
  if (!pref || (pref.tx === tx && pref.ty === ty)) return decided;
  if (trace) trace.commitment = { ...(trace.commitment || {}), tree: 'finish damaged tree' };
  return { ...decided, treeTx: pref.tx, treeTy: pref.ty, targetPos: { x: pref.tx + .5, y: pref.ty + .5 } };
}
