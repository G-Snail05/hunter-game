import { loadTuning } from '../js/tuning.js';
import { createSim, stepSim } from '../js/sim.js';
import { listLearnedBeliefs } from '../js/memory.js';
const base = await loadTuning();
const patch = JSON.parse(process.argv[2] || '{}');
function merge(a, b) { for (const [k, v] of Object.entries(b)) { if (v && typeof v === 'object' && !Array.isArray(v)) { a[k] = merge(a[k] || {}, v); } else a[k] = v; } return a; }
const tuning = merge(structuredClone(base), patch);
const N = Number(process.argv[3] || 20), MAXD = 30;
for (const climate of ['temperate', 'cold']) {
  const rs = [];
  for (let i = 0; i < N; i++) {
    const sim = createSim({ seed: 1000 + i * 37, climate, tuning, enableEvents: false });
    for (let t = 0; t < tuning.sim.dayLengthTicks * MAXD && sim.human.alive; t++) stepSim(sim);
    rs.push({ d: sim.tick / tuning.sim.dayLengthTicks, cause: sim.human.causeOfDeath || 'alive', b: listLearnedBeliefs(sim.memory).length, disc: sim.memory.discoveries });
  }
  const avg = rs.reduce((s, r) => s + r.d, 0) / N;
  const sorted = rs.map(r => r.d).sort((a, b) => a - b);
  const disc = {};
  for (const id of ['fire', 'cooking', 'clothing']) {
    const hit = rs.filter(r => r.disc[id]);
    disc[id] = hit.length / N + '@' + (hit.length ? (hit.reduce((s, r) => s + r.disc[id].tick, 0) / hit.length / tuning.sim.dayLengthTicks).toFixed(2) : '-');
  }
  const causes = {};
  for (const r of rs) causes[r.cause] = (causes[r.cause] || 0) + 1;
  const early = rs.filter(r => r.d < 2).length;
  console.log(climate.padEnd(9), 'avg', avg.toFixed(2), 'med', sorted[Math.floor(N/2)].toFixed(2), 'beliefs', (rs.reduce((s, r) => s + r.b, 0) / N).toFixed(1), 'died<2d', early, JSON.stringify(disc), JSON.stringify(causes));
}
