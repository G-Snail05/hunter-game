// Measures goal switches per in-game hour. Usage: node tools/dither.mjs [seeds]
import { loadTuning } from '../js/tuning.js';
import { createSim, stepSim } from '../js/sim.js';
import { goalKeyOf } from '../js/ai.js';

export function measureDither(tuning, { seeds = [1000, 1037, 1074], biomes = ['meadow', 'woodland', 'shore', 'uplands'], days = 3 } = {}) {
  let ticks = 0, switches = 0, typeSwitches = 0, reversals = 0;
  const t0 = performance.now();
  for (const biome of biomes) for (const seed of seeds) {
    const sim = createSim({ seed, biome, tuning, enableEvents: false });
    let prev = null, prevType = null, before = null, lastSwitch = -999;
    for (let t = 0; t < tuning.sim.dayLengthTicks * days && sim.human.alive; t++) {
      stepSim(sim);
      ticks++;
      const a = sim.human.action;
      if (!a) continue;
      const k = goalKeyOf(a) + (a.itemKind ? ':' + a.itemKind : '');
      if (prev !== null && k !== prev) {
        switches++;
        if (a.type !== prevType) typeSwitches++;
        if (k === before && sim.tick - lastSwitch <= 50) reversals++;
        before = prev;
        lastSwitch = sim.tick;
      }
      prev = k; prevType = a.type;
    }
  }
  const hours = ticks / tuning.sim.dayLengthTicks * 24;
  const ms = performance.now() - t0;
  return {
    hours: +hours.toFixed(1),
    switchesPerHour: +(switches / hours).toFixed(3),
    typeSwitchesPerHour: +(typeSwitches / hours).toFixed(3),
    reversalsPerHour: +(reversals / hours).toFixed(3),
    msPer1000Ticks: +(ms / ticks * 1000).toFixed(1)
  };
}

if (typeof process !== 'undefined' && process.argv[1] && import.meta.url === 'file://' + process.argv[1]) {
  const tuning = await loadTuning();
  const n = Number(process.argv[2] || 3);
  console.log(measureDither(tuning, { seeds: Array.from({ length: n }, (_, i) => 1000 + i * 37) }));
}
