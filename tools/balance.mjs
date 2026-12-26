import { loadTuning } from '../js/tuning.js';
import { createSim, stepSim } from '../js/sim.js';
import { listLearnedBeliefs } from '../js/memory.js';

const base = await loadTuning();
const patch = JSON.parse(process.argv[2] || '{}');
function merge(a, b) {
  for (const [k, v] of Object.entries(b)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) a[k] = merge(a[k] || {}, v);
    else a[k] = v;
  }
  return a;
}
const tuning = merge(structuredClone(base), patch);
const N = Number(process.argv[3] || 20);
const MAXD = 30;
const BIOMES = [
  { id: 'meadow',   target: [9, 11] },
  { id: 'woodland', target: [7, 10] },
  { id: 'shore',    target: [7, 10] },
  { id: 'uplands',  target: [6, 8] }
];
const RECIPES = ['fire', 'knife', 'spear', 'cooking', 'clothing', 'bed', 'tent', 'fence', 'palisade'];

for (const { id: biome, target } of BIOMES) {
  const t0 = performance.now();
  const rs = [];
  for (let i = 0; i < N; i++) {
    const sim = createSim({ seed: 1000 + i * 37, biome, tuning, enableEvents: false });
    for (let t = 0; t < tuning.sim.dayLengthTicks * MAXD && sim.human.alive; t++) stepSim(sim);
    const walls = sim.world.camp?.walls?.length || 0;
    rs.push({
      d: sim.tick / tuning.sim.dayLengthTicks,
      cause: sim.human.causeOfDeath || 'alive',
      b: listLearnedBeliefs(sim.memory).length,
      disc: sim.memory.discoveries,
      camp: Boolean(sim.world.camp),
      campDay: sim.world.camp ? sim.world.camp.establishedDay : null,
      walls,
      fences: sim.world.camp?.walls?.filter(w => w.kind === 'fence').length || 0,
      palisades: sim.world.camp?.walls?.filter(w => w.kind === 'palisade').length || 0,
    });
  }
  const elapsedMs = performance.now() - t0;
  const avg = rs.reduce((s, r) => s + r.d, 0) / N;
  const sorted = rs.map(r => r.d).sort((a, b) => a - b);
  const med = sorted[Math.floor(N / 2)];
  const inTarget = avg >= target[0] && avg <= target[1];
  const disc = {};
  for (const id of RECIPES) {
    const hit = rs.filter(r => r.disc[id]);
    disc[id] = Math.round((hit.length / N) * 100) + '%@' +
      (hit.length ? (hit.reduce((s, r) => s + r.disc[id].tick, 0) / hit.length / tuning.sim.dayLengthTicks).toFixed(1) : '-');
  }
  const causes = {};
  for (const r of rs) causes[r.cause] = (causes[r.cause] || 0) + 1;
  const camps = rs.filter(r => r.camp);
  const withWalls = rs.filter(r => r.walls > 0);
  const avgWalls = rs.reduce((s, r) => s + r.walls, 0) / N;
  const maxWalls = Math.max(...rs.map(r => r.walls));
  const avgWallsBuilt = withWalls.length ? withWalls.reduce((s, r) => s + r.walls, 0) / withWalls.length : 0;

  console.log(`\n=== ${biome.toUpperCase()} (n=${N}, target ${target[0]}–${target[1]}d) [${inTarget ? 'IN TARGET' : 'OUT'}] ===`);
  console.log(`  days: avg=${avg.toFixed(2)}  med=${med.toFixed(2)}  min=${sorted[0].toFixed(1)}  max=${sorted[N - 1].toFixed(1)}  (${(elapsedMs / N).toFixed(0)} ms/seed)`);
  console.log(`  camp: ${Math.round(camps.length / N * 100)}%   walls: ${Math.round(withWalls.length / N * 100)}% (${withWalls.length}/${N}) avg=${avgWalls.toFixed(1)} (when built: ${avgWallsBuilt.toFixed(1)}, max=${maxWalls})`);
  console.log('  causes:', causes);
  console.log('  disc:  ', disc);
}
