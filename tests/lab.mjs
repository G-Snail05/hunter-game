import assert from 'node:assert/strict';
import { createSim, stepSim, gatherPerceptions, selectedAgent } from '../js/sim.js';
import { reservationKey } from '../js/coop.js';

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
    for (const biome of ['meadow', 'woodland', 'wetlands', 'uplands']) {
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
}
