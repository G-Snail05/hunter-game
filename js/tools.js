// Tools, carcasses, skinning, fishing rod, waterskin and tool wear.
// Sprite keys live in TOOLS_SPRITES so Ælfstan's _newKeys_tools art can be swapped in one place.

import { emitSound } from './audio.js';
import { dist, isWater, findNearestWaterShore } from './world.js';
import { hasDiscovery, recordObservation, markSeen } from './memory.js';

export const TOOLS_SPRITES = {
  hammer: 'item_hammer_stone',
  fishingRod: 'item_rod',
  boneHook: 'item_hook_bone',
  boneNeedle: 'item_needle_bone',
  waterskin: 'item_waterskin',
  waterskinFull: 'item_waterskin_full',
  diggingStick: 'item_digging_stick',
  bone: 'item_bone',
  fishRaw: 'item_fish_raw',
  fishCooked: 'item_fish_cooked',
  knife: 'item_knife_stone',
  spear: 'item_spear',
  axe: 'item_axe_stone',
  bow: 'item_bow',
  bobber: 'fx_bobber',
  ripple: 'fx_ripple',
  durability: {
    full: 'ui_durability_full',
    mid: 'ui_durability_mid',
    low: 'ui_durability_low',
    empty: 'ui_durability_empty'
  }
};

export const WEAR_TOOLS = [
  'knife', 'spear', 'axe', 'hammer', 'fishing_rod', 'bone_needle', 'digging_stick', 'bow',
  'pickaxe_stone', 'pickaxe_iron', 'knife_iron', 'spear_iron', 'axe_iron', 'hammer_iron',
  'knife_obsidian', 'spear_obsidian', 'axe_obsidian', 'hammer_obsidian'
];

// Prefer upgraded tools when the human carries more than one of the same kind.
export function bestTool(inv, kind) {
  if (!inv) return null;
  const order = kind === 'pickaxe' ? ['pickaxe_iron', 'pickaxe_stone']
    : kind === 'knife' ? ['knife_obsidian', 'knife_iron', 'knife']
    : [kind + '_iron', kind + '_obsidian', kind];
  return order.find(id => (inv[id] || 0) > 0) || null;
}

export function maxDurability(T, id) {
  return T?.tools?.maxDurabilityByItem?.[id] ?? T?.tools?.maxDurability ?? 100;
}

const TOOL_LABEL = {
  knife: 'knife', spear: 'spear', axe: 'axe', hammer: 'hammer', fishing_rod: 'fishing rod',
  bone_needle: 'bone needle', digging_stick: 'digging stick', bow: 'bow',
  pickaxe_stone: 'stone pickaxe', pickaxe_iron: 'iron pickaxe',
  knife_iron: 'iron knife', spear_iron: 'iron spear', axe_iron: 'iron axe', hammer_iron: 'iron hammer',
  knife_obsidian: 'obsidian knife', spear_obsidian: 'obsidian spear', axe_obsidian: 'obsidian axe', hammer_obsidian: 'obsidian hammer'
};

function cfg(sim) {
  return sim.tuning.tools || {};
}

function log(sim, text, kind = 'info') {
  if (!Array.isArray(sim.log)) return;
  sim.log.unshift({ tick: sim.tick, day: sim.day, text, kind });
  const limit = sim.tuning.sim.logHistoryLimit || 80;
  if (sim.log.length > limit) sim.log.length = limit;
}

export function ensureToolState(sim, agent = sim.human) {
  const h = agent;
  if (!h.durability) h.durability = {};
  if (h.waterskinWater == null) h.waterskinWater = 0;
  if (!h.skills.fishing) h.skills.fishing = { uses: 0, level: 0 };
  if (!h.skills.skinning) h.skills.skinning = { uses: 0, level: 0 };
  if (!sim.world.skeletons) sim.world.skeletons = [];
  for (const id of WEAR_TOOLS) {
    if ((h.inventory[id] || 0) > 0 && h.durability[id] == null) h.durability[id] = maxDurability(sim.tuning, id);
  }
}

export function toolDurability(sim, id, agent = sim.human) {
  const h = agent;
  ensureToolState(sim, h);
  if ((h.inventory[id] || 0) <= 0) return 0;
  return h.durability[id] ?? (maxDurability(sim.tuning, id));
}

export function wearPenalty(sim, id, agent = sim.human) {
  const h = agent;
  const C = cfg(sim);
  const d = toolDurability(sim, id, h);
  if ((h.inventory[id] || 0) <= 0) return 0;
  if (d <= (C.wornBelow ?? 35)) return C.wornPenalty ?? 0.08;
  return 0;
}

export function noteToolMade(sim, id, agent = sim.human) {
  if (!WEAR_TOOLS.includes(id)) return;
  const h = agent;
  ensureToolState(sim, h);
  h.durability[id] = maxDurability(sim.tuning, id);
}

export function wearTool(sim, id, amount, agent = sim.human) {
  if (!WEAR_TOOLS.includes(id)) return;
  const h = agent;
  if ((h.inventory[id] || 0) <= 0) return;
  ensureToolState(sim, h);
  const C = cfg(sim);
  const before = h.durability[id] ?? (C.maxDurability ?? 100);
  const wearMult = sim.tuning.combat?.enabled ? (sim.tuning.combat.survival?.[sim.spawnBiome]?.toolWear ?? 1) : 1;
  const next = Math.max(0, before - (amount ?? C.wearPerUse ?? 3) * wearMult * (C.wearMultiplierByItem?.[id] ?? 1));
  h.durability[id] = next;
  if (next <= 0) {
    h.inventory[id] = Math.max(0, (h.inventory[id] || 0) - 1);
    h.durability[id] = 0;
    log(sim, `The ${TOOL_LABEL[id]} broke.`, 'craft');
    h.toolBroke = id;
  } else if (before > (C.wornBelow ?? 35) && next <= (C.wornBelow ?? 35)) {
    log(sim, `The ${TOOL_LABEL[id]} is worn.`, 'info');
  }
}

function repairMaterial(sim, id) {
  return (cfg(sim).repairMaterial || {})[id] || 'stick';
}

export function repairTool(sim, id, agent = sim.human) {
  const h = agent;
  ensureToolState(sim, h);
  if (!sim.world.camp) return false;
  const camp = sim.world.camp;
  if (dist(h.x, h.y, camp.x, camp.y) > (sim.tuning.camp?.radius ?? 3.4) + 0.4) return false;
  const broken = (h.inventory[id] || 0) <= 0 && h.toolBroke === id;
  if ((h.inventory[id] || 0) <= 0 && !broken) return false;
  const mat = repairMaterial(sim, id);
  if ((h.inventory[mat] || 0) <= 0) return false;
  h.inventory[mat] -= 1;
  if (broken) h.inventory[id] = (h.inventory[id] || 0) + 1;
  h.durability[id] = maxDurability(sim.tuning, id);
  if (h.toolBroke === id) h.toolBroke = null;
  log(sim, `Repaired the ${TOOL_LABEL[id]} at camp.`, 'craft');
  emitSound(sim, 'sfx_craft_knap');
  return true;
}

export function markCarcass(sim, animal) {
  if (animal.kind === 'fish') return;
  animal.carcass = true;
  animal.skinned = false;
  animal.skeleton = false;
  animal.spoiled = false;
  animal.carcassTick = sim.tick;
  animal.carcassStage = 'dead';
}

export function skinDuration(sim, agent = sim.human) {
  const h = agent;
  const C = cfg(sim);
  const level = h.skills?.skinning?.level || 0;
  const base = C.skinSeconds ?? 3.2;
  const sec = Math.max(1.1, base * (1 - level * 0.12));
  const k = bestTool(h.inventory, 'knife');
  const worn = k ? wearPenalty(sim, k, h) : 0;
  const upgrade = k && k !== 'knife' ? (k === 'knife_obsidian' ? .7 : .8) : 1;
  return Math.max(1, Math.round(sec * (1 + worn) * upgrade * sim.tuning.sim.ticksPerSecond));
}

function addItem(sim, kind, n, agent = sim.human) {
  if (n <= 0) return;
  const h = agent;
  h.inventory[kind] = (h.inventory[kind] || 0) + n;
  markSeen(h.memory, 'items', kind, sim.tick);
}

export function finishSkin(sim, animal, agent = sim.human) {
  const T = sim.tuning;
  const C = cfg(sim);
  const h = agent;
  const def = T.animals[animal.kind];
  const knifeId = bestTool(h.inventory, 'knife');
  const knife = Boolean(knifeId);
  const level = h.skills?.skinning?.level || 0;
  let meat = def.meatCount || 1;
  if (animal.spoiled) meat = Math.max(1, Math.floor(meat / 2));
  if (!knife) meat = Math.max(1, meat - (C.noKnifeMeatLoss ?? 0));
  addItem(sim, 'meat_raw', meat, h);

  let hide = 0;
  if (def.hide > 0 && !animal.spoiled) {
    if (knife) hide = def.hide;
    else if (sim.rng.chance(C.noKnifeHideChance ?? 0.5)) hide = Math.max(1, Math.floor(def.hide / 2) || 1);
  }
  addItem(sim, 'hide', hide, h);

  const fatBase = T.camp2?.fatFromKill?.[animal.kind] ?? (def.meatCount >= 2 ? 1 : 0);
  if (knife && fatBase > 0 && !animal.spoiled) addItem(sim, 'fat', fatBase, h);

  let bones = 0;
  if (knife && !animal.spoiled) {
    const lo = C.boneMin ?? 1;
    const hi = C.boneMax ?? 3;
    bones = sim.rng.int(lo, hi);
    if (level >= 2 && bones < hi) bones += 0;
    addItem(sim, 'bone', bones, h);
  }

  if (knife) wearTool(sim, knifeId || 'knife', C.wearSkin ?? 4, h);
  addSkillUseLocal(sim, 'skinning', h);

  sim.skinsDone = (sim.skinsDone || 0) + 1;
  animal.carcass = false;
  animal.skinned = true;
  animal.skeleton = true;
  animal.skeletonTick = sim.tick;
  const bits = [`${meat} meat`];
  if (hide) bits.push(`${hide} hide`);
  if (fatBase && knife && !animal.spoiled) bits.push('fat');
  if (bones) bits.push(`${bones} bone${bones === 1 ? '' : 's'}`);
  log(sim, `Skinned a ${def.label} carcass${knife ? '' : ' without a knife'} (${bits.join(', ')}). A skeleton is left behind.`, 'hunt');
  recordObservation(h.memory, {
    subject: knife ? knifeId : 'hands', relation: 'skin', object: animal.kind,
    success: true, value: knife ? 0.86 : 0.55,
    tick: sim.tick, intelligence: h.stats.intelligence, tuning: T
  });
}

function addSkillUseLocal(sim, skillId, agent = sim.human) {
  const sk = agent.skills?.[skillId];
  if (!sk) return;
  const c = sim.tuning.skills?.[skillId] || {};
  sk.uses += 1;
  sk.level = Math.min(c.maxLevel ?? 3, Math.floor(sk.uses / (c.usesPerLevel ?? 3)));
  sk.lastUsedTick = sim.tick;
}

export function updateCarcasses(sim) {
  const C = cfg(sim);
  const spoil = C.carcassSpoilTicks ?? 1400;
  for (const a of sim.world.animals) {
    if (!a.carcass || a.skinned) continue;
    if (a.carcassStage === 'dead' && sim.tick - (a.carcassTick ?? sim.tick) >= (C.deadHoldTicks ?? 40)) {
      a.carcassStage = 'carcass';
    }
    if (!a.spoiled && sim.tick - (a.carcassTick ?? a.deadAtTick ?? sim.tick) > spoil) {
      a.spoiled = true;
      log(sim, `A ${sim.tuning.animals[a.kind].label} carcass spoiled.`, 'info');
    }
  }
  // Light predator interest: a spoiled carcass can draw a nearby predator a step closer.
  if (sim.tick % 40 === 0) {
    const spoiled = sim.world.animals.filter(a => a.carcass && a.spoiled);
    if (spoiled.length) {
      for (const p of sim.world.animals) {
        if (!p.alive) continue;
        const def = sim.tuning.animals[p.kind];
        if (!def || def.attack <= 0 || def.behavior === 'prey') continue;
        let best = null, bd = C.predatorSmellRadius ?? 7;
        for (const c of spoiled) {
          const d = dist(p.x, p.y, c.x, c.y);
          if (d < bd && d > 0.8) { bd = d; best = c; }
        }
        if (best && sim.rng.chance(C.predatorSmellChance ?? 0.18)) {
          const dx = best.x - p.x, dy = best.y - p.y;
          const len = Math.hypot(dx, dy) || 1;
          p.x += (dx / len) * 0.45;
          p.y += (dy / len) * 0.45;
        }
      }
    }
  }
  const fade = C.skeletonFadeTicks ?? 900;
  for (const a of sim.world.animals) {
    if (a.skeleton && !a.skeletonGone) {
      const age = sim.tick - (a.skeletonTick ?? sim.tick);
      if (age > fade) a.skeletonGone = true;
      else if (age > fade * 0.55) a.skeletonFaded = true;
    }
  }
}

export function fishNearby(sim, x, y) {
  const r = cfg(sim).fishRadius ?? 6;
  let n = 0;
  for (const a of sim.world.animals) {
    if (a.alive && a.kind === 'fish' && dist(x, y, a.x, a.y) <= r) n++;
  }
  return n;
}

export function fishingSuccess(sim, x, y, agent = sim.human) {
  const C = cfg(sim);
  const level = agent.skills?.fishing?.level || 0;
  const near = fishNearby(sim, x, y);
  let p = (C.fishBaseSuccess ?? 0.28) + level * (C.fishSkillBonus ?? 0.12) + Math.min(3, near) * (C.fishNearbyBonus ?? 0.14);
  p -= wearPenalty(sim, 'fishing_rod');
  if (near <= 0) p *= 0.35;
  return Math.max(0.05, Math.min(0.95, p));
}

export function fillWaterskin(sim, agent = sim.human) {
  const h = agent;
  ensureToolState(sim, h);
  if ((h.inventory.waterskin || 0) <= 0) return false;
  const cap = cfg(sim).waterskinCapacity ?? 3;
  if (h.waterskinWater >= cap) return false;
  h.waterskinWater = cap;
  log(sim, 'Filled the waterskin.', 'info');
  return true;
}

export function drinkWaterskin(sim, agent = sim.human) {
  const h = agent;
  ensureToolState(sim, h);
  if ((h.inventory.waterskin || 0) <= 0 || h.waterskinWater <= 0) return false;
  h.waterskinWater -= 1;
  h.needs.thirst = Math.min(100, h.needs.thirst + (cfg(sim).waterskinDrink ?? 28));
  log(sim, 'Drank from the waterskin.', 'info');
  emitSound(sim, 'sfx_drink');
  return true;
}

export function hammerSpeed(sim, agent = sim.human) {
  const h = agent;
  const id = bestTool(h.inventory, 'hammer');
  if (!id) return 1;
  const worn = wearPenalty(sim, id, h);
  return (cfg(sim).hammerBuildFactor ?? 0.72) * (id === 'hammer_iron' ? .85 : id === 'hammer_obsidian' ? .92 : 1) * (1 + worn);
}

export function needleFactor(sim, agent = sim.human) {
  const h = agent;
  if ((h.inventory.bone_needle || 0) <= 0) return { duration: 1, success: 0 };
  const worn = wearPenalty(sim, 'bone_needle', h);
  return {
    duration: (cfg(sim).needleDurationFactor ?? 0.7) * (1 + worn),
    success: (cfg(sim).needleSuccessBonus ?? 0.12) * (1 - worn)
  };
}

export function rootBonus(sim, plantKind, agent = sim.human) {
  if (plantKind !== 'root') return 0;
  const h = agent;
  if ((h.inventory.digging_stick || 0) <= 0) return 0;
  const worn = wearPenalty(sim, 'digging_stick', h);
  return (cfg(sim).digRootBonus ?? 8) * (1 - worn);
}

export function toolsCandidates(inputs, mem, tuning, pushCandidate) {
  const C = tuning.tools || {};
  const inv = inputs.inventory || {};
  const needs = inputs.needs;
  const intel = inputs.stats.intelligence;
  const camp = inputs.camp;

  for (const c of inputs.nearbyCarcasses || []) {
    if (c.spoiled && needs.hunger > 45) continue;
    const knife = Boolean(bestTool(inv, 'knife'));
    pushCandidate({
      type: 'skin',
      targetId: c.id,
      targetPos: { x: c.x, y: c.y },
      label: knife ? 'Skin carcass' : 'Butcher carcass',
      needWeight: Math.max(0.35, (1 - needs.hunger / 100) * 1.35 + 0.25),
      expectedValue: knife ? 0.9 : 0.62,
      confidence: 0.55,
      curiosity: 0.05
    });
  }

  const recipes = ['hammer', 'fishing_rod', 'bone_needle', 'waterskin', 'digging_stick'];
  for (const recipeId of recipes) {
    const recipe = tuning.recipes[recipeId];
    if (!recipe) continue;
    const minIntel = tuning.crafting?.minIntel?.[recipeId];
    if (minIntel !== undefined && intel < minIntel) continue;
    if (inputs.blockedCrafts && inputs.blockedCrafts.includes(recipeId)) continue;
    if ((inv[recipe.output] || 0) >= 1) continue;
    const isCold = inputs.currentBiome === 'uplands' || inputs.climateId === 'cold';
    if (recipeId === 'waterskin' && isCold && !inputs.wearingClothing && (inv.hide || 0) < 2) continue;
    const needWalls = Boolean(camp && ((camp.walls?.length || 0) < 8) && (inv.fibre || 0) >= 1);
    if (needWalls && (recipeId === 'digging_stick' || recipeId === 'fishing_rod') && (inv.stick || 0) < 3) continue;
    if (recipe.requiresTool && (inv[recipe.requiresTool] || 0) <= 0) continue;
    let ok = true;
    for (const [k, q] of Object.entries(recipe.inputs)) if ((inv[k] || 0) < q) ok = false;
    if (!ok) continue;
    const known = hasDiscovery(mem, recipeId);
    pushCandidate({
      type: known ? 'craft' : 'experiment',
      recipeId,
      label: known ? `Craft ${recipe.label}` : `Try ${recipe.label}`,
      needWeight: recipeId === 'hammer' && camp ? 0.72 : (recipeId === 'hammer' ? 0.5 : 0.34),
      expectedValue: known ? 0.78 : 0.55,
      confidence: known ? 0.6 : 0.2,
      curiosity: known ? 0.02 : (recipeId === 'hammer' ? 0.55 : 0.28)
    });
  }

  if ((inv.fishing_rod || 0) > 0 && inputs.nearestWaterShore && needs.hunger < 78) {
    const shore = inputs.nearestWaterShore;
    const near = inputs.fishNearShore || 0;
    pushCandidate({
      type: 'fish_rod',
      targetPos: { x: shore.x, y: shore.y },
      label: 'Fish with rod',
      needWeight: Math.max(0.16, (1 - needs.hunger / 100) * 0.95),
      expectedValue: 0.45 + Math.min(3, near) * 0.12,
      confidence: 0.4,
      curiosity: 0.08
    });
  }

  if ((inv.waterskin || 0) > 0 && inputs.nearestWaterShore && (inputs.waterskinWater || 0) < (C.waterskinCapacity ?? 3)) {
    const shore = inputs.nearestWaterShore;
    pushCandidate({
      type: 'fill_waterskin',
      targetPos: { x: shore.x, y: shore.y },
      label: 'Fill waterskin',
      needWeight: 0.22 + (1 - needs.thirst / 100) * 0.25,
      expectedValue: 0.7,
      confidence: 0.5,
      curiosity: 0.04
    });
  }

  if ((inv.waterskin || 0) > 0 && (inputs.waterskinWater || 0) > 0 && needs.thirst < 55) {
    const shore = inputs.nearestWaterShore;
    const away = !shore || shore.dist > 2.2;
    if (away || needs.thirst < 38) {
      pushCandidate({
        type: 'drink_waterskin',
        label: 'Drink from waterskin',
        needWeight: Math.pow(Math.max(0, 1 - needs.thirst / 100), tuning.ai?.thirstUrgencyPower ?? 2) * 1.25,
        expectedValue: 0.88,
        confidence: 0.7,
        curiosity: 0
      });
    }
  }

  if (camp && inputs.durability) {
    const plannedRepair = tuning.planner?.enabled !== false && tuning.planner && intel >= tuning.planner.midIntel;
    const repairBelow = plannedRepair ? Math.max(C.repairBelow ?? 42, tuning.planner.repairBelow - 0.01) : (C.repairBelow ?? 42);
    for (const id of WEAR_TOOLS) {
      const broken = (inv[id] || 0) <= 0 && inputs.toolBroke === id;
      const worn = (inv[id] || 0) > 0 && (inputs.durability[id] ?? 100) <= repairBelow;
      if (!broken && !worn) continue;
      const mat = (C.repairMaterial || {})[id] || 'stick';
      if ((inv[mat] || 0) <= 0 && !inputs.storageHas?.[mat]) continue;
      pushCandidate({
        type: 'repair_tool',
        toolId: id,
        targetPos: { x: camp.x, y: camp.y },
        label: `Repair ${TOOL_LABEL[id]}`,
        needWeight: broken ? 0.62 : 0.4,
        expectedValue: 0.8,
        confidence: 0.6,
        curiosity: 0
      });
    }
  }
}

export function executeToolsAction(sim, act, dt, moveToward, agent = sim.human) {
  const h = agent;
  const C = cfg(sim);
  ensureToolState(sim, h);

  if (act.type === 'skin') {
    const animal = sim.world.animals.find(a => a.id === act.targetId && a.carcass && !a.skinned);
    if (!animal) { h.action = null; return; }
    if (dist(h.x, h.y, animal.x, animal.y) > 1.15) {
      moveToward(sim, animal.x, animal.y, dt, 1.0, h);
      return;
    }
    h.pose = 'skin';
    h.poseTimer = 6;
    h.skinning = h.skinning && h.skinning.id === animal.id ? h.skinning : { id: animal.id, ticks: 0, duration: skinDuration(sim, h) };
    h.skinning.ticks += 1;
    h.thought = `Skinning… ${Math.min(100, Math.round(h.skinning.ticks / h.skinning.duration * 100))}%`;
    if (h.skinning.ticks < h.skinning.duration) return;
    finishSkin(sim, animal, h);
    h.skinning = null;
    h.action = null;
    return;
  }

  if (act.type === 'fish_rod') {
    if ((h.inventory.fishing_rod || 0) <= 0 || !act.targetPos) { h.action = null; return; }
    if (dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.15) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 1.0, h);
      return;
    }
    h.pose = 'fish';
    h.fishing = h.fishing || { ticks: 0, duration: Math.round((C.fishSeconds ?? 4.5) * sim.tuning.sim.ticksPerSecond) };
    h.fishing.ticks += 1;
    h.thought = 'Fishing…';
    if (h.fishing.ticks < h.fishing.duration) return;
    const p = fishingSuccess(sim, h.x, h.y, h);
    wearTool(sim, 'fishing_rod', C.wearFish ?? 3, h);
    addSkillUseLocal(sim, 'fishing', h);
    if (sim.rng.chance(p)) {
      addItem(sim, 'fish_raw', 1, h);
      emitSound(sim, 'sfx_pickup');
      // Catch a nearby fish so water fish are actually removed when caught.
      let best = null, bd = C.fishRadius ?? 6;
      for (const a of sim.world.animals) {
        if (!a.alive || a.kind !== 'fish') continue;
        const d = dist(h.x, h.y, a.x, a.y);
        if (d < bd) { bd = d; best = a; }
      }
      if (best) {
        best.alive = false;
        best.deadAtTick = sim.tick;
        best.carcass = false;
      }
      log(sim, 'Caught a raw fish with the fishing rod.', 'hunt');
      recordObservation(h.memory, {
        subject: 'fishing_rod', relation: 'catch', object: 'fish',
        success: true, value: 0.84,
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: sim.tuning
      });
    } else {
      log(sim, 'The fishing rod came up empty.', 'info');
      recordObservation(h.memory, {
        subject: 'fishing_rod', relation: 'catch', object: 'fish',
        success: false, value: -0.1,
        tick: sim.tick, intelligence: h.stats.intelligence, tuning: sim.tuning
      });
    }
    h.fishing = null;
    h.action = null;
    return;
  }

  if (act.type === 'fill_waterskin') {
    if (!act.targetPos) { h.action = null; return; }
    if (dist(h.x, h.y, act.targetPos.x, act.targetPos.y) > 1.15) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 1.0, h);
      return;
    }
    fillWaterskin(sim, h);
    h.action = null;
    return;
  }

  if (act.type === 'drink_waterskin') {
    drinkWaterskin(sim, h);
    h.action = null;
    return;
  }

  if (act.type === 'repair_tool') {
    const camp = sim.world.camp;
    if (!camp) { h.action = null; return; }
    if (dist(h.x, h.y, camp.x, camp.y) > (sim.tuning.camp?.radius ?? 3.4)) {
      moveToward(sim, camp.x, camp.y, dt, 1.0, h);
      return;
    }
    const id = act.toolId;
    const mat = repairMaterial(sim, id);
    if ((h.inventory[mat] || 0) <= 0 && camp.basket?.items && (camp.basket.items[mat] || 0) > 0) {
      camp.basket.items[mat] -= 1;
      h.inventory[mat] = (h.inventory[mat] || 0) + 1;
    }
    repairTool(sim, id, h);
    h.action = null;
  }
}

const WEAR_BASE = {
  knife: 'item_knife_stone',
  spear: 'item_spear',
  axe: 'item_axe_stone',
  hammer: 'item_hammer_stone',
  fishing_rod: 'item_rod',
  bone_needle: 'item_needle_bone',
  digging_stick: 'item_digging_stick',
  bow: 'item_bow',
  pickaxe_stone: 'item_pickaxe_stone',
  pickaxe_iron: 'item_pickaxe_iron',
  knife_iron: 'item_knife_iron',
  spear_iron: 'item_spear_iron',
  axe_iron: 'item_axe_iron',
  hammer_iron: 'item_hammer_iron',
  knife_obsidian: 'item_knife_obsidian',
  spear_tip_iron: 'item_spear_tip_iron'
};

export function toolsItemArtKey(kind, durability, waterskinWater = 0) {
  if (kind === 'waterskin') return waterskinWater > 0 ? TOOLS_SPRITES.waterskinFull : TOOLS_SPRITES.waterskin;
  if (kind === 'bone') return TOOLS_SPRITES.bone;
  if (kind === 'fish_raw') return TOOLS_SPRITES.fishRaw;
  if (kind === 'fish_cooked') return TOOLS_SPRITES.fishCooked;
  if (kind === 'bone_hook') return TOOLS_SPRITES.boneHook;
  const base = WEAR_BASE[kind];
  if (!base) return null;
  if (durability == null) return base;
  if (durability <= 0) return base + '_broken';
  if (durability <= 35) return base + '_worn';
  return base;
}

export function carcassSpriteKey(animal) {
  const kind = animal.kind;
  if (!['deer', 'boar', 'wolf', 'bear', 'rabbit', 'chicken'].includes(kind)) return null;
  if (animal.skeletonGone) return null;
  if (animal.skeleton) {
    return animal.skeletonFaded ? 'animal_' + kind + '_skeleton_faded' : 'animal_' + kind + '_skeleton';
  }
  if (animal.carcass) {
    if (animal.carcassStage === 'dead') return 'animal_' + kind + '_dead';
    return 'animal_' + kind + '_carcass';
  }
  return null;
}

export function durabilityBarKey(dur) {
  if (dur == null) return null;
  if (dur <= 0) return TOOLS_SPRITES.durability.empty;
  if (dur < 33) return TOOLS_SPRITES.durability.low;
  if (dur <= 66) return TOOLS_SPRITES.durability.mid;
  return TOOLS_SPRITES.durability.full;
}
