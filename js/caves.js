// Persistent, deterministic cave interiors. Terrain rules follow the cave art pack.
import { createRng } from './rng.js';

export const DIRS4 = [[0, -1], [1, 0], [0, 1], [-1, 0]];

function hashSeed(seed, index) {
  let x = ((Number(seed) || 1) ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) || 1;
}

export function caveKind(index, count) {
  if (count <= 1) return 'combined';
  return index % 2 === 0 ? 'shallow' : 'deep';
}

export function caveLabel(kind) {
  return kind === 'shallow' ? 'Shallow Cave' : kind === 'deep' ? 'Deep Cave' : 'Cave';
}

export function generateCave(seed, index = 0, count = 1) {
  const kind = caveKind(index, count);
  const rng = createRng(hashSeed(seed, index));
  const length = kind === 'shallow' ? rng.int(10, 12) : kind === 'deep' ? rng.int(21, 24) : rng.int(18, 20);
  const width = kind === 'shallow' ? 17 : 21;
  const height = length + (kind === 'shallow' ? 6 : 9);
  const tiles = new Array(width * height).fill('rock');
  const variants = new Array(width * height).fill(0);
  for (let i = 0; i < variants.length; i++) {
    const v = rng.next();
    variants[i] = v < .6 ? 0 : v < .78 ? 1 : v < .92 ? 2 : 3;
  }
  const inside = (x, y) => x >= 1 && y >= 2 && x < width - 1 && y < height - 1;
  const idx = (x, y) => y * width + x;
  const get = (x, y) => x < 0 || y < 0 || x >= width || y >= height ? null : tiles[idx(x, y)];
  const set = (x, y, t) => { if (inside(x, y)) tiles[idx(x, y)] = t; };

  const ex = Math.floor(width / 2) - 1;
  const entrance = { x: ex, y: 1 };
  // Entrance chamber: north wall is row 1, threshold is row 2.
  for (let y = 2; y <= 4; y++) for (let x = ex - 1; x <= ex + 2; x++) set(x, y, 'floor');

  // Main tunnel runs south, bending occasionally. Keep a two-tile width.
  const main = [];
  let cx = ex;
  const endY = 3 + length;
  let dir = rng.chance(.5) ? -1 : 1;
  for (let y = 3; y <= endY; y++) {
    if (y > 5 && y % 4 === 0) {
      if (rng.chance(.35)) dir = -dir;
      const next = cx + dir;
      if (next >= 4 && next <= width - 6) {
        const prev = cx;
        cx = next;
        for (let x = Math.min(prev, cx); x <= Math.max(prev, cx) + 1; x++) {
          set(x, y, 'floor');
          set(x, y - 1, get(x, y - 1) === 'rock' ? 'floor' : get(x, y - 1));
        }
      } else dir = -dir;
    }
    set(cx, y, 'floor');
    set(cx + 1, y, 'floor');
    main.push({ x: cx, y });
  }

  const forkCount = kind === 'shallow' ? 1 : 2;
  const forks = [];
  let forkDir = rng.chance(.5) ? -1 : 1;
  for (let f = 0; f < forkCount; f++) {
    const at = main[Math.min(main.length - 3, Math.floor(main.length * (forkCount === 1 ? .55 : .32 + f * .3)))];
    let fx = forkDir < 0 ? at.x : at.x + 1;
    let fy = at.y;
    const fl = kind === 'shallow' ? rng.int(3, 4) : rng.int(4, 6);
    const cells = [];
    for (let i = 0; i < fl; i++) {
      fx += forkDir;
      if (fx < 2 || fx > width - 3) break;
      set(fx, fy, 'floor');
      set(fx, fy + 1, 'floor');
      cells.push({ x: fx, y: fy });
    }
    forks.push({ start: { ...at }, cells });
    forkDir = -forkDir;
  }

  const reserved = new Set();
  const reserve = (x, y) => reserved.add(idx(x, y));
  for (let y = 2; y <= 4; y++) for (let x = ex - 1; x <= ex + 2; x++) reserve(x, y);
  // Keep the left side of every main-tunnel row as a guaranteed route.
  for (const m of main) reserve(m.x, m.y);
  for (const f of forks) for (const c of f.cells) reserve(c.x, c.y);

  // Shallow wading water across part of the upper tunnel.
  const waterY = main[Math.min(main.length - 1, 5)].y;
  for (const m of main) {
    if (m.y >= waterY && m.y <= waterY + 1) {
      set(m.x, m.y, 'water');
      set(m.x + 1, m.y, 'water');
    }
  }

  const end = main[main.length - 1];
  let lava = [];
  if (kind === 'shallow') {
    // A wider shallow pool at the end of the first fork.
    const f = forks[0];
    const last = f?.cells[f.cells.length - 1];
    if (last) {
      for (let dy = -1; dy <= 2; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = last.x + dx, y = last.y + dy;
        if (inside(x, y) && !main.some(m => m.y === y && (m.x === x || m.x + 1 === x))) set(x, y, 'water');
      }
    }
  } else {
    // Deep-water pool beside the middle/lower tunnel, carved into the wall.
    const mid = main[Math.floor(main.length * .72)];
    const side = mid.x + 4 < width - 2 ? 1 : -1;
    const px = side > 0 ? mid.x + 2 : mid.x - 2;
    for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 2; dx++) {
      const x = px + dx, y = mid.y + dy - 1;
      if (get(x, y) === 'rock') set(x, y, dy === 0 ? 'water' : 'deep');
    }
    // Ensure there is a deep pool even if the chosen side was occupied.
    if (!tiles.includes('deep')) {
      for (let y = height - 4; y > 5 && !tiles.includes('deep'); y--) {
        for (let x = 2; x < width - 3; x++) {
          if (get(x, y) === 'rock' && get(x + 1, y) === 'rock' &&
              DIRS4.some(([dx, dy]) => get(x + dx, y + dy) === 'floor')) {
            set(x, y, 'deep'); set(x + 1, y, 'deep'); break;
          }
        }
      }
    }

    // Lava chamber at the far end.
    const half = kind === 'deep' ? 3 : 2;
    const lx = Math.max(half + 1, Math.min(width - half - 2, end.x));
    for (let y = endY - 1; y <= endY + 3; y++) {
      for (let x = lx - half; x <= lx + half; x++) set(x, y, 'floor');
    }
    for (let y = endY + 1; y <= endY + 2; y++) {
      for (let x = lx - (kind === 'deep' ? 1 : 0); x <= lx + (kind === 'deep' ? 1 : 0); x++) {
        set(x, y, 'lava');
        lava.push({ x, y });
      }
    }
    for (let x = lx - half; x <= lx + half; x++) { reserve(x, endY); reserve(x, endY + 3); }
    for (let y = endY; y <= endY + 3; y++) { reserve(lx - half, y); reserve(lx + half, y); }
    // Connect the main tunnel to the chamber.
    for (let x = Math.min(end.x, lx); x <= Math.max(end.x + 1, lx); x++) { set(x, endY, 'floor'); reserve(x, endY); }
  }

  // Remove any carved cells that are not connected to the entrance.
  {
    const seen = new Set([idx(ex, 3)]);
    const q = [[ex, 3]];
    const open = t => t === 'floor' || t === 'water' || t === 'gravel';
    for (let i = 0; i < q.length; i++) {
      const [x, y] = q[i];
      for (const [dx, dy] of DIRS4) {
        const nx = x + dx, ny = y + dy;
        if (!inside(nx, ny) || seen.has(idx(nx, ny)) || !open(get(nx, ny))) continue;
        seen.add(idx(nx, ny)); q.push([nx, ny]);
      }
    }
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (open(get(x, y)) && !seen.has(idx(x, y))) tiles[idx(x, y)] = 'rock';
    }
  }

  const cave = {
    index, kind, seed: hashSeed(seed, index), width, height, tiles, variants,
    entrance, spawn: { x: ex + .5, y: 3.5 },
    main, forks, deposits: [], items: [], visited: false,
    deepStartY: kind === 'shallow' ? 5 : 6
  };

  const depositAt = new Set();
  const addDeposit = (x, y, type, wall = false) => {
    const k = idx(x, y);
    if (depositAt.has(k)) return false;
    if (wall && !caveWalkable(cave, x, y + 1)) return false;
    depositAt.add(k);
    cave.deposits.push({ id: cave.deposits.length, x, y, type, wall, state: 'intact', hits: 0 });
    return true;
  };

  // Obsidian crystals ring the lava chamber.
  if (lava.length) {
    const ring = [];
    for (let y = 2; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
      if (get(x, y) !== 'floor') continue;
      if (DIRS4.some(([dx, dy]) => get(x + dx, y + dy) === 'lava')) ring.push({ x, y });
    }
    const want = kind === 'deep' ? 4 : 3;
    let placed = 0;
    // Prefer side cells, leaving the approach and the far side open.
    ring.sort((a, b) => (a.y === endY ? 1 : 0) - (b.y === endY ? 1 : 0) || a.x - b.x || a.y - b.y);
    for (const c of ring) {
      if (placed >= want) break;
      if (c.y === endY && c.x === end.x) continue;
      if (addDeposit(c.x, c.y, 'obsidian')) {
        if (!caveConnected(cave)) {
          cave.deposits.pop(); depositAt.delete(idx(c.x, c.y));
        } else placed++;
      }
    }
  }

  // Coal and iron along the tunnel and forks.
  const candidates = [];
  for (let y = 5; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const t = get(x, y);
    if (t === 'floor' && !reserved.has(idx(x, y))) candidates.push({ x, y, wall: false });
    else if (t === 'rock' && y > 2 && get(x, y + 1) && ['floor', 'water'].includes(get(x, y + 1))) {
      candidates.push({ x, y, wall: true });
    }
  }
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }
  const counts = kind === 'shallow' ? { coal: 4, iron: 3 } : kind === 'deep' ? { coal: 5, iron: 7 } : { coal: 5, iron: 5 };
  for (const type of ['coal', 'iron']) {
    let placed = 0;
    for (const c of candidates) {
      if (placed >= counts[type]) break;
      if (depositAt.has(idx(c.x, c.y))) continue;
      if (kind !== 'shallow' && type === 'iron' && c.y < 8) continue;
      if (kind === 'shallow' && c.y > endY) continue;
      if (lava.some(l => Math.abs(l.x - c.x) + Math.abs(l.y - c.y) <= 1)) continue;
      if (cave.deposits.some(d => Math.abs(d.x - c.x) + Math.abs(d.y - c.y) < 2)) continue;
      const wall = c.wall && (placed % 2 === 1 || type === 'iron' && placed === 0);
      if (c.wall && !wall) continue;
      if (!addDeposit(c.x, c.y, type, wall)) continue;
      if (!wall && !caveConnected(cave)) {
        cave.deposits.pop(); depositAt.delete(idx(c.x, c.y));
        continue;
      }
      placed++;
    }
    // Fill any shortfall from remaining floor cells.
    if (placed < counts[type]) {
      for (const c of candidates) {
        if (placed >= counts[type]) break;
        if (c.wall || depositAt.has(idx(c.x, c.y))) continue;
        addDeposit(c.x, c.y, type, false);
        if (!caveConnected(cave)) { cave.deposits.pop(); depositAt.delete(idx(c.x, c.y)); }
        else placed++;
      }
    }
  }

  // A few boulders and stalagmites, never cutting off the route.
  let obstacles = 0;
  const maxObstacles = kind === 'shallow' ? 2 : 4;
  for (const c of candidates) {
    if (obstacles >= maxObstacles) break;
    if (c.wall || depositAt.has(idx(c.x, c.y)) || get(c.x, c.y) !== 'floor') continue;
    set(c.x, c.y, obstacles % 2 === 0 ? 'boulder' : 'stalagmite');
    if (!caveConnected(cave)) set(c.x, c.y, 'floor');
    else obstacles++;
  }
  cave.deposits = cave.deposits.filter(d =>
    cavePath(cave, cave.spawn.x, cave.spawn.y, (x, y) => Math.abs(x - d.x) + Math.abs(y - d.y) === 1 && caveWalkable(cave, x, y)) !== null
  );
  // Removing an inaccessible deposit must not expose an inaccessible floor cell.
  {
    const sx = Math.floor(cave.spawn.x), sy = Math.floor(cave.spawn.y);
    const seen = new Set([idx(sx, sy)]);
    const q = [[sx, sy]];
    for (let i = 0; i < q.length; i++) {
      for (const [dx, dy] of DIRS4) {
        const x = q[i][0] + dx, y = q[i][1] + dy;
        if (!inside(x, y) || seen.has(idx(x, y)) || !caveWalkable(cave, x, y)) continue;
        seen.add(idx(x, y)); q.push([x, y]);
      }
    }
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (caveWalkable(cave, x, y) && !seen.has(idx(x, y))) tiles[idx(x, y)] = 'rock';
    }
  }
  cave.deposits.forEach((d, i) => { d.id = i; });
  return cave;
}

export function depositAt(cave, x, y) {
  return cave.deposits.find(d => d.x === x && d.y === y) || null;
}

export function caveTile(cave, x, y) {
  if (x < 0 || y < 0 || x >= cave.width || y >= cave.height) return null;
  return cave.tiles[y * cave.width + x];
}

export function caveWalkable(cave, x, y) {
  const t = caveTile(cave, x, y);
  if (!t) return false;
  const d = depositAt(cave, x, y);
  if (d) return !d.wall && d.state === 'depleted';
  return t === 'floor' || t === 'water' || t === 'gravel';
}

function caveConnected(cave) {
  const sx = Math.floor(cave.spawn.x), sy = Math.floor(cave.spawn.y);
  const seen = new Set([sy * cave.width + sx]);
  const q = [[sx, sy]];
  for (let i = 0; i < q.length; i++) {
    const [x, y] = q[i];
    for (const [dx, dy] of DIRS4) {
      const nx = x + dx, ny = y + dy, k = ny * cave.width + nx;
      if (seen.has(k) || !caveWalkable(cave, nx, ny)) continue;
      seen.add(k); q.push([nx, ny]);
    }
  }
  for (let y = 0; y < cave.height; y++) for (let x = 0; x < cave.width; x++) {
    if (caveWalkable(cave, x, y) && !seen.has(y * cave.width + x)) return false;
  }
  return true;
}

export function caveAutotile(cave, x, y, frame = 0) {
  const t = caveTile(cave, x, y);
  if (t === 'rock' || t === 'water' || t === 'lava') {
    const same = (nx, ny) => {
      const n = caveTile(cave, nx, ny);
      if (n === null) return true;
      if (t === 'rock') return n === 'rock';
      if (t === 'water') return n === 'water' || n === 'deep';
      return n === 'lava';
    };
    const n = !same(x, y - 1), e = !same(x + 1, y), s = !same(x, y + 1), w = !same(x - 1, y);
    const sides = (n ? 'n' : '') + (e ? 'e' : '') + (s ? 's' : '') + (w ? 'w' : '');
    const inner = [];
    if (!same(x - 1, y - 1) && !n && !w) inner.push('nw');
    if (!same(x + 1, y - 1) && !n && !e) inner.push('ne');
    if (!same(x + 1, y + 1) && !s && !e) inner.push('se');
    if (!same(x - 1, y + 1) && !s && !w) inner.push('sw');
    let suffix = '';
    if (sides.length === 1 && inner.length) suffix = sides + '_inner_' + inner[0];
    else if (sides) suffix = sides;
    else if (inner.length) suffix = 'inner_' + inner[0];
    if (t === 'rock') return suffix ? 'tile_cave_wall_' + suffix : 'tile_cave_rock';
    if (t === 'water') return suffix ? 'tile_cave_water_' + suffix : 'tile_cave_water';
    return (suffix ? 'tile_cave_lava_' + suffix : 'tile_cave_lava') + '_f' + frame;
  }
  if (t === 'deep') return 'tile_cave_water_deep';
  return caveFloorKey(cave, x, y);
}

export function caveFloorKey(cave, x, y) {
  const v = cave.variants[y * cave.width + x] || 0;
  return v === 1 ? 'tile_cave_floor_v1' : v === 2 ? 'tile_cave_floor_v2' : v === 3 ? 'tile_cave_gravel' : 'tile_cave_floor';
}

export function depositSprite(d) {
  return 'tile_cave_' + d.type + (d.wall ? '_wall' : '') + (d.state === 'intact' ? '' : '_' + d.state);
}

export function cavePath(cave, sx, sy, goals) {
  sx = Math.floor(sx); sy = Math.floor(sy);
  const isGoal = typeof goals === 'function' ? goals : (x, y) => goals.some(g => g.x === x && g.y === y);
  if (isGoal(sx, sy)) return [];
  const start = sy * cave.width + sx;
  const prev = new Map([[start, -1]]);
  const q = [[sx, sy]];
  for (let i = 0; i < q.length; i++) {
    const [x, y] = q[i];
    for (const [dx, dy] of DIRS4) {
      const nx = x + dx, ny = y + dy, k = ny * cave.width + nx;
      if (prev.has(k) || !caveWalkable(cave, nx, ny)) continue;
      prev.set(k, y * cave.width + x);
      if (isGoal(nx, ny)) {
        const out = [];
        let cur = k;
        while (cur !== start) {
          out.push({ x: cur % cave.width, y: Math.floor(cur / cave.width) });
          cur = prev.get(cur);
        }
        return out.reverse();
      }
      q.push([nx, ny]);
    }
  }
  return null;
}

export function initCaves(sim) {
  const w = sim.world;
  w.caveMouths ||= [];
  for (const [i, m] of w.caveMouths.entries()) {
    m.index = i;
    m.state ||= 'boarded';
    m.plankHp ??= sim.tuning.caves?.plankHp ?? 3;
    m.kind = caveKind(i, w.caveMouths.length);
  }
  w.caves ||= w.caveMouths.map((_, i) => generateCave(sim.seed, i, w.caveMouths.length));
  w.caveFx ||= [];
  return w.caves;
}

export function currentCave(sim, agent = sim.human) {
  const i = agent?.caveIndex;
  return i == null ? null : (sim.world.caves?.[i] || null);
}

export function hasLitTorch(sim, agent = sim.human) {
  const h = agent;
  return (h.caveTorchTicks || 0) > 0 || (h.heldTorchUntil || 0) > sim.tick;
}

export function isDaylit(cave, x, y, radius = 3.2) {
  return Math.hypot(x - (cave.entrance.x + 1), y - (cave.entrance.y + 1)) <= radius;
}
