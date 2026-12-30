// Camp systems: carry limit, spoilage, basket storage, drying rack, torches, fence and palisade.
// Tuning lives in data/tuning.json under "camp2".

import { emitSound } from './audio.js';
import { dist, isWalkable, findPathAStar } from './world.js';
import { recordObservation, recordDiscovery, hasDiscovery } from './memory.js';

export const CAMP2_RECIPES = ['basket', 'drying_rack', 'torch', 'fence', 'palisade'];

// One map of sprite keys so Ælfstan's art can replace the code-drawn stand-ins.
export const CAMP2_SPRITES = {
  basket: 'item_basket',
  basketFilled: 'item_basket_filled',
  dryingRack: 'item_drying_rack',
  dryingRackFilled: 'item_drying_rack_filled',
  torchLit: 'item_torch',
  torchUnlit: 'item_torch_unlit',
  torchBurnt: 'item_torch_burnt',
  torchGlow: 'fx_torch_glow',
  log: 'item_log',
  fat: 'item_fat',
  fibre: 'item_fibre',
  driedMeat: 'item_meat_dried',
  iconBasket: 'icon_basket',
  iconRack: 'icon_drying_rack',
  iconTorch: 'icon_torch',
  iconFence: 'icon_fence',
  iconPalisade: 'icon_palisade'
};

export function wallSpriteKey(wall, walls, humanNearGate = false) {
  const kind = wall.kind === 'palisade' ? 'palisade' : 'fence';
  const has = (dx, dy) => walls.some(o => o.tx === wall.tx + dx && o.ty === wall.ty + dy);
  const n = has(0, -1), e = has(1, 0), s = has(0, 1), w = has(-1, 0);
  if (wall.gate) {
    const horizontal = e || w || (!n && !s);
    return 'tile_' + kind + '_gate_' + (horizontal ? 'h' : 'v') + '_' + (humanNearGate ? 'open' : 'closed');
  }
  let piece;
  if ((n && s) && !(e || w)) piece = 'v';
  else if ((e && w) && !(n || s)) piece = 'h';
  else if (e && s && !n && !w) piece = 'corner_nw';
  else if (w && s && !n && !e) piece = 'corner_ne';
  else if (e && n && !s && !w) piece = 'corner_sw';
  else if (w && n && !s && !e) piece = 'corner_se';
  else if (e && !w && !n && !s) piece = 'end_w';
  else if (w && !e && !n && !s) piece = 'end_e';
  else if (s && !n && !e && !w) piece = 'end_n';
  else if (n && !s && !e && !w) piece = 'end_s';
  else if (e || w) piece = 'h';
  else if (n || s) piece = 'v';
  else piece = 'h';
  if ((wall.state === 'damaged' || wall.state === 'broken') && (piece === 'h' || piece === 'v' || piece.startsWith('corner') || piece.startsWith('end'))) {
    const orient = (piece === 'v' || piece === 'end_n' || piece === 'end_s') ? 'v' : 'h';
    piece = orient + '_' + wall.state;
  }
  return 'tile_' + kind + '_' + piece;
}

const FOODS = ['meat_raw', 'meat_cooked', 'meat_dried'];

function cfg(sim) {
  return sim.tuning.camp2 || {};
}

export function carryWeight(tuning, inventory) {
  const w = tuning.camp2?.itemWeight || {};
  let sum = 0;
  for (const [k, n] of Object.entries(inventory || {})) {
    if (!n) continue;
    sum += (w[k] ?? 1) * n;
  }
  return sum;
}

export function carryCapacity(tuning) {
  return tuning.camp2?.carryCapacity ?? 12;
}

export function canCarry(tuning, inventory, kind, qty = 1) {
  const w = tuning.camp2?.itemWeight || {};
  return carryWeight(tuning, inventory) + (w[kind] ?? 1) * qty <= carryCapacity(tuning) + 1e-6;
}

function dropGround(sim, kind, x, y) {
  sim.world.items.push({ id: sim.world.nextId++, kind, x, y, droppedTick: sim.tick });
}

export function enforceCarryLimit(sim, agent = sim.human) {
  const T = sim.tuning;
  const h = agent;
  const cap = carryCapacity(T);
  if (carryWeight(T, h.inventory) <= cap + 1e-6) return;
  const camp = sim.world.camp;
  if (camp && h.caveIndex == null && (camp.basket || camp.rack) && dist(h.x, h.y, camp.x, camp.y) <= 2.4) {
    depositSurplus(sim);
    if (carryWeight(T, h.inventory) <= cap + 1e-6) return;
  }
  const order = cfg(sim).dropPriority || ['fibre', 'stone', 'feather', 'stick', 'flint', 'hide', 'log', 'fat', 'meat_raw', 'arrow', 'meat_cooked', 'meat_dried'];
  let guard = 0;
  while (carryWeight(T, h.inventory) > cap + 1e-6 && guard++ < 80) {
    let dropped = null;
    for (const k of order) {
      if ((h.inventory[k] || 0) > 0) { dropped = k; break; }
    }
    if (!dropped) {
      const rest = Object.keys(h.inventory).find(k => (h.inventory[k] || 0) > 0);
      if (!rest) break;
      dropped = rest;
    }
    h.inventory[dropped] -= 1;
    if (h.caveIndex != null && sim.world.caves?.[h.caveIndex]) {
      sim.world.caves[h.caveIndex].items.push({ kind: dropped, qty: 1, x: Math.floor(h.x), y: Math.floor(h.y), readyAt: sim.tick + 100 });
    } else dropGround(sim, dropped, h.x + 0.2, h.y + 0.2);
    if (!h.carryDropLogged || sim.tick - h.carryDropLogged > 80) {
      h.carryDropLogged = sim.tick;
      pushLogSafe(sim, 'Could not carry everything; dropped ' + (T.items[dropped]?.label || dropped) + '.', 'info');
    }
  }
}

function pushLogSafe(sim, text, kind) {
  sim.log.unshift({ tick: sim.tick, day: sim.day, text, kind });
  const limit = sim.tuning.sim.logHistoryLimit || 80;
  if (sim.log.length > limit) sim.log.pop();
}

function agesOf(holder, kind) {
  holder.foodAges ||= {};
  holder.foodAges[kind] ||= [];
  return holder.foodAges[kind];
}

export function syncFoodAges(holder) {
  if (!holder) return;
  for (const k of FOODS) {
    const n = holder.items ? (holder.items[k] || 0) : (holder[k] || 0);
    const ages = agesOf(holder.items ? holder : holder, k);
    // holder may be inventory object or storage object
  }
}

function syncAgesForCounts(counts, agesHolder) {
  for (const k of FOODS) {
    const n = counts[k] || 0;
    const ages = agesOf(agesHolder, k);
    while (ages.length < n) ages.push(0);
    while (ages.length > n) ages.shift();
  }
}

function spoilList(sim, counts, agesHolder, where) {
  const C = cfg(sim);
  const limits = C.spoilTicks || { meat_raw: 3600, meat_cooked: 7200, meat_dried: 28800 };
  syncAgesForCounts(counts, agesHolder);
  for (const k of FOODS) {
    const limit = limits[k] ?? 999999;
    if (limit <= 0) continue;
    const ages = agesOf(agesHolder, k);
    for (let i = ages.length - 1; i >= 0; i--) {
      ages[i] += 1;
      if (ages[i] >= limit) {
        ages.splice(i, 1);
        counts[k] = Math.max(0, (counts[k] || 0) - 1);
        sim.spoilCount = (sim.spoilCount || 0) + 1;
        if (!sim.lastSpoilLog || sim.tick - sim.lastSpoilLog > 200) {
          sim.lastSpoilLog = sim.tick;
          pushLogSafe(sim, (sim.tuning.items[k]?.label || k) + ' spoiled' + (where ? ' ' + where : '') + '.', 'info');
        }
      }
    }
  }
}

export function updateSpoilage(sim) {
  const agents = (sim.agents && sim.agents.length) ? sim.agents : [sim.human];
  for (const h of agents) {
    if (!h.alive) continue;
    h.foodAges ||= {};
    spoilList(sim, h.inventory, h, 'in the pack');
  }
  const camp = sim.world.camp;
  if (camp?.basket) {
    camp.basket.items ||= {};
    camp.basket.foodAges ||= {};
    spoilList(sim, camp.basket.items, camp.basket, 'in the basket');
  }
  if (camp?.rack) {
    camp.rack.slots ||= [];
    const dryNeed = cfg(sim).dryTicks ?? 900;
    for (const slot of camp.rack.slots) {
      if (slot.kind === 'meat_dried') {
        slot.age = (slot.age || 0) + 1;
        const limit = (cfg(sim).spoilTicks || {}).meat_dried ?? 28800;
        if (limit > 0 && slot.age >= limit) slot.spoiled = true;
        continue;
      }
      slot.dry = (slot.dry || 0) + 1;
      // Drying preserves meat: age advances slowly while drying, then it becomes dried meat.
      slot.age = (slot.age || 0) + (cfg(sim).rackAgeRate ?? 0.15);
      if (slot.dry >= dryNeed) {
        slot.kind = 'meat_dried';
        slot.age = 0;
        if (!camp.rack.driedLogged) {
          camp.rack.driedLogged = true;
          pushLogSafe(sim, 'Meat on the drying rack has dried and will keep.', 'camp');
        }
      }
    }
    camp.rack.slots = camp.rack.slots.filter(s => !s.spoiled);
  }
  for (const it of sim.world.items) {
    if (!FOODS.includes(it.kind)) continue;
    it.age = (it.age || 0) + 1;
    const limit = (cfg(sim).spoilTicks || {})[it.kind] ?? 999999;
    if (limit > 0 && it.age >= limit) it.spoiled = true;
  }
  sim.world.items = sim.world.items.filter(it => !it.spoiled);
}

export function storageCount(camp, kind) {
  if (!camp) return 0;
  let n = 0;
  if (camp.minerals) n += camp.minerals[kind] || 0;
  if (camp.basket?.items) n += camp.basket.items[kind] || 0;
  if (camp.rack?.slots) n += camp.rack.slots.filter(s => s.kind === kind).length;
  return n;
}

function basketWeight(sim, basket) {
  return carryWeight(sim.tuning, basket.items || {});
}

export function depositSurplus(sim, agent = sim.human) {
  const camp = sim.world.camp;
  const h = agent;
  if (!camp || (!camp.basket && !camp.rack)) return false;
  const C = cfg(sim);
  const keep = C.keepCarried || { stick: 2, flint: 1, spear: 1, knife: 1, axe: 1, bow: 1, meat_cooked: 1, meat_raw: 1, meat_dried: 1 };
  let moved = 0;
  const tryStore = (kind) => {
    const have = h.inventory[kind] || 0;
    const reserve = keep[kind] || 0;
    if (have <= reserve) return;
    // Prefer rack for meat.
    if (camp.rack && (kind === 'meat_raw' || kind === 'meat_cooked')) {
      const cap = C.rackSlots ?? 6;
      camp.rack.slots ||= [];
      if (camp.rack.slots.length < cap) {
        h.inventory[kind] -= 1;
        camp.rack.slots.push({ kind, dry: 0, age: 0 });
        moved++;
        return;
      }
    }
    if (!camp.basket) return;
    camp.basket.items ||= {};
    const cap = C.basketCapacity ?? 36;
    if (basketWeight(sim, camp.basket) + (C.itemWeight?.[kind] ?? 1) > cap) return;
    h.inventory[kind] -= 1;
    camp.basket.items[kind] = (camp.basket.items[kind] || 0) + 1;
    if (FOODS.includes(kind)) {
      const src = agesOf(h, kind);
      const age = src.length ? src.shift() : 0;
      agesOf(camp.basket, kind).push(age);
    }
    moved++;
  };
  const kinds = ['meat_raw', 'meat_cooked', 'meat_dried', 'hide', 'stick', 'flint', 'stone', 'fibre', 'fat', 'log', 'feather', 'string', 'arrow'];
  for (const k of kinds) {
    let guard = 0;
    while ((h.inventory[k] || 0) > (keep[k] || 0) && guard++ < 12) {
      const before = h.inventory[k] || 0;
      tryStore(k);
      if ((h.inventory[k] || 0) === before) break;
    }
  }
  if (moved > 0) {
    pushLogSafe(sim, 'Stored surplus at camp.', 'camp');
    recordObservation(h.memory, {
      subject: camp.basket ? 'basket' : 'drying_rack', relation: 'store', object: 'camp',
      success: true, value: 0.7, tick: sim.tick, intelligence: h.stats.intelligence, tuning: sim.tuning
    });
  }
  return moved > 0;
}

export function withdrawNeeded(sim, kind, agent = sim.human) {
  const camp = sim.world.camp;
  const h = agent;
  if (!camp) return false;
  if (camp.rack?.slots && (kind === 'meat_dried' || kind === 'meat_cooked' || kind === 'meat_raw')) {
    const idx = camp.rack.slots.findIndex(s => s.kind === kind);
    if (idx >= 0 && canCarry(sim.tuning, h.inventory, kind, 1)) {
      const slot = camp.rack.slots.splice(idx, 1)[0];
      h.inventory[kind] = (h.inventory[kind] || 0) + 1;
      agesOf(h, kind).push(slot.age || 0);
      pushLogSafe(sim, 'Took ' + (sim.tuning.items[kind]?.label || kind) + ' from the drying rack.', 'camp');
      return true;
    }
  }
  if (camp.basket?.items && (camp.basket.items[kind] || 0) > 0 && canCarry(sim.tuning, h.inventory, kind, 1)) {
    camp.basket.items[kind] -= 1;
    h.inventory[kind] = (h.inventory[kind] || 0) + 1;
    if (FOODS.includes(kind)) {
      const ages = agesOf(camp.basket, kind);
      agesOf(h, kind).push(ages.length ? ages.shift() : 0);
    }
    pushLogSafe(sim, 'Took ' + (sim.tuning.items[kind]?.label || kind) + ' from the basket.', 'camp');
    return true;
  }
  return false;
}

export function ensureCampStructures(camp) {
  if (!camp) return;
  if (camp.torches === undefined) camp.torches = [];
  if (camp.walls === undefined) camp.walls = [];
  if (camp.farmPlot === undefined) camp.farmPlot = null; // reserved for a later agriculture update
  if (camp.animalIntrusions === undefined) camp.animalIntrusions = 0;
  if (camp.nightFear === undefined) camp.nightFear = 0;
}

export function ringTiles(sim) {
  const camp = sim.world.camp;
  if (!camp) return [];
  const r = cfg(sim).wallRingRadius ?? 3;
  const cx = Math.floor(camp.x);
  const cy = Math.floor(camp.y);
  const out = [];
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      const tx = cx + dx, ty = cy + dy;
      if (!isWalkable(sim.world, tx, ty)) continue;
      out.push({ tx, ty, dx, dy, gate: dy === r && dx === 0 });
    }
  }
  // If south gate tile is blocked terrain, mark the first ring tile as gate.
  if (!out.some(t => t.gate) && out.length) out[0].gate = true;
  return out;
}

// Every buildable ring tile needs an intact fence or palisade.
// Out-of-bounds tiles and unbuildable terrain close the perimeter naturally.
export function perimeterProgress(sim) {
  const camp = sim.world.camp;
  if (!camp) return { filled: 0, total: 0, built: 0, automatic: 0, remaining: 0, complete: false };
  const r = cfg(sim).wallRingRadius ?? 3;
  const cx = Math.floor(camp.x), cy = Math.floor(camp.y);
  let built = 0, automatic = 0, remaining = 0;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      const tx = cx + dx, ty = cy + dy;
      const inBounds = tx >= 0 && ty >= 0 && tx < sim.world.width && ty < sim.world.height;
      if (!inBounds || !isWalkable(sim.world, tx, ty)) {
        automatic++;
        continue;
      }
      const w = wallAt(camp, tx, ty);
      if (w && w.state !== 'broken' && (w.kind === 'fence' || w.kind === 'palisade')) built++;
      else remaining++;
    }
  }
  return { filled: built + automatic, total: built + automatic + remaining, built, automatic, remaining, complete: remaining === 0 };
}

function wallAt(camp, tx, ty) {
  if (!camp?.walls) return null;
  return camp.walls.find(w => w.tx === tx && w.ty === ty) || null;
}

export function wallBlocksAnimal(sim, tx, ty, kind) {
  const camp = sim.world.camp;
  const w = wallAt(camp, tx, ty);
  if (!w || w.state === 'broken') return false;
  if (w.gate) return true;
  if (w.kind === 'palisade') return true;
  if (w.kind === 'fence') {
    const small = cfg(sim).fenceBlocks || ['chicken', 'deer'];
    return small.includes(kind);
  }
  return false;
}

export function wallBlocksHuman(sim, tx, ty) {
  const w = wallAt(sim.world.camp, tx, ty);
  if (!w || w.state === 'broken') return false;
  if (w.gate) return false;
  return w.kind === 'palisade';
}

export function humanCanStand(sim, tx, ty) {
  return isWalkable(sim.world, tx, ty) && !wallBlocksHuman(sim, tx, ty);
}

export function nextRingSlot(sim, kind) {
  const camp = sim.world.camp;
  ensureCampStructures(camp);
  const ring = ringTiles(sim);
  if (kind === 'palisade') {
    // Prefer upgrading fence, and always secure a gate.
    const gate = ring.find(t => t.gate);
    if (gate) {
      const existing = wallAt(camp, gate.tx, gate.ty);
      if (!existing || existing.kind !== 'palisade' || !existing.gate) return { ...gate, upgrade: Boolean(existing) };
    }
    for (const t of ring) {
      const existing = wallAt(camp, t.tx, t.ty);
      if (!existing || existing.kind === 'fence') return { ...t, upgrade: Boolean(existing) };
    }
    return null;
  }
  for (const t of ring) {
    if (!wallAt(camp, t.tx, t.ty)) return t;
  }
  for (const t of ring) {
    if (wallAt(camp, t.tx, t.ty)?.state === 'broken') return { ...t, upgrade: true };
  }
  return null;
}

export function placeCampOutput(sim, recipeId) {
  const camp = sim.world.camp;
  if (!camp) return false;
  ensureCampStructures(camp);
  const spot = (ox, oy) => ({ x: camp.x + ox, y: camp.y + oy });
  if (recipeId === 'basket') {
    if (camp.basket) return false;
    camp.basket = { ...spot(-1.1, 0.8), items: {}, foodAges: {} };
    return true;
  }
  if (recipeId === 'drying_rack') {
    if (camp.rack) return false;
    camp.rack = { ...spot(1.1, 0.8), slots: [] };
    return true;
  }
  if (recipeId === 'torch') {
    const max = cfg(sim).maxTorches ?? 4;
    if (camp.torches.length >= max) return false;
    const offsets = [[-1.6, -1.4], [1.6, -1.4], [-1.6, 1.5], [1.6, 1.5]];
    const [ox, oy] = offsets[camp.torches.length % offsets.length];
    const fuel = cfg(sim).torchFuelTicks ?? 800;
    camp.torches.push({ x: camp.x + ox, y: camp.y + oy, state: 'lit', fuel, maxFuel: fuel });
    return true;
  }
  if (recipeId === 'fence' || recipeId === 'palisade') {
    const slot = nextRingSlot(sim, recipeId);
    if (!slot) return false;
    const existing = wallAt(camp, slot.tx, slot.ty);
    if (existing) {
      existing.kind = recipeId;
      existing.state = 'intact';
      existing.gate = Boolean(slot.gate && recipeId === 'palisade');
      existing.hp = cfg(sim).wallHp ?? 3;
    } else {
      camp.walls.push({
        tx: slot.tx, ty: slot.ty,
        kind: recipeId,
        state: 'intact',
        gate: Boolean(slot.gate && recipeId === 'palisade'),
        hp: cfg(sim).wallHp ?? 3,
        dx: slot.dx, dy: slot.dy
      });
    }
    return true;
  }
  return false;
}

export function litTorches(sim) {
  const camp = sim.world.camp;
  if (!camp?.torches) return [];
  return camp.torches.filter(t => t.state === 'lit' && t.fuel > 0);
}

export function tileLitByTorch(sim, x, y) {
  if (!sim.isNight) return false;
  const r = cfg(sim).torchLightRadius ?? 3.2;
  return litTorches(sim).some(t => dist(x, y, t.x, t.y) <= r);
}

export function updateTorches(sim) {
  const camp = sim.world.camp;
  if (!camp?.torches) return;
  for (const t of camp.torches) {
    if (t.state !== 'lit') continue;
    t.fuel -= 1;
    if (t.fuel <= 0) {
      t.fuel = 0;
      t.state = 'burnt';
      pushLogSafe(sim, 'A torch burned out.', 'camp');
    }
  }
}

export function maintainTorch(sim, agent = sim.human) {
  const camp = sim.world.camp;
  const h = agent;
  if (!camp?.torches) return false;
  const torch = camp.torches.find(t => t.state !== 'lit' || t.fuel < (cfg(sim).torchRefuelBelow ?? 120));
  if (!torch) return false;
  const nearFire = sim.world.fires.some(f => dist(h.x, h.y, f.x, f.y) < 2.2) || litTorches(sim).some(t => dist(h.x, h.y, t.x, t.y) < 1.6);
  if (torch.state === 'burnt' || torch.fuel <= 0) {
    if ((h.inventory.fat || 0) <= 0 && (camp.basket?.items?.fat || 0) <= 0) return false;
    if ((h.inventory.fat || 0) <= 0) withdrawNeeded(sim, 'fat');
    if ((h.inventory.fat || 0) <= 0) return false;
    if (!nearFire && !sim.world.fires.length) return false;
    h.inventory.fat -= 1;
  } else if (torch.state === 'unlit') {
    if (!nearFire && !sim.world.fires.length) return false;
  }
  if (torch.state !== 'lit') emitSound(sim, 'sfx_fire_ignite');
  torch.state = 'lit';
  torch.fuel = torch.maxFuel || (cfg(sim).torchFuelTicks ?? 800);
  pushLogSafe(sim, 'Tended a camp torch.', 'camp');
  return true;
}

export function updateWallDamage(sim) {
  const camp = sim.world.camp;
  if (!camp?.walls?.length) return;
  const C = cfg(sim);
  const breakers = C.wallBreakers || ['wolf', 'boar', 'bear'];
  const chance = C.wallDamageChance ?? 0.012;
  for (const a of sim.world.animals) {
    if (!a.alive || !breakers.includes(a.kind)) continue;
    for (const w of camp.walls) {
      if (w.state === 'broken' || w.gate) continue;
      const d = dist(a.x, a.y, w.tx + 0.5, w.ty + 0.5);
      if (d > 1.15) continue;
      // Only press the wall when trying to get in or wandering against it.
      if (!sim.rng.chance(chance * (a.kind === 'bear' ? 1.6 : 1))) continue;
      w.hp = (w.hp ?? 3) - 1;
      if (w.state === 'intact' && w.hp <= (C.wallDamagedAt ?? 1)) {
        w.state = 'damaged';
        pushLogSafe(sim, 'A ' + sim.tuning.animals[a.kind].label + ' damaged the ' + (w.kind === 'palisade' ? 'palisade' : 'fence') + '.', 'camp');
      }
      if (w.hp <= 0) {
        w.state = 'broken';
        w.hp = 0;
        pushLogSafe(sim, 'The ' + (w.kind === 'palisade' ? 'palisade' : 'fence') + ' was broken by a ' + sim.tuning.animals[a.kind].label + '.', 'camp');
      }
    }
  }
}

export function repairWall(sim, agent = sim.human) {
  const camp = sim.world.camp;
  const h = agent;
  if (!camp?.walls) return false;
  const w = camp.walls.find(s => s.state === 'damaged' || s.state === 'broken');
  if (!w) return false;
  if (dist(h.x, h.y, w.tx + 0.5, w.ty + 0.5) > 1.85) return false;
  const need = w.kind === 'palisade' ? 'log' : 'stick';
  if ((h.inventory[need] || 0) <= 0) {
    if (!withdrawNeeded(sim, need)) return false;
  }
  if ((h.inventory[need] || 0) <= 0) return false;
  h.inventory[need] -= 1;
  w.state = 'intact';
  w.hp = cfg(sim).wallHp ?? 3;
  pushLogSafe(sim, 'Repaired a ' + (w.kind === 'palisade' ? 'palisade' : 'fence') + ' section.', 'camp');
  emitSound(sim, 'sfx_craft_build');
  return true;
}

export function noteCampPressure(sim) {
  const camp = sim.world.camp;
  if (!camp) return;
  ensureCampStructures(camp);
  const agents = (sim.agents && sim.agents.length) ? sim.agents : [sim.human];
  const rad = (sim.tuning.camp?.radius ?? 3.4) + 1.2;
  const nearCamp = agents.some(h => h.alive && h.caveIndex == null && dist(h.x, h.y, camp.x, camp.y) <= rad);
  if (!nearCamp) return;
  for (const a of sim.world.animals) {
    if (!a.alive) continue;
    const d = dist(a.x, a.y, camp.x, camp.y);
    if (d > rad + 1.5) continue;
    const def = sim.tuning.animals[a.kind];
    if (def.attack > 0 && (a.state === 'hunt' || a.state === 'attack')) {
      camp.animalIntrusions += 0.02;
    }
    if (a.kind === 'chicken' || a.kind === 'deer') camp.smallAnimalVisits = (camp.smallAnimalVisits || 0) + 0.002;
  }
  if (sim.isNight) {
    const threat = sim.world.animals.some(a => a.alive && sim.tuning.animals[a.kind].attack > 0 && agents.some(h => h.alive && h.caveIndex == null && dist(a.x, a.y, h.x, h.y) < 6));
    if (threat) camp.nightFear += 0.03;
    else camp.nightFear += 0.004;
  }
}

export function predatorLightResponse(sim, a) {
  if (!sim.isNight) return false;
  const def = sim.tuning.animals[a.kind];
  if (!def || def.attack <= 0 || def.behavior === 'prey') return false;
  if (!tileLitByTorch(sim, a.x, a.y)) return false;
  const torches = litTorches(sim);
  if (!torches.length) return false;
  let best = torches[0];
  let bd = dist(a.x, a.y, best.x, best.y);
  for (const t of torches) {
    const d = dist(a.x, a.y, t.x, t.y);
    if (d < bd) { best = t; bd = d; }
  }
  const dx = a.x - best.x, dy = a.y - best.y;
  const len = Math.hypot(dx, dy) || 1;
  a.state = 'flee';
  a.targetX = Math.max(1.5, Math.min(sim.world.width - 1.5, a.x + (dx / len) * 3.5));
  a.targetY = Math.max(1.5, Math.min(sim.world.height - 1.5, a.y + (dy / len) * 3.5));
  return true;
}

export function animalStepBlocked(sim, a, nx, ny) {
  const tx = Math.floor(nx), ty = Math.floor(ny);
  if (wallBlocksAnimal(sim, tx, ty, a.kind)) return true;
  if (sim.isNight && tileLitByTorch(sim, nx, ny) && !tileLitByTorch(sim, a.x, a.y)) {
    const def = sim.tuning.animals[a.kind];
    if (def && def.attack > 0 && def.behavior !== 'prey') return true;
  }
  return false;
}

export function routeAnimalAroundWalls(sim, a) {
  const sx = Math.floor(a.x), sy = Math.floor(a.y);
  const gx = Math.floor(a.targetX), gy = Math.floor(a.targetY);
  const costAt = (x, y) => {
    if (wallBlocksAnimal(sim, x, y, a.kind)) return Infinity;
    if (sim.isNight && tileLitByTorch(sim, x + 0.5, y + 0.5)) {
      const def = sim.tuning.animals[a.kind];
      if (def && def.attack > 0 && def.behavior !== 'prey') return cfg(sim).torchAvoidCost ?? 14;
    }
    return 0;
  };
  const res = findPathAStar(sim.world, sx, sy, gx, gy, costAt, 220);
  if (!res.path || !res.path.length) return null;
  const n = res.path[0];
  return { x: n.x + 0.5, y: n.y + 0.5 };
}

function seedCampFibre(sim) {
  const camp = sim.world.camp;
  if (!camp || camp.fibreSeeded) return;
  camp.fibreSeeded = true;
  const spots = [[-2, 1], [2, 1], [-1, 2], [1, 2], [0, -2]];
  let placed = 0;
  for (const [dx, dy] of spots) {
    if (placed >= 3) break;
    const tx = Math.floor(camp.x) + dx;
    const ty = Math.floor(camp.y) + dy;
    if (!isWalkable(sim.world, tx, ty)) continue;
    if (sim.world.items.some(it => it.kind === 'fibre' && Math.floor(it.x) === tx && Math.floor(it.y) === ty)) { placed++; continue; }
    sim.world.items.push({ id: sim.world.nextId++, kind: 'fibre', x: tx + 0.5, y: ty + 0.5 });
    placed++;
  }
}

export function spawnCampResources(sim) {
  seedCampFibre(sim);
  const C = cfg(sim);
  if (sim.tick % (C.fibreRespawnEvery ?? 220) !== 0) return;
  const fibreCount = sim.world.items.filter(i => i.kind === 'fibre').length;
  if (fibreCount < (C.fibreSpawnCount ?? 5)) {
    for (let i = 0; i < 20; i++) {
      const tx = 1 + ((sim.tick * 3 + i * 7 + sim.seed) % (sim.world.width - 2));
      const ty = 1 + ((sim.tick * 5 + i * 11 + sim.seed) % (sim.world.height - 2));
      if (!isWalkable(sim.world, tx, ty)) continue;
      sim.world.items.push({ id: sim.world.nextId++, kind: 'fibre', x: tx + 0.5, y: ty + 0.5 });
      break;
    }
  }
}

export function seedFibre(sim) {
  // Deterministic placement that does not consume the sim RNG, so existing seeded runs keep their sequence until fibre is gathered.
  const n = cfg(sim).fibreSpawnCount ?? 5;
  const w = sim.world.width, h = sim.world.height;
  let placed = 0;
  for (let i = 0; i < w * h && placed < n; i++) {
    const tx = 1 + ((i * 7 + sim.seed) % (w - 2));
    const ty = 1 + ((i * 5 + Math.floor(sim.seed / 3)) % (h - 2));
    if (!isWalkable(sim.world, tx, ty)) continue;
    if (sim.world.items.some(it => it.kind === 'fibre' && Math.floor(it.x) === tx && Math.floor(it.y) === ty)) continue;
    sim.world.items.push({ id: sim.world.nextId++, kind: 'fibre', x: tx + 0.5, y: ty + 0.5 });
    placed++;
  }
}

export function grantKillExtras(sim, animal, agent = sim.human) {
  const def = sim.tuning.animals[animal.kind];
  const fat = cfg(sim).fatFromKill?.[animal.kind] ?? (def.meatCount >= 2 ? 1 : 0);
  if (fat > 0) {
    agent.inventory.fat = (agent.inventory.fat || 0) + fat;
  }
}

export function grantLogFromChop(sim, agent = sim.human) {
  const h = agent;
  const chance = cfg(sim).logChanceOnChop ?? 0.55;
  // Deterministic so chopping does not consume the sim RNG and reshuffle existing seeded runs.
  h.chopCount = (h.chopCount || 0) + 1;
  const roll = ((h.chopCount * 17 + (sim.seed || 0) * 13) % 100) / 100;
  if (roll >= chance) return 0;
  if (!canCarry(sim.tuning, h.inventory, 'log', 1)) {
    dropGround(sim, 'log', h.x, h.y);
    return 1;
  }
  h.inventory.log = (h.inventory.log || 0) + 1;
  return 1;
}

export function camp2Candidates(inputs, mem, tuning, pushCandidate) {
  const camp = inputs.camp;
  if (!camp) return;
  const C = tuning.camp2 || {};
  const inv = inputs.inventory;
  const intel = inputs.stats.intelligence;
  const desire = inputs.campDesire || {};
  const nudge = inputs.nudgeBias || {};

  const addCraft = (recipeId, need, curiosityBoost) => {
    const recipe = tuning.recipes[recipeId];
    if (!recipe) return;
    const minIntel = tuning.crafting?.minIntel?.[recipeId];
    if (minIntel !== undefined && intel < minIntel) return;
    if (recipeId === 'palisade' && ((inv.axe || 0) <= 0 || (inv.hammer || 0) <= 0)) return;
    if (inputs.blockedCrafts && inputs.blockedCrafts.includes(recipeId)) return;
    const known = hasDiscovery(mem, recipeId);
    pushCandidate({
      type: known ? 'craft' : 'experiment',
      recipeId,
      targetPos: { x: camp.x, y: camp.y },
      label: known ? 'Build ' + recipe.label : 'Experiment: ' + recipe.label + '?',
      beliefKey: recipeId + '|craft|-',
      needWeight: need,
      expectedValue: known ? 0.9 : 0.55,
      confidence: known ? 0.6 : 0.15,
      curiosity: curiosityBoost
    });
  };

  if (!camp.basket && (inv.fibre || 0) >= (tuning.recipes.basket?.inputs?.fibre || 3)) {
    addCraft('basket', 0.34 + (desire.storage || 0) * 0.3, 0.22 + (nudge.basket || 0));
  }
  const rackFibre = tuning.recipes.drying_rack;
  if (!camp.rack && rackFibre) {
    const hasStick = (inv.stick || 0) >= (rackFibre.inputs?.stick || 2);
    const hasBind = (inv.string || 0) >= 1 || (inv.fibre || 0) >= (rackFibre.fibreAlt ?? 2);
    if (hasStick && hasBind) addCraft('drying_rack', 0.26 + (desire.storage || 0) * 0.3, 0.10 + (nudge.drying_rack || 0));
  }
  const torchCount = (camp.torches || []).length;
  if (torchCount < (C.maxTorches ?? 4) && (inv.stick || 0) >= 1 && (inv.fat || 0) >= 1 && inputs.nearFire) {
    const nightBoost = inputs.isNight ? 0.25 : 0;
    addCraft('torch', 0.22 + nightBoost * 0.4 + Math.min(0.18, (camp.nightFear || 0) * 0.03), 0.08 + Math.min(0.16, (camp.nightFear || 0) * 0.02) + (nudge.torch || 0));
  }
  const walls = camp.walls || [];
  const fenceCount = walls.filter(w => w.kind === 'fence' || w.kind === 'palisade').length;
  const ringLen = inputs.ringCount || 16;
  // Keep a couple of sticks back for the fire: don't spend the last sticks on walls while the camp fire is out.
  const fireStickReserve = C.wallFireStickReserve ?? 2;
  const keepSticksForFire = !inputs.campFireLit && (inv.stick || 0) < 2 + fireStickReserve;
  if (fenceCount < ringLen && (inv.stick || 0) >= 2 && (inv.fibre || 0) >= 1 && !keepSticksForFire) {
    const wallBase = inputs.stage === 3 ? 0.62 : fenceCount < 8 ? 0.40 : 0.20;
    addCraft('fence', wallBase + Math.min(0.22, (camp.animalIntrusions || 0) * 0.03), 0.12 + Math.min(0.18, (camp.animalIntrusions || 0) * 0.02) + (nudge.fence || 0));
  }
  const palisadeCount = walls.filter(w => w.kind === 'palisade').length;
  if (palisadeCount < ringLen && (inv.log || 0) >= (tuning.recipes.palisade?.inputs?.log || 2) && (inv.axe || 0) > 0) {
    const palBase = palisadeCount < 8 ? 0.36 : 0.20;
    addCraft('palisade', palBase + Math.min(0.18, (camp.animalIntrusions || 0) * 0.02), 0.10 + (nudge.palisade || 0));
  }

  const carried = carryWeight(tuning, inv);
  const cap = carryCapacity(tuning);
  const keep = C.keepCarried || {};
  const hasSurplus = ['meat_raw', 'meat_cooked', 'hide', 'stone', 'fibre', 'log', 'feather'].some(k => (inv[k] || 0) > (keep[k] || 0) + (k === 'hide' ? 1 : 0));
  if ((camp.basket || camp.rack) && hasSurplus && carried > cap * (C.haulAtFraction ?? 0.72)) {
    pushCandidate({
      type: 'deposit',
      targetPos: { x: camp.x, y: camp.y },
      label: 'Store surplus at camp',
      beliefKey: 'basket|store|camp',
      needWeight: 0.55,
      expectedValue: 0.8,
      confidence: 0.4,
      curiosity: 0.05
    });
  }

  const foodCarried = (inv.meat_cooked || 0) + (inv.meat_raw || 0) + (inv.meat_dried || 0);
  if (foodCarried <= 0 && inputs.needs.hunger < 55) {
    const storedFood = storageCount(camp, 'meat_dried') + storageCount(camp, 'meat_cooked') + storageCount(camp, 'meat_raw');
    if (storedFood > 0) {
      pushCandidate({
        type: 'withdraw',
        itemKind: storageCount(camp, 'meat_dried') > 0 ? 'meat_dried' : (storageCount(camp, 'meat_cooked') > 0 ? 'meat_cooked' : 'meat_raw'),
        targetPos: { x: camp.x, y: camp.y },
        label: 'Fetch food from storage',
        beliefKey: 'basket|store|camp',
        needWeight: 0.7,
        expectedValue: 0.85,
        confidence: 0.45,
        curiosity: 0
      });
    }
  }

  const torches = camp.torches || [];
  const needsTend = torches.some(t => {
    if (t.state === 'lit' && t.fuel >= (C.torchRefuelBelow ?? 120)) return false;
    if (t.state === 'burnt' || t.fuel <= 0) return (inv.fat || 0) > 0 || (camp.basket?.items?.fat || 0) > 0;
    return true;
  });
  if (needsTend && !(inputs.torchTendCooldownUntil > inputs.tick)) {
    pushCandidate({
      type: 'tend_torch',
      targetPos: { x: camp.x, y: camp.y },
      label: 'Tend camp torch',
      beliefKey: 'torch|light|night',
      needWeight: inputs.isNight ? 0.62 : 0.36,
      expectedValue: 0.8,
      confidence: 0.4,
      curiosity: 0.04
    });
  }

  const damagedWall = walls.find(w => w.state === 'damaged' || w.state === 'broken');
  const repairMat = damagedWall && damagedWall.kind === 'palisade' ? 'log' : 'stick';
  const canRepair = damagedWall && ((inv[repairMat] || 0) > 0 || (camp.basket?.items?.[repairMat] || 0) > 0);
  if (canRepair && !(inputs.wallRepairCooldownUntil > inputs.tick)) {
    pushCandidate({
      type: 'repair_wall',
      targetPos: { x: camp.x, y: camp.y },
      label: 'Repair camp wall',
      beliefKey: 'fence|protect|camp',
      needWeight: 0.5,
      expectedValue: 0.82,
      confidence: 0.4,
      curiosity: 0.04
    });
  }

  // Night work near torchlight: small extra urge is handled by lowering sleep? Keep simple:
  if (inputs.isNight && torches.some(t => t.state === 'lit') && inputs.needs.sleep > 45) {
    // no-op placeholder; candidates above already exist
  }
}

export function executeCamp2Action(sim, act, dt, moveToward, agent = sim.human) {
  const h = agent;
  const camp = sim.world.camp;
  if (!camp) { h.action = null; return true; }
  const tx = act.targetPos?.x ?? camp.x;
  const ty = act.targetPos?.y ?? camp.y;
  if (act.type === 'repair_wall') {
    const w = (camp.walls || []).find(s => s.state === 'damaged' || s.state === 'broken');
    if (!w) { h.action = null; return true; }
    if (dist(h.x, h.y, w.tx + 0.5, w.ty + 0.5) > 1.75) {
      h.wallRepairTravel = (h.wallRepairTravel || 0) + 1;
      if (h.wallRepairTravel > 180) {
        h.wallRepairTravel = 0;
        h.wallRepairCooldownUntil = sim.tick + (cfg(sim).wallRepairCooldownTicks ?? 240);
        h.action = null;
        return true;
      }
      moveToward(sim, w.tx + 0.5, w.ty + 0.5, dt, 1, h);
      return true;
    }
    h.wallRepairTravel = 0;
    h.facing = w.tx + 0.5 < h.x ? 'left' : 'right';
    h.pose = 'hammer';
    h.poseTimer = 8;
    if (!repairWall(sim, h)) h.wallRepairCooldownUntil = sim.tick + (cfg(sim).wallRepairCooldownTicks ?? 240);
    h.action = null;
    return true;
  }
  if (dist(h.x, h.y, tx, ty) > 1.6) {
    moveToward(sim, tx, ty, dt, 1, h);
    return true;
  }
  if (act.type === 'deposit') depositSurplus(sim, h);
  else if (act.type === 'withdraw') withdrawNeeded(sim, act.itemKind || 'meat_dried', h);
  else if (act.type === 'tend_torch') {
    if (!maintainTorch(sim, h)) h.torchTendCooldownUntil = sim.tick + (cfg(sim).torchTendCooldownTicks ?? 300);
  }
  h.action = null;
  return true;
}

export function recipeAlreadyBuilt(sim, recipeId) {
  const camp = sim.world.camp;
  if (!camp) return false;
  if (recipeId === 'basket') return Boolean(camp.basket);
  if (recipeId === 'drying_rack') return Boolean(camp.rack);
  if (recipeId === 'torch') return (camp.torches || []).length >= (cfg(sim).maxTorches ?? 4);
  if (recipeId === 'fire_pit_coal') return Boolean(camp.firePit);
  if (recipeId === 'furnace' || recipeId === 'anvil') return Boolean(camp[recipeId]);
  return false;
}
