// Stage 4 gameplay: opening caves, mining, and the camp workshop.
import { emitSound, craftSound } from './audio.js';
import {
  initCaves, currentCave, cavePath, caveWalkable, caveTile, hasLitTorch, isDaylit, caveLabel, DIRS4
} from './caves.js';
import { isWalkable, nearestWalkableTile, findPath, biomeAt } from './world.js';
import { bestTool, wearTool, noteToolMade } from './tools.js';
import { carryWeight, carryCapacity, canCarry } from './camp2.js';
import { markSeen, recordDiscovery, recordObservation } from './memory.js';
import { recipeUnlocked, stageLevel } from './stages.js';

export const MINERALS = ['coal', 'iron_ore', 'obsidian', 'obsidian_shards', 'iron_ingot', 'spear_tip_iron'];
const FORGES = ['pickaxe_iron', 'axe_iron', 'spear_tip_iron', 'knife_iron', 'hammer_iron'];

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const count = (o, k) => Number(o?.[k] || 0);


let activeAgent = null;
function ag(sim) { return activeAgent || sim.human; }
function withAgent(sim, agent, fn) {
  const prev = activeAgent;
  activeAgent = agent || ag(sim);
  try { return fn(activeAgent); }
  finally { activeAgent = prev; }
}

function log(sim, text, kind = 'info') {
  sim.log.unshift({ tick: sim.tick, day: sim.day, text, kind });
  const limit = sim.tuning.sim.logHistoryLimit || 80;
  if (sim.log.length > limit) sim.log.length = limit;
}
function popup(sim, text, color = '#ffe58f') {
  sim.popups.push({ x: ag(sim).x, y: ag(sim).y - .8, text, color, ttl: 28 });
}
function label(sim, id) {
  return sim.tuning.items[id]?.label || sim.tuning.recipes[id]?.label || id;
}
function observe(sim, subject, relation, object) {
  recordObservation(ag(sim).memory, {
    subject, relation, object, success: true, value: .9,
    tick: sim.tick, intelligence: ag(sim).stats.intelligence, tuning: sim.tuning
  });
}
function fx(sim, base, x, y, fps, frames, cave = ag(sim).caveIndex ?? null) {
  sim.world.caveFx ||= [];
  sim.world.caveFx.push({ base, x, y, fps, frames, start: sim.tick, cave });
}
function face(h, x, y) {
  const dx = x - h.x, dy = y - h.y;
  if (Math.abs(dx) > .01) {
    h.facing = dx < 0 ? 'left' : 'right';
    h.horizontalFacing = h.facing;
  } else if (Math.abs(dy) > .01) h.facing = dy < 0 ? 'up' : 'down';
}

export function ensureCaves(sim) {
  if (!sim.world.caves) initCaves(sim);
  return sim.world.caves;
}

export function caveFront(sim, index) {
  const m = sim.world.caveMouths?.[index];
  if (!m) return null;
  for (const dx of [0, 1]) {
    if (isWalkable(sim.world, m.tx + dx, m.ty + 1)) return { x: m.tx + dx + .5, y: m.ty + 1 + .5 };
  }
  const p = nearestWalkableTile(sim.world, m.tx, m.ty + 1, 4);
  return p ? { x: p.x + .5, y: p.y + .5 } : { x: m.tx + .5, y: m.ty + 1.5 };
}

// One axe strike against the boards. Returns true if the strike landed.
export function chopCaveMouth(sim, index, agent = null) {
  return withAgent(sim, agent, () => {
  ensureCaves(sim);
  const h = ag(sim), m = sim.world.caveMouths[index];
  if (!m || m.state === 'open') return false;
  const axe = bestTool(h.inventory, 'axe');
  if (!axe) return false;
  const front = caveFront(sim, index);
  if (dist(h, front) > 1.8 && Math.hypot(h.x - m.x, h.y - m.y) > 2.2) return false;
  m.plankHp = Math.max(0, (m.plankHp ?? sim.tuning.caves.plankHp) - 1);
  const max = sim.tuning.caves.plankHp;
  h.pose = 'chop';
  h.poseTimer = 8;
  h.facing = 'up';
  fx(sim, 'fx_plank_break', m.tx + 1, m.ty + .35, 10, 4, null);
  emitSound(sim, 'sfx_plank_break');
  wearTool(sim, axe, 1, ag(sim));
  h.needs.stamina = Math.max(0, h.needs.stamina - 2);
  markSeen(ag(sim).memory, 'places', 'cave_mouth', sim.tick);
  if (m.plankHp <= 0) {
    m.state = 'open';
    const cave = sim.world.caves[index];
    if (!ag(sim).memory.discoveries.cave_first_opened) {
      recordDiscovery(ag(sim).memory, 'cave_first_opened', 'Opened a boarded cave', sim.tick, sim.day);
      emitSound(sim, 'sfx_discovery');
      cave.items.push({ kind: 'pickaxe_stone', qty: 1, x: cave.entrance.x + 1, y: 3, readyAt: sim.tick });
      sim.world.firstOpenedCave = index;
    }
    recordDiscovery(ag(sim).memory, 'cave_opened_' + index, 'Opened the ' + caveLabel(cave.kind).toLowerCase(), sim.tick, sim.day);
    log(sim, 'Chopped through the boards and opened a ' + caveLabel(cave.kind).toLowerCase() + '!', 'milestone');
    popup(sim, 'Cave opened!', '#ffd166');
    observe(sim, axe, 'chop', 'cave_mouth');
  } else if (m.plankHp <= max / 2) {
    m.state = 'damaged';
  }
  return true;
});
}

export function enterCave(sim, index, agent = null) {
  return withAgent(sim, agent, () => {
  ensureCaves(sim);
  const h = ag(sim), m = sim.world.caveMouths[index];
  if (!m || m.state !== 'open') return false;
  const front = caveFront(sim, index);
  if (dist(h, front) > 1.6) return false;
  const cave = sim.world.caves[index];
  h.caveIndex = index;
  h.x = h.prevX = cave.spawn.x;
  h.y = h.prevY = cave.spawn.y;
  h.path = null;
  h.cavePath = null;
  h.facing = 'down';
  h.inTent = false;
  if (!cave.visited) {
    cave.visited = true;
    log(sim, 'Entered the ' + caveLabel(cave.kind).toLowerCase() + ' for the first time.', 'discovery');
  } else log(sim, 'Entered the ' + caveLabel(cave.kind).toLowerCase() + '.', 'info');
  for (const a of sim.world.animals) {
    if (a.state === 'hunt') { a.state = 'idle'; a.pursueUntil = 0; a.chargeUntil = 0; }
  }
  emitSound(sim, 'sfx_cave_enter');
  discoverCave(sim);
  return true;
});
}

export function exitCave(sim, agent = null) {
  return withAgent(sim, agent, () => {
  const h = ag(sim), cave = currentCave(sim, ag(sim));
  if (!cave) return false;
  const front = caveFront(sim, cave.index);
  h.caveIndex = null;
  h.x = h.prevX = front.x;
  h.y = h.prevY = front.y;
  h.path = null;
  h.cavePath = null;
  h.mineAnim = null;
  h.facing = 'down';
  h.pose = 'idle';
  sim.currentBiome = biomeAt(sim.world, h.x, h.y) || sim.spawnBiome;
  log(sim, 'Came back out of the ' + caveLabel(cave.kind).toLowerCase() + '.', 'info');
  emitSound(sim, 'sfx_cave_exit');
  return true;
});
}

export function lightCaveTorch(sim, agent = null) {
  return withAgent(sim, agent, () => {
  const h = ag(sim);
  if (hasLitTorch(sim, ag(sim))) return true;
  if (count(h.inventory, 'cave_torch') <= 0) return false;
  h.inventory.cave_torch -= 1;
  h.caveTorchTicks = sim.tuning.caves.torchTicks;
  log(sim, 'Lit a torch to see deeper into the cave.', 'info');
  return true;
});
}

export function caveCellAllowed(sim, cave, x, y) {
  if (!caveWalkable(cave, x, y)) return false;
  if (hasLitTorch(sim, ag(sim))) return true;
  return y < cave.deepStartY;
}

export function discoverCave(sim, agent = null) {
  return withAgent(sim, agent, () => {
  const cave = currentCave(sim, ag(sim));
  if (!cave) return;
  const h = ag(sim), mem = ag(sim).memory;
  markSeen(mem, 'places', 'cave_interior', sim.tick);
  markSeen(mem, 'places', 'cave_entrance_inside', sim.tick);
  const r = hasLitTorch(sim, ag(sim)) ? sim.tuning.caves.torchRadius : sim.tuning.caves.daylightRadius;
  for (let y = Math.floor(h.y - r); y <= Math.floor(h.y + r); y++) {
    for (let x = Math.floor(h.x - r); x <= Math.floor(h.x + r); x++) {
      if (Math.hypot(x + .5 - h.x, y + .5 - h.y) > r + .5) continue;
      const t = caveTile(cave, x, y);
      if (t === 'rock') markSeen(mem, 'places', 'cave_wall', sim.tick);
      else if (t === 'water') markSeen(mem, 'places', 'cave_shallow_water', sim.tick);
      else if (t === 'deep') markSeen(mem, 'places', 'cave_deep_water', sim.tick);
      else if (t === 'lava') markSeen(mem, 'places', 'cave_lava', sim.tick);
    }
  }
  for (const d of cave.deposits) {
    if (Math.hypot(d.x + .5 - h.x, d.y + .5 - h.y) <= r + .5) {
      markSeen(mem, 'places', 'cave_' + d.type + (d.wall ? '_wall' : ''), sim.tick);
    }
  }
});
}

export function pickaxeFor(sim, deposit, agent = null) {
  return withAgent(sim, agent, () => {
  const h = ag(sim), C = sim.tuning.caves;
  const need = C.deposits[deposit.type]?.tier || 1;
  for (const id of ['pickaxe_iron', 'pickaxe_stone']) {
    if (count(h.inventory, id) > 0 && C.pickaxes[id].tier >= need) return id;
  }
  return null;
});
}

export function mineStrike(sim, deposit, agent = null) {
  return withAgent(sim, agent, () => {
  const cave = currentCave(sim, ag(sim));
  const h = ag(sim), C = sim.tuning.caves;
  if (!cave || !deposit || !cave.deposits.includes(deposit) || deposit.state === 'depleted') return false;
  const pick = pickaxeFor(sim, deposit);
  if (!pick) return false;
  const hx = Math.floor(h.x), hy = Math.floor(h.y);
  if (Math.abs(hx - deposit.x) + Math.abs(hy - deposit.y) > 1) return false;
  const def = C.deposits[deposit.type];
  const total = deposit.type === 'coal' ? 2 : 4;
  deposit.hits = (deposit.hits || 0) + 1;
  const ix = deposit.x + .5, iy = deposit.y + .5;
  fx(sim, 'fx_mine_spark', ix, iy, 12, 4);
  emitSound(sim, deposit.type === 'obsidian' ? 'sfx_mine_obsidian' : 'sfx_mine_rock');
  fx(sim, 'fx_mine_chips_' + deposit.type, ix, iy, 10, 4);
  h.needs.stamina = Math.max(0, h.needs.stamina - 1);
  wearTool(sim, pick, C.pickaxes[pick].wear, ag(sim));
  if (deposit.hits >= total) {
    deposit.state = 'depleted';
    const tps = sim.tuning.sim.ticksPerSecond;
    fx(sim, 'fx_ore_pop_' + deposit.type, deposit.x + .5, deposit.y + .85, 8, 3);
    emitSound(sim, 'sfx_ore_pop');
    cave.items.push({
      kind: def.item, qty: def.qty,
      x: deposit.wall ? hx : deposit.x, y: deposit.wall ? hy : deposit.y,
      drawX: deposit.x + .5, drawY: deposit.y + .85,
      readyAt: sim.tick + Math.ceil(3 / 8 * tps)
    });
    observe(sim, pick, 'mine', def.item);
    h.delveStats ||= { mined: 0, smelted: 0, forged: 0, trips: 0 };
    h.delveStats.mined++;
  } else if (deposit.hits >= Math.ceil(total / 2)) {
    deposit.state = 'cracked';
  }
  return true;
});
}

export function collectCaveItem(sim, item, agent = null) {
  return withAgent(sim, agent, () => {
  const cave = currentCave(sim, ag(sim)), h = ag(sim);
  if (!cave || !cave.items.includes(item) || sim.tick < (item.readyAt || 0)) return false;
  if (Math.hypot(h.x - (item.x + .5), h.y - (item.y + .5)) > 1.5) return false;
  const firstPick = item.kind === 'pickaxe_stone' && !ag(sim).memory.discoveries.pickaxe_stone_found;
  if (!firstPick && !canCarry(sim.tuning, h.inventory, item.kind, item.qty)) return false;
  const had = count(h.inventory, item.kind);
  h.inventory[item.kind] = had + item.qty;
  if (firstPick || (!had && item.kind.startsWith('pickaxe'))) noteToolMade(sim, item.kind, ag(sim));
  cave.items.splice(cave.items.indexOf(item), 1);
  emitSound(sim, 'sfx_pickup');
  markSeen(ag(sim).memory, 'items', item.kind, sim.tick);
  popup(sim, '+' + (item.qty > 1 ? item.qty + ' ' : '') + label(sim, item.kind), '#f4d35e');
  if (firstPick) {
    recordDiscovery(ag(sim).memory, 'pickaxe_stone_found', 'Abandoned Stone Pickaxe', sim.tick, sim.day);
    recordDiscovery(ag(sim).memory, 'pickaxe_stone', 'Stone Pickaxe', sim.tick, sim.day);
    log(sim, 'Found an abandoned Stone Pickaxe in the cave. Learned how to craft a Stone Pickaxe!', 'discovery');
    emitSound(sim, 'sfx_discovery');
  }
  return true;
});
}

// ---------- Camp storage and workshop ----------

function stores(camp) {
  if (!camp) return [];
  const out = [];
  if (camp.minerals) out.push(camp.minerals);
  if (camp.basket?.items) out.push(camp.basket.items);
  return out;
}

export function available(sim, kind, agent = null) {
  return withAgent(sim, agent, () => {
  let n = count(ag(sim).inventory, kind);
  for (const s of stores(sim.world.camp)) n += count(s, kind);
  return n;
});
}

export function atCamp(sim, extra = 0, agent = null) {
  return withAgent(sim, agent, () => {
  const c = sim.world.camp;
  return Boolean(c && ag(sim).caveIndex == null && dist(ag(sim), c) <= (sim.tuning.camp?.radius ?? 3.4) + extra);
});
}

export function storeMinerals(sim, agent = null) {
  return withAgent(sim, agent, () => {
  const c = sim.world.camp, h = ag(sim);
  if (!c || !atCamp(sim)) return false;
  c.minerals ||= {};
  let moved = 0;
  for (const k of MINERALS) {
    const n = count(h.inventory, k);
    if (n > 0) {
      c.minerals[k] = count(c.minerals, k) + n;
      h.inventory[k] = 0;
      moved += n;
    }
  }
  // Leave surplus basic materials at camp before another trip if the pack is heavy.
  if (carryWeight(sim.tuning, h.inventory) > carryCapacity(sim.tuning) * .55) {
    for (const k of ['log', 'stone', 'hide', 'stick', 'fibre', 'flint', 'bone', 'fat']) {
      const n = count(h.inventory, k);
      if (n > 2) {
        c.minerals[k] = count(c.minerals, k) + n - 2;
        h.inventory[k] = 2;
        moved += n - 2;
      }
    }
  }
  if (moved && (!h.lastMineralStoreTick || sim.tick - h.lastMineralStoreTick > 200)) {
    log(sim, 'Stored ' + moved + ' materials at camp.', 'camp');
    h.lastMineralStoreTick = sim.tick;
  }
  return moved > 0;
});
}

function optionsFor(recipe) {
  const opts = [recipe.inputs];
  if (recipe.altInputs && (recipe.delve || recipe.category === 'delve' || recipe.id === 'carry_torch' || recipe.id === 'fire_pit_coal')) opts.push(recipe.altInputs);
  for (const o of recipe.moreInputs || []) opts.push(o);
  return opts;
}

export function delveRecipeLock(sim, recipeId, agent = null) {
  return withAgent(sim, agent, () => {
  const r = sim.tuning.recipes[recipeId];
  if (!r) return 'Unknown recipe';
  if (!recipeUnlocked(sim.tuning, stageLevel(sim), recipeId)) return 'Not unlocked at this stage';
  if (r.requiresDiscovery && !ag(sim).memory.discoveries[r.requiresDiscovery]) return 'Find a Stone Pickaxe in a cave first';
  if (r.requiresStructure && !sim.world.camp?.[r.requiresStructure]) return 'Requires ' + label(sim, r.requiresStructure);
  return null;
});
}

export function chooseDelveInputs(sim, recipeId, includeStorage = true, agent = null) {
  return withAgent(sim, agent, () => {
  const r = sim.tuning.recipes[recipeId];
  if (!r) return null;
  const opts = recipeId === 'axe' ? [r.inputs, { stone: 1, stick: 1, fibre: 2 }] : optionsFor(r);
  for (const o of opts) {
    if (Object.entries(o).every(([k, q]) => (includeStorage ? available(sim, k) : count(ag(sim).inventory, k)) >= q)) return o;
  }
  return null;
});
}

function workshopSpot(sim, kind) {
  const c = sim.world.camp, w = sim.world;
  const preferred = kind === 'furnace'
    ? [[-1.5, -.8], [-1.5, .2], [-.5, -1.6], [1.5, -.8], [0, 1.6]]
    : [[1.5, -.8], [1.5, .2], [.5, -1.6], [-1.5, -.8], [0, 1.6]];
  const occupied = [c, c.tent, c.bed, c.basket, c.rack, c.markerPos, c.furnace, c.anvil, c.firePit, ...(c.torches || []), ...w.fires].filter(Boolean);
  const free = p => {
    const tx = Math.floor(p.x), ty = Math.floor(p.y);
    if (!isWalkable(w, tx, ty)) return false;
    if (Math.max(Math.abs(tx - Math.floor(c.x)), Math.abs(ty - Math.floor(c.y))) >= (sim.tuning.camp2?.wallRingRadius ?? 3)) return false;
    return !occupied.some(o => dist(o, p) < .9);
  };
  for (const [dx, dy] of preferred) {
    const p = { x: c.x + dx, y: c.y + dy };
    if (free(p)) return p;
  }
  for (let r = 1; r <= 2; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const p = { x: Math.floor(c.x) + dx + .5, y: Math.floor(c.y) + dy + .5 };
    if (free(p)) return p;
  }
  return { x: c.x + .8, y: c.y + .8 };
}

export function placeWorkshop(sim, recipeId, agent = null) {
  return withAgent(sim, agent, () => {
  const c = sim.world.camp, T = sim.tuning;
  if (!c) return false;
  if (recipeId === 'fire_pit_coal') {
    if (c.firePit) return false;
    const old = sim.world.fires.find(f => dist(f, c) <= (T.camp?.relightRadius ?? 1.6));
    const p = old ? { x: old.x, y: old.y } : { x: c.x, y: c.y };
    if (old) sim.world.fires.splice(sim.world.fires.indexOf(old), 1);
    c.firePit = { ...p };
    const F = T.caves.firePit;
    sim.world.fires.push({
      id: sim.world.nextId++, x: p.x, y: p.y, kind: 'coal_pit', isCampFire: true,
      ttl: F.coalFuelTicks * F.burnMultiplier + (old ? Math.max(0, old.ttl) : 0)
    });
    markSeen(ag(sim).memory, 'places', 'fire', sim.tick);
    emitSound(sim, 'sfx_fire_ignite');
  } else if (recipeId === 'furnace' || recipeId === 'anvil') {
    if (c[recipeId]) return false;
    c[recipeId] = workshopSpot(sim, recipeId);
  } else return false;
  markSeen(ag(sim).memory, 'items', recipeId, sim.tick);
  return true;
});
}

export function fuelFirePit(sim, fuel = null, agent = null) {
  return withAgent(sim, agent, () => {
  const c = sim.world.camp, h = ag(sim), F = sim.tuning.caves.firePit;
  if (!c?.firePit || !atCamp(sim)) return false;
  const choices = fuel ? [fuel] : ['coal', 'stick', 'log'];
  const k = choices.find(id => ['coal', 'stick', 'log'].includes(id) && available(sim, id) > 0);
  if (!k) return false;
  consume(sim, { [k]: 1 });
  const base = k === 'coal' ? F.coalFuelTicks : k === 'log' ? F.woodFuelTicks * 2 : F.woodFuelTicks;
  let fire = sim.world.fires.find(f => f.kind === 'coal_pit' && dist(f, c.firePit) < .5);
  if (!fire) {
    emitSound(sim, 'sfx_fire_ignite');
    fire = { id: sim.world.nextId++, x: c.firePit.x, y: c.firePit.y, kind: 'coal_pit', isCampFire: true, ttl: 0 };
    sim.world.fires.push(fire);
  }
  fire.ttl += base * F.burnMultiplier;
  observe(sim, k, 'fuel', 'fire_pit_coal');
  return true;
});
}

function consume(sim, inputs) {
  const h = ag(sim);
  for (const [k, q] of Object.entries(inputs)) {
    let left = q;
    for (const s of [h.inventory, ...stores(sim.world.camp)]) {
      const take = Math.min(left, count(s, k));
      if (take > 0) { s[k] -= take; left -= take; }
      if (left <= 0) break;
    }
  }
}

export function craftDelve(sim, recipeId, agent = null) {
  return withAgent(sim, agent, () => {
  const r = sim.tuning.recipes[recipeId], h = ag(sim), c = sim.world.camp;
  if (!r || delveRecipeLock(sim, recipeId)) return false;
  if (r.requiresCamp && !atCamp(sim)) return false;
  if (['fire_pit_coal', 'furnace', 'anvil'].includes(recipeId) && c?.[recipeId === 'fire_pit_coal' ? 'firePit' : recipeId]) return false;
  if (recipeId === 'carry_torch' && !atCamp(sim) && !sim.world.fires.some(f => dist(h, f) < 2.5)) {
    // Portable torches can be prepared anywhere, but are best lit later.
  }
  const useStorage = atCamp(sim);
  const inputs = chooseDelveInputs(sim, recipeId, useStorage);
  if (!inputs) return false;
  if (useStorage) consume(sim, inputs);
  else for (const [k, q] of Object.entries(inputs)) h.inventory[k] -= q;

  h.delveStats ||= { mined: 0, smelted: 0, forged: 0, trips: 0 };
  if (String(r.output).endsWith('_placeable')) {
    placeWorkshop(sim, recipeId);
  } else {
    const qty = r.outputCount || 1;
    h.inventory[r.output] = count(h.inventory, r.output) + qty;
    markSeen(ag(sim).memory, 'items', r.output, sim.tick);
    noteToolMade(sim, r.output, ag(sim));
  }
  if (recipeId === 'iron_ingot') h.delveStats.smelted++;
  if (r.requiresStructure === 'anvil') {
    h.delveStats.forged++;
    const hammer = bestTool(h.inventory, 'hammer');
    if (hammer) wearTool(sim, hammer, 1, ag(sim));
  }
  const newlyDiscovered = recordDiscovery(ag(sim).memory, recipeId, r.label, sim.tick, sim.day);
  emitSound(sim, craftSound({ ...r, id: recipeId }));
  if (newlyDiscovered) emitSound(sim, 'sfx_discovery');

  observe(sim, recipeId, recipeId === 'iron_ingot' ? 'smelt' : r.requiresStructure === 'anvil' ? 'forge' : 'craft', '-');
  log(sim, (recipeId === 'iron_ingot' ? 'Smelted an Iron Ingot.' : r.requiresStructure === 'anvil' ? 'Forged ' + r.label + '.' : 'Made ' + r.label + '.'), 'craft');
  popup(sim, r.label, '#f4d35e');
  return true;
});
}

// Decide the next useful workshop recipe, including ones whose basic materials are missing.
export function nextWorkshopGoal(sim, agent = null) {
  return withAgent(sim, agent, () => {
  const c = sim.world.camp, inv = ag(sim).inventory;
  if (!c) return null;
  const a = k => available(sim, k);
  const goals = [];
  if (!c.firePit && a('coal') >= 1) goals.push('fire_pit_coal');
  if (!c.furnace && (a('iron_ore') >= 1 || (a('coal') >= 1 && c.firePit))) goals.push('furnace');
  if (c.furnace && a('iron_ore') >= 1 && a('coal') >= 1) goals.push('iron_ingot');
  if (!c.anvil && a('iron_ingot') >= 2) goals.push('anvil');
  if (c.anvil) {
    if (a('spear_tip_iron') > 0 && !count(inv, 'spear_iron')) goals.push('spear_iron');
    for (const id of FORGES) {
      if (id === 'spear_tip_iron') {
        if (!count(inv, 'spear_iron') && !a('spear_tip_iron')) goals.push(id);
      } else if (!count(inv, id)) goals.push(id);
    }
  }
  if (a('obsidian') > 0 && (!count(inv, 'knife_obsidian') || (count(inv, 'bow') > 0 && a('arrow_obsidian') < 3))) goals.push('obsidian_shards');
  if (a('obsidian_shards') > 0) {
    if (!count(inv, 'knife_obsidian')) goals.push('knife_obsidian');
    if (count(inv, 'bow') > 0 && a('arrow_obsidian') < 3) goals.push('arrows_obsidian');
  }
  if (ag(sim).memory.discoveries.pickaxe_stone_found && !bestTool(inv, 'pickaxe')) goals.push('pickaxe_stone');

  for (const id of goals) {
    if (delveRecipeLock(sim, id)) continue;
    if (chooseDelveInputs(sim, id, true)) return { id, ready: true };
  }
  // Otherwise report a recipe that only lacks ordinary surface materials.
  for (const id of goals) {
    if (delveRecipeLock(sim, id)) continue;
    const r = sim.tuning.recipes[id];
    const opts = optionsFor(r);
    for (const o of opts) {
      const missing = Object.keys(o).filter(k => a(k) < o[k]);
      if (missing.length && missing.every(k => ['stone', 'stick', 'fibre', 'flint', 'feather'].includes(k))) {
        return { id, ready: false, missing: missing[0] };
      }
    }
  }
  return null;
});
}

// ---------- Movement ----------

function caveMove(sim, goal, dt, returning = false) {
  const h = ag(sim), cave = currentCave(sim, ag(sim));
  const hx = Math.floor(h.x), hy = Math.floor(h.y);
  const goals = Array.isArray(goal) ? goal : [goal];
  if (goals.some(g => g.x === hx && g.y === hy)) {
    const g = goals.find(g => g.x === hx && g.y === hy);
    const tx = g.x + .5, ty = g.y + .5;
    const d = Math.hypot(tx - h.x, ty - h.y);
    if (d < .08) { h.cavePath = null; return true; }
    stepCave(sim, tx, ty, dt);
    return Math.hypot(tx - h.x, ty - h.y) < .08;
  }
  const key = goals.map(g => g.x + ',' + g.y).join(';') + (hasLitTorch(sim, ag(sim)) ? ':l' : ':d');
  let p = h.cavePath;
  if (!p || p.key !== key || p.i >= p.nodes.length) {
    const allowed = (x, y) => returning ? caveWalkable(cave, x, y) : caveCellAllowed(sim, cave, x, y);
    const path = restrictedPath(cave, hx, hy, (x, y) => goals.some(g => g.x === x && g.y === y), allowed);
    if (!path) { h.cavePath = null; return null; }
    p = h.cavePath = { key, nodes: path, i: 0 };
  }
  const n = p.nodes[p.i];
  if (!caveWalkable(cave, n.x, n.y)) { h.cavePath = null; return false; }
  if (!returning && !caveCellAllowed(sim, cave, n.x, n.y)) {
    if (!lightCaveTorch(sim)) { h.cavePath = null; return null; }
  }
  stepCave(sim, n.x + .5, n.y + .5, dt);
  if (Math.hypot(h.x - (n.x + .5), h.y - (n.y + .5)) < .001) p.i++;
  return false;
}

function restrictedPath(cave, sx, sy, isGoal, allowed) {
  if (isGoal(sx, sy)) return [];
  const start = sy * cave.width + sx;
  const prev = new Map([[start, -1]]);
  const q = [[sx, sy]];
  for (let i = 0; i < q.length; i++) {
    const [x, y] = q[i];
    for (const [dx, dy] of DIRS4) {
      const nx = x + dx, ny = y + dy, k = ny * cave.width + nx;
      if (prev.has(k) || !allowed(nx, ny)) continue;
      prev.set(k, y * cave.width + x);
      if (isGoal(nx, ny)) {
        const out = [];
        for (let cur = k; cur !== start; cur = prev.get(cur)) out.push({ x: cur % cave.width, y: Math.floor(cur / cave.width) });
        return out.reverse();
      }
      q.push([nx, ny]);
    }
  }
  return null;
}

function stepCave(sim, tx, ty, dt) {
  const h = ag(sim), cave = currentCave(sim, ag(sim));
  const dx = tx - h.x, dy = ty - h.y, d = Math.hypot(dx, dy);
  if (d <= 0) return;
  const tile = caveTile(cave, Math.floor(h.x), Math.floor(h.y));
  const speed = h.stats.moveSpeed * dt * (tile === 'water' ? sim.tuning.caves.wadingSpeed : 1);
  face(h, tx, ty);
  h.pose = 'walk';
  h.mineAnim = null;
  if (speed >= d) { h.x = tx; h.y = ty; }
  else { h.x += dx / d * speed; h.y += dy / d * speed; }
}

export function returnReason(sim, agent = null) {
  return withAgent(sim, agent, () => {
  const h = ag(sim), n = h.needs, C = sim.tuning.caves, R = C.returnNeeds;
  if (n.hunger < R.hunger) return 'hunger';
  if (n.thirst < R.thirst) return 'thirst';
  if (n.sleep < R.sleep) return 'sleep';
  if (n.temp < R.temp) return 'cold';
  if (n.health < Math.min(R.health, h.stats.maxHealth * .45)) return 'health';
  if (n.stamina < 12) return 'stamina';
  if (carryWeight(sim.tuning, h.inventory) >= carryCapacity(sim.tuning) * C.packFullFraction) return 'pack full';
  const cave = currentCave(sim, ag(sim));
  if (cave) {
    const deep = Math.floor(h.y) >= cave.deepStartY;
    if (deep) {
      const path = cavePath(cave, h.x, h.y, exitCells(cave));
      const walk = (path?.length || 0) / Math.max(.1, h.stats.moveSpeed) * sim.tuning.sim.ticksPerSecond;
      const left = Math.max(h.caveTorchTicks || 0, (h.heldTorchUntil || 0) - sim.tick);
      if (left <= walk + 20 && count(h.inventory, 'cave_torch') <= 0) return 'torch';
    }
  }
  return null;
});
}

export function exitCells(cave) {
  return [{ x: cave.entrance.x, y: cave.entrance.y + 1 }, { x: cave.entrance.x + 1, y: cave.entrance.y + 1 }];
}

function setLabel(h, act, text) {
  act.label = text;
  h.thought = text;
}

function beginReturn(sim, act, reason) {
  act.mode = 'leave';
  act.reason = reason;
  ag(sim).cavePath = null;
  ag(sim).mineAnim = null;
  const why = {
    hunger: 'hungry', thirst: 'thirsty', sleep: 'tired', cold: 'cold', health: 'hurt',
    stamina: 'out of breath', 'pack full': 'pack full', torch: 'torch burning low',
    done: 'finished mining', 'no pickaxe': 'no usable pickaxe'
  }[reason] || reason;
  log(sim, 'Heading out of the cave (' + why + ').', 'info');
}

function nearestDeposit(sim, cave) {
  const h = ag(sim);
  let best = null;
  const allowed = (x, y) => caveCellAllowed(sim, cave, x, y);
  for (const d of cave.deposits) {
    if (d.state === 'depleted' || !pickaxeFor(sim, d)) continue;
    const adj = DIRS4.map(([dx, dy]) => ({ x: d.x + dx, y: d.y + dy })).filter(p => allowed(p.x, p.y));
    if (!adj.length) continue;
    const path = restrictedPath(cave, Math.floor(h.x), Math.floor(h.y), (x, y) => adj.some(p => p.x === x && p.y === y), allowed);
    if (!path) continue;
    // Prefer needed resources slightly.
    let score = path.length;
    if (d.type === 'obsidian') score -= 3;
    if (d.type === 'coal' && available(sim, 'coal') < available(sim, 'iron_ore')) score -= 1;
    if (d.type === 'iron' && available(sim, 'iron_ore') < available(sim, 'coal')) score -= 1;
    if (!best || score < best.score) best = { d, adj, score };
  }
  return best;
}

function executeInside(sim, act, dt) {
  const h = ag(sim), cave = currentCave(sim, ag(sim)), C = sim.tuning.caves;

  if (act.mode !== 'leave') {
    let reason = returnReason(sim);
    if (reason === 'torch' && count(h.inventory, 'cave_torch') > 0) {
      h.inventory.cave_torch -= 1;
      h.caveTorchTicks = C.torchTicks;
      log(sim, 'Lit a fresh torch to keep exploring.', 'info');
      reason = null;
    }
    if (reason) beginReturn(sim, act, reason);
    else if (sim.isNight && sim.dayProgress > .78) beginReturn(sim, act, 'sleep');
  }

  if (act.mode === 'leave') {
    setLabel(h, act, 'Leaving the cave');
    const ex = exitCells(cave);
    const res = caveMove(sim, ex, dt, true);
    if (res === true || ex.some(e => e.x === Math.floor(h.x) && e.y === Math.floor(h.y) && Math.hypot(h.x - e.x - .5, h.y - e.y - .5) < .3)) {
      exitCave(sim);
      h.action = { type: 'delve', mode: 'home', label: 'Return to camp', started: sim.tick };
      h.delveStats ||= { mined: 0, smelted: 0, forged: 0, trips: 0 };
      h.delveStats.trips++;
    } else if (res === null) {
      // Should not happen in a connected cave; recover to the surface rather than soft-lock.
      exitCave(sim);
      h.action = null;
    }
    return;
  }

  // Collect dropped ore and the abandoned pickaxe.
  const item = cave.items.find(i => Math.hypot(i.x + .5 - h.x, i.y + .5 - h.y) <= 3.5);
  if (item) {
    if (sim.tick < (item.readyAt || 0)) { h.pose = 'idle'; return; }
    if (collectCaveItem(sim, item)) return;
    if (Math.hypot(h.x - item.x - .5, h.y - item.y - .5) > 1.2) {
      const res = caveMove(sim, { x: item.x, y: item.y }, dt);
      if (res !== null) { setLabel(h, act, 'Picking up ' + label(sim, item.kind)); return; }
    }
    beginReturn(sim, act, 'pack full');
    return;
  }

  if (!bestTool(h.inventory, 'pickaxe')) {
    const pick = cave.items.find(i => i.kind === 'pickaxe_stone');
    if (pick) {
      setLabel(h, act, 'Fetching the abandoned Stone Pickaxe');
      caveMove(sim, { x: pick.x, y: pick.y }, dt);
      return;
    }
    beginReturn(sim, act, 'no pickaxe');
    return;
  }

  // Light a carried torch before venturing beyond the entrance.
  if (!hasLitTorch(sim, ag(sim)) && count(h.inventory, 'cave_torch') > 0) lightCaveTorch(sim);
  if (!hasLitTorch(sim, ag(sim)) && (h.heldTorchUntil || 0) <= sim.tick) {
    // Without a torch, only mine what daylight reaches.
  }

  let d = act.depositId != null ? cave.deposits.find(x => x.id === act.depositId) : null;
  if (!d || d.state === 'depleted' || !pickaxeFor(sim, d)) {
    const next = nearestDeposit(sim, cave);
    if (!next) {
      beginReturn(sim, act, hasLitTorch(sim, ag(sim)) ? 'done' : 'torch');
      return;
    }
    d = next.d;
    act.depositId = d.id;
    act.adj = next.adj;
    h.cavePath = null;
    h.mineAnim = null;
  }

  const hx = Math.floor(h.x), hy = Math.floor(h.y);
  if (Math.abs(hx - d.x) + Math.abs(hy - d.y) !== 1) {
    setLabel(h, act, 'Delving for ' + label(sim, C.deposits[d.type].item).toLowerCase());
    const res = caveMove(sim, act.adj, dt);
    if (res === null) {
      act.depositId = null;
      beginReturn(sim, act, 'torch');
    }
    return;
  }

  const pick = pickaxeFor(sim, d);
  const cycle = C.pickaxes[pick].strikeTicks;
  setLabel(h, act, 'Mining ' + label(sim, C.deposits[d.type].item).toLowerCase());
  if (d.x !== hx) face(h, d.x + .5, h.y);
  else {
    h.facing = d.y < hy ? 'up' : 'down';
    h.horizontalFacing ||= 'right';
  }
  h.pose = 'mine';
  h.poseTimer = 2;
  if (!h.mineAnim || h.mineAnim.depositId !== d.id) {
    h.mineAnim = { depositId: d.id, start: sim.tick, cycle, struck: false };
    return;
  }
  const anim = h.mineAnim;
  const elapsed = sim.tick - anim.start;
  const strikeAt = Math.max(1, Math.round(cycle / 2));
  if (!anim.struck && elapsed >= strikeAt) {
    anim.struck = true;
    mineStrike(sim, d);
  }
  if (elapsed >= cycle - 1) {
    if (d.state === 'depleted') { h.mineAnim = null; act.depositId = null; }
    else h.mineAnim = { depositId: d.id, start: sim.tick + 1, cycle, struck: false };
  }
}

// ---------- Surface AI ----------

function healthy(sim, start = false) {
  const h = ag(sim), n = h.needs;
  if (start) {
    return n.hunger >= 55 && n.thirst >= 55 && n.sleep >= 45 && n.temp >= 42 &&
      n.health >= h.stats.maxHealth * .6 && n.stamina >= 30;
  }
  return n.hunger >= 38 && n.thirst >= 38 && n.sleep >= 30 && n.temp >= 32 &&
    n.health >= h.stats.maxHealth * .45;
}

function danger(sim) {
  const h = ag(sim);
  return sim.world.animals.some(a => {
    if (!a.alive) return false;
    const def = sim.tuning.animals[a.kind];
    return def && def.attack > 0 && (def.behavior === 'predator' || def.behavior === 'territorial') &&
      dist(a, h) < 4.5 && (a.state === 'hunt' || a.pursueUntil > sim.tick || dist(a, h) < 2.5);
  });
}

export function chooseCave(sim, agent = null) {
  return withAgent(sim, agent, () => {
  ensureCaves(sim);
  const h = ag(sim);
  let best = null;
  for (const [i, m] of sim.world.caveMouths.entries()) {
    const cave = sim.world.caves[i];
    if (h.caveAvoid?.[i] > sim.tick) continue;
    const front = caveFront(sim, i);
    const first = !ag(sim).memory.discoveries.pickaxe_stone_found;
    const useful = cave.deposits.filter(d => d.state !== 'depleted' && (first || pickaxeFor(sim, d))).length;
    const hasPick = cave.items.some(i => i.kind === 'pickaxe_stone');
    if (!useful && !hasPick) continue;
    let score = dist(h, front);
    if (hasPick) score -= 100;
    if (first && cave.kind === 'shallow') score -= 30;
    if (!first && count(h.inventory, 'pickaxe_iron') > 0 && cave.deposits.some(d => d.type === 'obsidian' && d.state !== 'depleted')) score -= 20;
    if (!first && !count(h.inventory, 'pickaxe_iron') && cave.kind === 'deep') score += 6;
    if (m.state === 'open') score -= 3;
    if (!best || score < best.score) best = { i, score };
  }
  return best ? best.i : null;
});
}

function groundItem(sim, kind) {
  const h = ag(sim);
  let best = null, bd = Infinity;
  for (const it of sim.world.items) {
    if (it.kind !== kind) continue;
    if (h.delveAvoidItems?.[it.id] > sim.tick) continue;
    const d = dist(h, it);
    if (d < bd) { bd = d; best = it; }
  }
  return best;
}

function newAction(sim, mode, extra = {}) {
  return { type: 'delve', mode, label: extra.label || 'Delve', started: sim.tick, ...extra };
}

function gatherAction(sim, kind) {
  const it = groundItem(sim, kind);
  if (!it) return null;
  return newAction(sim, 'gather', { itemId: it.id, itemKind: kind, label: 'Gather ' + label(sim, kind).toLowerCase() + ' for delving', targetPos: { x: it.x, y: it.y } });
}

function craftAction(sim, id) {
  const r = sim.tuning.recipes[id];
  return newAction(sim, 'craft', { craftId: id, label: (id === 'iron_ingot' ? 'Smelt iron' : r.requiresStructure === 'anvil' ? 'Forge ' + r.label.toLowerCase() : 'Make ' + r.label.toLowerCase()), ticks: 0 });
}

export function chooseDelveAction(sim, agent = null) {
  return withAgent(sim, agent, () => {
  const h = ag(sim), inv = h.inventory, c = sim.world.camp;
  if (stageLevel(sim) < 4 || !sim.tuning.caves) return null;
  ensureCaves(sim);

  // Unload minerals brought back from a cave.
  if (c && MINERALS.some(k => count(inv, k) > 0)) {
    return newAction(sim, 'home', { label: 'Bring cave materials to camp' });
  }

  const work = nextWorkshopGoal(sim);
  if (work?.ready) return craftAction(sim, work.id);

  if (c?.firePit) {
    const lit = sim.world.fires.some(f => f.kind === 'coal_pit' && f.ttl > 0);
    if (!lit && (available(sim, 'coal') > 1 || available(sim, 'stick') > 2)) return newAction(sim, 'fuel', { label: 'Refuel the coal fire pit' });
  }

  if (work && !work.ready) {
    const g = gatherAction(sim, work.missing);
    if (g && canCarry(sim.tuning, inv, work.missing, 1)) return g;
  }

  const suggested = (h.delveSuggestedUntil || 0) > sim.tick;
  if (!suggested && (h.delveCooldownUntil || 0) > sim.tick) return null;
  if (sim.isNight || sim.dayProgress > .68) return null;

  const index = chooseCave(sim);
  if (index == null) return null;
  const m = sim.world.caveMouths[index];

  if (m.state !== 'open' && !bestTool(inv, 'axe')) {
    if (chooseDelveInputs(sim, 'axe', true)) return craftAction(sim, 'axe');
    for (const k of ['stone', 'stick', 'fibre']) {
      const need = k === 'fibre' ? 2 : 1;
      if (available(sim, k) < need) {
        const g = gatherAction(sim, k);
        if (g) return g;
      }
    }
    return null;
  }

  const found = Boolean(ag(sim).memory.discoveries.pickaxe_stone_found);
  if (found && !bestTool(inv, 'pickaxe')) {
    if (chooseDelveInputs(sim, 'pickaxe_stone', true)) return craftAction(sim, 'pickaxe_stone');
    for (const k of ['stone', 'stick', 'fibre']) {
      const need = k === 'stick' ? 1 : 2;
      if (available(sim, k) < need) {
        const g = gatherAction(sim, k);
        if (g) return g;
      }
    }
    return null;
  }

  // Bring a torch for anything beyond the first daylight visit.
  const torchReady = count(inv, 'cave_torch') > 0 || (h.caveTorchTicks || 0) >= 300;
  if (!torchReady) {
    if (chooseDelveInputs(sim, 'carry_torch', true)) return craftAction(sim, 'carry_torch');
    if (found) {
      const k = available(sim, 'stick') < 1 ? 'stick' : 'fibre';
      const g = gatherAction(sim, k);
      if (g) return g;
      return null;
    }
  }

  if (c && carryWeight(sim.tuning, inv) >= carryCapacity(sim.tuning) * .7) {
    return newAction(sim, 'home', { label: 'Unload at camp before delving', forceStore: true });
  }

  return newAction(sim, 'travel', {
    caveIndex: index,
    label: m.state === 'open' ? 'Delve into the ' + caveLabel(sim.world.caves[index].kind).toLowerCase() : 'Investigate a cave entrance',
    targetPos: caveFront(sim, index)
  });
});
}

export function delveReady(sim, agent = null) {
  return withAgent(sim, agent, () => {
  const h = ag(sim);
  return healthy(sim, true) && !danger(sim) && !((h.delveCheckUntil || 0) > sim.tick);
});
}

// Called after the normal decision. Survival and combat keep priority on the surface.
export function controlDelve(sim, agent = null) {
  return withAgent(sim, agent, () => {
  const h = ag(sim);
  if (h.caveIndex != null) {
    if (!h.action || h.action.type !== 'delve' || !['inside', 'leave'].includes(h.action.mode)) {
      h.action = newAction(sim, 'inside', { label: 'Exploring the cave' });
    }
    h.crafting = null;
    return;
  }
  if (stageLevel(sim) < 4 || !sim.tuning.caves) return;

  const cur = h.action;
  const threatened = danger(sim) || cur?.type === 'flee' || cur?.type === 'fight';
  if (cur?.type === 'delve') {
    if (cur.mode === 'home') {
      if (threatened) { h.action = null; h.delveCooldownUntil = sim.tick + 60; }
      return;
    }
    if (threatened || !healthy(sim, false) || (sim.isNight && cur.mode !== 'craft')) {
      h.action = null;
      h.delveCooldownUntil = sim.tick + 80;
      clearWorkshop(sim);
      return;
    }
    if (sim.tick - cur.started > 900) {
      if (cur.mode === 'travel') { h.caveAvoid ||= {}; h.caveAvoid[cur.caveIndex] = sim.tick + 1200; }
      if (cur.mode === 'gather') { h.delveAvoidItems ||= {}; h.delveAvoidItems[cur.itemId] = sim.tick + 1200; }
      h.action = null;
      h.delveCooldownUntil = sim.tick + 100;
      clearWorkshop(sim);
    }
    return;
  }

  if (threatened || h.crafting || !healthy(sim, true)) return;
  if (cur && ['sleep', 'rest', 'eat_item', 'drink', 'drink_waterskin'].includes(cur.type)) return;
  const suggested = (h.delveSuggestedUntil || 0) > sim.tick;
  if ((h.delveCheckUntil || 0) > sim.tick) return;
  // Respect another suggestion the player has made.
  const other = h.plan?.tasks?.some(t => t.suggested && t.kind !== 'delve' && (t.status === 'active' || t.status === 'pending'));
  if (other && !suggested) return;
  if (sim.isNight) {
    // Workshop work is still possible at camp during the evening.
    if (!atCamp(sim) || !nextWorkshopGoal(sim)?.ready) return;
  }
  const next = chooseDelveAction(sim);
  if (next) {
    h.action = next;
    h.path = null;
    h.thought = next.label;
  } else h.delveCheckUntil = sim.tick + 30;
});
}

function clearWorkshop(sim) {
  const c = sim.world.camp;
  if (c?.furnace) c.furnace.smelting = false;
}

function finish(sim, cooldown = 0) {
  const h = ag(sim);
  h.action = null;
  h.path = null;
  clearWorkshop(sim);
  if (cooldown) h.delveCooldownUntil = sim.tick + cooldown;
}

export function executeDelve(sim, dt, moveToward, agent = null) {
  return withAgent(sim, agent, () => {
  const h = ag(sim), act = h.action, T = sim.tuning;
  if (!act) return;
  ensureCaves(sim);
  if (h.caveIndex != null) {
    executeInside(sim, act, dt);
    return;
  }
  const c = sim.world.camp;

  if (act.mode === 'home') {
    if (!c) { finish(sim, T.caves.tripCooldownTicks); return; }
    if (dist(h, c) > 1.6) {
      setLabel(h, act, 'Returning to camp');
      moveToward(sim, c.x, c.y, dt, 1, ag(sim));
      return;
    }
    if (act.forceStore) {
      c.minerals ||= {};
      for (const k of ['log', 'stone', 'hide', 'stick', 'fibre', 'flint', 'bone', 'fat', 'meat_raw', 'meat_cooked', 'meat_dried']) {
        const n = count(h.inventory, k);
        if (n > 1) { c.minerals[k] = count(c.minerals, k) + n - 1; h.inventory[k] = 1; }
      }
    }
    storeMinerals(sim);
    finish(sim, act.forceStore ? 0 : T.caves.tripCooldownTicks);
    // Allow workshop processing immediately after unloading.
    h.workshopAfterTrip = true;
    return;
  }

  if (act.mode === 'gather') {
    const idx = sim.world.items.findIndex(i => i.id === act.itemId);
    if (idx < 0) { finish(sim); return; }
    const it = sim.world.items[idx];
    if (dist(h, it) > .8) { moveToward(sim, it.x, it.y, dt, 1, ag(sim)); return; }
    if (canCarry(T, h.inventory, it.kind, 1)) {
      sim.world.items.splice(idx, 1);
      emitSound(sim, 'sfx_pickup');
      h.inventory[it.kind] = count(h.inventory, it.kind) + 1;
      markSeen(ag(sim).memory, 'items', it.kind, sim.tick);
      popup(sim, '+' + label(sim, it.kind), '#f4d35e');
      finish(sim);
    } else finish(sim, 100);
    return;
  }

  if (act.mode === 'craft' || act.mode === 'fuel') {
    const id = act.craftId;
    const r = id ? T.recipes[id] : null;
    const needsStorage = id && !chooseDelveInputs(sim, id, false);
    if (c && (act.mode === 'fuel' || r?.requiresCamp || needsStorage)) {
      const station = r?.requiresStructure ? c[r.requiresStructure] : null;
      const target = station || c;
      if (dist(h, target) > (station ? 1.5 : 1.8)) {
        moveToward(sim, target.x, target.y, dt, 1, ag(sim));
        return;
      }
      if (station) face(h, station.x, station.y);
    }
    if (act.mode === 'fuel') {
      const fuel = available(sim, 'coal') > 1 ? 'coal' : available(sim, 'stick') > 0 ? 'stick' : null;
      if (fuel) fuelFirePit(sim, fuel);
      finish(sim);
      return;
    }
    if (!r) { finish(sim); return; }
    act.ticks = (act.ticks || 0) + 1;
    const hammer = bestTool(h.inventory, 'hammer');
    h.pose = r.requiresStructure === 'anvil' && hammer ? 'hammer' : 'idle';
    h.poseTimer = 2;
    h.delveCrafting = id;
    if (id === 'iron_ingot' && c?.furnace) c.furnace.smelting = true;
    const base = id === 'iron_ingot' ? T.caves.furnace.smeltTicks : 15;
    const duration = Math.max(5, Math.round(base * (r.requiresStructure === 'anvil' && hammer === 'hammer_iron' ? .75 : 1)));
    if (act.ticks >= duration) {
      const ok = craftDelve(sim, id);
      h.delveCrafting = null;
      finish(sim, ok ? 0 : 100);
    }
    return;
  }

  if (act.mode === 'travel') {
    const i = act.caveIndex, m = sim.world.caveMouths[i];
    if (!m) { finish(sim); return; }
    const front = caveFront(sim, i);
    if (dist(h, front) > .3) {
      moveToward(sim, front.x, front.y, dt, 1, ag(sim));
      return;
    }
    markSeen(ag(sim).memory, 'places', 'cave_mouth', sim.tick);
    if (m.state !== 'open') {
      if (!bestTool(h.inventory, 'axe')) { finish(sim, 100); return; }
      setLabel(h, act, 'Chopping away the cave boards');
      act.chopTicks = (act.chopTicks || 0) + 1;
      h.pose = 'chop';
      h.poseTimer = 8;
      h.facing = 'up';
      const interval = bestTool(h.inventory, 'axe') === 'axe_iron' ? 5 : 7;
      if (act.chopTicks % interval === 0) chopCaveMouth(sim, i);
      return;
    }
    // Step into the open mouth.
    setLabel(h, act, 'Entering the cave');
    h.facing = 'up';
    if (enterCave(sim, i)) {
      h.delveSuggestedUntil = 0;
      h.action = newAction(sim, 'inside', { caveIndex: i, label: 'Exploring the cave' });
    }
    return;
  }
  finish(sim);
});
}

export function updateDelve(sim, agent = null) {
  return withAgent(sim, agent, () => {
  const h = ag(sim), w = sim.world;
  if (w.caveFx?.length) {
    const tps = sim.tuning.sim.ticksPerSecond;
    w.caveFx = w.caveFx.filter(f => (sim.tick - f.start) / tps < f.frames / f.fps);
  }
  if (h.caveIndex != null) {
    if ((h.caveTorchTicks || 0) > 0) {
      h.caveTorchTicks--;
      if (h.caveTorchTicks <= 0) {
        h.caveTorchTicks = 0;
        log(sim, 'The torch burned out in the cave.', 'info');
      }
    }
    if (sim.tick % 5 === 0) discoverCave(sim);
  }
  if (w.camp?.furnace?.smelting && !(h.action?.type === 'delve' && h.action.craftId === 'iron_ingot')) {
    w.camp.furnace.smelting = false;
  }
});
}

export function delvePlanInfo(sim, agent = null) {
  return withAgent(sim, agent, () => {
  const c = sim.world.camp, h = ag(sim);
  const opened = (sim.world.caveMouths || []).some(m => m.state === 'open');
  const s = h.delveStats || { mined: 0, smelted: 0, forged: 0, trips: 0 };
  if (!opened) return { step: 'investigate', label: 'Investigate a cave entrance', value: 0 };
  if (!ag(sim).memory.discoveries.pickaxe_stone_found) return { step: 'investigate', label: 'Enter the cave and look for tools', value: 0 };
  const work = nextWorkshopGoal(sim);
  if (work?.ready) {
    const r = sim.tuning.recipes[work.id];
    if (work.id === 'iron_ingot') return { step: 'smelt', label: 'Smelt iron ore into ingots', value: s.smelted };
    if (r.requiresStructure === 'anvil') return { step: 'forge', label: 'Forge ' + r.label.toLowerCase(), value: s.forged };
    return { step: 'build', label: 'Make ' + r.label.toLowerCase(), value: s.built || 0, recipe: work.id };
  }
  return { step: 'mine', label: count(h.inventory, 'pickaxe_iron') ? 'Delve and mine iron and obsidian' : 'Delve and mine coal and iron', value: s.mined };
});
}

export function delveTaskDone(sim, t, agent = null) {
  return withAgent(sim, agent, () => {
  const d = t.cond, h = ag(sim), s = h.delveStats || {};
  switch (d.step) {
    case 'investigate': return Boolean(ag(sim).memory.discoveries.pickaxe_stone_found);
    case 'mine': return (s.mined || 0) >= d.start + 2;
    case 'smelt': return (s.smelted || 0) > d.start;
    case 'forge': return (s.forged || 0) > d.start;
    case 'build': {
      const c = sim.world.camp;
      if (d.recipe === 'fire_pit_coal') return Boolean(c?.firePit);
      if (d.recipe === 'furnace' || d.recipe === 'anvil') return Boolean(c?.[d.recipe]);
      return Boolean(ag(sim).memory.discoveries[d.recipe]) && (t.workTicks > 0 || !nextWorkshopGoal(sim));
    }
    default: return false;
  }
});
}

// Kept for callers that need a plain cave route.
export { cavePath, findPath, isDaylit };
