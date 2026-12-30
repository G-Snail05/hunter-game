import { selectedAgent } from './sim.js';
// Read-only catalogue for the Field Journal's Crafting → Items view.
import { hasSeen, hasDiscovery, getRecipeState, listLearnedBeliefs } from './memory.js';
import { itemArtKey } from './render.js';
import { WEAR_TOOLS } from './tools.js';
import { storageCount } from './camp2.js';
import { swingStats } from './combat.js';

export const ITEM_CATEGORIES = [
  { id: 'weapons', label: 'Weapons' },
  { id: 'tools', label: 'Tools' },
  { id: 'gear', label: 'Clothing & Gear' },
  { id: 'food', label: 'Food & Drink' },
  { id: 'materials', label: 'Materials' },
  { id: 'camp', label: 'Camp Structures' },
  { id: 'deposits', label: 'Cave Deposits' },
];

export const CAVE_DEPOSITS = [
  { id: 'cave_coal', label: 'Coal Deposit', type: 'coal', wall: false },
  { id: 'cave_coal_wall', label: 'Coal Wall Vein', type: 'coal', wall: true },
  { id: 'cave_iron', label: 'Iron Deposit', type: 'iron', wall: false },
  { id: 'cave_iron_wall', label: 'Iron Wall Vein', type: 'iron', wall: true },
  { id: 'cave_obsidian', label: 'Obsidian Crystal', type: 'obsidian', wall: false },
];

const TOOLS = new Set(['knife', 'axe', 'hammer', 'fishing_rod', 'bone_needle', 'digging_stick', 'bone_hook']);
const GEAR = new Set(['clothing', 'waterskin']);
const CAMP_ART = {
  fire: 'item_fire_f0', bed: 'item_bed_hide', tent: 'item_tent', basket: 'icon_basket',
  drying_rack: 'icon_drying_rack', torch: 'icon_torch', fence: 'icon_fence', palisade: 'icon_palisade',
  fire_pit_coal: 'item_fire_pit_coal_f0', furnace: 'item_furnace_unlit', anvil: 'item_anvil',
};

export function baseItemId(id) {
  return String(id).replace(/_(iron|obsidian)$/, '');
}

export function itemCategory(id, def = {}, tuning = {}) {
  const base = baseItemId(id);
  if (id === 'pickaxe_stone' || id === 'pickaxe_iron') return 'tools';
  if (id === 'cave_torch') return 'gear';
  if (def.food != null || tuning.plants?.[id]) return 'food';
  if (TOOLS.has(base)) return 'tools';
  if (GEAR.has(base)) return 'gear';
  if (def.weaponDamageBonus != null || tuning.combat?.weapons?.[id] || base === 'arrow') return 'weapons';
  return 'materials';
}

export function buildItemCatalogue(tuning) {
  const items = [];
  const seen = new Set();
  const add = item => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  };
  for (const [id, def] of Object.entries(tuning.items || {})) {
    add({ id, label: def.label || id, def, category: itemCategory(id, def, tuning), source: 'item' });
  }
  for (const [id, def] of Object.entries(tuning.plants || {})) {
    if (def.food != null) add({ id, label: def.label || id, def, category: 'food', source: 'plant' });
  }
  for (const [id, r] of Object.entries(tuning.recipes || {})) {
    if (r.output && tuning.items?.[r.output]) continue;
    add({ id, label: r.label || id, def: { id, label: r.label }, category: 'camp', source: 'structure' });
  }
  if (tuning.caves) {
    for (const d of CAVE_DEPOSITS) {
      add({ id: d.id, label: d.label, def: { ...d }, category: 'deposits', source: 'deposit' });
    }
  }
  return items;
}

export function groupedItemCatalogue(tuning) {
  const all = buildItemCatalogue(tuning);
  return ITEM_CATEGORIES.map(c => ({ ...c, items: all.filter(i => i.category === c.id) }))
    .filter(g => g.items.length > 0);
}

export function catalogueArt(item, art) {
  let key;
  if (item.source === 'deposit') key = 'tile_' + item.id;
  else if (item.source === 'plant') key = 'plant_' + item.id;
  else if (item.source === 'structure') key = CAMP_ART[item.id] || itemArtKey(item.id);
  else key = itemArtKey(item.id);
  if (!art || art.getIconSrc(key)) return key;
  const fallbacks = {
    spear_obsidian: 'item_spear_obsidian_ground',
    meat_dried: 'item_drying_rack_filled',
  };
  if (fallbacks[item.id] && art.getIconSrc(fallbacks[item.id])) return fallbacks[item.id];
  const base = baseItemId(item.id);
  if (base !== item.id) {
    const b = itemArtKey(base);
    if (art.getIconSrc(b)) return b;
  }
  return key;
}

export function itemRecipes(tuning, id) {
  const out = [];
  for (const [rid, r] of Object.entries(tuning.recipes || {})) {
    const output = tuning.items?.[r.output] ? r.output : rid;
    if (output === id) out.push({ id: rid, recipe: r });
  }
  if (id === 'fish_cooked' && tuning.recipes?.cooking) {
    out.push({ id: 'cooking', recipe: { ...tuning.recipes.cooking, inputs: { fish_raw: 1 }, output: 'fish_cooked' } });
  }
  return out;
}

export function itemCounts(sim, item) {
  const h = selectedAgent(sim) || {};
  const camp = sim.world?.camp;
  let carried = Number(h.inventory?.[item.id] || 0);
  let stored = 0;
  let worn = false;
  if (item.id === 'clothing' && h.wearingClothing) worn = true;
  if (item.source === 'structure') {
    if (item.id === 'fire') stored = (sim.world?.fires || []).filter(f => f.ttl == null || f.ttl > 0).length;
    else if (camp) {
      if (item.id === 'bed') stored = camp.bed ? 1 : 0;
      else if (item.id === 'tent') stored = camp.tent ? 1 : 0;
      else if (item.id === 'basket') stored = camp.basket ? 1 : 0;
      else if (item.id === 'drying_rack') stored = camp.rack ? 1 : 0;
      else if (item.id === 'torch') stored = (camp.torches || []).length;
      else if (item.id === 'fence' || item.id === 'palisade') stored = (camp.walls || []).filter(w => w.kind === item.id).length;
      else if (item.id === 'fire_pit_coal') stored = camp.firePit ? 1 : 0;
      else if (item.id === 'furnace' || item.id === 'anvil') stored = camp[item.id] ? 1 : 0;
    }
  } else if (item.source === 'deposit') {
    stored = 0;
  } else {
    stored = storageCount(camp, item.id);
  }
  return { carried, stored, worn };
}

export function itemDiscovery(sim, item) {
  const h = selectedAgent(sim) || {};
  const mem = h.memory || sim.memory;
  const T = sim.tuning;
  if (item.id === 'berry_good' || item.id === 'berry_bad') {
    const tasted = Boolean(mem.tastedBerries?.[item.id === 'berry_good' ? 'good' : 'bad']);
    if (tasted) return { state: 'known' };
    const seen = hasSeen(mem, 'plants', item.id) || hasSeen(mem, 'plants', 'berry_mystery');
    return { state: seen ? 'seen' : 'unknown' };
  }
  if (item.source === 'deposit') return { state: hasSeen(mem, 'places', item.id) ? 'known' : 'unknown' };
  const counts = itemCounts(sim, item);
  if (counts.carried > 0 || counts.stored > 0 || counts.worn) return { state: 'known' };
  if (hasSeen(mem, 'items', item.id)) return { state: 'known' };
  if (item.source === 'plant' && hasSeen(mem, 'plants', item.id)) return { state: 'known' };
  if (item.id === 'fire' && hasSeen(mem, 'places', 'fire')) return { state: 'known' };
  if (hasDiscovery(mem, item.id)) return { state: 'known' };
  let locked = null;
  for (const r of itemRecipes(T, item.id)) {
    const st = getRecipeState(r.id, mem, h.inventory || {}, sim.world);
    if (st.state === 'known') {
      // Knowing how to cook meat does not by itself reveal cooked fish.
      if (item.id !== 'fish_cooked') return { state: 'known' };
    } else if (st.state === 'locked') locked = st;
  }
  return locked || { state: 'unknown' };
}

const num = n => String(Math.round(Number(n) * 1000) / 1000);
const signed = n => (n > 0 ? '+' : '') + num(n);
const pct = n => Math.round(n * 100) + '%';

export function itemStats(sim, item) {
  const T = sim.tuning;
  const id = item.id;
  const d = item.def || {};
  const h = selectedAgent(sim) || {};
  const C = T.camp2 || {};
  const tools = T.tools || {};
  const rows = [];
  const add = (label, value) => {
    if (value !== undefined && value !== null && value !== '') rows.push([label, String(value)]);
  };
  const tps = T.sim?.ticksPerSecond || 10;
  const days = ticks => {
    const n = ticks / (T.sim?.dayLengthTicks || 2400);
    return num(n) + (n === 1 ? ' day' : ' days');
  };
  const base = baseItemId(id);
  const w = T.combat?.weapons?.[id];

  if (item.source === 'deposit') {
    const dep = T.caves.deposits[d.type];
    add('Yield', dep.qty + ' × ' + (T.items[dep.item]?.label || dep.item));
    add('Required tool', dep.tier >= 2 ? 'Iron Pickaxe' : 'Stone Pickaxe or Iron Pickaxe');
    add('Strikes', d.type === 'coal' ? 2 : 4);
    add('When depleted', d.wall ? 'Recessed wall (blocking)' : 'Walkable rubble');
    return rows;
  }
  if (id === 'arrow_obsidian') {
    add('Damage', 'Bow damage +' + num(d.weaponDamageBonus || 0));
    add('Sharpness', num(d.sharpness || 0));
  }
  if (T.caves?.pickaxes?.[id]) {
    const p = T.caves.pickaxes[id];
    add('Mining tier', p.tier);
    add('Can mine', p.tier >= 2 ? 'Coal, iron, obsidian' : 'Coal, iron');
    add('Time per strike', num(p.strikeTicks / tps) + ' s');
  }
  if (id === 'cave_torch') {
    add('Burn time', num(T.caves.torchTicks / tps) + ' s');
    add('Light radius', num(T.caves.torchRadius) + ' tiles');
  }
  if (id === 'coal') add('Use', 'Fuel for the coal fire pit, furnace and torches');
  if (id === 'iron_ore') add('Use', 'Smelt into iron ingots in a furnace');
  if (id === 'iron_ingot') add('Use', 'Build an anvil and forge iron gear');
  if (id === 'obsidian') add('Use', 'Knap into obsidian shards');
  if (id === 'obsidian_shards') add('Use', 'Make obsidian knives and arrows');
  if (id === 'spear_tip_iron') add('Use', 'Attach to a stick at an anvil');
  if (d.sharpness != null && id !== 'arrow_obsidian') add('Sharpness', num(d.sharpness));
  if (id === 'axe_iron') add('Chopping', 'Faster, more damage; +1 stick per tree');

  if (w) {
    add('Damage', 'Base attack +' + num(w.damage));
    add('Reach', num(w.reach) + ' tiles');
    add('Combat weight', num(w.weight));
    if (w.hitBonus != null) add('Hit bonus', signed(Math.round(w.hitBonus * 100)) + '%');
    if (T.combat.swing) {
      const sw = swingStats(h.stats, T, id);
      add('Swing', num(sw.interval / tps) + ' s · ' + num(Math.round(sw.stamina * 10) / 10) + ' stamina');
    }
    add('Throwable', w.throwable && T.combat.throwing?.enabled !== false
      ? 'Yes' + (T.combat.throwing ? ' (' + num(T.combat.throwing.minRange) + '–' + num(T.combat.throwing.maxRange) + ' tiles)' : '')
      : 'No');
  } else if (id === 'bow') {
    add('Damage', 'Base attack +' + num(d.weaponDamageBonus));
    add('Reach', num(d.minRange) + '–' + num(d.range) + ' tiles');
    add('Hit bonus', signed(Math.round(d.hitBonus * 100)) + '%');
    add('Ammunition', 'Arrow');
    add('Throwable', 'No — fires arrows');
  } else if (base === 'arrow') {
    add('Use', 'Ammunition for the bow');
    add('Reach', T.items.bow ? num(T.items.bow.range) + ' tiles when fired' : null);
    add('Throwable', 'No — fired from a bow');
  }

  if (item.category === 'weapons' || item.category === 'tools') {
    let material = null;
    if (id.endsWith('_iron')) material = 'Iron';
    else if (id.endsWith('_obsidian')) material = 'Obsidian';
    else if (['spear', 'knife', 'axe', 'hammer', 'pickaxe_stone'].includes(id)) material = 'Stone';
    else if (['bone_hook', 'bone_needle'].includes(id)) material = 'Bone';
    else if (['bow', 'fishing_rod', 'digging_stick'].includes(id)) material = 'Wood';
    else if (id === 'arrow') material = 'Flint';
    add('Material', material);
    if (WEAR_TOOLS.includes(id)) {
      const max = tools.maxDurabilityByItem?.[id] ?? tools.maxDurability ?? 100;
      const current = (h.inventory?.[id] || 0) > 0 ? (h.durability?.[id] ?? max) : null;
      add('Durability', current != null ? Math.round(current) + ' / ' + max : max);
      const repair = tools.repairMaterial?.[id];
      if (repair) add('Repair material', T.items[repair]?.label || repair);
    }
    if (d.caveReady) add('Cave ready', 'Yes');
  }

  if (id === 'knife') add('Skinning time', tools.skinSeconds != null ? num(tools.skinSeconds) + ' s' : null);
  if (id === 'hammer' && tools.hammerBuildFactor != null) add('Build time', '×' + num(tools.hammerBuildFactor));
  if ((id === 'hammer_iron' || id === 'hammer_obsidian') && tools.hammerBuildFactor != null) add('Build time', '×' + num(tools.hammerBuildFactor * (id === 'hammer_iron' ? .85 : .92)));
  if (id === 'fishing_rod') {
    add('Fishing range', tools.fishRadius != null ? num(tools.fishRadius) + ' tiles' : null);
    add('Base catch chance', tools.fishBaseSuccess != null ? pct(tools.fishBaseSuccess) : null);
  }
  if (id === 'bone_needle') {
    add('Sewing time', tools.needleDurationFactor != null ? '×' + num(tools.needleDurationFactor) : null);
    add('Sewing success', tools.needleSuccessBonus != null ? signed(Math.round(tools.needleSuccessBonus * 100)) + '%' : null);
  }
  if (id === 'digging_stick' && tools.digRootBonus != null) add('Root food bonus', signed(tools.digRootBonus));

  if (d.food != null) {
    add('Hunger restored', signed(d.food));
    if (d.thirst) add('Thirst restored', signed(d.thirst));
    if (d.healthDelta) add('Health', signed(d.healthDelta));
    if (d.staminaDelta) add('Stamina', signed(d.staminaDelta));
    if (d.intelligenceBoost) add('Intelligence', signed(d.intelligenceBoost));
    if (d.poisonous) add('Safety', 'Poisonous');
    const spoil = C.spoilTicks?.[id];
    add('Spoilage', spoil ? 'Spoils after ' + days(spoil) : 'Does not spoil');
  }

  if (id === 'clothing' && T.needs?.temp?.clothingInsulation != null) {
    add('Insulation', pct(T.needs.temp.clothingInsulation) + ' less cold loss');
  }
  if (id === 'waterskin') {
    add('Capacity', num(tools.waterskinCapacity) + ' drinks');
    add('Per drink', signed(tools.waterskinDrink) + ' thirst');
    if ((h.inventory?.waterskin || 0) > 0) add('Water left', num(h.waterskinWater || 0) + ' / ' + num(tools.waterskinCapacity));
  }

  if (item.source === 'structure') {
    const camp = T.camp || {};
    if (id === 'tent' && camp.tent) {
      add('Shelter radius', num(camp.tent.shelterRadius) + ' tiles');
      add('Cold loss', '×' + num(camp.tent.coldLossMult));
      add('Sleep recovery', '×' + num(camp.tent.sleepRecoverMult));
    }
    if (id === 'bed' && camp.bed) {
      add('Sleep recovery', '×' + num(camp.bed.sleepRecoverMult));
      add('Stamina recovery', '×' + num(camp.bed.staminaRecoverMult));
    }
    if (id === 'basket') add('Capacity', num(C.basketCapacity) + ' weight');
    if (id === 'drying_rack') {
      add('Capacity', num(C.rackSlots) + ' slots');
      add('Drying time', days(C.dryTicks));
    }
    if (id === 'torch') {
      add('Burn time', num(C.torchFuelTicks / tps) + ' s');
      add('Light radius', num(C.torchLightRadius) + ' tiles');
      add('Camp limit', num(C.maxTorches));
    }
    if (id === 'fence' || id === 'palisade') {
      add('Durability', num(C.wallHp) + ' HP');
      if (id === 'fence' && C.fenceBlocks) add('Blocks', C.fenceBlocks.join(', '));
    }
    if (id === 'fire' && T.combat?.fire) add('Fire radius', num(T.combat.fire.fireRadius) + ' tiles');
    if (id === 'fire_pit_coal') {
      const F = T.caves.firePit;
      add('Fuel', 'Coal or wood');
      add('Burn time', '×' + num(F.burnMultiplier) + ' per fuel');
      add('Warmth radius', num(F.warmthRadius) + ' tiles');
    }
    if (id === 'furnace') {
      add('Use', 'Smelts Iron Ore + Coal into Iron Ingot');
      add('Smelting time', num(T.caves.furnace.smeltTicks / tps) + ' s');
    }
    if (id === 'anvil') add('Use', 'Forges iron pickaxes, knives, axes, hammers and spears');
  }

  if (C.itemWeight?.[id] != null) add('Carry weight', num(C.itemWeight[id]));
  if (d.spawnCount != null && d.respawnTicks) add('Respawn', num(d.respawnTicks / tps) + ' s');
  if (d.regrowTicks) add('Regrowth', num(d.regrowTicks / tps) + ' s');
  return rows;
}

export function itemBeliefs(sim, item) {
  const T = sim.tuning;
  const ids = new Set([item.id]);
  for (const r of itemRecipes(T, item.id)) {
    if (r.id !== 'cooking') ids.add(r.id);
  }
  if (item.source === 'structure') {
    const out = T.recipes?.[item.id]?.output;
    if (out) ids.add(out);
  }
  return listLearnedBeliefs((selectedAgent(sim) || sim).memory).filter(b => {
    if (ids.has(b.subject) || ids.has(b.object)) return true;
    if (item.id === 'meat_cooked' && b.relation === 'cook' && b.subject === 'meat_raw') return true;
    if (item.id === 'fish_cooked' && b.relation === 'cook' && b.subject === 'fish_raw') return true;
    return false;
  });
}
