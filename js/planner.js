// Daily planner: stock-aware, intelligence-gated tasks layered over the utility AI.
import { storageCount, canCarry, perimeterProgress } from './camp2.js';
import { boardActive, onPlanGenerated, filterBoardDuplicates } from './board.js';
import { fuelConfig, fuelRequirements, fuelContext, findCampFire, isLowFire, isDuskOrNight } from './fuel.js';
import { delvePlanInfo, delveTaskDone } from './delve.js';
import { recordObservation, getBelief, hasDiscovery } from './memory.js';
import { isWalkable, TILE } from './world.js';
import { treesEnabled, damagedTree } from './trees.js';
import { bestTool as bestWoodTool } from './tools.js';
import { ledgerEnabled, updateLedger, ledgerJob } from './ledger.js';
import { stagesEnabled, stageLevel, stageDef, recipeUnlocked, actionUnlocked, suggestionUnlocked, taskUnlocked, updateStages } from './stages.js';

// Food reserve target in days. Scales with the camp stage (about 2 days early, about 4 by
// Stage 3) and shifts with what the hunter has learned about spoilage and near-starvation.
export function foodTargetDays(sim, agent = sim.human) {
  const T = sim.tuning, P = T.planner || {}, h = agent;
  const m = plannerMemory(h.memory, T);
  const tier = plannerTier(h.stats.intelligence, T);
  const base = P.baseFoodDays ?? 1;
  let target = base;
  const byStage = P.foodDaysByStage;
  if (byStage) {
    const lvl = stagesEnabled(T) ? stageLevel(sim) : 1;
    const keys = Object.keys(byStage).map(Number).filter(k => k <= lvl).sort((a, b) => a - b);
    if (keys.length) target = byStage[String(keys[keys.length - 1])];
    else target = byStage[Object.keys(byStage).sort()[0]];
  }
  // Learned adjustment relative to the original base reserve.
  target += (m.foodBuffer ?? base) - base;
  if (tier === 'high') target += P.highFoodDaysExtra ?? 0;
  return Math.max(P.minFoodDays ?? 0.5, Math.min(P.maxFoodDays ?? 2.5, target));
}

export const SUGGESTIONS = {
  hunt:   { id: 'hunt',   label: 'Hunt' },
  wood:   { id: 'wood',   label: 'Gather wood' },
  fibre:  { id: 'fibre',  label: 'Gather fibre' },
  walls:  { id: 'walls',  label: 'Build walls' },
  explore:{ id: 'explore',label: 'Explore' },
  camp:   { id: 'camp',   label: 'Stay near camp' },
  storage:{ id: 'storage',label: 'Build storage' },
  torches:{ id: 'torches',label: 'Make torches' },
  delve:  { id: 'delve',  label: 'Delve' }
};

const FOOD = ['meat_raw', 'meat_cooked', 'meat_dried', 'fish_raw', 'fish_cooked'];
const TOOLS = ['spear', 'knife', 'axe', 'bow', 'hammer', 'fishing_rod', 'bone_needle', 'digging_stick'];
const MATERIALS = ['stick', 'fibre', 'log', 'stone', 'flint', 'hide', 'feather', 'fat'];

export function plannerEnabled(T) {
  return Boolean(T.planner && T.planner.enabled !== false);
}

export function plannerTier(intel, T) {
  const P = T.planner;
  if (!plannerEnabled(T)) return 'low';
  if (intel >= P.highIntel) return 'high';
  if (intel >= P.midIntel) return 'mid';
  return 'low';
}

export function plannerMemory(mem, T) {
  if (!mem.planner) {
    mem.planner = {
      foodBuffer: T.planner?.baseFoodDays ?? 1,
      skippedHuntTick: null,
      seenSpoilage: 0,
      starving: false,
      lastSpoilLearn: -9999,
      journal: []
    };
  }
  return mem.planner;
}

function log(sim, text, kind = 'plan') {
  sim.log.unshift({ tick: sim.tick, day: sim.day, text, kind });
  const limit = sim.tuning.sim.logHistoryLimit || 80;
  if (sim.log.length > limit) sim.log.length = limit;
}

export function journalNote(sim, text, agent = sim.human) {
  const m = plannerMemory(agent.memory, sim.tuning);
  m.journal.unshift({ tick: sim.tick, day: sim.day, text });
  if (m.journal.length > 20) m.journal.length = 20;
  log(sim, text, 'plan');
}

const keyOf = c => {
  if (!c) return null;
  if (c.targetId !== undefined) return c.type + '#' + c.targetId;
  if (c.recipeId) return c.type + '#' + c.recipeId;
  if (c.type === 'drink') return 'drink';
  return c.type + (c.itemKind ? ':' + c.itemKind : '') + (c.toolId ? ':' + c.toolId : '');
};

export function computeStock(sim, agent = sim.human) {
  const T = sim.tuning, h = agent, inv = h.inventory, camp = sim.world.camp;
  let carried = 0, stored = 0;
  for (const k of FOOD) {
    const f = T.items[k]?.food || 0;
    carried += (inv[k] || 0) * f;
    stored += storageCount(camp, k) * f;
  }
  const sizeMult = 1 + ((h.stats.size ?? 5) - 5) * (T.genes.effects.hungerExtraPerSize || 0);
  const burn = T.needs.decayPerSec.hunger * sizeMult * (T.sim.dayLengthTicks / T.sim.ticksPerSecond);
  const stock = {};
  for (const k of MATERIALS) stock[k] = (inv[k] || 0) + storageCount(camp, k);

  const hideUses = [];
  if (!h.wearingClothing) hideUses.push('clothing');
  if (!(inv.waterskin > 0)) hideUses.push('waterskin');
  if (camp && !camp.bed) hideUses.push('bed');
  if (camp && !camp.tent) hideUses.push('tent');
  let hideTarget = 0;
  for (const id of hideUses) {
    const min = T.crafting?.minIntel?.[id];
    if (min !== undefined && h.stats.intelligence + 1 < min) continue;
    hideTarget += T.recipes[id]?.inputs?.hide || 0;
  }
  hideTarget = Math.min(T.planner?.maxHideTarget ?? 4, hideTarget);

  const m = plannerMemory(h.memory, T);
  const tier = plannerTier(h.stats.intelligence, T);
  const desiredFoodDays = foodTargetDays(sim, h);
  const walls = camp?.walls?.length || 0;
  const wallSlotsLeft = camp ? (stageLevel(sim) >= 3 ? perimeterProgress(sim).remaining : Math.max(0, 8 - walls)) : 0;
  const wallBatch = Math.min(2, wallSlotsLeft);
  const needs = {
    stick: 1 + wallBatch * 2,
    fibre: wallBatch,
    log: (inv.axe > 0 && inv.hammer > 0 && wallSlotsLeft > 0) ? 2 : 0,
    stone: (inv.spear > 0 ? 0 : 1) + (inv.knife > 0 ? 0 : 1),
    flint: 1,
    hide: hideTarget,
    feather: inv.bow > 0 ? 2 : 0,
    fat: 0
  };
  const short = {};
  for (const k of MATERIALS) short[k] = Math.max(0, (needs[k] || 0) - stock[k]);
  const foodDays = (carried + stored) / Math.max(1, burn);
  return {
    carriedFood: carried, storedFood: stored, burnPerDay: burn,
    foodDays, desiredFoodDays, stock, needs, short, hideTarget, wallSlotsLeft
  };
}

function allowed(sim, id, agent = sim.human) {
  const T = sim.tuning, r = T.recipes[id];
  if (!r) return false;
  if (!recipeUnlocked(T, stageLevel(sim), id)) return false;
  const min = T.crafting?.minIntel?.[id];
  if (min !== undefined && agent.stats.intelligence < min) return false;
  if (r.requiresCamp && !sim.world.camp) return false;
  if (r.requiresTool && !(agent.inventory[r.requiresTool] > 0)) return false;
  return true;
}

function campLit(sim) {
  const c = sim.world.camp;
  if (!c) return sim.world.fires.length > 0;
  const r = sim.tuning.camp?.relightRadius ?? 1.6;
  return sim.world.fires.some(f => Math.hypot(f.x - c.x, f.y - c.y) <= r);
}

function newTask(sim, kind, label, cond, extra = {}, agent = sim.human) {
  const m = plannerMemory(agent.memory, sim.tuning);
  m.seq = (m.seq || 0) + 1;
  return {
    id: 't' + m.seq, kind, label, cond, status: 'pending',
    items: [], recipes: [], actions: [], workTicks: 0, activeTicks: 0,
    createdTick: sim.tick, ...extra
  };
}

function gatherTask(sim, item, target, label, priority = 50, extra = {}, agent = sim.human) {
  return newTask(sim, 'gather', label, { type: 'stock', item, min: target }, {
    items: [item], priority,
    actions: item === 'stick' || item === 'log' ? ['chop'] : [],
    ...extra
  }, agent);
}

function craftTask(sim, id, label, priority = 50, extra = {}, agent = sim.human) {
  const T = sim.tuning, h = agent, r = T.recipes[id];
  const items = [];
  if (plannerTier(h.stats.intelligence, T) === 'high' || extra.preGather) {
    for (const [k, q] of Object.entries(r?.inputs || {})) {
      if ((h.inventory[k] || 0) < q && MATERIALS.includes(k)) items.push(k);
    }
  }
  return newTask(sim, 'craft', label, { type: 'craft', recipe: id, start: countMade(sim, id, h) }, {
    recipes: [id], items, priority, ...extra
  }, h);
}

function countMade(sim, id, agent = sim.human) {
  const h = agent, c = sim.world.camp, r = sim.tuning.recipes[id];
  if (id === 'fire') return campLit(sim) ? 1 : 0;
  if (id === 'tent') return c?.tent ? 1 : 0;
  if (id === 'bed') return c?.bed ? 1 : 0;
  if (id === 'basket') return c?.basket ? 1 : 0;
  if (id === 'drying_rack') return c?.rack ? 1 : 0;
  if (id === 'torch') return c?.torches?.length || 0;
  if (id === 'clothing') return h.wearingClothing ? 1 : 0;
  if (id === 'fence' || id === 'palisade') return c?.walls?.length || 0;
  return h.inventory[r?.output || id] || 0;
}

function wallTask(sim, priority = 60, suggested = false, agent = sim.human) {
  const c = sim.world.camp, h = agent;
  const walls = c?.walls?.length || 0;
  const full = stageLevel(sim) >= 3 && c;
  const left = full ? Math.max(1, perimeterProgress(sim).remaining) : Math.max(1, 8 - walls);
  // Stage 3+: the job is the whole perimeter, so it stays open until the ring is closed.
  const count = full ? left : Math.min(suggested ? 2 : (plannerTier(h.stats.intelligence, sim.tuning) === 'high' ? 2 : 1), left);
  const target = walls + count;
  const haveMats = (h.inventory.stick || 0) >= 2 && (h.inventory.fibre || 0) >= 1;
  if (full) {
    const pp = perimeterProgress(sim);
    return newTask(sim, 'walls', 'Complete camp perimeter (' + pp.filled + '/' + pp.total + ')', { type: 'walls', target, perimeter: pp.filled + count }, {
      recipes: ['fence', 'palisade'], items: ['stick', 'fibre'],
      actions: (h.inventory.axe > 0 || h.inventory.axe_iron > 0) ? ['chop'] : [], priority
    }, h);
  }
  return newTask(sim, 'walls', haveMats ? 'Build camp wall' : 'Gather sticks for wall', { type: 'walls', target }, {
    recipes: ['fence', 'palisade'], items: ['stick', 'fibre'],
    actions: h.inventory.axe > 0 ? ['chop'] : [], priority
  }, h);
}

function huntTask(sim, s, priority = 80, agent = sim.human) {
  const h = agent;
  return newTask(sim, 'hunt', 'Hunt for food', {
    type: 'food', min: Math.max(0.5, s.desiredFoodDays), startKills: h.huntsWon || 0
  }, { actions: ['hunt', 'fish_rod', 'skin'], priority }, h);
}

export function taskDone(sim, t, s = null, agent = sim.human) {
  const h = agent, c = sim.world.camp, inv = h.inventory, d = t.cond;
  if (!s) s = computeStock(sim, h);
  switch (d.type) {
    case 'stock': return (s.stock[d.item] || 0) >= d.min;
    case 'multi': return Object.entries(d.min).every(([k, v]) => (s.stock[k] || 0) >= v);
    case 'food':
      return s.foodDays >= d.min || ((h.huntsWon || 0) > d.startKills && s.foodDays >= Math.min(d.min, 0.6));
    case 'kills': return (h.huntsWon || 0) >= d.target;
    case 'craft': return countMade(sim, d.recipe, h) > d.start;
    case 'walls': {
      if (!c) return false;
      if (d.perimeter != null) {
        const pp = perimeterProgress(sim);
        return pp.complete || pp.filled >= d.perimeter;
      }
      return (c.walls?.length || 0) >= d.target;
    }
    case 'delve': return delveTaskDone(sim, t, h);
    case 'repair': return !(inv[d.tool] > 0) && h.toolBroke !== d.tool ? true : (h.durability?.[d.tool] ?? 100) >= 80;
    case 'waterskin': return !(inv.waterskin > 0) || (h.waterskinWater || 0) >= (sim.tuning.tools?.waterskinCapacity ?? 3);
    case 'torch': return !c || !(c.torches || []).some(x => x.state !== 'lit' || x.fuel < (sim.tuning.camp2?.torchRefuelBelow ?? 120));
    case 'wallRepair': return !c || !(c.walls || []).some(w => w.state === 'damaged' || w.state === 'broken');
    case 'deposit': return t.workTicks > 0 && h.action?.type !== 'deposit';
    case 'refuel': {
      const fire = findCampFire(sim);
      if (!fire || (inv.stick || 0) < 1) return true;
      const pct = 100 * Math.max(0, fire.ttl || 0) / Math.max(1, sim.tuning.sim.fireDurationTicks || 1800);
      return pct >= (sim.tuning.ledger?.fireAmberPct ?? 35);
    }
    case 'time': return t.workTicks >= d.ticks;
    default: return false;
  }
}

export function generatePlan(sim, reason = 'day start', agent = sim.human) {
  const T = sim.tuning, P = T.planner, h = agent;
  if (!plannerEnabled(T)) return null;
  const plan = generatePlanCore(sim, reason, h);
  if (boardActive(sim)) onPlanGenerated(sim, h, generatePlan);
  return boardActive(sim) ? h.plan : plan;
}

function generatePlanCore(sim, reason = "day start", agent = sim.human) {
  const P = sim.tuning.planner;
  const T = sim.tuning, h = agent;
  const tier = plannerTier(h.stats.intelligence, T);
  const old = h.plan;
  const kept = old ? old.tasks.filter(t => t.suggested && (t.status === 'pending' || t.status === 'active') && !taskDone(sim, t, null, h)) : [];
  if (tier === 'low') {
    h.plan = kept.length ? { ...old, tier, tasks: kept } : null;
    if (stageLevel(sim) >= 4 && !h.plan?.tasks.some(t => t.kind === 'delve')) {
      const dt = delveTask(sim, 80, h);
      if (!h.plan) h.plan = { day: sim.day, createdTick: sim.tick, reason, tier, horizon: 'today', tasks: [], currentId: null, interrupted: null, detour: null, foodDays: 0 };
      h.plan.tasks.push(dt);
      if (!h.plan.currentId) { h.plan.currentId = dt.id; dt.status = 'active'; }
    }
    return h.plan;
  }
  const s = computeStock(sim, h), inv = h.inventory, c = sim.world.camp;
  const high = tier === 'high';
  const cold = sim.currentBiome === 'uplands' || sim.climateId === 'cold' || sim.ambientTempC <= 6 || h.needs.temp < 45;
  const list = [];
  const add = t => { if (t) list.push(t); };

  const ledger = ledgerEnabled(T) ? updateLedger(sim, true, h) : null;
  const due = id => ledger ? Boolean(ledgerJob(ledger, id)) : null;

  // Food: mid intelligence notices stock; high intelligence also plans for tomorrow.
  if (ledger ? (due('food') || s.foodDays < s.desiredFoodDays) : s.foodDays < s.desiredFoodDays) {
    if (inv.spear > 0 || inv.bow > 0 || inv.knife > 0 || inv.axe > 0 || h.needs.hunger < 50) {
      add(huntTask(sim, s, s.foodDays < 0.4 ? 90 : 65, h));
    } else {
      add(newTask(sim, 'forage', 'Forage for food', { type: 'time', ticks: 120 }, { actions: ['forage'], priority: 85 }, h));
    }
  }

  // Preserve surplus: cook raw meat while the fire is lit, and hang spare meat on the
  // drying rack, so a bigger food reserve actually keeps instead of spoiling.
  if (c && s.foodDays >= (P.preserveFromFoodDays ?? 1)) {
    const raw = (inv.meat_raw || 0) + (inv.fish_raw || 0);
    if (raw > 0 && campLit(sim) && hasDiscovery(h.memory, 'cooking')) {
      add(craftTask(sim, 'cooking', 'Cook surplus meat so it keeps', 50, {}, h));
    }
    const rackFree = c.rack && (c.rack.slots?.length || 0) < (T.camp2?.rackSlots ?? 6);
    const spare = (inv.meat_raw || 0) + (inv.meat_cooked || 0);
    if (rackFree && spare > 1) {
      add(newTask(sim, 'upkeep', 'Dry surplus meat on the rack', { type: 'deposit' }, { actions: ['deposit'], priority: 49 }, h));
    }
  }

  // Fire and warmth
  if (ledger ? due('fire') : !campLit(sim)) {
    const missing = {};
    const nightFuel = Boolean(c && fuelConfig(T).enabled && isDuskOrNight(T, sim.isNight, sim.dayProgress));
    const need = fuelRequirements(T, false);
    if ((inv.flint || 0) < need.flint) missing.flint = need.flint;
    if ((inv.stick || 0) < need.stick) missing.stick = nightFuel ? Math.max(need.stick, fuelConfig(T).targetSticks) : need.stick;
    if (Object.keys(missing).length) {
      const ks = Object.keys(missing);
      add(newTask(sim, 'gather', 'Gather ' + ks.map(k => k === 'stick' ? 'sticks' : k).join(' and ') + ' for fire', { type: 'multi', min: missing }, {
        items: ks, priority: nightFuel ? 97 : cold ? 95 : (!c ? 88 : 55), ...(nightFuel ? { fuel: true } : {})
      }, h));
    } else if (!c || cold || (high && (sim.dayProgress >= 0.55 || sim.isNight))) {
      add(craftTask(sim, 'fire', c ? 'Light camp fire for the night' : 'Make a fire and set camp', cold ? 96 : 86, {}, h));
    }
  }

  if (!h.wearingClothing && s.stock.hide >= 1 && allowed(sim, 'clothing', h) && (inv.hide || 0) >= 1) {
    add(craftTask(sim, 'clothing', 'Make hide clothing', cold ? 94 : 58, {}, h));
  }
  if (c && high) {
    if (!c.tent && allowed(sim, 'tent', h) && s.stock.hide >= 2) add(craftTask(sim, 'tent', 'Build tent before night', cold ? 88 : 62, { preGather: true }, h));
    else if (!c.bed && allowed(sim, 'bed', h) && s.stock.hide >= 1) add(craftTask(sim, 'bed', 'Build hide bed', 52, { preGather: true }, h));
  }

  // Maintenance jobs flagged by the camp ledger.
  if (ledger) {
    for (const j of ledger.jobs) {
      if (j.id === 'refuel') {
        add(newTask(sim, 'fire', j.label, { type: 'refuel' }, { actions: ['return_camp'], priority: j.priority }, h));
        continue;
      }
      if (j.kind === 'fire' || j.kind === 'food') continue;
      if (j.id === 'torches' && !(high || sim.isNight || sim.dayProgress > 0.6 || (stageLevel(sim) >= 3 && sim.dayProgress >= (T.camp?.duskStartProgress ?? 0.7) - 0.1))) continue;
      if (j.id === 'waterskin' && !(high || (h.waterskinWater || 0) === 0)) continue;
      add(ledgerTask(sim, j, h));
    }
  }

  // Tool wear
  if (c && !ledger) {
    for (const id of TOOLS) {
      const broken = !(inv[id] > 0) && h.toolBroke === id;
      if (broken || (inv[id] > 0 && (h.durability?.[id] ?? 100) < P.repairBelow)) {
        const mat = T.tools?.repairMaterial?.[id] || 'stick';
        add(newTask(sim, 'repair', 'Repair ' + id.replace('_', ' '), { type: 'repair', tool: id }, {
          actions: ['repair_tool'], toolId: id, items: MATERIALS.includes(mat) ? [mat] : [], priority: 78
        }, h));
      }
    }
    if ((c.walls || []).some(w => w.state === 'damaged' || w.state === 'broken')) {
      add(newTask(sim, 'upkeep', 'Repair camp wall', { type: 'wallRepair' }, { actions: ['repair_wall'], items: ['stick', 'log'], priority: 72 }, h));
    }
  }

  // Missing basic tools
  for (const id of ['spear', 'knife']) {
    if (!(inv[id] > 0) && allowed(sim, id, h)) {
      const r = T.recipes[id];
      const has = Object.entries(r.inputs).every(([k, q]) => (inv[k] || 0) >= q);
      if (has || high) {
        add(craftTask(sim, id, 'Make ' + T.recipes[id].label.toLowerCase(), id === 'spear' ? 84 : 60, { preGather: true }, h));
      } else {
        const miss = Object.keys(r.inputs).find(k => (inv[k] || 0) < r.inputs[k]);
        if (miss) add(gatherTask(sim, miss, (s.stock[miss] || 0) + 1, 'Gather ' + plural(miss) + ' for ' + id, 76, {}, h, h));
      }
    }
  }

  // Walls
  if (c && s.wallSlotsLeft > 0 && allowed(sim, 'fence', h)
      && (!(sim.currentBiome === 'uplands' || sim.climateId === 'cold') || (h.wearingClothing && (inv.stick || 0) >= 3))) {
    const abundant = s.foodDays >= s.desiredFoodDays;
    add(wallTask(sim, stageLevel(sim, false, h) === 3 ? (abundant ? 82 : 70) : abundant ? 74 : 57));
  }

  // Standing fibre stockpile for the Stage 3 perimeter: one fibre per remaining fence
  // segment (plus a spare), so fibre is gathered ahead of time like sticks are.
  if (c && stagesEnabled(T) && stageLevel(sim) >= 3 && allowed(sim, 'fence', h)) {
    const pp = perimeterProgress(sim);
    if (pp.remaining > 0) {
      // Gather fibre in small batches: a target sized to the whole remaining ring sent
      // hunters roaming far from camp for fibre.
      const target = Math.min(pp.remaining + 1, T.planner?.fibreStockpileMax ?? 4);
      if ((s.stock.fibre || 0) < target) {
        add(gatherTask(sim, 'fibre', target, 'Stockpile fibre for camp walls (' + (s.stock.fibre || 0) + '/' + target + ')', 58,  {}, h));
      }
    }
  }

  // Stage 3+: standing stick reserve for walls, torches, repairs and fire fuel.
  if (c && stagesEnabled(T) && stageLevel(sim) >= 3) {
    const reserve = T.planner?.stage3StickReserve ?? 5;
    if ((s.stock.stick || 0) < reserve) {
      const fire = findCampFire(sim);
      const fireLow = !fire || isLowFire(T, fire);
      add(gatherTask(sim, 'stick', reserve, 'Keep sticks for walls, torches and the fire (' + (s.stock.stick || 0) + '/' + reserve + ')', fireLow ? 76 : 56, {}, h));
    }
  }

  // Torches
  if (c) {
    const torches = c.torches || [];
    if (ledger) {
      if (!due('torches') && torches.length < 2 && s.stock.fat > 0 && allowed(sim, 'torch', h) && (high || sim.isNight)) {
        add(craftTask(sim, 'torch', 'Make a torch for tonight', 56, { preGather: high }, h));
      }
    } else if (torches.some(t => t.state !== 'lit' || t.fuel < (T.camp2?.torchRefuelBelow ?? 120)) && (high || sim.isNight || sim.dayProgress > 0.6)) {
      add(newTask(sim, 'upkeep', 'Tend camp torches', { type: 'torch' }, { actions: ['tend_torch'], priority: high ? 70 : 54 }, h));
    } else if (torches.length < 2 && s.stock.fat > 0 && allowed(sim, 'torch', h) && (high || sim.isNight)) {
      add(craftTask(sim, 'torch', 'Make a torch for tonight', 56, { preGather: high }, h));
    }
    if (!c.basket && allowed(sim, 'basket', h) && (s.stock.fibre > 0 || high)) {
      add(craftTask(sim, 'basket', 'Make a storage basket', 48, { preGather: high }, h));
    }
    if (high && !c.rack && allowed(sim, 'drying_rack', h) && s.foodDays > 0.8) {
      add(craftTask(sim, 'drying_rack', 'Build drying rack to preserve food', 50, { preGather: true }, h));
    }
  }

  // Waterskin
  if (ledger && inv.waterskin > 0) {
    // Refilling is handled by the ledger above.
  } else if (inv.waterskin > 0 && (h.waterskinWater || 0) < (T.tools?.waterskinCapacity ?? 3)) {
    if (high || (h.waterskinWater || 0) === 0) {
      add(newTask(sim, 'water', 'Fill waterskin', { type: 'waterskin' }, { actions: ['fill_waterskin'], priority: high ? 64 : 46 }, h));
    }
  } else if (!inv.waterskin && high && allowed(sim, 'waterskin', h) && inv.hide > 0 && inv.string > 0) {
    add(craftTask(sim, 'waterskin', 'Make waterskin', 55, {}, h));
  }

  // Hides for shelter / clothing
  if (s.short.hide > 0 && (cold || high) && (inv.spear > 0 || inv.bow > 0) && !list.some(t => t.kind === 'hunt')) {
    add(newTask(sim, 'hides', 'Hunt for hides', { type: 'stock', item: 'hide', min: s.hideTarget }, {
      actions: ['hunt', 'skin'], hideHunt: true, priority: cold && !h.wearingClothing ? 82 : 40
    }, h));
  }

  // High intelligence pre-gathers fuel and materials for the night and tomorrow.
  if (high) {
    if (s.stock.stick < 3) {
      const fire = findCampFire(sim);
      const urgentFuel = Boolean(c && fuelConfig(T).enabled && isDuskOrNight(T, sim.isNight, sim.dayProgress)
        && (!fire || isLowFire(T, fire)) && (inv.stick || 0) < fuelRequirements(T, Boolean(fire)).stick);
      add(gatherTask(sim, 'stick', 3, 'Gather sticks for tonight and tomorrow', urgentFuel ? 96 : cold ? 80 : 53, urgentFuel ? { fuel: true } : {}, h));
    }
    if (s.stock.flint < 1) add(gatherTask(sim, 'flint', 1, 'Gather flint for tomorrow', 51, {}, h, h));
    for (const id of ['string', 'axe', 'hammer', 'bow']) {
      if (!(inv[id] > 0) && allowed(sim, id, h) && Object.entries(T.recipes[id].inputs).every(([k, q]) => (inv[k] || 0) >= q)) {
        add(craftTask(sim, id, 'Make ' + T.recipes[id].label.toLowerCase(), 49, {}, h));
        break;
      }
    }
  }

  if (!ledger && c && (c.basket || c.rack) && Object.entries(inv).some(([k, n]) => n > 0 && ['meat_raw', 'hide', 'log'].includes(k) && n >= 2)) {
    add(newTask(sim, 'upkeep', 'Store surplus at camp', { type: 'deposit' }, { actions: ['deposit'], priority: 45 }, h));
  }

  // Work toward the key builds of the current stage.
  if (stagesEnabled(T)) {
    const def = stageDef(T, stageLevel(sim));
    let added = 0;
    for (const id of def?.goals || []) {
      if (added >= (high ? 2 : 1)) break;
      if (!allowed(sim, id, h)) continue;
      if (id === 'fence') {
        if (c && s.wallSlotsLeft > 0) {
          const existing = list.find(t => t.kind === 'walls');
          if (existing) { existing.priority = Math.max(existing.priority, 76); added++; }
        }
        continue;
      }
      if (countMade(sim, id) > 0) continue;
      if (id === 'bed' && c?.tent) continue;
      if (id === 'clothing' && !cold) continue;
      const r = T.recipes[id];
      const missing = Object.keys(r.inputs || {}).filter(k => (inv[k] || 0) < r.inputs[k]);
      if (missing.length && !high) {
        const k = missing[0];
        if (['stick', 'fibre', 'stone', 'flint'].includes(k) && !list.some(t => t.kind === 'gather' && t.items.includes(k))) {
          add(gatherTask(sim, k, s.stock[k] + (r.inputs[k] - (inv[k] || 0)), 'Gather ' + plural(k) + ' for ' + r.label.toLowerCase(), 63, {}, h, h));
          added++;
        }
        continue;
      }
      if (missing.some(k => !MATERIALS.includes(k))) continue;
      const existing = list.find(t => t.kind === 'craft' && t.recipes[0] === id);
      if (existing) existing.priority = Math.max(existing.priority, 68);
      else add(craftTask(sim, id, 'Make ' + r.label.toLowerCase(), 68, { preGather: high }, h));
      added++;
    }
  }

  if (stagesEnabled(T) && stageLevel(sim) >= 4) {
    add(delveTask(sim, 80, h));
  }

  // Fallbacks so every plan has at least two tasks.
  add(gatherTask(sim, 'stick', s.stock.stick + 2, 'Gather wood', 20, {}, h, h));
  add(gatherTask(sim, 'fibre', s.stock.fibre + 2, 'Gather fibre', 19, {}, h, h));
  add(newTask(sim, 'explore', 'Explore the surroundings', { type: 'time', ticks: high ? 160 : 200 }, { actions: ['explore'], priority: 18 }, h));

  const intel = h.stats.intelligence;
  let count;
  if (high) count = intel >= P.highIntel + 1.5 ? P.highTasksUpper : P.highTasks;
  else count = intel >= (P.midIntel + P.highIntel) / 2 ? P.midTasksUpper : P.midTasks;

  list.sort((a, b) => b.priority - a.priority);
  const tasks = [...kept];
  for (const t of list) {
    if (tasks.length >= Math.max(count, kept.length)) break;
    if (taskDone(sim, t, s)) continue;
    if (!taskUnlocked(sim, t)) continue;
    if (tasks.some(x => x.label === t.label || (x.kind === t.kind && x.kind !== 'gather' && x.kind !== 'craft' && x.kind !== 'repair'))) continue;
    if (t.kind === 'gather' && tasks.some(x => x.kind === 'gather' && x.items.some(i => t.items.includes(i)))) continue;
    tasks.push(t);
  }
  // Avoid an oversized list after carrying suggestions over.
  if (tasks.length > 4) tasks.length = 4;

  h.plan = {
    day: sim.day, createdTick: sim.tick, reason, tier,
    horizon: high ? 'tonight and tomorrow' : 'today',
    tasks, currentId: tasks[0]?.id || null, interrupted: null, detour: null,
    foodDays: +s.foodDays.toFixed(2)
  };
  if (tasks[0]) tasks[0].status = 'active';
  if (s.foodDays >= Math.max(P.abundantFoodDays, s.desiredFoodDays)) {
    const m = plannerMemory(h.memory, T);
    if (m.lastAbundanceDay !== sim.day) {
      m.lastAbundanceDay = sim.day;
      journalNote(sim, 'Enough food for ' + s.foodDays.toFixed(1) + ' days; skipping most hunts to work on camp and supplies.', h);
    }
  }
  return h.plan;
}

function ledgerTask(sim, j, agent = sim.human) {
  return newTask(sim, j.kind, j.label, { ...j.cond }, {
    actions: [...(j.actions || [])], items: [...(j.items || [])], priority: j.priority,
    ...(j.toolId ? { toolId: j.toolId } : {}), ledgerJob: j.id
  }, agent);
}

// Add newly due, urgent maintenance when returning from a survival interruption.
function syncLedgerTasks(sim, agent = sim.human) {
  const h = agent, p = h.plan;
  if (!p || !ledgerEnabled(sim.tuning) || plannerTier(h.stats.intelligence, sim.tuning) === 'low') return null;
  const ledger = updateLedger(sim, false, h);
  if (!ledger) return null;
  for (const j of ledger.jobs) {
    if (j.status !== 'red' || j.kind === 'fire' || j.kind === 'food') continue;
    if (p.tasks.some(t => t.ledgerJob === j.id)) continue;
    const t = ledgerTask(sim, j, h);
    if (taskDone(sim, t, null, h)) continue;
    const open = p.tasks.filter(x => x.status === 'pending' || x.status === 'active');
    if (p.tasks.length >= 4) {
      let drop = -1;
      for (let i = p.tasks.length - 1; i >= 0; i--) if (p.tasks[i].status === 'done' || p.tasks[i].status === 'skipped') { drop = i; break; }
      if (drop < 0) for (let i = p.tasks.length - 1; i >= 0; i--) {
        const x = p.tasks[i];
        if (!x.suggested && x.id !== p.currentId && !x.ledgerJob) { drop = i; break; }
      }
      if (drop < 0) continue;
      p.tasks.splice(drop, 1);
    }
    p.tasks.push(t);
    delete p.finishedTick;
    if (!open.some(x => x.suggested)) return t;
  }
  return null;
}

function plural(k) {
  return ({ stick: 'sticks', log: 'logs', stone: 'stone', flint: 'flint', fibre: 'fibre', hide: 'hides', feather: 'feathers' })[k] || k;
}

function delveTask(sim, priority = 80, agent = sim.human) {
  const info = delvePlanInfo(sim, agent);
  return newTask(sim, 'delve', info.label, { type: 'delve', step: info.step, start: info.value, recipe: info.recipe }, {
    actions: ['delve'], priority
  }, agent);
}

function refreshLabel(sim, t, agent = sim.human) {
  if (t.kind === 'walls' && t.cond.perimeter != null) {
    const pp = perimeterProgress(sim);
    t.label = 'Complete camp perimeter (' + pp.filled + '/' + pp.total + ')';
    return;
  }
  if (t.kind !== 'walls') return;
  const inv = agent.inventory;
  if (((inv.stick || 0) >= 2 && (inv.fibre || 0) >= 1) || ((inv.log || 0) >= 2 && inv.axe > 0 && inv.hammer > 0)) t.label = 'Build camp wall';
  else if ((inv.stick || 0) < 2) t.label = 'Gather sticks for wall';
  else t.label = 'Gather fibre for wall';
}

export function currentTask(sim, agent = sim.human) {
  const p = agent.plan;
  if (!p) return null;
  return p.tasks.find(t => t.id === p.currentId && (t.status === 'active' || t.status === 'pending')) || null;
}

function selectNext(sim, agent = sim.human) {
  const p = agent.plan;
  if (!p) return null;
  const open = p.tasks.filter(t => t.status === 'pending' || t.status === 'active');
  const prev = p.tasks.find(t => t.id === p.currentId);
  const resume = prev?.resumeAfter ? open.find(t => t.id === prev.resumeAfter) : null;
  const next = open.find(t => t.suggested) || resume || open[0] || null;
  for (const t of open) t.status = t === next ? 'active' : 'pending';
  p.currentId = next ? next.id : null;
  return next;
}

export function updatePlanner(sim, agent = sim.human) {
  const T = sim.tuning;
  if (!plannerEnabled(T)) return;
  updateLedger(sim, false, agent);
  updateStages(sim);
  if (sim.stage && sim.stage.replanned === false) {
    sim.stage.replanned = true;
    if (agent.planInit) {
      agent.planDay = sim.day;
      generatePlan(sim, 'new stage', agent);
      return;
    }
  }
  const h = agent, P = T.planner;
  const m = plannerMemory(h.memory, T);

  // Learning from outcomes
  const spoiled = sim.spoilCount || 0;
  if (spoiled > m.seenSpoilage) {
    m.seenSpoilage = spoiled;
    if (sim.tick - m.lastSpoilLearn >= 300) {
      m.lastSpoilLearn = sim.tick;
      m.foodBuffer = Math.max(P.minFoodDays, +(m.foodBuffer - P.spoilageBufferStep).toFixed(2));
      recordObservation(h.memory, { subject: 'food', relation: 'store', object: 'surplus', success: false, value: -0.4, tick: sim.tick, intelligence: h.stats.intelligence, tuning: T });
      if (plannerTier(h.stats.intelligence, T) !== 'low') journalNote(sim, 'Food spoiled; will keep a smaller food reserve (' + m.foodBuffer.toFixed(2) + ' days).', h);
    }
  }
  if (h.needs.hunger <= P.nearStarvation) {
    if (!m.starving) {
      m.starving = true;
      if (m.skippedHuntTick !== null && sim.tick - m.skippedHuntTick <= T.sim.dayLengthTicks * 2) {
        m.foodBuffer = Math.min(P.maxFoodDays, +(m.foodBuffer + P.starvationBufferStep).toFixed(2));
        m.skippedHuntTick = null;
        recordObservation(h.memory, { subject: 'food', relation: 'store', object: 'surplus', success: true, value: 0.6, tick: sim.tick, intelligence: h.stats.intelligence, tuning: T });
        journalNote(sim, 'Nearly starved after skipping a hunt; will keep a larger food reserve (' + m.foodBuffer.toFixed(2) + ' days).', h);
      }
    }
  } else if (h.needs.hunger > 35) m.starving = false;

  const sleeping = Boolean(h.action && h.action.type === 'sleep' && h.pose === 'sleep');
  if (sleeping) {
    h.planSleepTicks = (h.planSleepTicks || 0) + 1;
    h.planAwakeTicks = 0;
  } else {
    h.planAwakeTicks = (h.planAwakeTicks || 0) + 1;
  }
  let woke = false;
  // Require a real sleep and a short awake spell so brief pose changes don't regenerate the plan.
  if (!sleeping && h.planAwakeTicks >= 20 && (h.planSleepTicks || 0) > 0) {
    woke = h.planSleepTicks >= 40;
    h.planSleepTicks = 0;
  }

  const tier = plannerTier(h.stats.intelligence, T);
  const p = h.plan;
  if (!h.planInit) {
    h.planInit = true;
    h.planDay = sim.day;
    generatePlan(sim, 'game start', h);
    return;
  }
  if (tier === 'low') {
    if (p && p.tier !== 'low') h.plan = null;
    h.planDay = sim.day;
    if (h.plan) progressPlan(sim, h);
    return;
  }
  const morning = Boolean(h.planWasNight && !sim.isNight);
  h.planWasNight = sim.isNight;
  if (woke && !sleeping) {
    if (!p || sim.tick - p.createdTick > 600) {
      h.planDay = sim.day;
      generatePlan(sim, 'waking', h);
      return;
    }
  }
  if (morning && !sleeping && (!p || sim.tick - p.createdTick > 600)) {
    h.planDay = sim.day;
    generatePlan(sim, 'morning', h);
    return;
  }
  if (h.planDay !== sim.day) {
    h.planDay = sim.day;
    // If asleep at dawn, plan on waking. If he woke just before dawn, keep that plan.
    if (sleeping) return;
    if (!p || sim.tick - p.createdTick > 400) {
      generatePlan(sim, 'day start', h);
      return;
    }
  }
  if (!p || (p.tier !== tier && sim.tick - p.createdTick > 200)) {
    generatePlan(sim, p ? 'sharper thinking' : 'new planning ability', h);
    return;
  }
  if (sim.tick % T.sim.decisionIntervalTicks === 0 || !h.action) progressPlan(sim, h);
}

function progressPlan(sim, agent = sim.human) {
  const h = agent, p = h.plan, T = sim.tuning;
  if (!p) return;
  const s = computeStock(sim, h);
  p.foodDays = +s.foodDays.toFixed(2);
  for (const t of p.tasks) {
    if (t.status !== 'pending' && t.status !== 'active') continue;
    if (taskDone(sim, t, s, h)) {
      t.status = 'done';
      t.doneTick = sim.tick;
      log(sim, 'Done: ' + t.label + '.', 'plan');
    } else if (t.activeTicks >= T.planner.taskTimeoutTicks) {
      t.status = 'skipped';
      log(sim, 'Set aside for now: ' + t.label + '.', 'plan');
    } else refreshLabel(sim, t, h);
  }
  if (stagesEnabled(T) && stageLevel(sim) >= 4 && !p.tasks.some(t => t.kind === 'delve' && (t.status === 'pending' || t.status === 'active'))) {
    const last = [...p.tasks].reverse().find(t => t.kind === 'delve');
    if (!last || (last.status === 'done' && sim.tick - (last.doneTick || 0) >= 20) || (last.status === 'skipped' && sim.tick - last.createdTick >= 600)) {
      const next = delveTask(sim, 80, h);
      if (p.tasks.length >= 4) {
        let drop = p.tasks.findIndex(t => t.status === 'done' || t.status === 'skipped');
        if (drop < 0) {
          let low = Infinity;
          p.tasks.forEach((t, i) => { if (!t.suggested && t.priority < low) { low = t.priority; drop = i; } });
        }
        if (drop >= 0) p.tasks.splice(drop, 1);
      }
      if (p.tasks.length < 4) p.tasks.push(next);
    }
  }

  if (boardActive(sim)) filterBoardDuplicates(sim, h);

  const cur = p.tasks.find(t => t.id === p.currentId);
  if (!cur || (cur.status !== 'active' && cur.status !== 'pending')) selectNext(sim, h);

  const remaining = p.tasks.some(t => t.status === 'pending' || t.status === 'active');
  if (!remaining) {
    if (p.finishedTick === undefined) p.finishedTick = sim.tick;
    else if (sim.tick - p.finishedTick >= T.planner.replanDelayTicks && !sim.isNight && plannerTier(h.stats.intelligence, T) !== 'low') {
      generatePlan(sim, 'previous tasks finished', h);
    }
  }
}

export function matchesTask(c, t, sim = null, agent = sim?.human) {
  if (!c || !t) return false;
  if (c.planTaskId && c.planTaskId === t.id) return true;
  if (c.type === 'gather') {
    if (!t.items.includes(c.itemKind)) return false;
    if (t.kind === 'walls' && sim) {
      const inv = agent.inventory;
      if (c.itemKind === 'stick') return (inv.stick || 0) < 2 * Math.max(1, t.cond.target - (sim.world.camp?.walls?.length || 0)) && (inv.stick || 0) < 4;
      if (c.itemKind === 'fibre') return (inv.fibre || 0) < 2;
    }
    if (t.kind === 'craft' && sim) {
      const need = sim.tuning.recipes[t.recipes[0]]?.inputs?.[c.itemKind] || 0;
      return (agent.inventory[c.itemKind] || 0) < need;
    }
    return true;
  }
  if (c.type === 'craft' || c.type === 'experiment') return t.recipes.includes(c.recipeId);
  if (c.type === 'repair_tool') return t.toolId === c.toolId;
  if (t.actions.includes(c.type)) {
    if (c.type === 'hunt' && sim) {
      const a = sim.world.animals.find(x => x.id === c.targetId);
      if (a && sim.tuning.animals[a.kind]?.behavior === 'predator') return false;
      if (a && agent.planAvoid && agent.planAvoid[a.id] > sim.tick) return false;
      if (a && sim.tuning.animals[a.kind]?.behavior !== 'prey' && agent.needs.hunger >= 35) return false;
      if (t.hideHunt && a && !(sim.tuning.animals[a.kind]?.hide > 0)) return false;
    }
    if (c.type === 'forage' && sim) {
      const b = getBelief(agent.memory, c.plantKind, 'eat', '-');
      if (b && b.avgOutcome < -0.15) return false;
    }
    return true;
  }
  return false;
}

export function isUrgent(c, inputs, T) {
  if (!c) return false;
  const n = inputs.needs;
  const dusk = inputs.isNight || (inputs.dayProgress ?? 0.5) >= (T.camp?.duskStartProgress ?? 0.7);
  switch (c.type) {
    case 'flee': return true;
    case 'fight': return true;
    case 'drink':
    case 'drink_waterskin': return n.thirst < 65;
    case 'eat_item': return n.hunger < 65 || n.health < (inputs.stats.maxHealth || 100) * 0.55;
    case 'withdraw': return n.hunger < 60;
    case 'forage': return n.hunger < 50;
    case 'hunt':
    case 'fish_rod': return n.hunger < 35;
    case 'skin': return n.hunger < 55;
    case 'sleep': return n.sleep < 60 || (inputs.isNight && n.sleep < 80);
    case 'warm': return n.temp < 56;
    case 'rest': return n.stamina < (T.ai.staminaRestThreshold ?? 24) + 8;
    case 'return_camp':
      if (c.fuelExit) return true;
      if (inputs.fuel?.suppressReturn) return n.health < (inputs.stats.maxHealth || 100) * 0.4;
      return dusk || n.temp < 44 || n.sleep < 40 || n.health < (inputs.stats.maxHealth || 100) * 0.4;
    case 'gather':
    case 'chop':
      return Boolean(c.fuelRun && dusk);
    case 'craft':
    case 'experiment':
      if (c.recipeId === 'fire') return n.temp < 50 || inputs.isNight || (n.temp < 60 && (inputs.ambientTempC ?? 15) <= 6);
      if (c.recipeId === 'cooking') return n.hunger < 60;
      if (c.recipeId === 'clothing' || c.recipeId === 'tent') return n.temp < 35;
      return false;
    default: return false;
  }
}

// Add candidates the plan needs but the reactive scorer may omit (e.g. fibre beyond its usual radius).
function extraCandidates(sim, inputs, t, agent = sim.human) {
  const T = sim.tuning, h = agent, out = [];
  const mk = c => out.push({ expectedValue: 0.7, confidence: 0.5, curiosity: 0, noise: 0, needWeight: 0.3, total: 0.21, beliefKey: 'plan|' + t.kind + '|-', planTaskId: t.id, ...c });
  const camp = sim.world.camp;

  if (t.kind === 'camp') {
    if (camp) {
      const d = Math.hypot(h.x - camp.x, h.y - camp.y);
      if (d > (T.camp?.radius ?? 3.4) * 0.8) mk({ type: 'return_camp', targetPos: { x: camp.x, y: camp.y }, label: 'Head back to camp' });
      else mk({ type: 'rest', targetPos: { x: h.x, y: h.y }, label: 'Stay near camp', planStay: true });
    }
    return out;
  }

  for (const it of inputs.nearbyItems) {
    if (!t.items.includes(it.kind)) continue;
    if (!canCarry(T, h.inventory, it.kind, 1)) continue;
    const c = { type: 'gather', targetId: it.id, itemKind: it.kind, targetPos: { x: it.x, y: it.y }, label: 'Pick up ' + (T.items[it.kind]?.label || it.kind) };
    if (matchesTask(c, t, sim)) mk(c);
  }

  // Planned wood jobs finish a partially chopped tree.
  if (treesEnabled(sim) && inputs.nearestTree && t.actions?.includes('chop')
      && bestWoodTool(h.inventory, 'axe') && h.needs.stamina > 20
      && damagedTree(sim, inputs.nearestTree.tx, inputs.nearestTree.ty)) {
    const tr = inputs.nearestTree;
    const c = { type: 'chop', treeTx: tr.tx, treeTy: tr.ty, targetPos: { x: tr.x, y: tr.y },
      label: 'Finish chopping tree', beliefKey: 'axe|chop|tree' };
    if (matchesTask(c, t, sim) && !dangerNear(sim, c.targetPos)) mk(c);
  }

  // Drying surplus: deposit even when the pack is not heavy.
  if (t.cond?.type === 'deposit' && camp && (camp.basket || camp.rack)) {
    mk({ type: 'deposit', targetPos: { x: camp.x, y: camp.y }, label: t.label });
  }

  // Refuel the camp fire from carried sticks.
  if (t.cond?.type === 'refuel' && camp) {
    const fire = findCampFire(sim);
    if (fire && (h.inventory.stick || 0) >= 1) {
      mk({ type: 'return_camp', refuelFire: true, targetPos: { x: fire.x, y: fire.y }, label: 'Add sticks to the camp fire' });
    }
  }

  // Fetch stored materials when the task needs them.
  if (camp?.basket?.items) {
    for (const k of t.items) {
      if ((camp.basket.items[k] || 0) > 0 && (h.inventory[k] || 0) < (t.kind === 'walls' && k === 'stick' ? 2 : 1) && canCarry(T, h.inventory, k, 1)) {
        mk({ type: 'withdraw', itemKind: k, targetPos: { x: camp.x, y: camp.y }, label: 'Fetch ' + (T.items[k]?.label || k) + ' from storage' });
      }
    }
  }
  return out;
}

function searchCandidate(sim, inputs, t, agent = sim.human) {
  const T = sim.tuning, h = agent, W = sim.world;
  // Reuse an existing search destination for this task.
  const prev = h.action;
  if (prev && prev.planSearch && prev.planTaskId === t.id && prev.targetPos && Math.hypot(prev.targetPos.x - h.x, prev.targetPos.y - h.y) > 0.8) {
    return { ...prev };
  }
  let target = null, best = Infinity;
  const consider = (x, y) => {
    if (dangerNear(sim, { x, y })) return;
    const d = Math.hypot(x - h.x, y - h.y);
    if (d < best && d > 0.8) { best = d; target = { x, y }; }
  };
  for (const it of W.items) {
    if (t.items.includes(it.kind) && canCarry(T, h.inventory, it.kind, 1)) {
      const c = { type: 'gather', itemKind: it.kind };
      if (matchesTask(c, t, sim) && Math.hypot(it.x - h.x, it.y - h.y) <= 18) consider(it.x, it.y);
    }
  }
  if (!target && (t.kind === 'hunt' || t.kind === 'hides')) {
    for (const a of W.animals) {
      if (!a.alive) continue;
      const def = T.animals[a.kind];
      if (def.behavior !== 'prey') continue;
      if (Math.hypot(a.x - h.x, a.y - h.y) <= 18) consider(a.x, a.y);
    }
  }
  if (!target && t.kind === 'forage') {
    for (const p of W.plants) {
      if (p.available && !T.plants[p.kind]?.poisonous && Math.hypot(p.x - h.x, p.y - h.y) <= 14) consider(p.x, p.y);
    }
  }
  if (!target && t.kind === 'craft' && W.camp) {
    const r = T.recipes[t.recipes[0]];
    if (r && (r.requiresCamp || r.requiresNearFire) && Math.hypot(W.camp.x - h.x, W.camp.y - h.y) > 1.5) target = { x: W.camp.x, y: W.camp.y };
  }
  if (!target && t.actions.includes('chop') && h.inventory.axe > 0 && !inputs.nearestTree) {
    for (let dy = -6; dy <= 6 && !target; dy++) for (let dx = -6; dx <= 6; dx++) {
      const x = Math.floor(h.x) + dx, y = Math.floor(h.y) + dy;
      if (x >= 0 && y >= 0 && x < W.width && y < W.height && W.tiles[y * W.width + x] === TILE.TREE) { target = { x: x + 0.5, y: y + 1.5 }; break; }
    }
  }
  if (!target) {
    // Deterministic local search; don't consume the simulation RNG.
    const seed = sim.tick * 0.618 + (t.id.length * 3);
    for (let i = 0; i < 12; i++) {
      const ang = seed + i * 2.399;
      const x = Math.floor(h.x + Math.cos(ang) * 5), y = Math.floor(h.y + Math.sin(ang) * 5);
      if (x > 0 && y > 0 && x < W.width - 1 && y < W.height - 1 && isWalkable(W, x, y)) { target = { x: x + 0.5, y: y + 0.5 }; break; }
    }
  }
  if (!target) return null;
  return {
    type: 'explore', targetPos: target, label: 'Look for: ' + t.label,
    beliefKey: 'instinct|explore|-', needWeight: 0.3, expectedValue: 0.6,
    confidence: 0.5, curiosity: 0, noise: 0, total: 0.18,
    planTaskId: t.id, planSearch: true
  };
}

function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const len = vx * vx + vy * vy;
  const u = len > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len)) : 0;
  return Math.hypot(px - (ax + vx * u), py - (ay + vy * u));
}

// Cheap danger check so planned work doesn't repeatedly search for routes through predators.
function dangerNear(sim, pos, ignoreId) {
  if (!pos) return false;
  const P = sim.tuning.ai.path;
  const r = P.hardBlockRadiusTiles ?? 3.2;
  for (const a of sim.world.animals) {
    if (!a.alive || a.id === ignoreId) continue;
    const def = sim.tuning.animals[a.kind];
    if (!def || def.inWater || def.behavior === 'prey') continue;
    if ((P.unknownDanger?.[a.kind] ?? 0.3) < (P.hardBlockDanger ?? 0.5)) continue;
    if (Math.hypot(a.x - pos.x, a.y - pos.y) < r) return true;
  }
  return false;
}

export function recordPlanRouteFailure(sim, act, agent = sim.human) {
  const p = agent.plan;
  if (!p) return;
  p.detour = null;
  const t = p.tasks.find(x => x.id === act.planTaskId);
  if (!t) return;
  t.routeFailures = (t.routeFailures || 0) + 1;
  if (t.routeFailures >= 3) {
    t.routeFailures = 0;
    t.blockedUntil = sim.tick + 150;
    const next = p.tasks.find(x => x !== t && (x.status === 'pending' || x.status === 'active') && !(x.blockedUntil > sim.tick));
    if (next) {
      t.status = 'pending';
      next.status = 'active';
      p.currentId = next.id;
    }
  }
}

export function applyPlannerDecision(sim, decision, inputs, agent = sim.human) {
  const T = sim.tuning;
  if (!plannerEnabled(T)) return decision.chosen;
  const P = T.planner, h = agent;
  const tier = plannerTier(h.stats.intelligence, T);
  const { trace } = decision;
  const candidates = decision.candidates;
  const cooled = c => c.type !== 'flee' && h.goalCooldowns && h.goalCooldowns[goalKey(c)] > sim.tick;
  const base = decision.chosen;
  let p = h.plan;
  let chosen = base;
  let task = null;
  const hyst = { applied: false, bonus: 0, kept: null, rival: null };

  // Critical needs override the plan even when the top reactive candidate is something else.
  let emergency = null;
  if (!isUrgent(base, inputs, T) && tier !== 'low') {
    const n = h.needs;
    const avail = candidates.filter(c => !cooled(c));
    const best = pred => avail.filter(pred).sort((x, y) => y.total - x.total)[0] || null;
    if (n.thirst < 40) emergency = best(c => c.type === 'drink' || c.type === 'drink_waterskin');
    if (!emergency && n.hunger < 35) emergency = best(c => c.type === 'eat_item' || c.type === 'withdraw' || (c.type === 'forage' && !isPoisonKnown(sim, c, h)));
    if (!emergency && n.temp < 32) emergency = best(c => c.type === 'warm' || c.recipeId === 'fire' || (c.type === 'return_camp' && !inputs.fuel?.suppressReturn));
  }
  // In cold climates, finish warming up before going back to planned work.
  if (tier !== 'low' && base.type !== 'flee') {
    const coldClimate = sim.currentBiome === 'uplands' || sim.climateId === 'cold';
    const n = h.needs, inv = h.inventory;
    if (coldClimate && n.temp < (P.coldStart ?? 44)) h.planWarming = true;
    if (!coldClimate || n.temp >= (P.coldEnd ?? 53)) h.planWarming = false;
    if (h.planWarming && !(n.thirst < 20 && emergency)) {
      const avail = candidates.filter(c => !cooled(c));
      const best = pred => avail.filter(pred).sort((x, y) => y.total - x.total)[0] || null;
      const fuelFirst = inputs.fuel?.suppressReturn ? best(c => c.fuelRun && (c.type === 'gather' || c.type === 'chop')) : null;
      let warm = fuelFirst || best(c => c.type === 'warm') || best(c => c.recipeId === 'fire');
      if (!warm) {
        const missing = ['flint', 'stick'].filter(k => !(inv[k] > 0));
        const items = (inputs.nearbyItems || []).filter(it => missing.includes(it.kind) && canCarry(T, inv, it.kind, 1)).sort((a, b) => a.dist - b.dist);
        for (const it of items) {
          const c = {
            type: 'gather', targetId: it.id, itemKind: it.kind, targetPos: { x: it.x, y: it.y },
            label: 'Pick up ' + (T.items[it.kind]?.label || it.kind) + ' for warmth',
            beliefKey: it.kind + '|gather|-', needWeight: 0.8, expectedValue: 0.7, confidence: 0.5,
            curiosity: 0, noise: 0, total: 0.56
          };
          if (!cooled(c) && !dangerNear(sim, it)) { warm = c; break; }
        }
      }
      if (!warm && sim.world.camp && (campLit(sim) || sim.world.camp.tent)) warm = best(c => c.type === 'return_camp');
      if (warm) emergency = warm;
    }
  }
  if (emergency) {
    chosen = emergency;
  }
  const urgent = isUrgent(base, inputs, T) || Boolean(emergency);
  const planning = tier !== 'low' || Boolean(p && p.tasks.some(t => t.suggested && (t.status === 'active' || t.status === 'pending')));

  if (urgent) {
    if (base.type === 'flee' && base.targetId !== undefined) {
      h.planAvoid ||= {};
      h.planAvoid[base.targetId] = sim.tick + 300;
    }
    const stop = emergency || base;
    if (p) {
      const cur = currentTask(sim, h);
      if (cur && !p.interrupted) p.interrupted = { taskId: cur.id, by: stop.type, tick: sim.tick };
      p.detour = null;
    }
    if (emergency) trace.chosen = { type: stop.type, label: stop.label, total: Math.round(stop.total * 1000) / 1000 };
    trace.plan = makeTrace(sim, tier, null, hyst, { interruptedBy: stop.type }, h);
    return stop;
  }

  // Finish an ongoing rest or sleep before returning to work.
  const ongoing = h.action;
  if (tier !== 'low' && ongoing && !h.fleeing) {
    const keepSleep = ongoing.type === 'sleep' && h.pose === 'sleep' && h.needs.sleep < 85;
    const keepRest = ongoing.type === 'rest' && !ongoing.planStay && h.needs.stamina < 50;
    if (keepSleep || keepRest) {
      const same = candidates.find(c => c.type === ongoing.type);
      if (same) {
        hyst.applied = true;
        hyst.kept = same.label;
        hyst.rival = base.label;
        hyst.bonus = P.hysteresisBonus;
        trace.plan = makeTrace(sim, tier, null, hyst, { interruptedBy: same.type }, h);
        return same;
      }
    }
  }

  let resumed = false;
  if (planning && p) {
    task = currentTask(sim, h) || selectNext(sim, h);
    if (p.interrupted) {
      const it = p.tasks.find(t => t.id === p.interrupted.taskId);
      if (it && (it.status === 'active' || it.status === 'pending') && !(task && task.suggested && task !== it)) {
        for (const x of p.tasks) if (x.status === 'active') x.status = 'pending';
        it.status = 'active';
        p.currentId = it.id;
        task = it;
      }
      resumed = Boolean(task);
      p.interrupted = null;
      const urgentJob = syncLedgerTasks(sim, h);
      if (boardActive(sim)) filterBoardDuplicates(sim, h);
      if (urgentJob && !(task && task.suggested)) {
        // A red ledger job interrupts briefly; the previous task stays queued.
        for (const x of p.tasks) if (x.status === 'active') x.status = 'pending';
        urgentJob.status = 'active';
        urgentJob.resumeAfter = task ? task.id : null;
        p.currentId = urgentJob.id;
        task = urgentJob;
      }
    }

    if (task) {
      // Continue a short detour to pick up a bundled item.
      if (p.detour) {
        const it = sim.world.items.find(i => i.id === p.detour.targetId);
        if (it && sim.tick - p.detour.tick < 40 && canCarry(T, h.inventory, it.kind, 1) && !cooled(p.detour.action)) {
          chosen = { ...p.detour.action, targetPos: { x: it.x, y: it.y } };
          trace.plan = makeTrace(sim, tier, task, hyst, { resumed, bundled: it.kind }, h);
          return chosen;
        }
        p.detour = null;
      }

      let pool = [];
      const order = [task, ...p.tasks.filter(t => t !== task && (t.status === 'pending' || t.status === 'active'))];
      // Prefer the current task. Only use another task if the current one has nothing actionable,
      // and even then search for the current task rather than constantly swapping.
      for (const t of order) {
        if (t.blockedUntil > sim.tick && order.some(x => x !== t && !(x.blockedUntil > sim.tick))) continue;
        const unsafeTarget = c => c.targetPos && dangerNear(sim, c.targetPos, c.type === 'hunt' ? c.targetId : undefined);
        pool = candidates.filter(c => !cooled(c) && matchesTask(c, t, sim, h) && !isUnsafe(c, inputs) && !unsafeTarget(c));
        const extras = extraCandidates(sim, inputs, t, h).filter(c => !cooled(c) && !unsafeTarget(c) && actionUnlocked(T, stageLevel(sim), c));
        for (const e of extras) if (!pool.some(c => keyOf(c) === keyOf(e))) pool.push(e);

        if (t.kind === 'walls') {
          const build = pool.filter(c => c.recipeId === 'fence' || c.recipeId === 'palisade');
          if (build.length) pool = build;
        }
        if (t.kind === 'craft') {
          const build = pool.filter(c => (c.type === 'craft' || c.type === 'experiment') && t.recipes.includes(c.recipeId));
          if (build.length) pool = build;
        }
        if (t.kind === 'hunt' || t.kind === 'hides') {
          const skin = pool.filter(c => c.type === 'skin');
          if (skin.length) pool = skin;
          pool = pool.filter(c => c.type !== 'hunt' || !badHunt(sim, c, h));
        }
        if (pool.length) {
          if (t !== task) {
            // Keep searching for the current task for a while before falling through.
            if (task.activeTicks < 60 || task.suggested) {
              const search = searchCandidate(sim, inputs, task, h);
              if (search && !cooled(search)) { pool = [search]; break; }
            }
            task.status = 'pending';
            t.status = 'active';
            p.currentId = t.id;
            task = t;
          }
          break;
        }
        if (t === task) {
          const search = searchCandidate(sim, inputs, t, h);
          if (search && (t.suggested || t.activeTicks < 150 || order.length === 1)) {
            pool = [search];
            break;
          }
        }
      }

      if (pool.length) {
        const bonus = task.suggested ? P.suggestionBonus : P.planBonus;
        for (const c of pool) {
          c.planBonus = bonus;
          c.total += bonus;
          c.planTaskId = task.id;
        }
        pool.sort((a, b) => b.total - a.total);
        chosen = pool[0];
        chosen = hysteresis(chosen, pool, h, P, hyst);
      }
    }
  }

  if (!task || chosen === base) {
    // Low intelligence stays reactive; hysteresis still steadies mid/high intelligence.
    if (tier !== 'low') {
      const avail = candidates.filter(c => !cooled(c));
      chosen = hysteresis(chosen, avail, h, P, hyst);
    }
  }

  if (tier !== 'low' && chosen && cooled(chosen)) {
    const alt = candidates.find(c => !cooled(c) && c.type !== 'flee');
    if (alt) chosen = alt;
  }

  // Bundle jobs: grab a plan-relevant item lying near the route.
  if (planning && p && chosen && chosen.type !== 'flee' && chosen.targetPos && !chosen.planStay) {
    const dest = chosen.targetPos;
    let best = null, bestD = Infinity;
    for (const it of inputs.nearbyItems) {
      if (it.dist > P.bundleRadius) continue;
      if (chosen.type === 'gather' && chosen.targetId === it.id) continue;
      if (!canCarry(T, h.inventory, it.kind, 1)) continue;
      const owner = p.tasks.find(t => (t.status === 'active' || t.status === 'pending') && t.items.includes(it.kind) && matchesTask({ type: 'gather', itemKind: it.kind }, t, sim));
      if (!owner) continue;
      if (segDist(it.x, it.y, h.x, h.y, dest.x, dest.y) > P.bundleRouteWidth) continue;
      const act = {
        type: 'gather', targetId: it.id, itemKind: it.kind, targetPos: { x: it.x, y: it.y },
        label: 'Pick up ' + (T.items[it.kind]?.label || it.kind) + ' along the way',
        beliefKey: it.kind + '|gather|-', needWeight: 0.3, expectedValue: 0.7, confidence: 0.5,
        curiosity: 0, noise: 0, total: 0.21, planTaskId: owner.id, bundled: true
      };
      if (cooled(act) || dangerNear(sim, it)) continue;
      if (it.dist < bestD) { bestD = it.dist; best = act; }
    }
    if (best) {
      p.detour = { targetId: best.targetId, tick: sim.tick, action: best };
      chosen = best;
    }
  }

  // Record skipped hunts for later learning.
  const m = plannerMemory(h.memory, T);
  if (chosen?.type !== 'hunt' && candidates.some(c => c.type === 'hunt' && c.abundanceReduced)) m.skippedHuntTick = sim.tick;

  trace.chosen = { type: chosen.type, label: chosen.label, total: Math.round(chosen.total * 1000) / 1000 };
  trace.plan = makeTrace(sim, tier, task, hyst, { resumed, bundled: chosen?.bundled ? chosen.itemKind : null }, h);
  return chosen;
}

function goalKey(act) {
  if (!act) return null;
  if (act.targetId !== undefined) return act.type + '#' + act.targetId;
  if (act.recipeId) return act.type + '#' + act.recipeId;
  if (act.type === 'drink') return 'drink';
  return act.type;
}

function isUnsafe(c, inputs) {
  return c.type === 'flee';
}

function isPoisonKnown(sim, c, agent = sim.human) {
  const b = getBelief(agent.memory, c.plantKind, 'eat', '-');
  return Boolean(b && b.avgOutcome < -0.15);
}

function badHunt(sim, c, agent = sim.human) {
  const b = agent.memory.beliefs[c.beliefKey];
  return Boolean(b && b.avgOutcome < -0.25 && b.confidence > 0.3);
}

function hysteresis(chosen, pool, h, P, hyst) {
  const prev = h.action;
  if (!prev || !chosen) return chosen;
  const pk = keyOf(prev);
  if (pk === keyOf(chosen)) return chosen;
  const cur = pool.find(c => keyOf(c) === pk);
  if (!cur) return chosen;
  const bonus = Math.max(P.hysteresisBonus, Math.abs(cur.total) * P.hysteresisRatio);
  hyst.bonus = Math.round(bonus * 1000) / 1000;
  hyst.rival = chosen.label;
  if (chosen.total - cur.total < bonus) {
    cur.total += bonus;
    cur.hysteresis = bonus;
    hyst.applied = true;
    hyst.kept = cur.label;
    return cur;
  }
  return chosen;
}

function makeTrace(sim, tier, task, hyst, extra = {}, agent = sim.human) {
  const p = agent.plan;
  const idx = p && task ? p.tasks.indexOf(task) : -1;
  return {
    tier,
    day: p ? p.day : sim.day,
    horizon: p ? p.horizon : 'now',
    task: task ? { id: task.id, index: idx + 1, label: task.label, status: task.status, suggested: Boolean(task.suggested) } : null,
    tasks: p ? p.tasks.map(t => ({ label: t.label, status: t.status })) : [],
    foodDays: p ? p.foodDays : null,
    foodBuffer: agent.memory.planner ? agent.memory.planner.foodBuffer : null,
    interruptedBy: extra.interruptedBy || null,
    resumed: Boolean(extra.resumed),
    bundled: extra.bundled || null,
    hysteresis: hyst
  };
}

export function recordPlanWork(sim, dt, agent = sim.human) {
  const h = agent, p = h.plan;
  if (!p || !plannerEnabled(sim.tuning)) return;
  const a = h.action;
  if (!a) return;
  const t = currentTask(sim, h);
  if (!t) return;
  if (p.interrupted) return;
  if (a.planTaskId === t.id || matchesTask(a, t, sim, h)) {
    t.activeTicks += 1;
    if (t.kind === 'camp') {
      const c = sim.world.camp;
      if (c && Math.hypot(h.x - c.x, h.y - c.y) <= (sim.tuning.camp?.radius ?? 3.4) + 0.5) t.workTicks += 1;
    } else t.workTicks += 1;
  } else if (t.kind === 'camp' && sim.world.camp && Math.hypot(h.x - sim.world.camp.x, h.y - sim.world.camp.y) <= (sim.tuning.camp?.radius ?? 3.4)) {
    t.workTicks += 1;
    t.activeTicks += 1;
  }
}

export function planThought(sim, agent = sim.human) {
  const h = agent, p = h.plan, a = h.action;
  if (!a) return h.thought;
  if (!p) return a.label;
  const t = currentTask(sim, h);
  if (!t) return a.label;
  const idx = p.tasks.indexOf(t) + 1;
  if (p.interrupted || (isUrgent(a, { needs: h.needs, stats: h.stats, isNight: sim.isNight, dayProgress: sim.dayProgress, ambientTempC: sim.ambientTempC, fuel: fuelContext(sim, h) }, sim.tuning) && a.planTaskId !== t.id)) {
    return a.label + ' · then Task ' + idx + '/' + p.tasks.length;
  }
  if (a.planTaskId === t.id || matchesTask(a, t, sim, h) || a.bundled) return 'Task ' + idx + '/' + p.tasks.length + ': ' + t.label;
  return a.label;
}

export function suggestionsLeft(sim) {
  const T = sim.tuning;
  if (!plannerEnabled(T)) return 0;
  const s = sim.suggestions;
  const used = s && s.day === sim.day ? s.used : 0;
  return Math.max(0, T.planner.suggestionsPerDay - used);
}

function declineReason(sim, id, s, agent = sim.human) {
  const h = agent, T = sim.tuning, mem = h.memory, c = sim.world.camp;
  if (id === 'hunt') {
    const bad = Object.values(mem.beliefs).filter(b => b.relation === 'vs' && b.trials > 0 && b.avgOutcome < -0.1);
    bad.sort((x, y) => (T.animals[y.object]?.attack || 0) - (T.animals[x.object]?.attack || 0));
    if (bad.length) {
      const name = (T.animals[bad[0].object]?.label || bad[0].object).toLowerCase();
      return (T.animals[bad[0].object]?.attack || 0) > 0 ? 'remembered a bad fight with ' + name : 'remembered a failed hunt for ' + name;
    }
    if (s.foodDays >= s.desiredFoodDays * 1.5) return 'already has food for ' + s.foodDays.toFixed(1) + ' days';
    if (h.needs.health < (h.stats.maxHealth || 100) * 0.5) return 'is too hurt to risk a hunt';
  }
  if (id === 'explore') {
    const b = getBelief(mem, 'camp', 'is', 'safe');
    if (sim.isNight) return 'it is dark and safer to stay put';
    if (b && b.trials > 0 && h.needs.health < (h.stats.maxHealth || 100) * 0.6) return 'remembers camp is safer while hurt';
  }
  if (id === 'walls' || id === 'wood' || id === 'fibre') {
    if (s.foodDays < 0.2 && h.needs.hunger < 45) return 'needs food more than building supplies';
    if (id === 'walls') {
      const b = getBelief(mem, 'fence', 'craft', '-');
      if (b && b.trials > 0 && b.avgOutcome < 0) return 'remembers failing to build a fence';
    }
  }
  if (id === 'camp') {
    const b = getBelief(mem, 'camp', 'is', 'safe');
    if (b && b.trials > 0 && b.avgOutcome < 0) return 'does not remember camp as safe';
  }
  return null;
}

export function suggestTask(sim, id, opts = {}, agent = sim.human) {
  const T = sim.tuning, h = agent;
  if (!plannerEnabled(T) || !SUGGESTIONS[id] || !h.alive) return { ok: false, reason: 'invalid' };
  if (!suggestionUnlocked(sim, id)) return { ok: false, reason: 'locked by stage' };
  if (suggestionsLeft(sim) <= 0) return { ok: false, reason: 'limit' };
  const c = sim.world.camp;
  if ((id === 'walls' || id === 'camp' || id === 'storage' || id === 'torches') && !c) return { ok: false, reason: 'no camp' };
  if (id === 'walls' && (stageLevel(sim) >= 3 ? perimeterProgress(sim).complete : (c.walls?.length || 0) >= 16)) return { ok: false, reason: 'walls complete' };

  const s = computeStock(sim, h);
  if (!sim.suggestions || sim.suggestions.day !== sim.day) sim.suggestions = { day: sim.day, used: 0 };
  sim.suggestions.used += 1;

  const reason = declineReason(sim, id, s, h);
  if (reason) {
    const roll = opts.roll !== undefined ? opts.roll : sim.rng.next();
    if (roll < T.planner.declineChance) {
      const text = 'Declined suggestion to ' + SUGGESTIONS[id].label.toLowerCase() + ': ' + reason + '.';
      journalNote(sim, text, h);
      return { ok: false, declined: true, reason };
    }
  }

  let t;
  if (id === 'hunt') t = newTask(sim, 'hunt', 'Hunt (suggested)', { type: 'kills', target: (h.huntsWon || 0) + 1 }, { actions: ['hunt', 'fish_rod', 'skin'], priority: 100 }, h);
  else if (id === 'wood') t = gatherTask(sim, 'stick', s.stock.stick + 3, 'Gather wood (suggested)', 100);
  else if (id === 'fibre') t = gatherTask(sim, 'fibre', s.stock.fibre + 3, 'Gather fibre (suggested)', 100);
  else if (id === 'walls') t = wallTask(sim, 100, true, h);
  else if (id === 'delve') {
    t = delveTask(sim, 100, h);
    t.label += ' (suggested)';
    h.delveSuggestedUntil = sim.tick + 600;
    h.delveCooldownUntil = 0;
    h.delveCheckUntil = 0;
  }
  else if (id === 'explore') t = newTask(sim, 'explore', 'Explore (suggested)', { type: 'time', ticks: 200 }, { actions: ['explore'], priority: 100 }, h);
  else if (id === 'storage') {
    const id2 = !c?.basket ? 'basket' : 'drying_rack';
    t = craftTask(sim, id2, 'Build ' + (T.recipes[id2]?.label || 'storage').toLowerCase() + ' (suggested)', 100, { preGather: true });
  }
  else if (id === 'torches') t = craftTask(sim, 'torch', 'Make a torch (suggested)', 100, { preGather: true });
  else if (id === 'camp') t = newTask(sim, 'camp', 'Stay near camp (suggested)', { type: 'time', ticks: 300 }, { actions: ['return_camp'], priority: 100 }, h);

  t.suggested = true;
  if (!h.plan) {
    h.plan = { day: sim.day, createdTick: sim.tick, reason: 'suggestion', tier: plannerTier(h.stats.intelligence, T), horizon: 'now', tasks: [], currentId: null, interrupted: null, detour: null, foodDays: +s.foodDays.toFixed(2) };
  }
  const p = h.plan;
  for (const x of p.tasks) if (x.status === 'active') x.status = 'pending';
  p.tasks.unshift(t);
  while (p.tasks.length > 4) {
    let drop = -1;
    for (let i = p.tasks.length - 1; i > 0; i--) if (p.tasks[i].status === 'done' || p.tasks[i].status === 'skipped') { drop = i; break; }
    if (drop < 0) drop = p.tasks.length - 1;
    p.tasks.splice(drop, 1);
  }
  t.status = 'active';
  p.currentId = t.id;
  p.detour = null;
  delete p.finishedTick;
  if (p.interrupted) p.interrupted.taskId = t.id;
  // Start the suggested task on the next decision unless survival is in progress.
  if (h.caveIndex == null && h.action && !h.crafting && !isUrgent(h.action, { needs: h.needs, stats: h.stats, isNight: sim.isNight, dayProgress: sim.dayProgress, ambientTempC: sim.ambientTempC, fuel: fuelContext(sim, h) }, T)) {
    h.action = null;
    h.path = null;
    h.committed = null;
  }
  journalNote(sim, 'Accepted suggestion: ' + SUGGESTIONS[id].label + '.', h);
  return { ok: true, task: t };
}

// Stock-aware adjustment of hunting weights, called by the pure scorer.
export function adjustHunt(inputs, T, a, def, values) {
  const st = inputs.stock;
  if (!st || !plannerEnabled(T)) return values;
  const tier = plannerTier(inputs.stats.intelligence, T);
  if (tier === 'low') return values;
  const P = T.planner;
  let { hideNeed, foodNeed, curiosity } = values;
  const hides = st.stock.hide || 0;
  if (hides >= st.hideTarget) hideNeed = 0;
  else if (def.hide > 0 && hideNeed === 0 && tier === 'high' && st.hideTarget - hides > 0 && hides < 2) hideNeed = 0.08;

  const abundantAt = Math.max(P.abundantFoodDays, st.desiredFoodDays);
  const easy = def.behavior === 'prey' && a.dist <= P.easyPreyDist;
  let reduced = false;
  if (st.foodDays >= abundantAt) {
    if (!easy) {
      foodNeed *= P.abundantHuntMult;
      curiosity *= 0.35;
      reduced = true;
    }
  } else if (st.foodDays >= st.desiredFoodDays) {
    if (!easy) {
      foodNeed *= 0.55;
      reduced = true;
    }
  } else if (tier === 'high' && st.foodDays < st.desiredFoodDays && def.behavior === 'prey') {
    foodNeed += 0.08;
  }
  return { hideNeed, foodNeed, curiosity, reduced };
}

