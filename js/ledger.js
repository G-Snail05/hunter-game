import { foodTargetDays } from './planner.js';
import { stageLevel } from './stages.js';
// Camp upkeep ledger. Read-only snapshot of the camp and the maintenance jobs it needs.
import { carryWeight, carryCapacity, perimeterProgress } from './camp2.js';
import { WEAR_TOOLS } from './tools.js';

const FOOD = ['meat_raw', 'meat_cooked', 'meat_dried', 'fish_raw', 'fish_cooked'];

export function ledgerEnabled(T) {
  return Boolean(T?.ledger && T.ledger.enabled !== false);
}

export function campFire(sim, agent = sim.human) {
  const c = sim.world.camp;
  const fires = sim.world.fires || [];
  if (!c) {
    let best = null, bd = Infinity;
    for (const f of fires) {
      const d = Math.hypot(f.x - agent.x, f.y - agent.y);
      if (d < bd) { bd = d; best = f; }
    }
    return best;
  }
  const r = sim.tuning.camp?.relightRadius ?? 1.6;
  return fires.find(f => Math.hypot(f.x - c.x, f.y - c.y) <= r) || null;
}

export function buildLedger(sim, agent = sim.human) {
  const T = sim.tuning, L = T.ledger || {}, h = agent, inv = h.inventory, c = sim.world.camp;
  const day = T.sim.dayLengthTicks;
  const lines = [], jobs = [];
  const line = (id, label, status, text, extra = {}) => {
    const l = { id, label, status, text, due: false, ...extra };
    lines.push(l);
    return l;
  };
  const job = (l, j) => {
    l.due = true;
    jobs.push({ id: j.id || l.id, line: l.id, status: l.status, ...j });
  };

  // Walls
  const walls = c?.walls || [];
  const per = perimeterProgress(sim);
  const showPerimeter = Boolean(c && (sim.stage?.level || 1) >= 3);
  const perimeterText = per.filled + '/' + per.total + ' perimeter';
  if (!walls.length) line('walls', 'Walls', 'none', showPerimeter ? perimeterText : 'No walls yet');
  else {
    const maxHp = T.camp2?.wallHp ?? 3;
    const hp = walls.reduce((s, w) => s + (w.hp ?? maxHp), 0);
    const damaged = walls.filter(w => w.state === 'damaged' || w.state === 'broken');
    const broken = walls.filter(w => w.state === 'broken').length;
    const scratched = walls.filter(w => (w.hp ?? maxHp) < maxHp).length;
    const status = broken || damaged.length >= 2 ? 'red' : (damaged.length || scratched ? 'amber' : 'green');
    const text = showPerimeter
      ? perimeterText + (damaged.length ? ' · ' + damaged.length + ' damaged' : '')
      : hp + '/' + walls.length * maxHp + ' HP · ' + damaged.length + ' damaged';
    const l = line('walls', 'Walls', status, text, { hp, maxHp: walls.length * maxHp, damaged: damaged.length });
    if (damaged.length) job(l, { id: 'wallRepair', kind: 'upkeep', label: 'Repair camp wall', cond: { type: 'wallRepair' }, actions: ['repair_wall'], items: ['stick', 'log'], priority: status === 'red' ? 86 : 72 });
  }

  // Torches
  const torches = c?.torches || [];
  if (!torches.length) line('torches', 'Torches', 'none', 'No torches yet');
  else {
    const lit = torches.filter(t => t.state === 'lit' && t.fuel > 0);
    const max = torches.reduce((s, t) => s + (t.maxFuel || T.camp2?.torchFuelTicks || 800), 0);
    const fuel = torches.reduce((s, t) => s + Math.max(0, t.fuel || 0), 0);
    const low = torches.filter(t => t.state !== 'lit' || t.fuel < (T.camp2?.torchRefuelBelow ?? 120));
    const status = lit.length === 0 ? 'red' : low.length ? 'amber' : 'green';
    const pct = Math.round(100 * fuel / Math.max(1, max));
    const l = line('torches', 'Torches', status, lit.length + '/' + torches.length + ' lit · ' + pct + '% fuel', { lit: lit.length, total: torches.length, fuelPct: pct });
    if (low.length) job(l, { id: 'torches', kind: 'upkeep', label: 'Tend camp torches', cond: { type: 'torch' }, actions: ['tend_torch'], items: [], priority: 70 });
  }

  // Fire
  const fire = campFire(sim, h);
  if (!fire) {
    const cold = sim.isNight || h.needs.temp < 45 || sim.currentBiome === 'uplands';
    const l = line('fire', 'Fire', cold ? 'red' : 'amber', c ? 'Camp fire is out' : 'No fire yet', { fuelPct: 0 });
    job(l, { id: 'fire', kind: 'fire', label: c ? 'Relight camp fire' : 'Make a fire', cond: { type: 'fire' }, actions: [], items: [], priority: cold ? 90 : 55 });
  } else {
    const pct = Math.round(100 * Math.max(0, fire.ttl || 0) / Math.max(1, T.sim.fireDurationTicks || 1800));
    const status = pct < (L.fireRedPct ?? 15) ? 'red' : pct < (L.fireAmberPct ?? 35) ? 'amber' : 'green';
    const hours = Math.max(0, (fire.ttl || 0) / day * 24);
    const l = line('fire', 'Fire', status, pct + '% fuel · ' + hours.toFixed(1) + 'h left', { fuelPct: pct });
    if (status !== 'green' && stageLevel(sim) >= 3 && (inv.stick || 0) >= 1) {
      // Stage 3+: top the fire up from carried sticks before it burns out.
      job(l, { id: 'refuel', kind: 'fire', label: 'Add sticks to the camp fire', cond: { type: 'refuel' }, actions: [], items: [], priority: status === 'red' ? 86 : 68 });
    } else if (status !== 'green' && (inv.stick || 0) < 2) {
      job(l, { id: 'firewood', kind: 'gather', label: 'Gather firewood', cond: { type: 'stock', item: 'stick', min: 2 }, actions: ['chop'], items: ['stick'], priority: status === 'red' ? 80 : 60 });
    }
  }

  // Tools
  const repairBelow = T.planner?.repairBelow ?? 50;
  const tools = [];
  for (const id of WEAR_TOOLS) {
    const broken = !(inv[id] > 0) && h.toolBroke === id;
    if (!(inv[id] > 0) && !broken) continue;
    const dur = broken ? 0 : Math.round(h.durability?.[id] ?? 100);
    tools.push({ id, label: T.items[id]?.label || id, durability: dur, broken, status: dur < (L.toolRedBelow ?? 25) ? 'red' : dur < repairBelow ? 'amber' : 'green' });
  }
  if (!tools.length) line('tools', 'Tools', 'amber', 'No tools yet', { tools });
  else {
    const worst = tools.reduce((a, b) => b.durability < a.durability ? b : a);
    const worn = tools.filter(t => t.broken || t.durability < repairBelow);
    const status = tools.some(t => t.status === 'red') ? 'red' : worn.length ? 'amber' : 'green';
    const l = line('tools', 'Tools', status, tools.length + ' carried · lowest ' + worst.durability + '%', { tools });
    if (c) for (const t of worn) {
      const mat = T.tools?.repairMaterial?.[t.id] || 'stick';
      job(l, { id: 'repair:' + t.id, kind: 'repair', label: 'Repair ' + t.id.replace('_', ' '), cond: { type: 'repair', tool: t.id }, actions: ['repair_tool'], toolId: t.id, items: [mat], priority: t.status === 'red' ? 84 : 78 });
    }
  }

  // Food, grouped by time until it spoils
  const sizeMult = 1 + ((h.stats.size ?? 5) - 5) * (T.genes?.effects?.hungerExtraPerSize || 0);
  const burn = Math.max(1, T.needs.decayPerSec.hunger * sizeMult * (day / T.sim.ticksPerSecond));
  const food = { soon: 0, medium: 0, lasting: 0 };
  const addFood = (k, age, rate = 1) => {
    const n = T.items[k]?.food || 0;
    const limit = T.camp2?.spoilTicks?.[k];
    const left = limit > 0 ? Math.max(0, (limit - (age || 0)) / rate) / day : Infinity;
    if (left <= 0) return;
    if (left < 1) food.soon += n / burn;
    else if (left < 3) food.medium += n / burn;
    else food.lasting += n / burn;
  };
  const holder = (counts, ages) => {
    if (!counts) return;
    for (const k of FOOD) {
      const n = counts[k] || 0;
      for (let i = 0; i < n; i++) addFood(k, ages?.[k]?.[i] || 0);
    }
  };
  holder(inv, h.foodAges);
  holder(c?.basket?.items, c?.basket?.foodAges);
  for (const s of c?.rack?.slots || []) {
    if (!s.spoiled) addFood(s.kind, s.age, s.kind === 'meat_dried' ? 1 : (T.camp2?.rackAgeRate ?? 0.15));
  }
  const total = food.soon + food.medium + food.lasting;
  const desired = foodTargetDays(sim, h);
  const foodStatus = total < (L.foodRedDays ?? 0.4) ? 'red' : total < desired ? 'amber' : 'green';
  const fl = line('food', 'Food', foodStatus, total.toFixed(1) + 'd of ' + desired.toFixed(1) + 'd target · ' + food.soon.toFixed(1) + 'd spoils within a day', { food, foodDays: total });
  if (foodStatus !== 'green') {
    job(fl, { id: 'food', kind: 'food', label: 'Get more food', cond: { type: 'food', min: desired }, actions: [], items: [], priority: foodStatus === 'red' ? 90 : 65 });
  } else if (food.soon >= (L.spoilSoonDays ?? 0.5) && c && !c.rack) {
    // Plenty of food, but some will spoil soon.
    fl.status = 'amber';
  }

  // Water
  const capW = T.tools?.waterskinCapacity ?? 3;
  const water = h.waterskinWater || 0;
  const hasSkin = inv.waterskin > 0;
  let ws;
  if (h.needs.thirst < 30) ws = 'red';
  else if (hasSkin && water === 0) ws = 'amber';
  else if (h.needs.thirst < 50) ws = 'amber';
  else ws = 'green';
  const wl = line('water', 'Water', ws, 'Thirst ' + Math.round(h.needs.thirst) + '% · ' + (hasSkin ? 'skin ' + water + '/' + capW : 'no waterskin'), { water, capacity: capW });
  if (hasSkin && water < capW) job(wl, { id: 'waterskin', kind: 'water', label: 'Fill waterskin', cond: { type: 'waterskin' }, actions: ['fill_waterskin'], items: [], priority: water === 0 ? 70 : 64 });

  // Storage
  const carried = carryWeight(T, inv), carryCap = carryCapacity(T);
  if (!c?.basket && !c?.rack) {
    const pct = Math.round(100 * carried / Math.max(1, carryCap));
    line('storage', 'Storage', pct >= 95 ? 'amber' : 'none', 'No storage · pack ' + pct + '%', { carryPct: pct });
  } else {
    const bw = c.basket ? carryWeight(T, c.basket.items || {}) : 0;
    const bc = c.basket ? (T.camp2?.basketCapacity ?? 36) : 0;
    const rw = c.rack?.slots?.length || 0;
    const rc = c.rack ? (T.camp2?.rackSlots ?? 6) : 0;
    const parts = [];
    if (c.basket) parts.push(Math.round(100 * bw / bc));
    if (c.rack) parts.push(Math.round(100 * rw / rc));
    const pct = Math.round(parts.reduce((a, b) => a + b, 0) / parts.length);
    const pack = Math.round(100 * carried / Math.max(1, carryCap));
    const status = pct >= (L.storageRedPct ?? 95) ? 'red' : (pct >= (L.storageAmberPct ?? 80) || pack >= 90) ? 'amber' : 'green';
    const l = line('storage', 'Storage', status, pct + '% full · pack ' + pack + '%', { pct, carryPct: pack });
    const surplus = Object.entries(inv).some(([k, n]) => n > 0 && ['meat_raw', 'hide', 'log'].includes(k) && n >= 2);
    if (surplus && pct < (L.storageRedPct ?? 95)) {
      job(l, { id: 'storage', kind: 'upkeep', label: 'Store surplus at camp', cond: { type: 'deposit' }, actions: ['deposit'], items: [], priority: pack >= 90 ? 60 : 45 });
    }
  }

  const counted = lines.filter(l => l.status !== 'none');
  const green = counted.filter(l => l.status === 'green').length;
  const red = counted.filter(l => l.status === 'red').length;
  const greenRatio = counted.length ? green / counted.length : 1;
  return {
    tick: sim.tick, lines, jobs, green, red, counted: counted.length, greenRatio,
    mostlyGreen: greenRatio >= (L.mostlyGreenRatio ?? 0.6) && red <= (L.maxRedForGoodDay ?? 1)
  };
}

export function updateLedger(sim, force = false, agent = sim.human) {
  if (!ledgerEnabled(sim.tuning)) return null;
  const every = sim.tuning.ledger.updateTicks ?? 10;
  if (force || !sim.ledger || sim.tick - sim.ledger.tick >= every || sim.tick < sim.ledger.tick) {
    if (!agent || agent === sim.agents?.[0] || !sim.agents) { sim.ledger = buildLedger(sim, agent); return sim.ledger; }
  return buildLedger(sim, agent);
  }
  return sim.ledger;
}

export function ledgerJob(ledger, id) {
  return ledger?.jobs.find(j => j.id === id) || null;
}
