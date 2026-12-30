// Approach positions for placing camp structures and chopping trees.
import { TILE, BIOME, findCampSpot } from './world.js';
import { humanCanStand, nextRingSlot } from './camp2.js';
import { treesEnabled, treeKind } from './trees.js';

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const PLACED = new Set(['fire_tile', 'tent_placeable', 'bed_placeable', 'basket_placeable', 'rack_placeable', 'torch_placeable', 'fence_section', 'palisade_section']);

export function isPlacementRecipe(recipe) {
  return Boolean(recipe && PLACED.has(recipe.output));
}

export function faceToward(h, x, y) {
  const dx = x - h.x;
  if (Math.abs(dx) > 0.01) h.facing = dx < 0 ? 'left' : 'right';
  else if (h.facing !== 'left' && h.facing !== 'right') h.facing = 'right';
}

function flood(sim, sx, sy, blocked = -1) {
  const w = sim.world, W = w.width, H = w.height;
  const dist = new Int32Array(W * H).fill(-1);
  if (sx < 0 || sy < 0 || sx >= W || sy >= H || !humanCanStand(sim, sx, sy)) return dist;
  const start = sy * W + sx;
  if (start === blocked) return dist;
  const q = new Int32Array(W * H);
  let head = 0, tail = 0;
  q[tail++] = start;
  dist[start] = 0;
  while (head < tail) {
    const cur = q[head++];
    const x = cur % W, y = (cur - x) / W;
    for (const [dx, dy] of DIRS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      if (dist[ni] !== -1 || ni === blocked || !humanCanStand(sim, nx, ny)) continue;
      dist[ni] = dist[cur] + 1;
      q[tail++] = ni;
    }
  }
  return dist;
}

function occupied(sim) {
  const w = sim.world, c = w.camp, set = new Set();
  const add = p => { if (p) set.add(Math.floor(p.y) * w.width + Math.floor(p.x)); };
  if (c) {
    add(c.tent); add(c.bed); add(c.basket); add(c.rack); add(c.markerPos);
    for (const t of c.torches || []) add(t);
    for (const wall of c.walls || []) if (wall.state !== 'broken') set.add(wall.ty * w.width + wall.tx);
  }
  for (const f of w.fires || []) add(f);
  return set;
}

const at = (x, y, extra = {}) => ({ x, y, tx: Math.floor(x), ty: Math.floor(y), ...extra });

export function placementTarget(sim, recipe, agent = sim.human) {
  const w = sim.world, c = w.camp, h = agent, T = sim.tuning;
  if (!isPlacementRecipe(recipe)) return null;
  if (recipe.output === 'fire_tile') {
    if (c && !w.fires.some(f => Math.hypot(f.x - c.x, f.y - c.y) <= (T.camp?.relightRadius ?? 1.6))) return at(c.x, c.y);
    // A new fire goes on a free tile next to the human.
    const occ = occupied(sim);
    const hx = Math.floor(h.x), hy = Math.floor(h.y);
    const order = h.facing === 'left' ? [[-1, 0], [1, 0], [0, -1], [0, 1]] : DIRS;
    for (const [dx, dy] of order) {
      const x = hx + dx, y = hy + dy;
      if (humanCanStand(sim, x, y) && !occ.has(y * w.width + x)) return at(x + 0.5, y + 0.5, { newFire: true });
    }
    return at(h.x, h.y, { newFire: true });
  }
  if (!c) return null;
  switch (recipe.id) {
    case 'basket': return c.basket ? null : at(c.x - 1.1, c.y + 0.8);
    case 'drying_rack': return c.rack ? null : at(c.x + 1.1, c.y + 0.8);
    case 'torch': {
      const n = (c.torches || []).length;
      if (n >= (T.camp2?.maxTorches ?? 4)) return null;
      const offsets = [[-1.6, -1.4], [1.6, -1.4], [-1.6, 1.5], [1.6, 1.5]];
      const [ox, oy] = offsets[n % offsets.length];
      return at(c.x + ox, c.y + oy);
    }
    case 'tent': {
      const p = findCampSpot(w, c.x, c.y, 1.4, (T.camp?.radius ?? 3.4) - 0.3, [c, c.markerPos, c.bed].filter(Boolean));
      return at(p.x, p.y);
    }
    case 'bed': {
      const p = findCampSpot(w, c.x, c.y, 1.2, (T.camp?.radius ?? 3.4) - 0.3, [c, c.markerPos, c.tent].filter(Boolean));
      return at(p.x, p.y);
    }
    case 'fence':
    case 'palisade': {
      const s = nextRingSlot(sim, recipe.id);
      if (!s) return null;
      return at(s.tx + 0.5, s.ty + 0.5, { blocks: recipe.id === 'palisade' && !s.gate });
    }
  }
  return null;
}

// Would finishing this palisade leave the builder unable to get outside the ring?
function trapsBuilder(sim, x, y, target) {
  const c = sim.world.camp, w = sim.world;
  if (!c || !target.blocks) return false;
  const cx = Math.floor(c.x), cy = Math.floor(c.y);
  const r = sim.tuning.camp2?.wallRingRadius ?? 3;
  const reach = flood(sim, x, y, target.ty * w.width + target.tx);
  for (let i = 0; i < reach.length; i++) {
    if (reach[i] < 0) continue;
    const tx = i % w.width, ty = (i - tx) / w.width;
    if (Math.max(Math.abs(tx - cx), Math.abs(ty - cy)) > r) return false;
  }
  return true;
}

export function chooseBuildSpot(sim, target, rejected = [], agent = sim.human) {
  const w = sim.world, h = agent, W = w.width;
  const reach = flood(sim, Math.floor(h.x), Math.floor(h.y));
  const occ = occupied(sim);
  const c = w.camp;
  const r = sim.tuning.camp2?.wallRingRadius ?? 3;
  const candidates = [];
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    if (!dx && !dy) continue;
    const x = target.tx + dx, y = target.ty + dy;
    if (x < 0 || y < 0 || x >= W || y >= w.height) continue;
    const i = y * W + x;
    if (reach[i] < 0 || occ.has(i)) continue;
    if (rejected.includes(i)) continue;
    const manhattan = Math.abs(dx) + Math.abs(dy);
    const tier = manhattan === 1 ? 0 : (Math.abs(dx) === 1 && Math.abs(dy) === 1 ? 1 : 2);
    let score = reach[i] + Math.hypot(h.x - (x + 0.5), h.y - (y + 0.5)) * 0.05;
    if (dy !== 0) score += 0.6; // side views show the build animation best
    if (c && target.blocks && Math.max(Math.abs(x - Math.floor(c.x)), Math.abs(y - Math.floor(c.y))) <= r) score += 3;
    candidates.push({ x: x + 0.5, y: y + 0.5, tx: x, ty: y, tier, score, i });
  }
  candidates.sort((a, b) => a.tier - b.tier || a.score - b.score);
  for (const s of candidates) {
    if (trapsBuilder(sim, s.tx, s.ty, target)) continue;
    return s;
  }
  return null;
}

// Returns true when the human is in position, false while walking or if the action ended.
export function approachPlacement(sim, act, recipe, dt, moveToward, abandon, agent = sim.human) {
  const h = agent, w = sim.world;
  let p = h.buildPlan;
  if (!p || p.recipeId !== recipe.id || p.camp !== w.camp || sim.tick - p.lastTick > 1) {
    const target = placementTarget(sim, recipe, h);
    if (!target) { h.buildPlan = null; return true; }
    p = h.buildPlan = { recipeId: recipe.id, camp: w.camp, target, stand: null, rejected: [], startTick: sim.tick, lastTick: sim.tick };
    p.stand = chooseBuildSpot(sim, target, [], h);
    h.path = null;
  }
  p.lastTick = sim.tick;

  const retry = () => {
    if (p.stand) p.rejected.push(p.stand.i);
    h.path = null;
    h.noRoute = null;
    p.stand = chooseBuildSpot(sim, p.target, p.rejected, h);
    p.startTick = sim.tick;
  };

  if (p.stand) {
    const s = p.stand;
    if (!humanCanStand(sim, s.tx, s.ty) || occupied(sim).has(s.i)) retry();
  }
  if (!p.stand) {
    h.buildPlan = null;
    abandon(sim, act, 'no reachable place to build', h);
    return false;
  }

  const s = p.stand;
  const onTile = Math.floor(h.x) === s.tx && Math.floor(h.y) === s.ty;
  // Already on the chosen tile: build from here, unless still crossing into it.
  if (onTile && (h.crafting || Math.hypot(h.x - s.x, h.y - s.y) <= 0.55)) {
    h.path = null;
    faceToward(h, p.target.x, p.target.y);
    return true;
  }

  moveToward(sim, s.x, s.y, dt, 1.0, h);
  if (h.noRoute && h.noRoute.tick === sim.tick) retry();
  else if (sim.tick - p.startTick > 200) retry();
  return false;
}

export function chooseChopSpot(sim, tx, ty, rejected = [], agent = sim.human) {
  const w = sim.world, h = agent, W = w.width;
  const reach = flood(sim, Math.floor(h.x), Math.floor(h.y));
  const list = [];
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, 1], [0, -1], [-1, 1], [1, 1], [-1, -1], [1, -1]]) {
    const x = tx + dx, y = ty + dy;
    if (x < 0 || y < 0 || x >= W || y >= w.height) continue;
    const i = y * W + x;
    if (reach[i] < 0 || rejected.includes(i)) continue;
    // The tree is drawn from the bottom of its tile; its ground anchor is 2 px above that.
    // The human sprite is drawn slightly below its position at normal zoom.
    const side = dy === 0;
    const px = side ? tx + 0.5 + dx * 13 / 16 : x + 0.5;
    const py = side ? ty + 0.75 : y + 0.5;
    list.push({ x: px, y: py, tx: x, ty: y, i, side, score: reach[i] + (side ? 0 : 6) });
  }
  list.sort((a, b) => a.score - b.score);
  return list[0] || null;
}

export function approachTree(sim, act, dt, moveToward, abandon, agent = sim.human) {
  const h = agent, w = sim.world;
  const tx = act.treeTx ?? Math.floor(act.targetPos.x);
  const ty = act.treeTy ?? Math.floor(act.targetPos.y);
  if (w.tiles[ty * w.width + tx] !== TILE.TREE) {
    h.chopPlan = null;
    // Preserve the old behaviour for a chop aimed at something other than a tree tile.
    if (act.treeTx !== undefined) { h.action = null; return false; }
    if (Math.hypot(h.x - act.targetPos.x, h.y - act.targetPos.y) > 1.55) {
      moveToward(sim, act.targetPos.x, act.targetPos.y, dt, 1, h);
      return false;
    }
    return true;
  }
  let p = h.chopPlan;
  if (!p || p.tx !== tx || p.ty !== ty || sim.tick - p.lastTick > 1) {
    p = h.chopPlan = { tx, ty, rejected: [], stand: chooseChopSpot(sim, tx, ty, [], h), startTick: sim.tick, lastTick: sim.tick };
    h.path = null;
  }
  p.lastTick = sim.tick;
  if (!p.stand) {
    h.chopPlan = null;
    abandon(sim, act, 'no reachable side of the tree', h);
    return false;
  }
  const s = p.stand;
  if (Math.hypot(h.x - s.x, h.y - s.y) <= 0.1) {
    // Settle on the exact striking position.
    h.x = s.x; h.y = s.y;
    h.path = null;
    faceToward(h, tx + 0.5, ty + 0.5);
    return true;
  }
  moveToward(sim, s.x, s.y, dt, 1, h);
  if (Math.hypot(h.x - s.x, h.y - s.y) <= 0.1) {
    h.x = s.x; h.y = s.y;
    h.path = null;
    faceToward(h, tx + 0.5, ty + 0.5);
    return true;
  }
  if ((h.noRoute && h.noRoute.tick === sim.tick) || sim.tick - p.startTick > 250) {
    p.rejected.push(s.i);
    h.noRoute = null;
    h.path = null;
    p.stand = chooseChopSpot(sim, tx, ty, p.rejected, h);
    p.startTick = sim.tick;
  }
  return false;
}

export function chopTree(sim, act, logs, agent = sim.human) {
  const w = sim.world, h = agent;
  const tx = act.treeTx ?? Math.floor(act.targetPos.x);
  const ty = act.treeTy ?? Math.floor(act.targetPos.y);
  const idx = ty * w.width + tx;
  if (w.tiles[idx] !== TILE.TREE) return null;
  const kind = treeKind(w, idx);
  const left = h.facing === 'left';
  w.treeHits ||= {};
  const hits = (w.treeHits[idx] || 0) + 1;
  w.treeHits[idx] = hits;
  const needed = sim.tuning.skills?.woodcutting?.hitsToFell ?? 2;
  if (!treesEnabled(sim) && !logs && hits < needed) {
    w.treeShakes ||= [];
    w.treeShakes = w.treeShakes.filter(s => s.idx !== idx);
    w.treeShakes.push({ idx, tx, ty, kind, left, tick: sim.tick });
    return null;
  }
  delete w.treeHits[idx];
  if (w.treeHealth) delete w.treeHealth[idx];
  w.tiles[idx] = w.biomes?.[idx] === BIOME.UPLANDS ? TILE.SNOW : TILE.GRASS;
  const prop = w.props ? w.props[idx] : null;
  if (w.props && prop === 'thicket') w.props[idx] = null;
  let logItemId = null;
  if (logs) {
    const last = w.items[w.items.length - 1];
    if (last && last.kind === 'log' && last.droppedTick === sim.tick && last.x === h.x && last.y === h.y) logItemId = last.id;
  }
  const days = sim.tuning.skills?.woodcutting?.regrowDays ?? 3;
  const felled = {
    idx, tx, ty, kind, left, prop, tick: sim.tick,
    regrowAt: sim.tick + Math.round(days * sim.tuning.sim.dayLengthTicks),
    logItemId, logVisible: true
  };
  w.felled ||= [];
  w.felled.push(felled);
  if (w.treeShakes) w.treeShakes = w.treeShakes.filter(s => s.idx !== idx);
  return felled;
}

export function updateFelledTrees(sim) {
  const w = sim.world;
  const shakeTicks = treesEnabled(sim) ? sim.tuning.trees.shakeTicks : 4;
  if (w.treeShakes?.length) w.treeShakes = w.treeShakes.filter(s => sim.tick - s.tick < shakeTicks);
  if (!w.felled?.length || sim.tick % 20 !== 0) return;
  let occ = null;
  w.felled = w.felled.filter(f => {
    if (f.logItemId !== null && !w.items.some(it => it.id === f.logItemId)) {
      f.logItemId = null;
      f.logVisible = false;
    }
    if (sim.tick < f.regrowAt) return true;
    occ ||= occupied(sim);
    const on = e => e && Math.floor(e.x) === f.tx && Math.floor(e.y) === f.ty;
    const agents = sim.agents || [sim.human];
    const blocked = occ.has(f.idx) || agents.some(a => a && a.alive && on(a)) || w.animals.some(a => a.alive && on(a))
      || (w.camp && on(w.camp)) || w.items.some(on)
      || (w.tiles[f.idx] !== TILE.GRASS && w.tiles[f.idx] !== TILE.SNOW);
    if (blocked) return true;
    w.tiles[f.idx] = TILE.TREE;
    if (w.treeHealth) delete w.treeHealth[f.idx];
    if (w.props) w.props[f.idx] = f.prop;
    return false;
  });
}
