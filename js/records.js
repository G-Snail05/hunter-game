// Permanent "Need Records": a record book of the best proven fix for each need,
// plus a short list of the best runs. RECORD ONLY: nothing in the simulation or AI
// reads this store, so every new life still starts fresh with instincts only.
//
// Stored in localStorage under a versioned key. All storage access is guarded so the
// game keeps working when storage is unavailable (private mode, blocked, Node tests).

import { formatBelief, beliefSuccessRate, dayForTick } from './memory.js';

export const RECORDS_KEY = 'hunterGame.needRecords.v1';
export const RECORDS_VERSION = 1;
export const BEST_RUNS_LIMIT = 5;

export const RECORD_NEEDS = [
  { id: 'hunger',  label: 'Hunger' },
  { id: 'thirst',  label: 'Thirst' },
  { id: 'sleep',   label: 'Sleep' },
  { id: 'warmth',  label: 'Warmth' },
  { id: 'health',  label: 'Health' },
  { id: 'stamina', label: 'Stamina' }
];

const PREY = new Set(['rabbit', 'chicken', 'deer', 'boar', 'fish']);

// Which need(s) a belief is a fix for. Beliefs that are not fixes for a need return [].
export function needsForBelief(b) {
  if (!b) return [];
  const { subject, relation, object } = b;
  if (relation === 'eat') return ['hunger'];
  if (relation === 'cook') return ['hunger'];
  if (relation === 'drink') return ['thirst'];
  if (relation === 'warm') return ['warmth'];
  if (relation === 'catch' && object === 'fish') return ['hunger'];
  if ((relation === 'vs' || relation === 'hunt') && PREY.has(object)) return ['hunger'];
  if (relation === 'craft' && subject === 'clothing') return ['warmth'];
  if (relation === 'craft' && subject === 'fire') return ['warmth'];
  if (relation === 'craft' && (subject === 'bed' || subject === 'tent')) return subject === 'tent' ? ['sleep', 'warmth'] : ['sleep'];
  if (relation === 'is' && subject === 'camp' && object === 'safe') return ['sleep', 'health'];
  if (relation === 'store') return ['hunger'];
  return [];
}

export function fixLabel(b) {
  const text = formatBelief(b);
  const cut = text.indexOf(': ');
  const phrase = cut > 0 ? text.slice(0, cut) : text;
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

function defaultStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

export function emptyRecords() {
  return { version: RECORDS_VERSION, needs: {}, runs: [], updatedAt: null };
}

function sanitize(data) {
  if (!data || typeof data !== 'object' || data.version !== RECORDS_VERSION) return emptyRecords();
  return {
    version: RECORDS_VERSION,
    needs: data.needs && typeof data.needs === 'object' ? data.needs : {},
    runs: Array.isArray(data.runs) ? data.runs.filter(r => r && typeof r.daysSurvived === 'number') : [],
    updatedAt: data.updatedAt || null
  };
}

export function loadRecords(storage = defaultStorage()) {
  if (!storage) return emptyRecords();
  try {
    const raw = storage.getItem(RECORDS_KEY);
    if (!raw) return emptyRecords();
    return sanitize(JSON.parse(raw));
  } catch {
    return emptyRecords();
  }
}

export function saveRecords(records, storage = defaultStorage()) {
  if (!storage) return false;
  try {
    storage.setItem(RECORDS_KEY, JSON.stringify(records));
    return true;
  } catch {
    return false;
  }
}

export function makeFixEntry(b, { day, seed, biome } = {}) {
  return {
    key: b.key,
    subject: b.subject,
    relation: b.relation,
    object: b.object,
    label: fixLabel(b),
    avgOutcome: round3(b.avgOutcome),
    successRate: round3(beliefSuccessRate(b)),
    trials: b.trials,
    day: day ?? b.masteredDay ?? null,
    seed: seed ?? null,
    biome: biome ?? null
  };
}

// Better = higher average outcome; ties go to the higher success rate, then more trials.
export function isBetterFix(candidate, current) {
  if (!current) return true;
  if (candidate.avgOutcome !== current.avgOutcome) return candidate.avgOutcome > current.avgOutcome;
  if (candidate.successRate !== current.successRate) return candidate.successRate > current.successRate;
  return (candidate.trials || 0) > (current.trials || 0);
}

// Pure update: returns { records, changed }.
export function applyMasteredBelief(records, b, meta = {}) {
  const next = { ...records, needs: { ...records.needs } };
  let changed = false;
  if (!b || !b.mastered) return { records: next, changed };
  for (const need of needsForBelief(b)) {
    const entry = makeFixEntry(b, meta);
    const slot = next.needs[need] || { best: null, others: [] };
    const all = [slot.best, ...(slot.others || [])].filter(Boolean);
    const idx = all.findIndex(e => e.key === entry.key);
    if (idx >= 0) {
      // Same fix proven again: keep whichever showing is better, but refresh its stats if it improved.
      if (isBetterFix(entry, all[idx])) all[idx] = entry; else continue;
    } else {
      all.push(entry);
    }
    all.sort((x, y) => (isBetterFix(x, y) ? -1 : isBetterFix(y, x) ? 1 : 0));
    next.needs[need] = { best: all[0], others: all.slice(1, 3) };
    changed = true;
  }
  return { records: next, changed };
}

// A mastered belief that starts failing badly is dropped from the records.
export function removeBeliefFromRecords(records, key) {
  const next = { ...records, needs: { ...records.needs } };
  let changed = false;
  for (const [need, slot] of Object.entries(next.needs)) {
    const all = [slot.best, ...(slot.others || [])].filter(Boolean);
    const kept = all.filter(e => e.key !== key);
    if (kept.length !== all.length) {
      changed = true;
      if (kept.length) next.needs[need] = { best: kept[0], others: kept.slice(1, 3) };
      else delete next.needs[need];
    }
  }
  return { records: next, changed };
}

export function applyRun(records, run) {
  const next = { ...records, runs: [...(records.runs || [])] };
  if (!run || typeof run.daysSurvived !== 'number') return { records: next, changed: false };
  const idx = run.runId ? next.runs.findIndex(r => r.runId === run.runId) : -1;
  if (idx >= 0) {
    if (next.runs[idx].daysSurvived >= run.daysSurvived && next.runs[idx].ended === run.ended) return { records: next, changed: false };
    next.runs[idx] = { ...run };
  } else {
    next.runs.push({ ...run });
  }
  next.runs.sort((a, b) => b.daysSurvived - a.daysSurvived);
  next.runs = next.runs.slice(0, BEST_RUNS_LIMIT);
  const changed = next.runs.some(r => r.runId === run.runId);
  return { records: next, changed };
}

export function runSummary(sim, runId) {
  const agents = (sim.agents && sim.agents.length) ? sim.agents : [sim.human];
  const keys = new Set();
  for (const h of agents) for (const [k, b] of Object.entries(h.memory?.beliefs || {})) if (b.mastered) keys.add(k);
  const alive = agents.some(h => h.alive);
  const lastDead = agents.find(h => !h.alive);
  return {
    runId,
    seed: sim.seed,
    biome: sim.spawnBiome || sim.biomeId || null,
    daysSurvived: Number((sim.tick / sim.tuning.sim.dayLengthTicks).toFixed(2)),
    dayReached: sim.day,
    ended: !alive,
    cause: alive ? null : (lastDead?.causeOfDeath || null),
    mastered: keys.size
  };
}

// Called by the UI watcher. Reads the sim, writes records. Never writes to the sim
// except for draining the mastery event queue that memory.js fills.
export function createRecordsTracker({ storage = defaultStorage(), now = () => Date.now() } = {}) {
  let runId = null;
  let lastSim = null;
  let lastRunWriteTick = -Infinity;

  function newRunId(sim) {
    return String(sim.seed) + '-' + String(sim.spawnBiome || '') + '-' + now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
  }

  function sync(sim) {
    const agents = sim?.agents?.length ? sim.agents : (sim?.human ? [sim.human] : []);
    if (!sim || !agents.length || !agents[0].memory) return { events: [], changed: false };
    if (sim !== lastSim) {
      lastSim = sim;
      runId = newRunId(sim);
      lastRunWriteTick = -Infinity;
    }
    const events = [];
    let records = null;
    let changed = false;
    const ensure = () => { if (!records) records = loadRecords(storage); return records; };
    const meta = { seed: sim.seed, biome: sim.spawnBiome || sim.biomeId || null };

    for (const h of agents) {
      const mem = h.memory;
      if (!mem) continue;
      const list = mem.masteryEvents || [];
      for (const ev of list) {
        events.push(ev);
        const b = mem.beliefs[ev.key];
        if (ev.type === 'mastered' && b) {
          const res = applyMasteredBelief(ensure(), b, { ...meta, day: ev.day ?? dayForTick(ev.tick, sim.tuning) });
          records = res.records;
          changed = changed || res.changed;
        } else if (ev.type === 'revoked') {
          const res = removeBeliefFromRecords(ensure(), ev.key);
          records = res.records;
          changed = changed || res.changed;
        }
      }
      if (list.length) mem.masteryEvents = [];
    }

    // Best runs: refresh about once per game day, and when the life ends.
    const dayLen = sim.tuning.sim.dayLengthTicks;
    const ended = !agents.some(h => h.alive);
    if (sim.tick - lastRunWriteTick >= dayLen || (ended && lastRunWriteTick !== -2)) {
      const run = runSummary(sim, runId);
      if (run.daysSurvived >= 1 || ended) {
        const res = applyRun(ensure(), run);
        records = res.records;
        changed = changed || res.changed;
      }
      lastRunWriteTick = ended ? -2 : sim.tick;
    }

    if (records && changed) {
      records.updatedAt = new Date(now()).toISOString();
      saveRecords(records, storage);
    }
    return { events, changed };
  }

  return { sync, getRunId: () => runId };
}

function round3(v) {
  return Math.round((v || 0) * 1000) / 1000;
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pct(v) {
  return Math.round((v || 0) * 100) + '%';
}

function biomeLabel(tuning, id) {
  return tuning?.biomes?.[id]?.label || (id ? String(id) : '?');
}

// HTML for the Records view body (used by the start screen and the journal).
export function renderRecordsHtml(records, tuning) {
  const needRows = RECORD_NEEDS.map(n => {
    const slot = records.needs?.[n.id];
    const best = slot?.best;
    if (!best) {
      return '<div class="rec-row is-empty"><div class="rec-need">' + esc(n.label) + '</div>'
        + '<div class="rec-fix rec-muted">No mastered fix yet</div></div>';
    }
    const others = (slot.others || []).length
      ? '<div class="rec-others">Also mastered: ' + slot.others.map(o => esc(o.label)).join(', ') + '</div>'
      : '';
    return '<div class="rec-row"><div class="rec-need">' + esc(n.label) + '</div>'
      + '<div class="rec-fix"><span class="rec-star" aria-hidden="true">★</span> ' + esc(best.label) + '</div>'
      + '<div class="rec-meta">Outcome ' + (best.avgOutcome >= 0 ? '+' : '') + best.avgOutcome.toFixed(2)
      + ' · ' + pct(best.successRate) + ' worked · Day ' + esc(best.day ?? '?') + '</div>'
      + '<div class="rec-meta">Seed ' + esc(best.seed ?? '?') + ' · ' + esc(biomeLabel(tuning, best.biome)) + '</div>'
      + others
      + '</div>';
  }).join('');

  const runs = records.runs || [];
  const runsHtml = runs.length
    ? '<ol class="rec-runs">' + runs.map(r => '<li><b>' + r.daysSurvived.toFixed(1) + ' days</b> · Seed ' + esc(r.seed)
        + ' · ' + esc(biomeLabel(tuning, r.biome))
        + (r.mastered ? ' · ' + r.mastered + ' mastered' : '')
        + (r.ended ? '' : ' · <i>in progress</i>') + '</li>').join('') + '</ol>'
    : '<div class="rec-muted">No runs recorded yet.</div>';

  return '<p class="rec-note">A record book only. Every new life still starts fresh with instincts.</p>'
    + '<div class="rec-subhead">Best proven fix per need</div>'
    + '<div class="rec-list">' + needRows + '</div>'
    + '<div class="rec-subhead">Best runs</div>'
    + runsHtml;
}
