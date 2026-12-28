// Tile-map biome generator and spatial helpers (48x36 multi-biome valley).
import { rollAnimalCombat } from './animal-combat.js';

export const TILE = {
  GRASS: 'grass',
  WATER: 'water',
  TREE: 'tree',
  ROCK: 'rock',
  SNOW: 'snow',
  MOUNTAIN: 'mountain',
  CAVE_MOUTH: 'cave_mouth'
};

export const BIOME = {
  MEADOW: 'meadow',
  WOODLAND: 'woodland',
  SHORE: 'shore',
  UPLANDS: 'uplands',
  MOUNTAIN: 'mountain',
  WATER: 'water'
};

export const PLAYABLE_BIOMES = [BIOME.MEADOW, BIOME.WOODLAND, BIOME.SHORE, BIOME.UPLANDS];

export function normalizeBiome(id) {
  if (!id) return BIOME.MEADOW;
  const s = String(id).toLowerCase();
  if (s === 'temperate' || s === 'meadow') return BIOME.MEADOW;
  if (s === 'cold' || s === 'uplands') return BIOME.UPLANDS;
  if (s === 'woodland' || s === 'forest') return BIOME.WOODLAND;
  if (s === 'shore' || s === 'wetland') return BIOME.SHORE;
  return BIOME.MEADOW;
}

export function dist(ax, ay, bx, by) {
  const dx = ax - bx, dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
}

// Smooth deterministic 2D blob noise from seeded wave harmonics.
function makeBlobNoise(rng) {
  const waves = [];
  for (let i = 0; i < 6; i++) {
    waves.push({
      fx: (0.09 + rng.next() * 0.14) * (rng.chance(0.5) ? 1 : -1),
      fy: (0.09 + rng.next() * 0.14) * (rng.chance(0.5) ? 1 : -1),
      ph: rng.next() * Math.PI * 2,
      amp: 0.28 / (1 + i * 0.25)
    });
  }
  return (x, y) => {
    let v = 0;
    for (const w of waves) v += Math.sin(x * w.fx + y * w.fy + w.ph) * w.amp;
    return v;
  };
}

export function createWorld(tuning, spawnBiomeOrClimate, rng) {
  const w = tuning.sim.mapWidth;
  const h = tuning.sim.mapHeight;
  const spawnBiome = normalizeBiome(spawnBiomeOrClimate);

  const tiles = new Array(w * h);
  const biomes = new Array(w * h);
  const variants = new Array(w * h);
  const props = new Array(w * h).fill(null); // optional decorative tags: 'fallen_log', 'reeds', 'thicket'

  const nBorder = makeBlobNoise(rng);
  const nBiomeA = makeBlobNoise(rng);
  const nBiomeB = makeBlobNoise(rng);

  // Per seed: mountains along North + one side (west or east), water along South + opposite side
  const mountainSide = rng.chance(0.5) ? 'west' : 'east';
  const waterSide = mountainSide === 'west' ? 'east' : 'west';

  // 1. Carve impassable border rings (mountains on north + mountainSide, water on south + waterSide)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      variants[idx] = rng.int(0, 2);

      const wobN = nBorder(x, 0) * 1.4;
      const wobS = nBorder(x, h) * 1.5;
      const wobM = nBorder(0, y) * 1.4;
      const wobW = nBorder(w, y) * 1.6;

      const northDepth = Math.max(2, Math.round(3.1 + wobN));
      const southDepth = Math.max(2, Math.round(3.2 + wobS));
      const mSideDepth = Math.max(2, Math.round(3.0 + wobM));
      const wSideDepth = Math.max(2, Math.round(3.4 + wobW));

      const distM = mountainSide === 'west' ? x : (w - 1 - x);
      const distW = waterSide === 'west' ? x : (w - 1 - x);

      const isNorthM = y < northDepth;
      const isSideM = distM < mSideDepth;
      const isSouthW = y >= h - southDepth;
      const isSideW = distW < wSideDepth;

      // Priority at corners: north-waterSide smoothly meets water; south-mountainSide smoothly meets water
      if (isNorthM && !isSideW) {
        tiles[idx] = TILE.MOUNTAIN;
        biomes[idx] = BIOME.MOUNTAIN;
      } else if (isSideM && !isSouthW) {
        tiles[idx] = TILE.MOUNTAIN;
        biomes[idx] = BIOME.MOUNTAIN;
      } else if (isSouthW || isSideW) {
        tiles[idx] = TILE.WATER;
        biomes[idx] = BIOME.WATER;
      } else {
        tiles[idx] = TILE.GRASS;
        biomes[idx] = BIOME.MEADOW;
      }
    }
  }

  // Strictly guarantee every outer edge tile is impassable (mountain or water)
  for (let x = 0; x < w; x++) {
    if (tiles[x] !== TILE.MOUNTAIN && tiles[x] !== TILE.WATER) {
      tiles[x] = TILE.MOUNTAIN; biomes[x] = BIOME.MOUNTAIN;
    }
    const bIdx = (h - 1) * w + x;
    if (tiles[bIdx] !== TILE.MOUNTAIN && tiles[bIdx] !== TILE.WATER) {
      tiles[bIdx] = TILE.WATER; biomes[bIdx] = BIOME.WATER;
    }
  }
  for (let y = 0; y < h; y++) {
    const lIdx = y * w;
    const rIdx = y * w + (w - 1);
    if (tiles[lIdx] !== TILE.MOUNTAIN && tiles[lIdx] !== TILE.WATER) {
      tiles[lIdx] = mountainSide === 'west' ? TILE.MOUNTAIN : TILE.WATER;
      biomes[lIdx] = mountainSide === 'west' ? BIOME.MOUNTAIN : BIOME.WATER;
    }
    if (tiles[rIdx] !== TILE.MOUNTAIN && tiles[rIdx] !== TILE.WATER) {
      tiles[rIdx] = mountainSide === 'east' ? TILE.MOUNTAIN : TILE.WATER;
      biomes[rIdx] = mountainSide === 'east' ? BIOME.MOUNTAIN : BIOME.WATER;
    }
  }

  // Compute approximate distance to nearest water tile for smooth shore/wetland band
  const waterDist = new Float32Array(w * h).fill(99);
  const wQueue = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (tiles[idx] === TILE.WATER) {
        waterDist[idx] = 0;
        wQueue.push(idx);
      }
    }
  }
  let qHead = 0;
  const dirs4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (qHead < wQueue.length) {
    const cur = wQueue[qHead++];
    const cx = cur % w, cy = Math.floor(cur / w);
    const nd = waterDist[cur] + 1;
    for (const [dx, dy] of dirs4) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (nd < waterDist[ni]) {
        waterDist[ni] = nd;
        wQueue.push(ni);
      }
    }
  }

  // 2. Assign interior playable biomes with smooth blob borders:
  //    - uplands: northern band below north mountains (cold, snow)
  //    - shore: wetland/shore band along south & waterSide
  //    - woodland: on mountainSide below uplands
  //    - meadow: central heart
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (tiles[idx] === TILE.MOUNTAIN || tiles[idx] === TILE.WATER) continue;

      const ny = y / h;
      const mProgress = mountainSide === 'west' ? (x / w) : (1 - x / w);
      const a = nBiomeA(x, y);
      const b = nBiomeB(x, y);

      // Northern uplands band (dips slightly further down on mountainSide)
      const uplandLine = 0.31 + (0.5 - mProgress) * 0.08 + a * 0.09;
      // Shore band along water edges
      const shoreBand = 5.4 + b * 2.2;
      // Woodland on mountainSide
      const woodlandLine = 0.43 + b * 0.11;

      if (ny < uplandLine && waterDist[idx] > 2.2) {
        biomes[idx] = BIOME.UPLANDS;
      } else if (waterDist[idx] <= shoreBand) {
        biomes[idx] = BIOME.SHORE;
      } else if (mProgress < woodlandLine) {
        biomes[idx] = BIOME.WOODLAND;
      } else {
        biomes[idx] = BIOME.MEADOW;
      }
    }
  }

  // 3. Snow tiles appear ONLY in uplands
  const uplandsCfg = tuning.biomes?.uplands || { snowTileChance: 0.78 };
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (tiles[idx] !== TILE.GRASS) continue;
      if (biomes[idx] === BIOME.UPLANDS) {
        const ny = y / h;
        // Denser snow closer to the north mountains, slightly patchy near the lower upland edge
        const chance = ny < 0.22 ? 0.92 : uplandsCfg.snowTileChance;
        if (rng.chance(chance)) tiles[idx] = TILE.SNOW;
      }
    }
  }

  // 3b. Small mountain tarn (3x2 water pond) near the uplands/meadow border so northern spawns have drinking water
  {
    const tarnCandidates = [];
    for (let y = 6; y < Math.floor(h * 0.45); y++) {
      for (let x = 6; x < w - 7; x++) {
        if (biomes[y * w + x] !== BIOME.UPLANDS) continue;
        let ok = true;
        for (let dy = -1; dy <= 2 && ok; dy++) {
          for (let dx = -1; dx <= 3 && ok; dx++) {
            const tt = tiles[(y + dy) * w + (x + dx)];
            if (tt === TILE.MOUNTAIN || tt === TILE.WATER) ok = false;
          }
        }
        if (ok) tarnCandidates.push({ x, y });
      }
    }
    if (tarnCandidates.length > 0) {
      const tPos = rng.pick(tarnCandidates);
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          tiles[(tPos.y + dy) * w + (tPos.x + dx)] = TILE.WATER;
        }
      }
    }
  }

  // 4. Reserve 1–2 sealed cave-mouth tiles on the south-facing cliff of the northern mountains (2x2 footprint: cols tx..tx+1, rows ty-1..ty)
  const caveCandidates = [];
  for (let y = 2; y < Math.floor(h * 0.35); y++) {
    for (let x = 5; x < w - 6; x++) {
      if (
        tiles[y * w + x] === TILE.MOUNTAIN &&
        tiles[y * w + (x + 1)] === TILE.MOUNTAIN &&
        tiles[(y - 1) * w + x] === TILE.MOUNTAIN &&
        tiles[(y - 1) * w + (x + 1)] === TILE.MOUNTAIN
      ) {
        const b0 = tiles[(y + 1) * w + x];
        const b1 = tiles[(y + 1) * w + (x + 1)];
        if ((b0 === TILE.GRASS || b0 === TILE.SNOW) && (b1 === TILE.GRASS || b1 === TILE.SNOW)) {
          caveCandidates.push({ tx: x, ty: y });
        }
      }
    }
  }
  const caveMouths = [];
  if (caveCandidates.length > 0) {
    const first = caveCandidates[rng.int(0, Math.min(caveCandidates.length - 1, Math.floor(caveCandidates.length * 0.45)))];
    caveMouths.push({ tx: first.tx, ty: first.ty, x: first.tx + 1, y: first.ty + 0.5, state: 'boarded', plankHp: tuning.caves?.plankHp ?? 3 });
    const far = caveCandidates.filter(c => Math.abs(c.tx - first.tx) >= 10);
    if (far.length > 0) {
      const second = rng.pick(far);
      caveMouths.push({ tx: second.tx, ty: second.ty, x: second.tx + 1, y: second.ty + 0.5, state: 'boarded', plankHp: tuning.caves?.plankHp ?? 3 });
    }
    for (const cm of caveMouths) {
      tiles[cm.ty * w + cm.tx] = TILE.CAVE_MOUTH;
      tiles[cm.ty * w + (cm.tx + 1)] = TILE.CAVE_MOUTH;
    }
  }

  // 5. Pick spawn tile inside the chosen spawnBiome (near the centroid of that biome's walkable tiles)
  const spawnCandidates = [];
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const idx = y * w + x;
      if ((tiles[idx] === TILE.GRASS || tiles[idx] === TILE.SNOW) && biomes[idx] === spawnBiome) {
        spawnCandidates.push({ x, y });
      }
    }
  }
  let spawnX = Math.floor(w * 0.5);
  let spawnY = Math.floor(h * 0.5);
  if (spawnCandidates.length > 0) {
    const cx = spawnCandidates.reduce((s, p) => s + p.x, 0) / spawnCandidates.length;
    const cy = spawnCandidates.reduce((s, p) => s + p.y, 0) / spawnCandidates.length;
    spawnCandidates.sort((a, b) => dist(a.x, a.y, cx, cy) - dist(b.x, b.y, cx, cy));
    // Pick among the 12 most central tiles in that biome for variety across seeds
    const pick = spawnCandidates[rng.int(0, Math.min(11, spawnCandidates.length - 1))];
    spawnX = pick.x;
    spawnY = pick.y;
  }

  // 6. Place biome-weighted trees, rocks, and decorative props
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const idx = y * w + x;
      if (tiles[idx] !== TILE.GRASS && tiles[idx] !== TILE.SNOW) continue;
      if (dist(x, y, spawnX, spawnY) < 2.8) continue;
      // Keep tile directly below any cave mouth clear
      if (caveMouths.some(cm => cm.tx === x && cm.ty + 1 === y)) continue;

      const b = biomes[idx];
      let treeChance = 0.05;
      let rockChance = 0.02;
      if (b === BIOME.WOODLAND) { treeChance = 0.22; rockChance = 0.015; }
      else if (b === BIOME.UPLANDS) { treeChance = 0.045; rockChance = 0.065; }
      else if (b === BIOME.SHORE) { treeChance = 0.025; rockChance = 0.018; }
      else if (b === BIOME.MEADOW) { treeChance = 0.045; rockChance = 0.018; }

      const roll = rng.next();
      if (roll < treeChance) {
        // Avoid solid 2x2 tree walls in woodland so paths always weave through
        const adjTrees = (tiles[idx - 1] === TILE.TREE ? 1 : 0) + (tiles[idx - w] === TILE.TREE ? 1 : 0) + (tiles[idx - w - 1] === TILE.TREE ? 1 : 0);
        if (adjTrees < 2) {
          tiles[idx] = TILE.TREE;
          if (b === BIOME.WOODLAND && rng.chance(0.28)) props[idx] = 'thicket';
        }
      } else if (roll < treeChance + rockChance) {
        tiles[idx] = TILE.ROCK;
      } else {
        // Decorative walkable biome details
        if (b === BIOME.SHORE && waterDist[idx] <= 2.5 && rng.chance(0.22)) props[idx] = 'reeds';
        else if (b === BIOME.WOODLAND && rng.chance(0.035)) props[idx] = 'fallen_log';
      }
    }
  }

  // 7. Ensure connectivity: flood-fill walkable tiles from spawn; clear isolated trees/rocks if needed
  const visited = new Uint8Array(w * h);
  const fQueue = [spawnY * w + spawnX];
  visited[spawnY * w + spawnX] = 1;
  let fHead = 0;
  while (fHead < fQueue.length) {
    const cur = fQueue[fHead++];
    const cx = cur % w, cy = Math.floor(cur / w);
    for (const [dx, dy] of dirs4) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (visited[ni]) continue;
      if (tiles[ni] === TILE.GRASS || tiles[ni] === TILE.SNOW) {
        visited[ni] = 1;
        fQueue.push(ni);
      }
    }
  }
  // Remove any tree/rock that separates a non-visited walkable tile from the main component
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const idx = y * w + x;
      if ((tiles[idx] === TILE.GRASS || tiles[idx] === TILE.SNOW) && !visited[idx]) {
        // Convert isolated pocket tile's neighboring tree/rock to open ground
        for (const [dx, dy] of dirs4) {
          const ni = (y + dy) * w + (x + dx);
          if (tiles[ni] === TILE.TREE || tiles[ni] === TILE.ROCK) {
            tiles[ni] = biomes[ni] === BIOME.UPLANDS ? TILE.SNOW : TILE.GRASS;
          }
        }
      }
    }
  }

  // 8. Precompute spatial caches for fast perception, spawning, and shore lookups
  const shoreTiles = [];
  const biomeTiles = { meadow: [], woodland: [], shore: [], uplands: [] };
  const woodlandEdgeTiles = [];
  const nearShoreWaterTiles = [];
  const allWaterTiles = [];

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const t = tiles[idx];
      const b = biomes[idx];
      if (t === TILE.WATER) {
        const pt = { x: x + 0.5, y: y + 0.5, tx: x, ty: y };
        allWaterTiles.push(pt);
        // Check if within 2 tiles of walkable land (good spot for catchable fish)
        let nearLand = false;
        for (let dy = -2; dy <= 2 && !nearLand; dy++) {
          for (let dx = -2; dx <= 2 && !nearLand; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx >= 0 && ny >= 0 && nx < w && ny < h) {
              const nt = tiles[ny * w + nx];
              if (nt === TILE.GRASS || nt === TILE.SNOW) nearLand = true;
            }
          }
        }
        if (nearLand) nearShoreWaterTiles.push(pt);
      } else if (t === TILE.GRASS || t === TILE.SNOW) {
        const pt = { x: x + 0.5, y: y + 0.5, tx: x, ty: y };
        if (biomeTiles[b]) biomeTiles[b].push(pt);
        if (
          tiles[(y - 1) * w + x] === TILE.WATER ||
          tiles[(y + 1) * w + x] === TILE.WATER ||
          tiles[y * w + (x - 1)] === TILE.WATER ||
          tiles[y * w + (x + 1)] === TILE.WATER
        ) {
          shoreTiles.push(pt);
        }
        if (b === BIOME.WOODLAND) {
          // Woodland edge: within 2 tiles of a non-woodland walkable biome
          let isEdge = false;
          for (let dy = -2; dy <= 2 && !isEdge; dy++) {
            for (let dx = -2; dx <= 2 && !isEdge; dx++) {
              const nx = x + dx, ny = y + dy;
              if (nx >= 0 && ny >= 0 && nx < w && ny < h) {
                const nb = biomes[ny * w + nx];
                if (nb === BIOME.MEADOW || nb === BIOME.SHORE || nb === BIOME.UPLANDS) isEdge = true;
              }
            }
          }
          if (isEdge) woodlandEdgeTiles.push(pt);
        }
      }
    }
  }

  const world = {
    width: w,
    height: h,
    animalStatsEnabled: Boolean(tuning.combat?.enabled && tuning.combat.animalVariation?.enabled),
    animalStatsSeed: ((rng.seed ?? 0) ^ 0x5bd1e995) >>> 0,
    animalVariation: tuning.combat?.animalVariation || null,
    tiles,
    biomes,
    variants,
    props,
    mountainSide,
    waterSide,
    caveMouths,
    spawnBiome,
    spawn: { x: spawnX + 0.5, y: spawnY + 0.5 },
    shoreTiles,
    biomeTiles,
    woodlandEdgeTiles,
    nearShoreWaterTiles,
    allWaterTiles,
    plants: [],
    items: [],
    animals: [],
    fires: [],
    camp: null,
    projectiles: [],
    nextId: 1
  };

  // Spawn initial plants (biome-weighted)
  for (const [kind, def] of Object.entries(tuning.plants)) {
    const count = Math.max(2, Math.round(def.spawnCount));
    for (let i = 0; i < count; i++) {
      spawnPlant(world, kind, rng, def.biomeWeights);
    }
  }

  // Spawn initial ground items (stone, stick, flint) biome-weighted
  for (const kind of ['stone', 'stick', 'flint']) {
    const def = tuning.items[kind];
    const count = def.spawnCount;
    for (let i = 0; i < count; i++) {
      spawnGroundItem(world, kind, rng, null, def.biomeWeights);
    }
  }

  // Spawn initial animals in their home biomes
  for (const [kind, def] of Object.entries(tuning.animals)) {
    if ((def.arriveDay || 0) > 0) continue;
    for (let i = 0; i < def.spawnCount; i++) {
      spawnAnimal(world, kind, def, rng);
    }
  }

  return world;
}

export function tileAt(world, tx, ty) {
  if (tx < 0 || ty < 0 || tx >= world.width || ty >= world.height) return TILE.MOUNTAIN;
  return world.tiles[ty * world.width + tx];
}

export function biomeAt(world, x, y) {
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  if (tx < 0 || ty < 0 || tx >= world.width || ty >= world.height) return BIOME.MOUNTAIN;
  return world.biomes ? world.biomes[ty * world.width + tx] : BIOME.MEADOW;
}

export function isWalkable(world, tx, ty) {
  const t = tileAt(world, tx, ty);
  return t === TILE.GRASS || t === TILE.SNOW;
}

export function isWater(world, tx, ty) {
  return tileAt(world, tx, ty) === TILE.WATER;
}

export function isMountain(world, tx, ty) {
  const t = tileAt(world, tx, ty);
  return t === TILE.MOUNTAIN || t === TILE.CAVE_MOUTH;
}

export function randomBiomePos(world, rng, biomeWeights = null, avoidSpawnDist = 0, preferEdge = false) {
  if (preferEdge && world.woodlandEdgeTiles && world.woodlandEdgeTiles.length > 0) {
    for (let tries = 0; tries < 40; tries++) {
      const pt = rng.pick(world.woodlandEdgeTiles);
      if (!isWalkable(world, pt.tx, pt.ty)) continue;
      if (avoidSpawnDist > 0 && dist(pt.x, pt.y, world.spawn.x, world.spawn.y) < avoidSpawnDist) continue;
      return { x: pt.x, y: pt.y };
    }
  }
  if (biomeWeights && world.biomeTiles) {
    const validWeights = {};
    for (const [b, wt] of Object.entries(biomeWeights)) {
      if (wt > 0 && world.biomeTiles[b] && world.biomeTiles[b].length > 0) validWeights[b] = wt;
    }
    if (Object.keys(validWeights).length > 0) {
      for (let tries = 0; tries < 50; tries++) {
        const chosenBiome = rng.weightedPick(validWeights);
        const list = world.biomeTiles[chosenBiome];
        const pt = rng.pick(list);
        if (!isWalkable(world, pt.tx, pt.ty)) continue;
        if (avoidSpawnDist > 0 && dist(pt.x, pt.y, world.spawn.x, world.spawn.y) < avoidSpawnDist) continue;
        return { x: pt.x, y: pt.y };
      }
    }
  }
  return randomPassablePos(world, rng, avoidSpawnDist);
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
  if (world.nearShoreWaterTiles && world.nearShoreWaterTiles.length > 0 && rng.chance(0.85)) {
    const pt = rng.pick(world.nearShoreWaterTiles);
    return { x: pt.x, y: pt.y };
  }
  if (world.allWaterTiles && world.allWaterTiles.length > 0) {
    const pt = rng.pick(world.allWaterTiles);
    return { x: pt.x, y: pt.y };
  }
  return { x: world.spawn.x + 2, y: world.spawn.y };
}

export function findNearestWaterShore(world, x, y) {
  let best = null;
  let bestD = Infinity;
  if (world.shoreTiles && world.shoreTiles.length > 0) {
    for (const pt of world.shoreTiles) {
      if (!isWalkable(world, pt.tx, pt.ty)) continue;
      const d = dist(x, y, pt.x, pt.y);
      if (d < bestD) {
        bestD = d;
        best = { x: pt.x, y: pt.y, dist: d };
      }
    }
    return best;
  }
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

export function spawnPlant(world, kind, rng, biomeWeights = null) {
  const pos = biomeWeights ? randomBiomePos(world, rng, biomeWeights, 1.5) : randomPassablePos(world, rng, 1.5);
  const p = { id: world.nextId++, kind, x: pos.x, y: pos.y, available: true, regrowAt: 0 };
  world.plants.push(p);
  return p;
}

export function spawnGroundItem(world, kind, rng, nearPos = null, biomeWeights = null) {
  let pos = nearPos;
  if (!pos) pos = biomeWeights ? randomBiomePos(world, rng, biomeWeights, 1.0) : randomPassablePos(world, rng, 1.0);
  const it = { id: world.nextId++, kind, x: pos.x, y: pos.y };
  world.items.push(it);
  return it;
}

export function spawnAnimal(world, kind, def, rng, nearPos = null) {
  const avoidDist = def.behavior === 'predator' || def.behavior === 'territorial' ? 7.5 : 2.5;
  const pos = nearPos || (def.inWater
    ? randomWaterPos(world, rng)
    : randomBiomePos(world, rng, def.biomeWeights || null, avoidDist, Boolean(def.preferEdge)));
  const a = {
    id: world.nextId++,
    kind,
    homeBiome: def.inWater ? BIOME.WATER : biomeAt(world, pos.x, pos.y),
    x: pos.x,
    y: pos.y,
    vx: 0,
    vy: 0,
    facing: 'right',
    hp: def.hp,
    maxHp: def.hp,
    alive: true,
    deadAtTick: 0,
    state: 'idle',
    targetX: pos.x,
    targetY: pos.y,
    stateTimer: rng.int(15, 60),
    attackCooldown: 0
  };
  rollAnimalCombat(world, a, def);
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
let aStarScratch = null;
export function findPathAStar(world, sx, sy, gx, gy, costAt = null, maxExpansions = 900) {
  const W = world.width, H = world.height;
  if (!isWalkable(world, sx, sy)) return { path: null, expansions: 0 };
  const goal = nearestWalkableTile(world, gx, gy);
  if (!goal) return { path: null, expansions: 0 };
  if (goal.x === sx && goal.y === sy) return { path: [], expansions: 0 };
  const N = W * H;
  if (!aStarScratch || aStarScratch.g.length < N) {
    aStarScratch = { g: new Float64Array(N), prev: new Int32Array(N), closed: new Uint8Array(N) };
  }
  const { g, prev, closed } = aStarScratch;
  g.fill(Infinity, 0, N);
  prev.fill(-1, 0, N);
  closed.fill(0, 0, N);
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
