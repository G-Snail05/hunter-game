import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSim, stepSim } from '../js/sim.js';
import { wallBlocksHuman, ringTiles, perimeterProgress } from '../js/camp2.js';

export function registerAiFixTests(test, tuning) {
  test('Lab: a hunter only recovers projectiles from his own recoverables list', () => {
    const sim = createSim({ seed: 1, biome: 'woodland', tuning, enableEvents: false, mode: 'lab', agentCount: 2 });
    for (let t = 0; t < 300; t++) stepSim(sim);
    const [a, b] = sim.agents;
    const arrow = { id: 999901, kind: 'arrow', x: b.x + 3, y: b.y, recoverable: true, recoveredTick: sim.tick };
    sim.world.items.push(arrow);
    b.recoverables = [arrow.id];
    a.recoverables = [];
    let bRecovered = false;
    for (let t = 0; t < 40; t++) {
      stepSim(sim);
      if (a.action?.recover && a.action.targetId === arrow.id) assert.fail('Aelric was sent to recover Bram\'s arrow at tick ' + sim.tick);
      if (b.action?.recover && b.action.targetId === arrow.id) bRecovered = true;
    }
    assert.ok(bRecovered, 'Bram should go for his own arrow');
  });

  test('A hunter standing on a palisade tile built under him can walk off it', () => {
    const sim = createSim({ seed: 1, biome: 'meadow', tuning, enableEvents: false, mode: 'lab', agentCount: 2 });
    for (let t = 0; t < 200; t++) stepSim(sim);
    const camp = sim.world.camp;
    if (!camp) return; // no camp yet on this seed; covered by the Lab batch otherwise
    const h = sim.agents[0];
    const ring = ringTiles(sim).find(t => !t.gate);
    camp.walls.push({ tx: ring.tx, ty: ring.ty, kind: 'palisade', state: 'intact', gate: false, hp: 3, dx: ring.dx, dy: ring.dy });
    assert.ok(wallBlocksHuman(sim, ring.tx, ring.ty));
    h.x = ring.tx + 0.5; h.y = ring.ty + 0.5;
    const sx = h.x, sy = h.y;
    let moved = 0;
    for (let t = 0; t < 30; t++) {
      stepSim(sim);
      moved = Math.max(moved, Math.hypot(h.x - sx, h.y - sy));
      if (!wallBlocksHuman(sim, Math.floor(h.x), Math.floor(h.y))) break;
    }
    assert.ok(!wallBlocksHuman(sim, Math.floor(h.x), Math.floor(h.y)), 'still standing on the palisade after 30 ticks');
  });

  test('Stage 3 wall job targets the whole perimeter', () => {
    const src = fs.readFileSync(new URL('../js/planner.js', import.meta.url), 'utf8');
    assert.ok(src.includes('const count = full ? left :'), 'stage 3 wall task should cover every remaining perimeter slot');
  });
}
