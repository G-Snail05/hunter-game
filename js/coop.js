// Cooperative multi-agent helpers: peer perception, target reservations,
// shared fuel-run coordination, and ally combat assist.
// All helpers are no-ops when sim.agents.length <= 1 so single-agent parity is preserved.

function dist(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}

export function isMultiAgent(sim) {
  return Boolean(sim?.agents && sim.agents.length > 1);
}

export function reservationKey(act) {
  if (!act || !act.type) return null;
  if (act.type === 'gather' && act.targetId != null) return 'item:' + act.targetId;
  if (act.type === 'forage' && act.targetId != null) return 'plant:' + act.targetId;
  if (act.type === 'hunt' && act.targetId != null) return 'animal:' + act.targetId;
  if (act.type === 'skin' && act.targetId != null) return 'carcass:' + act.targetId;
  if (act.type === 'chop') {
    const tx = act.treeTx ?? act.tx ?? (act.targetPos ? Math.floor(act.targetPos.x) : null);
    const ty = act.treeTy ?? act.ty ?? (act.targetPos ? Math.floor(act.targetPos.y) : null);
    if (tx != null && ty != null) return 'tree:' + tx + ',' + ty;
  }
  if (act.type === 'delve' && act.mode === 'mine' && act.tx != null && act.ty != null) {
    return 'mine:' + (act.caveIndex ?? 0) + ':' + act.tx + ',' + act.ty;
  }
  return null;
}

export function pruneReservations(sim) {
  if (!isMultiAgent(sim) || !sim.reservations) return;
  for (const [key, entry] of sim.reservations.entries()) {
    const holder = sim.agents.find(a => a.id === entry.agentId);
    if (!holder || !holder.alive) {
      sim.reservations.delete(key);
      continue;
    }
    const curKey = reservationKey(holder.action);
    if (curKey !== key) {
      sim.reservations.delete(key);
    }
  }
}

export function isReservedByOther(sim, key, agent) {
  if (!isMultiAgent(sim) || !key || !sim.reservations) return false;
  const entry = sim.reservations.get(key);
  if (!entry || entry.agentId === agent.id) return false;
  const holder = sim.agents.find(a => a.id === entry.agentId);
  if (!holder || !holder.alive || reservationKey(holder.action) !== key) {
    sim.reservations.delete(key);
    return false;
  }
  return true;
}

export function syncReservation(sim, agent) {
  if (!isMultiAgent(sim)) return;
  if (!sim.reservations) sim.reservations = new Map();
  // Release any previous reservation held by this agent
  for (const [k, entry] of sim.reservations.entries()) {
    if (entry.agentId === agent.id) sim.reservations.delete(k);
  }
  if (!agent.alive) return;
  const key = reservationKey(agent.action);
  if (!key) return;
  if (!isReservedByOther(sim, key, agent)) {
    sim.reservations.set(key, { agentId: agent.id, tick: sim.tick, type: agent.action.type });
  }
}

export function anotherAgentOnFuelRun(sim, agent) {
  if (!isMultiAgent(sim)) return false;
  return sim.agents.some(other =>
    other.id !== agent.id &&
    other.alive &&
    (Boolean(other.fuelRun) || other.action?.type === 'refuel')
  );
}

export function perceivePeers(sim, agent, radius) {
  if (!isMultiAgent(sim)) return [];
  const out = [];
  for (const other of sim.agents) {
    if (other.id === agent.id || !other.alive) continue;
    if ((other.caveIndex ?? null) !== (agent.caveIndex ?? null)) continue;
    const d = dist(agent.x, agent.y, other.x, other.y);
    if (d > radius) continue;
    out.push({
      id: other.id,
      name: other.name,
      x: other.x,
      y: other.y,
      dist: d,
      actionType: other.action?.type || null,
      inCombat: other.action?.type === 'fight' || other.action?.type === 'flee',
      healthPct: other.stats?.maxHealth ? other.needs.health / other.stats.maxHealth : 1
    });
  }
  return out;
}

export function findAllyThreat(sim, agent, maxDist = 8) {
  if (!isMultiAgent(sim) || !agent.alive || agent.caveIndex != null) return null;
  const T = sim.tuning;
  if (agent.needs.health < 45) return null;
  let best = null, bd = Infinity;
  for (const ally of sim.agents) {
    if (ally.id === agent.id || !ally.alive || ally.caveIndex != null) continue;
    const dAlly = dist(agent.x, agent.y, ally.x, ally.y);
    if (dAlly > maxDist) continue;
    for (const a of sim.world.animals) {
      if (!a.alive) continue;
      const def = T.animals[a.kind];
      if (!def || def.attack <= 0 || def.behavior === 'prey') continue;
      if (a.state !== 'attack' && a.state !== 'hunt') continue;
      const da = dist(a.x, a.y, ally.x, ally.y);
      if (da <= 3.5 && dAlly < bd) {
        bd = dAlly;
        best = a;
      }
    }
  }
  return best;
}
