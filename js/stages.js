// Progression stages. Requirements and unlocked recipes live in tuning.json.
import { emitSound } from './audio.js';
import { updateLedger, campFire } from './ledger.js';
import { storageCount, perimeterProgress } from './camp2.js';

export function stagesEnabled(T) {
  return Boolean(T?.stages && T.stages.enabled !== false);
}

export function initStages(sim) {
  if (!sim.stage) {
    sim.stage = {
      level: 1, enteredTick: sim.tick || 0, greenTicks: 0, lastTick: sim.tick || 0,
      achieved: {}, history: [{ level: 1, tick: sim.tick || 0, day: sim.day || 1 }]
    };
  }
  return sim.stage;
}

export function stageDef(T, level) {
  return T.stages?.list?.find(s => s.level === level) || null;
}

export function stageLevel(sim) {
  return sim?.stage?.level || 1;
}

export function recipeStage(T, recipeId) {
  for (const s of T.stages?.list || []) if ((s.recipes || []).includes(recipeId)) return s.level;
  return 1;
}

export function recipeUnlocked(T, level, recipeId) {
  if (!stagesEnabled(T) || !recipeId) return true;
  const need = recipeStage(T, recipeId);
  const def = stageDef(T, need);
  return need <= level && !def?.locked;
}

export function actionUnlocked(T, level, c) {
  if (!stagesEnabled(T) || !c) return true;
  if (c.recipeId && !recipeUnlocked(T, level, c.recipeId)) return false;
  for (const s of T.stages.list) {
    if ((s.actions || []).includes(c.type) && (s.level > level || s.locked)) return false;
  }
  return true;
}

export function suggestionUnlocked(sim, id) {
  const T = sim.tuning;
  if (!stagesEnabled(T)) return true;
  const need = T.stages.suggestions?.[id] ?? 1;
  return need <= stageLevel(sim) && !stageDef(T, need)?.locked;
}

export function taskUnlocked(sim, t) {
  const T = sim.tuning;
  if (!stagesEnabled(T) || !t) return true;
  const level = stageLevel(sim);
  if (t.kind === 'walls') return recipeUnlocked(T, level, 'fence') || recipeUnlocked(T, level, 'palisade');
  if (t.kind === 'craft') return t.recipes.some(r => recipeUnlocked(T, level, r));
  return true;
}

function teamAgents(sim) {
  return (sim.agents && sim.agents.length) ? sim.agents : [sim.human];
}

function has(sim, key) {
  const agents = teamAgents(sim), c = sim.world.camp;
  switch (key) {
    case 'fire': return Boolean(c || sim.world.fires.length || agents.some(h => h.memory?.discoveries?.fire));
    case 'camp': return Boolean(c);
    case 'water': return agents.some(h => h.needs.thirst >= 95 || (h.waterskinWater || 0) > 0 || Boolean(h.memory?.beliefs?.['water|drink|-']?.trials > 0));
    case 'food': return ['meat_raw', 'meat_cooked', 'meat_dried', 'fish_raw', 'fish_cooked'].some(k => storageCount(c, k) > 0) || agents.some(h => h.needs.hunger >= 95 || ['meat_raw', 'meat_cooked', 'meat_dried', 'fish_raw', 'fish_cooked'].some(k => (h.inventory[k] || 0) > 0));
    case 'shelter': return Boolean(c?.tent || c?.bed || agents.some(h => h.wearingClothing));
    case 'tent': return Boolean(c?.tent);
    case 'basicTool': return agents.some(h => (h.inventory.spear || 0) > 0 || (h.inventory.knife || 0) > 0 || (h.inventory.axe || 0) > 0);
    case 'storage': return Boolean(c?.basket || c?.rack);
    case 'basket': return Boolean(c?.basket);
    case 'drying_rack': return Boolean(c?.rack);
    case 'walls': return Boolean(c && perimeterProgress(sim).complete);
    case 'torches': return (c?.torches?.length || 0) > 0;
    default: return agents.some(h => (h.inventory[key] || 0) > 0);
  }
}

function teamIntel(sim) {
  return Math.max(...teamAgents(sim).map(h => h.stats?.intelligence ?? 0));
}

function intelBlocked(sim, recipe) {
  if (!recipe) return false;
  const min = sim.tuning.crafting?.minIntel?.[recipe];
  return min !== undefined && teamIntel(sim) < min;
}

export function requiredGreenDays(sim, def = stageDef(sim.tuning, stageLevel(sim))) {
  if (!def?.advance) return 0;
  const T = sim.tuning;
  const intel = teamIntel(sim);
  const mid = T.planner?.midIntel ?? 4;
  const mult = intel < mid ? (T.stages.lowIntelDayMultiplier ?? 1.5) : 1;
  return def.advance.greenDays * mult;
}

export function stageProgress(sim) {
  const T = sim.tuning, st = initStages(sim);
  const def = stageDef(T, st.level);
  const next = stageDef(T, st.level + 1);
  if (!def) return null;
  const daysHere = (sim.tick - st.enteredTick) / T.sim.dayLengthTicks;
  const requirements = (def.advance?.requirements || []).map(r => {
    const done = r.any.some(k => st.achieved[k]);
    let fallback = false;
    if (!done && r.fallback && daysHere >= r.fallback.afterDays) {
      const lowIntel = teamIntel(sim) < (T.planner?.midIntel ?? 4);
      const blocked = (r.recipes || []).length > 0 && (lowIntel || r.recipes.every(id => intelBlocked(sim, id)));
      if (blocked && r.fallback.any.some(k => st.achieved[k])) fallback = true;
    }
    let label = r.label;
    if (r.id === 'walls') {
      const pp = perimeterProgress(sim);
      label += ' (' + pp.filled + '/' + pp.total + ' perimeter)';
    }
    return { id: r.id, label, done: done || fallback, fallback };
  });
  const need = requiredGreenDays(sim, def);
  const greenDays = st.greenTicks / T.sim.dayLengthTicks;
  return {
    level: st.level, name: def.name, next: next ? { level: next.level, name: next.name, locked: Boolean(next.locked) } : null,
    requirements, greenDays, need,
    ready: Boolean(next && !next.locked && def.advance && requirements.every(r => r.done) && greenDays + 1e-9 >= need)
  };
}

export function updateStages(sim) {
  const T = sim.tuning;
  if (!stagesEnabled(T)) return null;
  const st = initStages(sim);
  const every = T.stages.updateTicks ?? 20;
  if (sim.tick !== 0 && sim.tick - st.lastTick < every) return st;
  const elapsed = Math.max(0, sim.tick - st.lastTick);
  st.lastTick = sim.tick;

  for (const s of T.stages.list) {
    for (const r of s.advance?.requirements || []) {
      for (const k of [...r.any, ...(r.fallback?.any || [])]) {
        if (!st.achieved[k] && has(sim, k)) st.achieved[k] = true;
      }
    }
  }
  const ledger = updateLedger(sim);
  if (!ledger || ledger.mostlyGreen) st.greenTicks += elapsed;

  const p = stageProgress(sim);
  if (p?.ready) {
    const next = stageDef(T, st.level + 1);
    st.level = next.level;
    st.enteredTick = sim.tick;
    st.greenTicks = 0;
    st.history.push({ level: next.level, tick: sim.tick, day: sim.day });
    const text = 'Reached stage ' + next.level + ': ' + next.name + '. ' + (next.journal || '');
    const entry = { tick: sim.tick, day: sim.day, text: text.trim(), stage: next.level };
    for (const h of teamAgents(sim)) {
      if (h.memory?.planner) {
        h.memory.planner.journal.unshift(entry);
        if (h.memory.planner.journal.length > 20) h.memory.planner.journal.length = 20;
      }
    }
    sim.log.unshift({ tick: sim.tick, day: sim.day, text: entry.text, kind: 'milestone' });
    emitSound(sim, 'sfx_stage_up');
    const limit = T.sim.logHistoryLimit || 80;
    if (sim.log.length > limit) sim.log.length = limit;
    st.replanned = false;
  }
  return st;
}

// Filter AI candidates to the current stage. Survival actions have no locked recipe.
export function filterStageCandidates(candidates, inputs, T) {
  if (!stagesEnabled(T) || !inputs.stage) return 0;
  let removed = 0;
  for (let i = candidates.length - 1; i >= 0; i--) {
    if (!actionUnlocked(T, inputs.stage, candidates[i])) {
      candidates.splice(i, 1);
      removed++;
    }
  }
  return removed;
}

export { campFire };
