import assert from 'node:assert/strict';
import { createSim, stepSim, gatherPerceptions, selectedAgent } from '../js/sim.js';
import { reservationKey } from '../js/coop.js';
import {
  boardActive, setRole, assignJob, autoAssignBoard, confirmBriefing, setAutoRunMornings, availableRoles
} from '../js/board.js';

export function registerLabTests(test, tuning) {
  test('Lab: mode=lab spawns 2 cooperative agents with distinct state and badges', () => {
    const sim = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false, mode: 'lab' });
    assert.equal(sim.agents.length, 2);
    const [a0, a1] = sim.agents;
    assert.notEqual(a0.id, a1.id);
    assert.notEqual(a0.name, a1.name);
    assert.notEqual(a0.badgeColor, a1.badgeColor);
    assert.notEqual(a0.memory, a1.memory);
    assert.notEqual(a0.inventory, a1.inventory);
    assert.notEqual(a0.needs, a1.needs);
    assert.equal(selectedAgent(sim), a0);
    sim.selectedAgentIndex = 1;
    assert.equal(selectedAgent(sim), a1);
  });

  test('Lab: peers perceive each other when nearby', () => {
    const sim = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false, mode: 'lab' });
    const p0 = gatherPerceptions(sim, sim.agents[0]);
    const p1 = gatherPerceptions(sim, sim.agents[1]);
    assert.equal(p0.peers.length, 1);
    assert.equal(p0.peers[0].id, sim.agents[1].id);
    assert.equal(p1.peers.length, 1);
    assert.equal(p1.peers[0].id, sim.agents[0].id);
  });

  test('Lab: 2 agents share one camp and never hold simultaneous same-target reservations', () => {
    const sim = createSim({ seed: 42, biome: 'meadow', tuning, enableEvents: false, mode: 'lab' });
    let collisions = 0;
    let doubleFuel = 0;
    for (let t = 0; t < 3600 && sim.agents.some(a => a.alive); t++) {
      stepSim(sim);
      const keys = new Set();
      let fuelCount = 0;
      for (const a of sim.agents) {
        if (!a.alive) continue;
        const k = reservationKey(a.action);
        if (k) {
          if (keys.has(k)) collisions++;
          keys.add(k);
        }
        if (a.fuelRun) fuelCount++;
      }
      if (fuelCount > 1) doubleFuel++;
    }
    assert.equal(collisions, 0, 'simultaneous same-target reservations: ' + collisions);
    assert.equal(doubleFuel, 0, 'simultaneous double fuel runs: ' + doubleFuel);
    assert.ok(sim.world.camp, 'team should establish a shared camp');
  });

  test('Lab: long multi-biome run completes without crashes', () => {
    for (const biome of ['meadow', 'woodland', 'shore', 'uplands']) {
      const sim = createSim({ seed: 7, biome, tuning, enableEvents: false, mode: 'lab' });
      for (let t = 0; t < 2400 && sim.agents.some(a => a.alive); t++) {
        stepSim(sim);
      }
      assert.ok(sim.tick > 0);
      for (const a of sim.agents) {
        assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y));
        assert.ok(Number.isFinite(a.needs.health));
      }
    }
  });

  test('Lab: 2-agent simulation is deterministic for identical seeds', () => {
    const run = () => {
      const sim = createSim({ seed: 123, biome: 'woodland', tuning, enableEvents: false, mode: 'lab' });
      for (let t = 0; t < 1500 && sim.agents.some(a => a.alive); t++) stepSim(sim);
      return sim.agents.map(a => ({
        x: a.x.toFixed(4),
        y: a.y.toFixed(4),
        alive: a.alive,
        health: a.needs.health.toFixed(3),
        action: a.action?.type || null,
        discoveries: a.memory.discoveryOrder.length
      }));
    };
    assert.deepEqual(run(), run());
  });

  const openTasks = a => (a.plan?.tasks || []).filter(t => t.status === 'pending' || t.status === 'active');
  const jobKeyOf = t => t.kind === 'gather' ? 'gather:' + [...(t.items || [])].sort().join(',')
    : t.kind === 'craft' ? 'craft:' + [...(t.recipes || [])].sort().join(',')
    : t.kind === 'repair' ? 'repair:' + (t.toolId || '')
    : t.kind + ':' + (t.cond?.type || '');

  test('Lab: morning briefing opens on Day 1 and at each dawn, and pauses stepping until Start Day', () => {
    const sim = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false, mode: 'lab', enableBriefing: true });
    assert.equal(sim.morningBriefing?.pending, true, 'Day 1 briefing pending');
    assert.equal(sim.morningBriefing.day, 1);
    assert.ok(sim.campBoard && sim.campBoard.jobs.length > 0, 'board has jobs');
    for (let i = 0; i < 50; i++) stepSim(sim);
    assert.equal(sim.tick, 0, 'sim stays paused while the briefing is open');
    confirmBriefing(sim);
    assert.equal(sim.morningBriefing.pending, false);
    stepSim(sim);
    assert.equal(sim.tick, 1);
    const dawnDays = [];
    for (let t = 0; t < 2400 * 3 && sim.agents.some(a => a.alive); t++) {
      stepSim(sim);
      if (sim.morningBriefing?.pending) {
        dawnDays.push(sim.day);
        assert.equal(sim.campBoard.day, sim.day, 'board rebuilt for the new day');
        const tick = sim.tick;
        stepSim(sim);
        assert.equal(sim.tick, tick, 'dawn briefing pauses stepping');
        confirmBriefing(sim);
      }
    }
    assert.ok(dawnDays.includes(2), 'briefing at dawn of Day 2: ' + dawnDays.join(','));
    assert.ok(dawnDays.length >= 2, 'briefing repeats each dawn');
  });

  test('Lab: headless sims auto-assign the briefing, and normal mode never gets one', () => {
    const lab = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false, mode: 'lab' });
    assert.equal(Boolean(lab.morningBriefing?.pending), false);
    assert.ok(lab.campBoard.jobs.length > 0);
    assert.ok(lab.campBoard.jobs.every(j => j.assignedTo != null), 'headless board auto-assigned');
    stepSim(lab);
    assert.equal(lab.tick, 1);
    const normal = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false, enableBriefing: true });
    assert.equal(normal.agents.length, 1);
    assert.equal(boardActive(normal), false);
    assert.equal(normal.campBoard ?? null, null);
    assert.equal(normal.morningBriefing ?? null, null);
    for (let t = 0; t < 2400 * 2; t++) stepSim(normal);
    assert.ok(normal.tick > 2400, 'normal mode keeps stepping across dawn');
    assert.equal(normal.campBoard ?? null, null);
  });

  test('Lab: auto-run mornings skips the dawn pause', () => {
    const sim = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false, mode: 'lab', enableBriefing: true });
    setAutoRunMornings(sim, true);
    assert.equal(sim.morningBriefing.pending, false);
    let paused = 0;
    for (let t = 0; t < 2400 * 3 && sim.agents.some(a => a.alive); t++) {
      stepSim(sim);
      if (sim.morningBriefing?.pending) paused++;
    }
    assert.equal(paused, 0);
    assert.ok(sim.day >= 3);
  });

  test('Lab: assigning a board job puts it only in that hunter plan', () => {
    const sim = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false, mode: 'lab', enableBriefing: true });
    const jobs = sim.campBoard.jobs;
    assert.ok(jobs.length >= 2);
    for (const j of jobs) assignJob(sim, j.id, null);
    assignJob(sim, jobs[0].id, 1);
    assignJob(sim, jobs[1].id, 0);
    confirmBriefing(sim);
    const ids = sim.agents.map(a => new Set(openTasks(a).map(t => t.boardJobId).filter(Boolean)));
    assert.ok(ids[1].has(jobs[0].id), 'Bram has his assigned job');
    assert.ok(!ids[0].has(jobs[0].id), 'Aelric does not share Bram job');
    assert.ok(ids[0].has(jobs[1].id), 'Aelric has his assigned job');
    assert.ok(!ids[1].has(jobs[1].id), 'Bram does not share Aelric job');
    // Open jobs are claimed by exactly one hunter.
    for (const j of jobs.slice(2)) {
      const holders = sim.agents.filter(a => openTasks(a).some(t => t.boardJobId === j.id));
      assert.equal(holders.length, 1, 'open job claimed once: ' + j.label);
    }
    // Reassign mid-day.
    sim.boardOpen = true;
    const tick = sim.tick;
    stepSim(sim);
    assert.equal(sim.tick, tick, 'open board pauses stepping');
    assignJob(sim, jobs[0].id, 0);
    confirmBriefing(sim);
    assert.equal(sim.boardOpen, false);
    assert.ok(openTasks(sim.agents[0]).some(t => t.boardJobId === jobs[0].id));
    assert.ok(!openTasks(sim.agents[1]).some(t => t.boardJobId === jobs[0].id));
  });

  test('Lab: roles and Auto-assign distribute jobs by role with no duplicates', () => {
    const sim = createSim({ seed: 3, biome: 'meadow', tuning, enableEvents: false, mode: 'lab', enableBriefing: true });
    assert.deepEqual(sim.agents.map(a => a.role), ['allrounder', 'allrounder']);
    assert.ok(!availableRoles(sim).some(r => r.id === 'delver'), 'Delver hidden before caves unlock');
    assert.equal(setRole(sim, 1, 'delver'), false);
    assert.equal(setRole(sim, 0, 'hunter'), true);
    assert.equal(setRole(sim, 1, 'woodcutter'), true);
    // Run to a dawn with a richer board.
    confirmBriefing(sim);
    for (let t = 0; t < 2400 * 2 && sim.agents.some(a => a.alive); t++) {
      stepSim(sim);
      if (sim.morningBriefing?.pending && sim.campBoard.jobs.length >= 3) break;
    }
    autoAssignBoard(sim);
    const jobs = sim.campBoard.jobs;
    assert.ok(jobs.every(j => j.assignedTo === 0 || j.assignedTo === 1), 'every job assigned');
    const keys = jobs.map(j => j.key);
    assert.equal(new Set(keys).size, keys.length, 'each job appears once on the board');
    for (const j of jobs) {
      if (j.category === 'hunt') assert.equal(j.assignedTo, 0, 'hunt job goes to the Hunter: ' + j.label);
      if (j.category === 'wood' || j.category === 'fire') assert.equal(j.assignedTo, 1, 'wood/fire job goes to the Woodcutter: ' + j.label);
    }
    confirmBriefing(sim);
    const seen = new Map();
    for (const a of sim.agents) {
      for (const t of openTasks(a)) {
        if (!t.boardJobId) continue;
        assert.ok(!seen.has(t.boardJobId), 'board job in only one plan');
        seen.set(t.boardJobId, a.id);
        const j = jobs.find(x => x.id === t.boardJobId);
        assert.equal(j.assignedTo, a.id);
      }
    }
  });

  test('Lab: no duplicate job claims across both hunters over several days', () => {
    let dup = 0;
    for (const biome of ['meadow', 'shore', 'uplands']) {
      const sim = createSim({ seed: 5, biome, tuning, enableEvents: false, mode: 'lab' });
      for (let t = 0; t < 2400 * 4 && sim.agents.some(a => a.alive); t++) {
        stepSim(sim);
        const [a, b] = sim.agents;
        if (!a.alive || !b.alive) continue;
        const ka = new Set(openTasks(a).map(jobKeyOf));
        if (openTasks(b).some(x => ka.has(jobKeyOf(x)))) dup++;
      }
    }
    assert.equal(dup, 0, 'ticks with the same open job on both plans: ' + dup);
  });

  test('Lab: only one hunter runs for fuel at night', () => {
    let doubleTicks = 0, fuelTicks = 0;
    for (const biome of ['meadow', 'uplands']) {
      for (const seed of [1, 4, 7]) {
        const sim = createSim({ seed, biome, tuning, enableEvents: false, mode: 'lab' });
        for (let t = 0; t < 2400 * 5 && sim.agents.some(a => a.alive); t++) {
          stepSim(sim);
          const n = sim.agents.filter(a => a.alive && a.fuelRun).length;
          if (n > 0) fuelTicks++;
          if (n > 1) doubleTicks++;
        }
      }
    }
    assert.ok(fuelTicks > 0, 'fuel runs happened');
    assert.equal(doubleTicks, 0, 'simultaneous fuel runs: ' + doubleTicks);
  });
}
