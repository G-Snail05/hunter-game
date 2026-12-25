// Tile-map biome generator and spatial helpers.

export const TILE = {
  GRASS: 'grass',
  WATER: 'water',
  TREE: 'tree',
  ROCK: 'rock',
  SNOW: 'snow'
};

export function dist(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}

export function createWorld(tuning, climateId, rng) {
  const w = tuning.sim.mapWidth;
  const h = tuning.sim.mapHeight;
  const climate = tuning.climates[climateId] || tuning.climates.temperate;

  const tiles = new Array(w * h);
  const variants = new Array(w * h);

  // Base terrain: grass or snow patches depending on climate
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const isSnow = rng.chance(climate.snowTileChance);
      tiles[idx] = isSnow ? TILE.SNOW : TILE.GRASS;
      variants[idx] = rng.int(0, 2);
    }
  }

  // Carve a natural pond / stream in the lower-right / center-right area
  const pondCx = Math.floor(w * 0.68);
  const pondCy = Math.floor(h * 0.56);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const dx = (x - pondCx) / 3.8;
      const dy = (y - pondCy) / 2.7;
      const d = dx * dx + dy * dy + (rng.next() - 0.5) * 0.35;
      if (d < 1.0) {
        tiles[y * w + x] = TILE.WATER;
      }
    }
  }
  // Ensure at least a 3x2 core of water
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = pondCx + dx, y = pondCy + dy;
      if (x > 1 && x < w - 2 && y > 1 && y < h - 2) {
        tiles[y * w + x] = TILE.WATER;
      }
    }
  }

  // Keep human spawn area clear around (w*0.35, h*0.5)
  const spawnX = Math.floor(w * 0.35);
  const spawnY = Math.floor(h * 0.5);

  // Place trees (clusters near edges & groves)
  for (let i = 0; i < 26; i++) {
    const x = rng.int(1, w - 2);
    const y = rng.int(1, h - 2);
    if (dist(x, y, spawnX, spawnY) < 2.8) continue;
    if (tiles[y * w + x] === TILE.WATER) continue;
    tiles[y * w + x] = TILE.TREE;
  }

  // Place rocks
  for (let i = 0; i < 12; i++) {
    const x = rng.int(1, w - 2);
    const y = rng.int(1, h - 2);
    if (dist(x, y, spawnX, spawnY) < 2.5) continue;
    const t = tiles[y * w + x];
    if (t === TILE.WATER || t === TILE.TREE) continue;
    tiles[y * w + x] = TILE.ROCK;
  }

  const world = {
    width: w,
    height: h,
    tiles,
    variants,
    spawn: { x: spawnX + 0.5, y: spawnY + 0.5 },
    plants: [],
    items: [],
    animals: [],
    fires: [],
    camp: null,
    projectiles: [],
    nextId: 1
  };

  // Spawn initial plants
  for (const [kind, def] of Object.entries(tuning.plants)) {
    const count = Math.max(2, Math.round(def.spawnCount * (kind.startsWith('berry') ? climate.berryMultiplier : 1)));
    for (let i = 0; i < count; i++) {
      spawnPlant(world, kind, rng);
    }
  }

  // Spawn initial ground items (stone, stick, flint)
  for (const kind of ['stone', 'stick', 'flint']) {
    const count = tuning.items[kind].spawnCount;
    for (let i = 0; i < count; i++) {
      spawnGroundItem(world, kind, rng);
    }
  }

  // Spawn initial animals (predators with arriveDay > 0 arrive later; see updatePredatorArrivals in sim.js)
  for (const [kind, def] of Object.entries(tuning.animals)) {
    if ((def.arriveDay || 0) > 0) continue;
    for (let i = 0; i < def.spawnCount; i++) {
      spawnAnimal(world, kind, def, rng);
    }
  }

  return world;
}

export function tileAt(world, tx, ty) {
  if (tx < 0 || ty < 0 || tx >= world.width || ty >= world.height) return TILE.ROCK;
  return world.tiles[ty * world.width + tx];
}

export function isWalkable(world, tx, ty) {
  const t = tileAt(world, tx, ty);
  return t === TILE.GRASS || t === TILE.SNOW;
}

export function isWater(world, tx, ty) {
  return tileAt(world, tx, ty) === TILE.WATER;
}

export function randomPassablePos(world, rng, avoidSpawnDist = 0) {
  for (let tries = 0; tries < 80; tries++) {
    const tx = rng.int(1, world.width - 2);
    const ty = rng.int(1, world.height - 2);
    if (!isWalkable(world, tx, ty)) continue;
    if (avoidSpawnDist > 0 && dist(tx + 0.5, ty + 0.5, world.spawn.x, world.spawn.y) < avoidSpawnDist) continue;
    return { x: tx + 0.5, y: ty + 0.5 };
  }
  return { x: world.spawn.x, y: world.spawn.y };
}

export function randomWaterPos(world, rng) {
  const waterTiles = [];
  for (let y = 1; y < world.height - 1; y++) {
    for (let x = 1; x < world.width - 1; x++) {
      if (isWater(world, x, y)) waterTiles.push({ x: x + 0.5, y: y + 0.5 });
    }
  }
  if (!waterTiles.length) return { x: world.spawn.x + 2, y: world.spawn.y };
  return rng.pick(waterTiles);
}

export function findNearestWaterShore(world, x, y) {
  let best = null;
  let bestD = Infinity;
  for (let ty = 1; ty < world.height - 1; ty++) {
    for (let tx = 1; tx < world.width - 1; tx++) {
      if (!isWalkable(world, tx, ty)) continue;
      if (isWater(world, tx + 1, ty) || isWater(world, tx - 1, ty) || isWater(world, tx, ty + 1) || isWater(world, tx, ty - 1)) {
        const d = dist(x, y, tx + 0.5, ty + 0.5);
        if (d < bestD) {
          bestD = d;
          best = { x: tx + 0.5, y: ty + 0.5, dist: d };
        }
      }
    }
  }
  return best;
}

export function spawnPlant(world, kind, rng) {
  const pos = randomPassablePos(world, rng, 1.5);
  const p = { id: world.nextId++, kind, x: pos.x, y: pos.y, available: true, regrowAt: 0 };
  world.plants.push(p);
  return p;
}

export function spawnGroundItem(world, kind, rng, nearPos = null) {
  let pos = nearPos;
  if (!pos) pos = randomPassablePos(world, rng, 1.0);
  const it = { id: world.nextId++, kind, x: pos.x, y: pos.y };
  world.items.push(it);
  return it;
}

export function spawnAnimal(world, kind, def, rng, nearPos = null) {
  const pos = nearPos || (def.inWater ? randomWaterPos(world, rng) : randomPassablePos(world, rng, def.behavior === 'predator' || def.behavior === 'territorial' ? 6.0 : 2.5));
  const a = {
    id: world.nextId++,
    kind,
    x: pos.x,
    y: pos.y,
    vx: 0,
    vy: 0,
    facing: 'right',
    hp: def.hp,
    maxHp: def.hp,
    alive: true,
    deadAtTick: 0,
    state: 'wander',
    targetX: pos.x,
    targetY: pos.y,
    stateTimer: rng.int(15, 60),
    attackCooldown: 0
  };
  world.animals.push(a);
  return a;
}

// --- Grid pathfinding (4-neighbour BFS) so the human can route around trees, rocks and water. ---

// Nearest walkable tile to (tx, ty), searching outward (used when a target sits on water/rock/tree).
export function nearestWalkableTile(world, tx, ty, maxR = 4) {
  if (isWalkable(world, tx, ty)) return { x: tx, y: ty };
  for (let r = 1; r <= maxR; r++) {
    let best = null, bestD = Infinity;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = tx + dx, y = ty + dy;
        if (x < 0 || y < 0 || x >= world.width || y >= world.height || !isWalkable(world, x, y)) continue;
        const d = dx * dx + dy * dy;
        if (d < bestD) { bestD = d; best = { x, y }; }
      }
    }
    if (best) return best;
  }
  return null;
}

// Returns waypoints (tile coords) from the tile after the start up to the goal tile, [] if already there,
// or null if unreachable. Fixed neighbour order keeps runs deterministic.
export function findPath(world, sx, sy, gx, gy) {
  const W = world.width, H = world.height;
  if (!isWalkable(world, sx, sy)) return null;
  const goal = nearestWalkableTile(world, gx, gy);
  if (!goal) return null;
  if (goal.x === sx && goal.y === sy) return [];
  const prev = new Int32Array(W * H).fill(-1);
  const start = sy * W + sx, end = goal.y * W + goal.x;
  prev[start] = start;
  const queue = [start];
  let head = 0, found = false;
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (head < queue.length) {
    const cur = queue[head++];
    if (cur === end) { found = true; break; }
    const cx = cur % W, cy = Math.floor(cur / W);
    for (const [dx, dy] of dirs) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const ni = ny * W + nx;
      if (prev[ni] !== -1 || !isWalkable(world, nx, ny)) continue;
      prev[ni] = cur;
      queue.push(ni);
    }
  }
  if (!found) return null;
  const path = [];
  let c = end;
  while (c !== start) {
    path.push({ x: c % W, y: Math.floor(c / W) });
    c = prev[c];
  }
  return path.reverse();
}

// --- Grid A* with per-cell extra costs (animal avoidance). 4-neighbour, deterministic tie-breaking. ---
// costAt(x, y) returns extra cost >= 0 for entering a walkable cell, or Infinity if hard-blocked.
// Returns { path: [{x,y}...] | null, expansions }.
export function findPathAStar(world, sx, sy, gx, gy, costAt = null, maxExpansions = 400) {
  const W = world.width, H = world.height;
  if (!isWalkable(world, sx, sy)) return { path: null, expansions: 0 };
  const goal = nearestWalkableTile(world, gx, gy);
  if (!goal) return { path: null, expansions: 0 };
  if (goal.x === sx && goal.y === sy) return { path: [], expansions: 0 };
  const N = W * H;
  const g = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);
  const start = sy * W + sx, end = goal.y * W + goal.x;
  g[start] = 0;
  // Binary heap of [f, tie, idx]
  const heap = [];
  const less = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  const push = (e) => { heap.push(e); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (less(heap[i], heap[p])) { [heap[i], heap[p]] = [heap[p], heap[i]]; i = p; } else break; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && less(heap[l], heap[m])) m = l; if (r < heap.length && less(heap[r], heap[m])) m = r; if (m === i) break; [heap[i], heap[m]] = [heap[m], heap[i]]; i = m; } } return top; };
  let tie = 0;
  push([Math.abs(sx - goal.x) + Math.abs(sy - goal.y), tie++, start]);
  let expansions = 0, found = false;
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (heap.length && expansions < maxExpansions) {
    const [, , cur] = pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    expansions++;
    if (cur === end) { found = true; break; }
    const cx = cur % W, cy = Math.floor(cur / W);
    for (const [dx, dy] of dirs) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H || !isWalkable(world, nx, ny)) continue;
      const ni = ny * W + nx;
      if (closed[ni]) continue;
      let extra = 0;
      if (costAt && ni !== end) {
        extra = costAt(nx, ny);
        if (!Number.isFinite(extra)) continue;
      }
      const ng = g[cur] + 1 + extra;
      if (ng < g[ni]) {
        g[ni] = ng;
        prev[ni] = cur;
        push([ng + Math.abs(nx - goal.x) + Math.abs(ny - goal.y), tie++, ni]);
      }
    }
  }
  if (!found) return { path: null, expansions };
  const path = [];
  let c = end;
  while (c !== start) { path.push({ x: c % W, y: Math.floor(c / W) }); c = prev[c]; }
  return { path: path.reverse(), expansions };
}

// Find a walkable tile within [minR, maxR] of (cx, cy) avoiding existing camp positions.
export function findCampSpot(world, cx, cy, minR = 1.1, maxR = 3.0, avoid = []) {
  const candidates = [];
  const x0 = Math.max(1, Math.floor(cx - maxR));
  const x1 = Math.min(world.width - 2, Math.ceil(cx + maxR));
  const y0 = Math.max(1, Math.floor(cy - maxR));
  const y1 = Math.min(world.height - 2, Math.ceil(cy + maxR));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!isWalkable(world, x, y)) continue;
      const px = x + 0.5, py = y + 0.5;
      const d = dist(px, py, cx, cy);
      if (d < minR || d > maxR) continue;
      if (avoid.some(p => p && dist(px, py, p.x, p.y) < 1.15)) continue;
      candidates.push({ x: px, y: py, d });
    }
  }
  if (!candidates.length) {
    const t = nearestWalkableTile(world, Math.floor(cx), Math.floor(cy));
    return t ? { x: t.x + 0.5, y: t.y + 0.5 } : { x: cx, y: cy };
  }
  candidates.sort((a, b) => a.d - b.d);
  return { x: candidates[0].x, y: candidates[0].y };
}
