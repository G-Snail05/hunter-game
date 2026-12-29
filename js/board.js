// Lab mode: shared camp job board, hunter roles, and the morning briefing.
// Everything here is a no-op unless sim.mode === 'lab' with more than one agent,
// so the normal single-hunter game is untouched.

import { isMultiAgent } from './coop.js';
import { stageLevel } from './stages.js';

export const ROLES = {
  allrounder: { id: 'allrounder', label: 'All-rounder', blurb: 'No bias' },
  hunter:     { id: 'hunter',     label: 'Hunter',     blurb: 'Hunting, skinning, cooking, combat gear' },
  forager:    { id: 'forager',    label: 'Forager',    blurb: 'Foraging, food, water, drying and storage' },
  woodcutter: { id: 'woodcutter', label: 'Woodcutter', blurb: 'Sticks, logs, chopping, fire fuel, torches' },
  builder:    { id: 'builder',    label: 'Builder',    blurb: 'Walls, camp structures, tent, repairs, tools' },
  delver:     { id: 'delver',     label: 'Delver',     blurb: 'Caves, mining, smelting, forging' }
};

export const CATEGORY_LABELS = {
  hunt: 'Hunting', forage: 'Foraging', food: 'Food', water: 'Water', wood: 'Wood',
  fire: 'Fire', build: 'Building', craft: 'Crafting', delve: 'Delving', explore: 'Exploring'
};

export function boardActive(sim) {
  return Boolean(sim && sim.mode === 'lab' && isMultiAgent(sim));
}

export function delverUnlocked(sim) {
  return stageLevel(sim) >= 4;
}

export function availableRoles(sim) {
  return Object.values(ROLES).filter(r => r.id !== 'delver' || delverUnlocked(sim));
}

export function setRole(sim, agentId, role) {
  if (!boardActive(sim) || !ROLES[role]) return false;
  if (role === 'delver' && !delverUnlocked(sim)) return false;
  const a = sim.agents.find(x => x.id === agentId);
  if (!a) return false;
  a.role = role;
  return true;
}

// ---------------------------------------------------------------- categories

const FOOD_ITEMS = ['meat_raw', 'meat_cooked', 'meat_dried', 'fish_raw', 'fish_cooked', 'berries', 'berry'];
const WOOD_ITEMS = ['stick', 'log'];

export function jobCategory(t) {
  const items = t.items || [];
  const recipes = t.recipes || [];
  if (t.kind === 'delve') return 'delve';
  if (t.kind === 'hunt' || t.kind === 'hides') return 'hunt';
  if (t.kind === 'forage') return 'forage';
  if (t.kind === 'water') return 'water';
  if (t.kind === 'explore') return 'explore';
  if (t.kind === 'walls' || t.kind === 'upkeep' && t.cond?.type === 'wallRepair') return 'build';
  if (t.fuel || recipes.includes('fire') || /fire/i.test(t.label || '')) return 'fire';
  if (recipes.includes('torch') || t.cond?.type === 'torch') return 'fire';
  if (t.kind === 'gather') {
    if (items.some(i => WOOD_ITEMS.includes(i))) return 'wood';
    if (items.some(i => FOOD_ITEMS.includes(i))) return 'food';
    return 'craft';
  }
  if (recipes.some(r => ['tent', 'bed', 'fence', 'palisade', 'basket', 'drying_rack', 'furnace', 'anvil'].includes(r))) return 'build';
  if (recipes.some(r => ['cooking', 'cook'].includes(r))) return 'food';
  if (recipes.includes('waterskin')) return 'water';
  if (t.kind === 'craft' || t.kind === 'repair') return 'craft';
  if (t.kind === 'upkeep') return t.cond?.type === 'deposit' ? 'food' : 'build';
  return 'craft';
}

// Role affinity per category. 1 = perfect fit, 0 = no particular fit.
const AFFINITY = {
  hunter:     { hunt: 1, food: 0.6, forage: 0.2 },
  forager:    { forage: 1, food: 0.8, water: 1 },
  woodcutter: { wood: 1, fire: 0.9 },
  builder:    { build: 1, craft: 0.8 },
  delver:     { delve: 1, craft: 0.3 },
  allrounder: {}
};

export function roleAffinity(role, category) {
  if (!role || role === 'allrounder') return 0;
  return AFFINITY[role]?.[category] ?? 0;
}

function jobKey(t) {
  const items = [...(t.items || [])].sort().join(',');
  const recipes = [...(t.recipes || [])].sort().join(',');
  if (t.kind === 'gather') return 'gather:' + items;
  if (t.kind === 'craft') return 'craft:' + recipes;
  if (t.kind === 'repair') return 'repair:' + (t.toolId || '');
  return t.kind + ':' + (t.cond?.type || '');
}

function cloneTask(t) {
  return JSON.parse(JSON.stringify(t));
}

// ---------------------------------------------------------------- board

function ensureBoard(sim) {
  if (!sim.campBoard) sim.campBoard = { day: 0, jobs: [], seq: 0, appliedDay: 0 };
  return sim.campBoard;
}

// Build today's board from the real planner output of both hunters, deduplicated.
// generatePlanFn is injected by planner.js to avoid an import cycle.
export function buildCampBoard(sim, generatePlanFn, { keepAssignments = false } = {}) {
  if (!boardActive(sim)) return null;
  const board = ensureBoard(sim);
  const prev = keepAssignments ? board.jobs : [];
  const byKey = new Map();
  sim._buildingBoard = true;
  try {
    for (const a of sim.agents) {
      if (!a.alive) continue;
      const savedPlan = a.plan;
      const p = generatePlanFn(sim, 'camp board', a);
      const tasks = p?.tasks || [];
      for (const t of tasks) {
        if (t.status === 'done' || t.status === 'skipped') continue;
        const key = jobKey(t);
        const existing = byKey.get(key);
        if (existing) {
          existing.priority = Math.max(existing.priority, t.priority ?? 50);
          continue;
        }
        byKey.set(key, { key, task: cloneTask(t), priority: t.priority ?? 50 });
      }
      a.plan = savedPlan;
    }
  } finally {
    sim._buildingBoard = false;
  }
  const jobs = [...byKey.values()]
    .sort((x, y) => y.priority - x.priority)
    .slice(0, 8)
    .map(j => {
      const old = prev.find(o => o.key === j.key);
      board.seq += 1;
      return {
        id: 'job' + board.seq,
        key: j.key,
        label: j.task.label,
        kind: j.task.kind,
        category: jobCategory(j.task),
        priority: j.priority,
        assignedTo: old ? old.assignedTo : null,
        claimedBy: null,
        status: 'open',
        task: j.task
      };
    });
  board.jobs = jobs;
  board.day = sim.day;
  return board;
}

export function assignJob(sim, jobId, agentId) {
  if (!boardActive(sim) || !sim.campBoard) return false;
  const job = sim.campBoard.jobs.find(j => j.id === jobId);
  if (!job) return false;
  if (agentId != null && !sim.agents.some(a => a.id === agentId && a.alive)) return false;
  job.assignedTo = agentId == null ? null : agentId;
  job.claimedBy = null;
  return true;
}

// Distribute today's jobs across the living hunters by role fit, then by load.
export function autoAssignBoard(sim) {
  if (!boardActive(sim) || !sim.campBoard) return null;
  const agents = sim.agents.filter(a => a.alive);
  if (!agents.length) return sim.campBoard;
  const load = new Map(agents.map(a => [a.id, 0]));
  const jobs = [...sim.campBoard.jobs].sort((a, b) => b.priority - a.priority);
  for (const job of jobs) {
    let best = null, bestScore = -Infinity;
    for (const a of agents) {
      const fit = roleAffinity(a.role || 'allrounder', job.category);
      // Load balancing keeps one hunter from taking everything; specialists still win their own jobs.
      const score = fit * 10 - load.get(a.id) * 1.5 - a.id * 0.01;
      if (score > bestScore) { bestScore = score; best = a; }
    }
    job.assignedTo = best.id;
    job.claimedBy = null;
    load.set(best.id, load.get(best.id) + 1);
  }
  return sim.campBoard;
}

function ownerOf(job) {
  return job.assignedTo != null ? job.assignedTo : job.claimedBy;
}

// Open jobs are claimed exclusively by the living hunter whose role fits best.
function claimOpenJobs(sim) {
  const board = sim.campBoard;
  const agents = sim.agents.filter(a => a.alive);
  if (!agents.length) return;
  const load = id => board.jobs.filter(j => ownerOf(j) === id && j.status !== 'done').length;
  for (const job of board.jobs) {
    if (job.assignedTo != null || job.claimedBy != null || job.status === 'done') continue;
    let best = null, bestScore = -Infinity;
    for (const a of agents) {
      const score = roleAffinity(a.role || 'allrounder', job.category) * 10 - load(a.id) * 1.5 - a.id * 0.01;
      if (score > bestScore) { bestScore = score; best = a; }
    }
    if (best) job.claimedBy = best.id;
  }
  // Jobs owned by a dead hunter go back to the pool.
  for (const job of board.jobs) {
    const o = ownerOf(job);
    if (o != null && !sim.agents.some(a => a.id === o && a.alive)) {
      job.assignedTo = null;
      job.claimedBy = null;
    }
  }
}

function refreshJobStatus(sim) {
  const board = sim.campBoard;
  for (const job of board.jobs) {
    const o = ownerOf(job);
    if (o == null) continue;
    const a = sim.agents.find(x => x.id === o);
    const t = a?.plan?.tasks?.find(x => x.boardJobId === job.id);
    if (t && (t.status === 'done' || t.status === 'skipped')) job.status = t.status;
    else if (t) job.status = t.status === 'active' ? 'active' : 'pending';
  }
}

// Put each hunter's owned jobs into their daily plan. Suggested tasks are kept.
export function applyBoardToPlans(sim) {
  if (!boardActive(sim) || !sim.campBoard) return;
  refreshJobStatus(sim);
  claimOpenJobs(sim);
  const board = sim.campBoard;
  for (const a of sim.agents) {
    if (!a.alive) continue;
    const owned = board.jobs.filter(j => ownerOf(j) === a.id);
    const mine = owned.filter(j => j.status !== 'done' && j.status !== 'skipped');
    const old = a.plan;
    // Board jobs all finished: let the hunter's own freshly made plan stand,
    // minus anything the other hunter owns, so the day stays productive.
    if (owned.length && !mine.length && old && !old.fromBoard) {
      const otherKeys = new Set(board.jobs.filter(j => ownerOf(j) != null && ownerOf(j) !== a.id).map(j => j.key));
      old.tasks = old.tasks.filter(t => t.suggested || !otherKeys.has(jobKey(t)));
      if (!old.tasks.some(t => t.id === old.currentId && (t.status === 'active' || t.status === 'pending'))) {
        const nx = old.tasks.find(t => t.status === 'pending' || t.status === 'active');
        old.currentId = nx ? nx.id : null;
      }
      continue;
    }
    const kept = old ? old.tasks.filter(t => t.suggested && (t.status === 'pending' || t.status === 'active')) : [];
    const prevByJob = new Map((old?.tasks || []).filter(t => t.boardJobId).map(t => [t.boardJobId, t]));
    const tasks = [...kept];
    for (const j of mine) {
      const prev = prevByJob.get(j.id);
      if (prev) { tasks.push(prev); continue; }
      const t = cloneTask(j.task);
      t.boardJobId = j.id;
      t.status = 'pending';
      t.activeTicks = 0;
      tasks.push(t);
    }
    const current = old && tasks.find(t => t.id === old.currentId && (t.status === 'pending' || t.status === 'active'));
    const first = current || tasks.find(t => t.status === 'pending' || t.status === 'active') || null;
    for (const t of tasks) if (t.status === 'active' && t !== first) t.status = 'pending';
    if (first) first.status = 'active';
    a.plan = {
      day: sim.day,
      createdTick: sim.tick,
      reason: 'camp job board',
      tier: old?.tier || 'mid',
      horizon: old?.horizon || 'today',
      tasks,
      currentId: first ? first.id : null,
      interrupted: null,
      detour: null,
      foodDays: old?.foodDays ?? 0,
      fromBoard: true
    };
    a.boardPlanDay = board.day;
  }
  board.appliedDay = board.day;
}

// Called by planner.js whenever a hunter's own plan was just (re)generated.
export function onPlanGenerated(sim, agent, generatePlanFn) {
  if (!boardActive(sim) || sim._buildingBoard) return;
  const board = sim.campBoard;
  if (!board || board.day !== sim.day) {
    // A new day whose briefing has not run yet (headless), or first plan of the game.
    if (sim.morningBriefing?.pending) return;
    buildCampBoard(sim, generatePlanFn);
    autoAssignBoard(sim);
    applyBoardToPlans(sim);
    return;
  }
  applyBoardToPlans(sim);
  // A freshly regenerated own plan can repeat the other hunter's follow-up job.
  for (const a of sim.agents) if (a.alive) filterBoardDuplicates(sim, a);
}

// Called by planner.js while progressing a plan, so ledger jobs added mid-day
// don't duplicate a job the other hunter owns.
export function filterBoardDuplicates(sim, agent) {
  if (!boardActive(sim) || !sim.campBoard || !agent.plan) return;
  const board = sim.campBoard;
  agent.plan.tasks = agent.plan.tasks.filter(t => {
    if (t.boardJobId || t.suggested) return true;
    const key = jobKey(t);
    const job = board.jobs.find(j => j.key === key);
    if (job && ownerOf(job) != null && ownerOf(job) !== agent.id) return false;
    // Board jobs are handed out explicitly; anything else is the hunter's own follow-up work.
    if (t.boardJobId) return true;
    // Same job already on the other hunter's plan.
    return !sim.agents.some(o => o.id !== agent.id && o.plan?.tasks?.some(x =>
      (x.status === 'pending' || x.status === 'active') && jobKey(x) === key));
  });
}

// ---------------------------------------------------------------- briefing

export function briefingBlocks(sim) {
  return Boolean(boardActive(sim) && (sim.morningBriefing?.pending || sim.boardOpen));
}

function openBriefing(sim, generatePlanFn, day) {
  buildCampBoard(sim, generatePlanFn);
  autoAssignBoard(sim);
  if (sim.enableBriefing && !sim.autoRunMornings) {
    sim.morningBriefing = { pending: true, day, openedTick: sim.tick };
  } else {
    sim.morningBriefing = { pending: false, day, auto: true };
    applyBoardToPlans(sim);
  }
}

export function initBriefing(sim, generatePlanFn) {
  if (!boardActive(sim)) return;
  for (const a of sim.agents) if (!a.role) a.role = 'allrounder';
  openBriefing(sim, generatePlanFn, sim.day);
}

export function onNewDay(sim, generatePlanFn) {
  if (!boardActive(sim)) return;
  openBriefing(sim, generatePlanFn, sim.day);
}

// Player pressed Start Day (or closed a mid-day board after edits).
export function confirmBriefing(sim) {
  if (!boardActive(sim)) return;
  applyBoardToPlans(sim);
  if (sim.morningBriefing) sim.morningBriefing.pending = false;
  sim.boardOpen = false;
}

export function setAutoRunMornings(sim, on) {
  sim.autoRunMornings = Boolean(on);
  if (sim.autoRunMornings && sim.morningBriefing?.pending) {
    autoAssignBoard(sim);
    confirmBriefing(sim);
  }
}

// ---------------------------------------------------------------- role bias

const ROLE_ACTIONS = {
  hunter: c => c.type === 'hunt' || c.type === 'skin' || c.type === 'cook' || c.recipeId === 'spear' || c.recipeId === 'bow',
  forager: c => c.type === 'forage' || c.type === 'fish_rod' || c.type === 'drink' || c.type === 'fill_waterskin' || c.recipeId === 'drying_rack',
  woodcutter: c => c.type === 'chop' || (c.type === 'gather' && (c.itemKind === 'stick' || c.itemKind === 'log')) || c.recipeId === 'torch' || c.type === 'tend_torch' || c.refuelFire,
  builder: c => c.recipeId === 'fence' || c.recipeId === 'palisade' || c.recipeId === 'tent' || c.recipeId === 'bed' || c.type === 'repair_wall' || c.type === 'repair_tool',
  delver: c => c.type === 'delve'
};

function boardJobsDone(sim, agent) {
  const board = sim.campBoard;
  if (!board) return true;
  return !board.jobs.some(j => ownerOf(j) === agent.id && j.status !== 'done' && j.status !== 'skipped');
}

// Subtle nudge toward role-matching work once the hunter's board jobs are done.
// Never touches urgent survival choices.
export function applyRoleBias(sim, agent, decision, chosen) {
  if (!boardActive(sim) || !chosen) return chosen;
  const role = agent.role || 'allrounder';
  const match = ROLE_ACTIONS[role];
  if (!match || match(chosen)) return chosen;
  if (!boardJobsDone(sim, agent)) return chosen;
  if (chosen.type === 'flee' || chosen.type === 'fight' || chosen.recover) return chosen;
  const n = agent.needs;
  if (n.hunger < 40 || n.thirst < 40 || n.temp < 35 || n.sleep < 25 || n.health < 50) return chosen;
  const alt = (decision.candidates || [])
    .filter(c => match(c) && c.type !== 'flee' && c.type !== 'fight' && Number.isFinite(c.total))
    .sort((a, b) => b.total - a.total)[0];
  if (!alt) return chosen;
  if (alt.total + 0.08 < (chosen.total ?? 0)) return chosen;
  return { ...alt, roleBias: role };
}

export function boardSummary(sim) {
  if (!sim.campBoard) return [];
  return sim.campBoard.jobs.map(j => ({ id: j.id, label: j.label, category: j.category, assignedTo: j.assignedTo, claimedBy: j.claimedBy, status: j.status }));
}
