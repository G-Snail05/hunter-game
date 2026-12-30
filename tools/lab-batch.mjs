#!/usr/bin/env node
// Headless multi-agent Lab mode batch runner.
// Usage:
//   node tools/lab-batch.mjs --seeds 1,2,3,4,5 --biome meadow --agents 2 --ticks 6000
//   node tools/lab-batch.mjs --seeds 1..5 --biome all --agents 2 --ticks 6000
//   node tools/lab-batch.mjs '{"seeds":[1,2,3],"biome":"all","agents":2,"ticks":6000}'

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSim, stepSim } from '../js/sim.js';
import { reservationKey } from '../js/coop.js';
import { socialSummary } from '../js/social.js';
import { reviveSummary, runOngoing } from '../js/revive.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tuning = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'tuning.json'), 'utf8'));
const ALL_BIOMES = ['meadow', 'woodland', 'shore', 'uplands'];

function parseSeeds(val) {
  if (Array.isArray(val)) return val.map(Number).filter(Number.isFinite);
  const str = String(val || '1,2,3,4,5');
  const range = str.match(/^(\d+)\.\.(\d+)$/);
  if (range) {
    const a = Number(range[1]), b = Number(range[2]);
    const out = [];
    for (let s = a; s <= b; s++) out.push(s);
    return out;
  }
  return str.split(',').map(Number).filter(Number.isFinite);
}

function parseArgs(argv) {
  const opts = { seeds: [1, 2, 3, 4, 5], biomes: ALL_BIOMES, agents: 2, ticks: 6000 };
  if (argv[0] && argv[0].startsWith('{')) {
    const j = JSON.parse(argv[0]);
    if (j.seeds != null) opts.seeds = parseSeeds(j.seeds);
    if (j.biome) opts.biomes = j.biome === 'all' ? ALL_BIOMES : String(j.biome).split(',');
    if (j.biomes) opts.biomes = Array.isArray(j.biomes) ? j.biomes : String(j.biomes).split(',');
    if (j.agents != null) opts.agents = Math.max(1, Number(j.agents));
    if (j.ticks != null) opts.ticks = Math.max(1, Number(j.ticks));
    return opts;
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--seeds') opts.seeds = parseSeeds(next());
    else if (a === '--biome' || a === '--biomes') {
      const v = next();
      opts.biomes = v === 'all' ? ALL_BIOMES : v.split(',');
    }
    else if (a === '--agents') opts.agents = Math.max(1, Number(next()));
    else if (a === '--ticks') opts.ticks = Math.max(1, Number(next()));
  }
  return opts;
}

export function runLabSeed({ seed, biome, agents = 2, ticks = 6000 }) {
  const sim = createSim({
    seed,
    biome,
    tuning,
    enableEvents: false,
    mode: agents > 1 ? 'lab' : 'normal',
    agentCount: agents
  });
  const dayLen = tuning.sim.dayLengthTicks;
  const perAgent = sim.agents.map(a => ({
    id: a.id,
    name: a.name,
    idleStuckTicks: 0,
    flipFlops: 0,
    lastActionKey: null,
    prevActionKey: null,
    lastX: a.x,
    lastY: a.y,
    stillStreak: 0
  }));

  let contestedTargetCollisions = 0;
  let doubleFuelRuns = 0;

  for (let t = 0; t < ticks && runOngoing(sim); t++) {
    stepSim(sim);

    // Check simultaneous target reservation collisions & double fuel runs
    const seenKeys = new Map();
    let fuelRunners = 0;
    for (let i = 0; i < sim.agents.length; i++) {
      const a = sim.agents[i];
      if (!a.alive) continue;
      const st = perAgent[i];

      const rk = reservationKey(a.action);
      if (rk) {
        if (seenKeys.has(rk)) contestedTargetCollisions++;
        else seenKeys.set(rk, a.id);
      }
      if (a.fuelRun) fuelRunners++;

      // Flip-flop detection (A -> B -> A oscillation across decision steps)
      const ak = (a.action?.type || 'none') + ':' + (a.action?.targetId ?? '');
      if (ak !== st.lastActionKey) {
        if (st.prevActionKey && ak === st.prevActionKey && a.action?.type !== 'fight' && a.action?.type !== 'flee') {
          st.flipFlops++;
        }
        st.prevActionKey = st.lastActionKey;
        st.lastActionKey = ak;
      }

      // Idle / stuck ticks (not sleeping/resting/warming/crafting/fishing and barely moved)
      const moved = Math.hypot(a.x - st.lastX, a.y - st.lastY);
      st.lastX = a.x;
      st.lastY = a.y;
      const stationaryOk = !a.action || ['sleep', 'rest', 'warm', 'craft', 'experiment', 'fish_rod', 'eat_item', 'drink', 'refuel', 'skin'].includes(a.action.type) || a.inTent || Boolean(a.crafting);
      if (!stationaryOk && moved < 0.01) {
        st.stillStreak++;
        if (st.stillStreak >= 10) st.idleStuckTicks++;
      } else {
        st.stillStreak = 0;
      }
    }
    if (fuelRunners > 1) doubleFuelRuns++;
  }

  const agentMetrics = sim.agents.map((a, i) => {
    const aliveTicks = a.alive ? sim.tick : (a.survivedTicks ?? sim.tick);
    return {
      id: a.id,
      name: a.name,
      alive: a.alive,
      daysSurvived: Number((aliveTicks / dayLen).toFixed(2)),
      causeOfDeath: a.causeOfDeath || null,
      huntsWon: a.huntsWon || 0,
      discoveries: a.memory?.discoveryOrder?.length || 0,
      idleStuckTicks: perAgent[i].idleStuckTicks,
      flipFlops: perAgent[i].flipFlops
    };
  });

  const teamDaysSurvived = Number((sim.tick / dayLen).toFixed(2));
  const avgAgentDays = Number((agentMetrics.reduce((s, x) => s + x.daysSurvived, 0) / agentMetrics.length).toFixed(2));
  return {
    seed,
    biome,
    agentsCount: sim.agents.length,
    ticksRun: sim.tick,
    teamDaysSurvived,
    avgAgentDaysSurvived: avgAgentDays,
    survivors: agentMetrics.filter(a => a.alive).length,
    nightsSurvived: sim.world.camp?.nightsSurvived || 0,
    campBuilt: Boolean(sim.world.camp),
    stageReached: sim.stage?.level || 0,
    contestedTargetCollisions,
    doubleFuelRuns,
    totalIdleStuckTicks: agentMetrics.reduce((s, x) => s + x.idleStuckTicks, 0),
    totalFlipFlops: agentMetrics.reduce((s, x) => s + x.flipFlops, 0),
    social: socialSummary(sim),
    revive: reviveSummary(sim),
    stage4: (sim.stage?.level || 0) >= 4,
    agents: agentMetrics
  };
}

// Campfire talk metrics (Lab only; null when social is inactive).
function socialTotals(runs) {
  const withSocial = runs.filter(r => r.social);
  if (!withSocial.length) return null;
  const sum = (k) => withSocial.reduce((s, r) => s + (r.social[k] || 0), 0);
  const n = withSocial.length;
  const trustRuns = withSocial.filter(r => r.social.avgFinalTrust != null);
  const r2 = (v) => Number(v.toFixed(2));
  return {
    totalShares: sum('shares'),
    avgSharesPerRun: r2(sum('shares') / n),
    totalBeliefShares: sum('beliefShares'),
    totalRecipeShares: sum('recipeShares'),
    tipsProvedRight: sum('tipsRight'),
    tipsProvedWrong: sum('tipsWrong'),
    eveningsTogether: sum('eveningsTogether'),
    avgChatTicksPerRun: r2(sum('chatTicks') / n),
    avgFinalTrust: trustRuns.length ? Number((trustRuns.reduce((s, r) => s + r.social.avgFinalTrust, 0) / trustRuns.length).toFixed(3)) : null,
    runsWithTrust: trustRuns.length
  };
}

// Downed-and-revive metrics (Lab only).
function reviveTotals(runs) {
  const withR = runs.filter(r => r.revive);
  if (!withR.length) return null;
  const sum = (k) => withR.reduce((s, r) => s + (r.revive[k] || 0), 0);
  const causes = {};
  for (const r of withR) for (const [c, n] of Object.entries(r.revive.downCauses || {})) causes[c] = (causes[c] || 0) + n;
  return {
    downs: sum('downs'),
    revives: sum('revives'),
    needleRevives: sum('needleRevives'),
    bandageRevives: sum('bandageRevives'),
    handsRevives: sum('handsRevives'),
    failedAttempts: sum('failedAttempts'),
    bleedOuts: sum('bleedOuts'),
    gameOvers: sum('gameOvers'),
    waterShared: sum('waterShared'),
    foodShared: sum('foodShared'),
    runsWithRevive: withR.filter(r => r.revive.revives > 0).length,
    downCauses: causes
  };
}

function summarize(runs) {
  const n = runs.length || 1;
  const avg = (fn) => Number((runs.reduce((s, r) => s + fn(r), 0) / n).toFixed(2));
  const deaths = {};
  for (const r of runs) {
    for (const a of r.agents) {
      if (a.causeOfDeath) deaths[a.causeOfDeath] = (deaths[a.causeOfDeath] || 0) + 1;
    }
  }
  return {
    runs: runs.length,
    avgTeamDaysSurvived: avg(r => r.teamDaysSurvived),
    avgAgentDaysSurvived: avg(r => r.avgAgentDaysSurvived),
    avgNightsSurvived: avg(r => r.nightsSurvived),
    avgSurvivors: avg(r => r.survivors),
    avgStageReached: avg(r => r.stageReached),
    totalContestedTargetCollisions: runs.reduce((s, r) => s + r.contestedTargetCollisions, 0),
    totalDoubleFuelRuns: runs.reduce((s, r) => s + r.doubleFuelRuns, 0),
    avgIdleStuckTicksPerRun: avg(r => r.totalIdleStuckTicks),
    avgFlipFlopsPerRun: avg(r => r.totalFlipFlops),
    deathCauses: deaths,
    social: socialTotals(runs),
    stage4Pct: Number((100 * runs.filter(r => r.stage4).length / n).toFixed(1)),
    revive: reviveTotals(runs)
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const byBiome = {};
  const allRuns = [];
  for (const biome of opts.biomes) {
    const runs = [];
    for (const seed of opts.seeds) {
      const res = runLabSeed({ seed, biome, agents: opts.agents, ticks: opts.ticks });
      runs.push(res);
      allRuns.push(res);
    }
    byBiome[biome] = { summary: summarize(runs), runs };
  }
  console.log(JSON.stringify({
    config: { seeds: opts.seeds, biomes: opts.biomes, agents: opts.agents, ticks: opts.ticks },
    overall: summarize(allRuns),
    byBiome
  }, null, 2));
}
