import { selectedAgent } from './sim.js';
// Canvas 2D renderer for the Hunter-Gatherer AI world.
// Uses manifest-driven sprite sizes & anchors, Y-sorted overhanging sprites (trees, fire, actors),
// dynamic water edges, weather particles, firelight glow, and code-driven day/night tint.

import { TILE, BIOME, isWater, isMountain } from './world.js';
import { animalName } from './animal-combat.js';
import { CAMP2_SPRITES, wallSpriteKey } from './camp2.js';
import { carcassSpriteKey, toolsItemArtKey } from './tools.js';
import { toolAnimation } from './anims.js';
import { renderCave, drawCaveFx, addWorkshopDrawables, drawWorkshopGlows, miningSprite } from './cave-render.js';
import { fallbackDir, drawCombatHuman, drawHeldTorch, drawCombatAnimal, drawGroundWeapon, drawSpearFlight, drawCombatFx, drawDodgeFx } from './combat-render.js';

function autotileKey(prefix, isOther, tx, ty) {
  const n = isOther(tx, ty - 1);
  const e = isOther(tx + 1, ty);
  const s = isOther(tx, ty + 1);
  const w = isOther(tx - 1, ty);
  let sides = '';
  if (n) sides += 'n';
  if (e) sides += 'e';
  if (s) sides += 's';
  if (w) sides += 'w';
  const inners = [];
  if (isOther(tx - 1, ty - 1) && !n && !w) inners.push('nw');
  if (isOther(tx + 1, ty - 1) && !n && !e) inners.push('ne');
  if (isOther(tx + 1, ty + 1) && !s && !e) inners.push('se');
  if (isOther(tx - 1, ty + 1) && !s && !w) inners.push('sw');
  if (!sides && !inners.length) return null;
  if (sides.length === 1 && inners.length) return `${prefix}_${sides}_inner_${inners[0]}`;
  if (sides) return `${prefix}_${sides}`;
  return `${prefix}_inner_${inners[0]}`;
}

function isDeepWater(world, tx, ty) {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const nx = tx + dx, ny = ty + dy;
      if (nx >= 0 && ny >= 0 && nx < world.width && ny < world.height) {
        if (world.tiles[ny * world.width + nx] !== TILE.WATER) return false;
      }
    }
  }
  return true;
}

export function renderWorld(canvas, sim, art, timeSec, camera = null) {
  const ctx = canvas.getContext('2d');
  const T = sim.tuning;
  const tilePx = T.sim.tileSize; // 16 native px
  const zoom = camera && camera.zoom ? camera.zoom : 1;
  const scale = 2 * zoom;        // 32 CSS px per tile at zoom=1
  const step = tilePx * scale;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 360;
  const cssH = canvas.clientHeight || 280;
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.imageSmoothingEnabled = false;

  const world = sim.world;
  const sel = selectedAgent(sim);
  if (sel.caveIndex != null && world.caves?.[sel.caveIndex]) {
    renderCave(ctx, sim, art, timeSec, { cssW, cssH, step, scale, camera }, {
      itemArtKey,
      humanSprite: (a, h, t, s) => miningSprite(a, h, s) || resolveHumanSprite(a, h, t),
      drawHeldTorch
    });
    ctx.restore();
    return;
  }
  const worldPxW = world.width * step;
  const worldPxH = world.height * step;

  // Camera: follows human or uses panned world-tile center, clamped to map edges
  const focusX = (camera && camera.mode === 'pan') ? camera.x : sel.x;
  const focusY = (camera && camera.mode === 'pan') ? camera.y : sel.y;
  let camX = focusX * step - cssW / 2;
  let camY = focusY * step - cssH / 2;
  camX = worldPxW <= cssW ? -(cssW - worldPxW) / 2 : clamp(camX, 0, worldPxW - cssW);
  camY = worldPxH <= cssH ? -(cssH - worldPxH) / 2 : clamp(camY, 0, worldPxH - cssH);
  if (camera) {
    camera.lastStep = step;
    camera.clampedX = (camX + cssW / 2) / step;
    camera.clampedY = (camY + cssH / 2) / step;
  }

  ctx.fillStyle = '#15241c';
  ctx.fillRect(0, 0, cssW, cssH);

  ctx.save();
  ctx.translate(-Math.round(camX), -Math.round(camY));

  const minTx = Math.max(0, Math.floor(camX / step) - 1);
  const maxTx = Math.min(world.width - 1, Math.ceil((camX + cssW) / step) + 1);
  const minTy = Math.max(0, Math.floor(camY / step) - 1);
  const maxTy = Math.min(world.height - 1, Math.ceil((camY + cssH) / step) + 2);
  const inView = (x, y, pad = 2) => x >= minTx - pad && x <= maxTx + pad && y >= minTy - pad && y <= maxTy + pad;

  const isLandForWater = (x, y) => {
    if (x < 0 || y < 0 || x >= world.width || y >= world.height) return false; // outer edge is water
    return world.tiles[y * world.width + x] !== TILE.WATER;
  };
  const isLowForMountain = (x, y) => {
    if (x < 0 || y < 0 || x >= world.width || y >= world.height) return false; // outer edge is mountain
    const tt = world.tiles[y * world.width + x];
    return tt !== TILE.MOUNTAIN && tt !== TILE.CAVE_MOUTH;
  };

  // 1. Ground tiles (biome floors, shore autotiles, mountain cliff autotiles)
  const snowOverlay = sim.weather === 'snow';
  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const idx = ty * world.width + tx;
      const t = world.tiles[idx];
      const v = world.variants[idx];
      const b = world.biomes ? world.biomes[idx] : BIOME.MEADOW;
      const px = tx * step;
      const py = ty * step;

      if (t === TILE.WATER) {
        const shoreKey = autotileKey('tile_shore', isLandForWater, tx, ty);
        if (shoreKey) {
          const sp = art.getSprite(shoreKey);
          if (sp) ctx.drawImage(sp.img, px, py, sp.width * scale, sp.height * scale);
          else { ctx.fillStyle = '#2563c9'; ctx.fillRect(px, py, step, step); }
        } else {
          const animKey = isDeepWater(world, tx, ty) ? 'tile_deep_water' : 'tile_water';
          const sp = art.getAnim(animKey, timeSec) || art.getAnim('tile_water', timeSec);
          if (sp) ctx.drawImage(sp.img, px, py, sp.width * scale, sp.height * scale);
          else { ctx.fillStyle = animKey === 'tile_deep_water' ? '#1a428a' : '#2563c9'; ctx.fillRect(px, py, step, step); }
        }
      } else if (t === TILE.MOUNTAIN || t === TILE.CAVE_MOUTH) {
        const cliffKey = autotileKey('tile_cliff', isLowForMountain, tx, ty);
        const key = cliffKey || (v % 2 === 0 ? 'tile_mountain_top' : 'tile_mountain_top_v1');
        const sp = art.getSprite(key) || art.getSprite('tile_mountain_top');
        if (sp) ctx.drawImage(sp.img, px, py, sp.width * scale, sp.height * scale);
        else { ctx.fillStyle = '#5a5366'; ctx.fillRect(px, py, step, step); }
      } else {
        const isSnow = t === TILE.SNOW || (snowOverlay && b === BIOME.UPLANDS && v === 2);
        let key;
        if (isSnow) {
          key = v % 2 === 0 ? 'tile_snow' : 'tile_snow_v1';
        } else if (b === BIOME.WOODLAND) {
          key = v === 0 ? 'tile_woodland' : (v === 1 ? 'tile_woodland_v1' : 'tile_woodland_v2');
        } else if (b === BIOME.UPLANDS) {
          key = v === 0 ? 'tile_upland' : (v === 1 ? 'tile_upland_v1' : 'tile_upland_v2');
        } else if (b === BIOME.SHORE) {
          key = v === 0 ? 'tile_marsh' : (v === 1 ? 'tile_marsh_v1' : 'tile_marsh_v2');
        } else {
          key = v === 0 ? 'tile_grass' : (v === 1 ? 'tile_grass_v1' : 'tile_grass_v2');
        }
        const sp = art.getSprite(key) || art.getSprite('tile_grass');
        if (sp) ctx.drawImage(sp.img, px, py, sp.width * scale, sp.height * scale);
        else { ctx.fillStyle = isSnow ? '#d6d6e6' : '#3f9448'; ctx.fillRect(px, py, step, step); }

        // Flat biome props on ground (fallen logs, reeds)
        const prop = world.props ? world.props[idx] : null;
        if (prop === 'fallen_log') {
          const lsp = art.getSprite('tile_fallen_log');
          if (lsp) ctx.drawImage(lsp.img, px, py, lsp.width * scale, lsp.height * scale);
        } else if (prop === 'reeds') {
          const rsp = art.getSprite(v % 2 === 0 ? 'tile_reeds' : 'tile_reeds_v1');
          if (rsp) ctx.drawImage(rsp.img, px, py, rsp.width * scale, rsp.height * scale);
        }
      }
    }
  }

  // 1b. Cave mouths: boarded, damaged or open (32x32 spanning cols x..x+1, rows y-1..y)
  if (world.caveMouths && world.caveMouths.length) {
    for (const cm of world.caveMouths) {
      if (!inView(cm.tx, cm.ty, 3)) continue;
      const state = cm.state || 'boarded';
      const wanted = state === 'open' ? 'tile_cave_mouth_open' : state === 'damaged' ? 'tile_cave_mouth_damaged' : 'tile_cave_mouth';
      let cmSp = art.getSprite(wanted);
      let fallback = false;
      if (!cmSp || cmSp.placeholder) {
        cmSp = art.getSprite('tile_cave_mouth');
        fallback = state !== 'boarded';
      }
      if (!cmSp) continue;
      ctx.drawImage(cmSp.img, cm.tx * step, (cm.ty - 1) * step, cmSp.width * scale, cmSp.height * scale);
      if (fallback) {
        ctx.fillStyle = state === 'open' ? 'rgba(12, 8, 18, 0.88)' : 'rgba(12, 8, 18, 0.45)';
        ctx.beginPath();
        ctx.ellipse((cm.tx + 1) * step, (cm.ty + .35) * step, step * .48, step * .58, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // 2. Ground items & plants (culled to viewport)
  for (const p of world.plants) {
    if (!inView(p.x, p.y, 2)) continue;
    const key = p.available ? `plant_${p.kind}` : (p.kind.startsWith('berry') ? `plant_${p.kind}_empty` : null);
    if (!key) continue;
    const sp = art.getSprite(key);
    if (sp) drawAnchored(ctx, sp, p.x * step, p.y * step + 4 * zoom, scale);
  }

  for (const it of world.items) {
    if (!inView(it.x, it.y, 2)) continue;
    if (world.felled?.some(f => f.logItemId === it.id)) continue;
    if (drawGroundWeapon(ctx, art, it, step, scale, zoom)) continue;
    const artKey = itemArtKey(it.kind);
    const sp = art.getSprite(artKey);
    if (sp) drawAnchored(ctx, sp, it.x * step, it.y * step + 3 * zoom, scale);
    else if (['fibre', 'fat', 'log', 'meat_dried'].includes(it.kind)) drawCamp2StandIn(ctx, artKey, it.x * step, it.y * step + 3 * zoom, scale);
  }

  // 3. Y-sorted overhanging objects (trees, pines, thickets, rocks, fires, animals, human)
  const drawList = [];

  for (let ty = minTy; ty <= maxTy; ty++) {
    for (let tx = minTx; tx <= maxTx; tx++) {
      const idx = ty * world.width + tx;
      const t = world.tiles[idx];
      const b = world.biomes ? world.biomes[idx] : BIOME.MEADOW;
      const prop = world.props ? world.props[idx] : null;
      if (t === TILE.TREE) {
        const treeKey = b === BIOME.UPLANDS ? 'tile_pine' : 'tile_tree';
        drawList.push({
          y: (ty + 1) * step,
          draw() {
            const shake = world.treeShakes?.find(s => s.idx === idx);
            if (shake && T.trees && T.trees.enabled !== false) {
              const age = Math.max(0, sim.tick - shake.tick);
              const duration = Math.max(1, T.trees.shakeTicks);
              const offset = (age % 2 === 0 ? 1 : -1) * T.trees.shakePixels * scale * (1 - age / (duration + 1));
              const sp = art.getSprite(treeKey) || art.getSprite('tile_tree');
              if (sp) {
                ctx.drawImage(sp.img, tx * step + offset, (ty + 1) * step - sp.height * scale, sp.width * scale, sp.height * scale);
              }
              // Wood chips fly off on each hit.
              ctx.fillStyle = '#e6c18a';
              for (let k = 0; k < 3; k++) {
                const dir = k === 1 ? 1 : -1;
                const cx = (tx + .5) * step + dir * (3 + age * 2 + k) * scale;
                const cy = (ty + .65) * step - (3 + age + (k % 2) * 2 - age * age * .35) * scale;
                ctx.fillRect(cx, cy, scale, scale);
              }
              return;
            }
            if (shake) {
              const frame = Math.floor((sim.tick - shake.tick) / 2) % 2;
              const fx = art.getSprite(fallKey(shake.kind) + (shake.left ? '_left' : '') + '_f' + frame);
              if (fx) { drawAnchored(ctx, fx, (tx + 0.5) * step, (ty + 1) * step - 2 * scale, scale); return; }
            }
            const sp = art.getSprite(treeKey) || art.getSprite('tile_tree');
            if (sp) {
              ctx.drawImage(sp.img, tx * step, (ty + 1) * step - sp.height * scale, sp.width * scale, sp.height * scale);
            }
          }
        });
      } else if (t === TILE.ROCK) {
        const rockKey = b === BIOME.UPLANDS ? 'tile_frozen_rock' : 'tile_rock';
        drawList.push({
          y: (ty + 0.9) * step,
          draw() {
            const sp = art.getSprite(rockKey) || art.getSprite('tile_rock');
            if (sp) ctx.drawImage(sp.img, tx * step, ty * step, sp.width * scale, sp.height * scale);
          }
        });
      } else if (prop === 'thicket') {
        drawList.push({
          y: (ty + 1) * step,
          draw() {
            const sp = art.getSprite('tile_thicket');
            if (sp) ctx.drawImage(sp.img, tx * step, (ty + 1) * step - sp.height * scale, sp.width * scale, sp.height * scale);
          }
        });
      }
    }
  }

  // Felled trees: falling animation, then a stump and a fallen log.
  for (const f of world.felled || []) {
    if (!inView(f.tx, f.ty, 3)) continue;
    drawList.push({
      y: (f.ty + 1) * step - 0.5,
      draw() {
        const gx = (f.tx + 0.5) * step;
        const gy = (f.ty + 1) * step - 2 * scale;
        const elapsed = (sim.tick - f.tick) / (T.sim.ticksPerSecond || 10);
        const frame = 2 + Math.floor(elapsed * 8);
        if (frame <= 7) {
          const base = fallKey(f.kind);
          const fx = art.getSprite(base + (f.left ? '_left' : '') + '_f' + frame) || art.getSprite(base + '_f' + frame);
          if (fx) { drawAnchored(ctx, fx, gx, gy, scale); return; }
        }
        const suffix = f.kind === 'tree' ? '' : '_' + f.kind;
        const stump = art.getSprite('tile_stump' + suffix) || art.getSprite('tile_stump');
        if (stump) drawAnchored(ctx, stump, gx, gy, scale);
        if (f.logVisible && (f.logItemId === null || world.items.some(it => it.id === f.logItemId))) {
          const log = art.getSprite('tile_fallen_log' + suffix) || art.getSprite('tile_fallen_log');
          if (log) {
            const lx = gx + (f.left ? -21 : 5) * scale;
            const ly = gy - 13 * scale;
            if (f.left) {
              ctx.save();
              ctx.translate(lx + log.width * scale, ly);
              ctx.scale(-1, 1);
              ctx.drawImage(log.img, 0, 0, log.width * scale, log.height * scale);
              ctx.restore();
            } else ctx.drawImage(log.img, lx, ly, log.width * scale, log.height * scale);
          }
        }
      }
    });
  }

  // Camp structures (unlit camp fire ring, camp marker, hide bed, tent)
  const camp = world.camp;
  const relightRad = T.camp?.relightRadius ?? 1.6;
  const campLitFire = camp
    ? world.fires.find(f => Math.hypot(f.x - camp.x, f.y - camp.y) <= relightRad)
    : null;

  if (camp && !campLitFire && !camp.firePit) {
    drawList.push({
      y: camp.y * step,
      draw() {
        const ring = art.getSprite('item_fire_ring');
        if (ring) drawAnchored(ctx, ring, camp.x * step, camp.y * step + 4, scale);
        const unlit = art.getSprite('item_fire_unlit');
        if (unlit) drawAnchored(ctx, unlit, camp.x * step, camp.y * step + 4, scale);
      }
    });
  }

  if (camp && camp.markerPos) {
    drawList.push({
      y: camp.markerPos.y * step,
      draw() {
        const sp = art.getSprite('item_camp_marker');
        if (sp) drawAnchored(ctx, sp, camp.markerPos.x * step, camp.markerPos.y * step + 4, scale);
      }
    });
  }

  if (camp && camp.bed) {
    drawList.push({
      y: camp.bed.y * step - 2,
      draw() {
        const sp = art.getSprite('item_bed_hide');
        if (sp) drawAnchored(ctx, sp, camp.bed.x * step, camp.bed.y * step + 4, scale);
      }
    });
  }

  if (camp && camp.tent) {
    drawList.push({
      y: camp.tent.y * step,
      draw() {
        const key = sim.agents.some(a => a.alive && a.inTent) ? 'item_tent_night' : 'item_tent';
        const sp = art.getSprite(key) || art.getSprite('item_tent');
        if (sp) drawAnchored(ctx, sp, camp.tent.x * step, camp.tent.y * step + 4, scale);
      }
    });
  }

  addWorkshopDrawables(drawList, ctx, sim, art, timeSec, step, scale);

  // Fires
  for (const f of world.fires) {
    if (f.kind === 'coal_pit') continue;
    if (!inView(f.x, f.y, 4)) continue;
    const isCampF = Boolean(camp && campLitFire && f.id === campLitFire.id);
    drawList.push({
      y: f.y * step,
      draw() {
        // Warm glow under fire
        const grad = ctx.createRadialGradient(f.x * step, f.y * step - 6, 4, f.x * step, f.y * step - 6, T.sim.fireWarmthRadius * step * 0.7);
        grad.addColorStop(0, 'rgba(255, 170, 50, 0.34)');
        grad.addColorStop(1, 'rgba(255, 120, 20, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(f.x * step, f.y * step - 6, T.sim.fireWarmthRadius * step * 0.7, 0, Math.PI * 2);
        ctx.fill();

        if (isCampF) {
          const ring = art.getSprite('item_fire_ring');
          if (ring) drawAnchored(ctx, ring, f.x * step, f.y * step + 4, scale);
        }
        const sp = art.getAnim('item_fire', timeSec);
        if (sp) drawAnchored(ctx, sp, f.x * step, f.y * step + 4, scale);
      }
    });
  }

  // Animals
  for (const a of world.animals) {
    if (!inView(a.x, a.y, 2)) continue;
    drawList.push({
      y: a.y * step,
      draw() {
        if (a.skeletonGone) return;
        const size = a.combat?.spriteScale ?? 1;
        if (size !== 1) {
          const ax = a.x * step, ay = a.y * step + 4;
          ctx.save();
          ctx.translate(ax, ay);
          ctx.scale(size, size);
          ctx.translate(-ax, -ay);
        }
        if (!drawCombatAnimal(ctx, art, sim, a, timeSec, step, scale)) {
          const sp = resolveAnimalSprite(art, a, timeSec);
          if (sp) drawAnchored(ctx, sp, a.x * step, a.y * step + 4, scale);
        }
        if (size !== 1) ctx.restore();
      }
    });
  }

  for (const h of sim.agents) {
    if (h.caveIndex != null) continue;
    if (h.action && h.action.type === 'fish_rod' && h.fishing) {
      drawList.push({
        y: h.y * step + 0.2,
        draw() {
          const bob = art.getAnim('fx_bobber', timeSec);
          const shore = h.action.targetPos;
          if (bob && shore) drawAnchored(ctx, bob, shore.x * step, shore.y * step + 2, scale);
          const rip = art.getAnim('fx_ripple', timeSec);
          if (rip && shore) drawAnchored(ctx, rip, shore.x * step, shore.y * step + 4, scale);
        }
      });
    }

    // Human (hidden when sleeping inside the tent)
    if (!h.inTent) {
      const multi = sim.agents.length > 1;
      const isSelected = h === sel;
      drawList.push({
        y: h.pose === 'chop' && h.chopPlan
          ? Math.max(h.y * step, (h.chopPlan.ty + 1) * step + 0.1)
          : h.y * step,
        draw() {
          // Ground shadow
          ctx.fillStyle = 'rgba(20, 14, 36, 0.32)';
          ctx.beginPath();
          ctx.ellipse(h.x * step, h.y * step + 3, 10, 4, 0, 0, Math.PI * 2);
          ctx.fill();

          // Multi-agent distinct ring & selection indicator
          if (multi) {
            ctx.save();
            ctx.strokeStyle = h.badgeColor || '#f4d35e';
            ctx.lineWidth = isSelected ? 2.4 : 1.4;
            ctx.globalAlpha = isSelected ? 0.95 : 0.65;
            ctx.beginPath();
            ctx.ellipse(h.x * step, h.y * step + 3, isSelected ? 13 : 11, isSelected ? 5.5 : 4.5, 0, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }

          const dodgeTicks = T.combat?.dodge?.fxTicks ?? 6;
          const dodgeAge = h.dodgeTick == null ? Infinity : sim.tick - h.dodgeTick;
          if (h.alive && dodgeAge >= 0 && dodgeAge < dodgeTicks) {
            drawDodgeFx(ctx, art, sim, step, scale, dodgeAge / dodgeTicks, h);
          }
          if (multi && h.tint) {
            ctx.save();
            ctx.filter = 'hue-rotate(155deg) saturate(1.15)';
            if (!drawCombatHuman(ctx, art, sim, step, scale, h)) {
              const sp = socialSprite(art, sim, h) || resolveHumanSprite(art, h, timeSec);
              if (sp) drawAnchored(ctx, sp, h.x * step, h.y * step + 4, scale);
            }
            ctx.restore();
          } else if (!drawCombatHuman(ctx, art, sim, step, scale, h)) {
            const sp = socialSprite(art, sim, h) || resolveHumanSprite(art, h, timeSec);
            if (sp) drawAnchored(ctx, sp, h.x * step, h.y * step + 4, scale);
          }
          drawHeldTorch(ctx, art, sim, timeSec, step, scale, h);

          // Multi-agent compact nameplate above head
          if (multi) {
            ctx.save();
            ctx.font = 'bold 10px "Inter", system-ui, sans-serif';
            const label = h.alive ? (h.downed ? h.name + ' DOWN' : h.name) : (h.name + ' ✕');
            const tw = ctx.measureText(label).width;
            const px = h.x * step;
            const py = h.y * step - 34;
            ctx.fillStyle = isSelected ? 'rgba(20, 14, 10, 0.88)' : 'rgba(20, 14, 10, 0.68)';
            ctx.fillRect(px - tw / 2 - 7, py - 9, tw + 14, 14);
            ctx.strokeStyle = h.badgeColor || '#f4d35e';
            ctx.lineWidth = isSelected ? 1.5 : 1;
            ctx.strokeRect(px - tw / 2 - 7, py - 9, tw + 14, 14);
            ctx.fillStyle = h.badgeColor || '#f4d35e';
            ctx.beginPath();
            ctx.arc(px - tw / 2 - 2, py - 2, 2.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = h.alive ? '#f7efe0' : '#fca5a5';
            ctx.textAlign = 'center';
            ctx.fillText(label, px + 3, py + 1.5);
            ctx.restore();
          }

          // Lab downed-and-revive: red marker, DOWN tag and bleed-out bar over a downed hunter.
          if (multi && h.alive && h.downed) {
            const px = h.x * step;
            const py = h.y * step;
            const pulse = 0.55 + 0.45 * Math.sin(sim.tick * 0.25);
            ctx.save();
            ctx.strokeStyle = `rgba(255, 70, 70, ${pulse.toFixed(3)})`;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.ellipse(px, py + 3, 15, 6.5, 0, 0, Math.PI * 2);
            ctx.stroke();
            // small red cross marker
            ctx.fillStyle = '#ff4d4d';
            ctx.fillRect(px + 9, py - 14, 7, 2.4);
            ctx.fillRect(px + 11.3, py - 16.3, 2.4, 7);
            // bleed-out bar
            const frac = h.bleedOutTotal > 0 ? Math.max(0, Math.min(1, h.bleedOutLeft / h.bleedOutTotal)) : 0;
            const bw = 30, bh = 5;
            const bx = px - bw / 2;
            const by = py - 50;
            ctx.fillStyle = 'rgba(15, 8, 8, 0.85)';
            ctx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
            ctx.fillStyle = frac > 0.35 ? '#ff5a4d' : '#ff2a2a';
            ctx.fillRect(bx, by, bw * frac, bh);
            ctx.strokeStyle = '#ffd6d6';
            ctx.lineWidth = 1;
            ctx.strokeRect(bx - 1, by - 1, bw + 2, bh + 2);
            // rescue progress (green) while a partner treats him
            if (h.reviveProgress > 0) {
              ctx.fillStyle = '#7ee08a';
              ctx.fillRect(bx, by + bh + 2, bw * Math.min(1, h.reviveProgress), 3);
            }
            ctx.restore();
          }
        }
      });
    }
  }

  drawList.sort((a, b) => a.y - b.y);
  for (const item of drawList) item.draw();

  // Crafting progress bar over any crafting agent (no new art).
  for (const h of sim.agents) {
    const cp = h.craftProgress;
    if (cp && h.alive && !h.inTent && h.caveIndex == null) {
      const bx = h.x * step;
      const by = h.y * step - (sim.agents.length > 1 ? 48 : 42);
      const bw = 28, bh = 5;
      ctx.fillStyle = 'rgba(18, 12, 24, 0.78)';
      ctx.fillRect(bx - bw / 2 - 1, by - 1, bw + 2, bh + 2);
      ctx.fillStyle = '#3a2a22';
      ctx.fillRect(bx - bw / 2, by, bw, bh);
      ctx.fillStyle = '#f0c15a';
      ctx.fillRect(bx - bw / 2, by, bw * Math.max(0, Math.min(1, cp.pct / 100)), bh);
    }
  }


  // Camp storage, torches and walls. Uses Aelfstan's camp2 sprites, with code stand-ins only if a key is missing.
  if (camp) {
    const drawAnchoredKey = (key, x, y) => {
      const sp = camp2Sprite(art, key);
      if (sp) drawAnchored(ctx, sp, x * step, y * step + 4, scale);
      else drawCamp2StandIn(ctx, key, x * step, y * step + 2, scale);
    };
    if (camp.basket) {
      const filled = camp.basket.items && Object.values(camp.basket.items).some(n => n > 0);
      drawAnchoredKey(filled ? CAMP2_SPRITES.basketFilled : CAMP2_SPRITES.basket, camp.basket.x, camp.basket.y);
    }
    if (camp.rack) {
      const filled = camp.rack.slots && camp.rack.slots.length > 0;
      drawAnchoredKey(filled ? CAMP2_SPRITES.dryingRackFilled : CAMP2_SPRITES.dryingRack, camp.rack.x, camp.rack.y);
    }
    for (const t of camp.torches || []) {
      if (t.state === 'lit') {
        const sp = art.getAnim ? art.getAnim('item_torch', timeSec) : null;
        if (sp) drawAnchored(ctx, sp, t.x * step, t.y * step + 4, scale);
        else drawCamp2StandIn(ctx, CAMP2_SPRITES.torchLit, t.x * step, t.y * step + 2, scale);
      } else {
        drawAnchoredKey(t.state === 'burnt' ? CAMP2_SPRITES.torchBurnt : CAMP2_SPRITES.torchUnlit, t.x, t.y);
      }
    }
    const walls = camp.walls || [];
    for (const w of walls) {
      if (!inView(w.tx, w.ty, 2)) continue;
      const nearGate = w.gate && sim.agents.some(a => a.alive && a.caveIndex == null && distPx(a.x, a.y, w.tx + 0.5, w.ty + 0.5) < 1.35);
      const key = wallSpriteKey(w, walls, nearGate);
      const sp = camp2Sprite(art, key);
      const px = w.tx * step;
      const py = w.ty * step;
      if (sp) ctx.drawImage(sp.img, px, py, sp.width * scale, sp.height * scale);
      else drawCamp2StandIn(ctx, key, px + step / 2, py + step, scale);
    }
  }

  // 3b. Arrows in flight (8-direction sprites)
  if (world.projectiles && world.projectiles.length) {
    const dirs = ['e', 'se', 's', 'sw', 'w', 'nw', 'n', 'ne'];
    for (const p of world.projectiles) {
      const idx = Math.round(Math.atan2(p.vy, p.vx) / (Math.PI / 4)) & 7;
      if (p.kind === 'spear') { drawSpearFlight(ctx, art, p, step, scale); continue; }
      if (p.obsidian) {
        const ob = art.getSprite('fx_arrow_obsidian_flight_' + dirs[idx]);
        if (ob && !ob.placeholder) { drawAnchored(ctx, ob, p.x * step, p.y * step - 8, scale); continue; }
      }
      const sp = art.getSprite(`fx_arrow_flight_${dirs[idx]}`) || art.getSprite('fx_arrow_flight_e');
      if (sp) drawAnchored(ctx, sp, p.x * step, p.y * step - 8, scale);
    }
  }

  drawCombatFx(ctx, art, sim, step, scale);
  drawCaveFx(ctx, sim, art, step, scale);

  // Campfire talk (Lab): overhead social emotes from Aelfstan's social pack.
  if (sim.agents.length > 1 && sim.agents.some(h => h.socialPose && h.socialPose.emote)) {
    for (const h of sim.agents) {
      const sp0 = h.socialPose;
      if (!sp0 || !sp0.emote || !h.alive || h.inTent || h.caveIndex != null) continue;
      const ageMs = Math.max(0, sim.tick - (sp0.emoteTick ?? sim.tick)) * 100;
      let key;
      if (ageMs < 250) key = 'emote_' + sp0.emote + '_f' + Math.min(2, Math.floor(ageMs / 83.3));
      else key = 'emote_' + sp0.emote;
      const sp = art.getSprite(key);
      if (!sp || sp.placeholder) continue;
      // Anchor [8,15] bottom centre, 3-4 native px above the head (head top ~20 px above feet).
      const ax = h.x * step;
      const ay = h.y * step + 4 - (20 + 4) * scale - (sim.agents.length > 1 ? 26 : 0);
      ctx.drawImage(sp.img, ax - sp.anchor[0] * scale, ay - sp.anchor[1] * scale, sp.width * scale, sp.height * scale);
    }
  }

  // 4. Floating belief/thought popups
  ctx.font = 'bold 12px "Pixelify Sans", ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  const targetId = sim.human.alive && (sim.human.action?.type === 'fight' || sim.human.action?.type === 'hunt') ? sim.human.action.targetId : null;
  if (targetId != null) {
    const target = world.animals.find(a => a.id === targetId && a.alive);
    if (target?.combat && inView(target.x, target.y, 2)) {
      const label = animalName(target, T.animals[target.kind]);
      const lx = target.x * step, ly = target.y * step - 22 * scale * target.combat.spriteScale;
      ctx.fillStyle = '#1a1030';
      ctx.fillText(label, lx + 1, ly + 1);
      ctx.fillStyle = '#fff4d6';
      ctx.fillText(label, lx, ly);
    }
  }
  for (const p of sim.popups) {
    const alpha = Math.min(1, p.ttl / 10);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#1a1030';
    ctx.fillText(p.text, p.x * step + 1, p.y * step + 1);
    ctx.fillStyle = p.color;
    ctx.fillText(p.text, p.x * step, p.y * step);
  }
  ctx.globalAlpha = 1;

  ctx.restore(); // end camera transform

  // 5. Code-driven day/night/dusk/dawn tint
  const tint = art.manifestInfo ? art.manifestInfo().nightTint : null;
  const nightAlpha = computeNightAlpha(sim.dayProgress, tint ? tint.max_alpha : 0.55);
  if (nightAlpha > 0.01) {
    ctx.fillStyle = hexToRgba(tint ? tint.color : '#101636', nightAlpha);
    ctx.fillRect(0, 0, cssW, cssH);

    // Warm glow from occupied tent at night
    if (camp && camp.tent && sim.human.inTent) {
      const tx = camp.tent.x * step - camX;
      const ty = camp.tent.y * step - camY - 10;
      const tr = 2.2 * step;
      const tg = ctx.createRadialGradient(tx, ty, 3, tx, ty, tr);
      tg.addColorStop(0, 'rgba(255, 188, 84, 0.28)');
      tg.addColorStop(1, 'rgba(255, 150, 40, 0)');
      ctx.fillStyle = tg;
      ctx.beginPath();
      ctx.arc(tx, ty, tr, 0, Math.PI * 2);
      ctx.fill();
    }

    // Punch warm firelight glow through night tint
    ctx.globalCompositeOperation = 'source-over';
    for (const t of (world.camp && world.camp.torches) || []) {
      if (t.state !== 'lit') continue;
      const glow = camp2Sprite(art, CAMP2_SPRITES.torchGlow);
      const torchTopX = t.x * step - camX - 8 * scale;
      const torchTopY = t.y * step + 4 - camY - 23 * scale;
      if (glow) {
        const frame = Math.floor(timeSec * 8) % 3;
        const flicker = frame === 1 ? 0.9 : (frame === 2 ? 0.96 : 1.0);
        ctx.globalAlpha = flicker * Math.min(1, nightAlpha / 0.35);
        ctx.drawImage(glow.img, torchTopX - 16 * scale, torchTopY - 20 * scale, glow.width * scale, glow.height * scale);
        ctx.globalAlpha = 1;
      }
    }
    for (const f of world.fires) {
      const fx = f.x * step - camX;
      const fy = f.y * step - camY - 8;
      const r = T.sim.fireWarmthRadius * step * 0.85;
      const grad = ctx.createRadialGradient(fx, fy, 4, fx, fy, r);
      grad.addColorStop(0, 'rgba(255, 188, 84, 0.35)');
      grad.addColorStop(1, 'rgba(255, 150, 40, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(fx, fy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawWorkshopGlows(ctx, sim, art, timeSec, step, scale, Math.round(camX), Math.round(camY));

  // Tree health bars stay readable above night tint, with a minimum CSS pixel size on mobile.
  if (T.trees && T.trees.enabled !== false) {
    const C = T.trees;
    const ox = Math.round(camX), oy = Math.round(camY);
    if (world.treeHealth) {
      for (const t of Object.values(world.treeHealth)) {
        if (!inView(t.tx, t.ty, 1) || world.tiles[t.idx] !== TILE.TREE || t.hp <= 0 || t.hp >= t.maxHp) continue;
        const ratio = Math.max(0, Math.min(1, t.hp / t.maxHp));
        const key = world.biomes?.[t.idx] === BIOME.UPLANDS ? 'tile_pine' : 'tile_tree';
        const sp = art.getSprite(key) || art.getSprite('tile_tree');
        const height = sp ? sp.height * scale : step * 1.5;
        const bw = Math.max(C.barWidthCssPx, Math.round(step * .9));
        const bh = C.barHeightCssPx;
        const margin = C.barMarginCssPx;
        const bx = Math.round(clamp((t.tx + .5) * step - ox - bw / 2, margin, Math.max(margin, cssW - bw - margin)));
        const by = Math.round(clamp((t.ty + 1) * step - height - oy - bh - C.barGapCssPx, margin, Math.max(margin, cssH - bh - margin)));
        ctx.fillStyle = '#fff4d6';
        ctx.fillRect(bx - 2, by - 2, bw + 4, bh + 4);
        ctx.fillStyle = '#1a1030';
        ctx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
        ctx.fillStyle = ratio > .5 ? '#e0b45c' : '#ef8b45';
        ctx.fillRect(bx, by, bw * ratio, bh);
      }
    }
    // Brief crack burst where a tree has just snapped.
    for (const f of world.felled || []) {
      const age = sim.tick - f.tick;
      if (age < 0 || age >= C.snapTicks || !inView(f.tx, f.ty, 1)) continue;
      const cx = (f.tx + .5) * step - ox, cy = (f.ty + .6) * step - oy;
      const progress = (age + 1) / (C.snapTicks + 1);
      ctx.save();
      ctx.globalAlpha = 1 - progress;
      ctx.strokeStyle = '#fff0c2';
      ctx.lineWidth = Math.max(1.5, scale);
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const ang = k * Math.PI / 4;
        const r0 = (3 + progress * 5) * scale, r1 = (7 + progress * 8) * scale;
        ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
        ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  // 6. Weather particles (rain / snow)
  if (sim.weather === 'rain' || sim.weather === 'snow') {
    drawWeatherOverlay(ctx, art, cssW, cssH, sim.weather, timeSec, scale);
  }

  ctx.restore();
}


function distPx(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }

function drawCamp2StandIn(ctx, key, x, y, scale, state) {
  const s = scale;
  ctx.save();
  ctx.translate(x, y);
  if (key === CAMP2_SPRITES.basket) {
    ctx.fillStyle = '#c4a15a';
    ctx.fillRect(-7 * s, -8 * s, 14 * s, 9 * s);
    ctx.strokeStyle = '#6d4b28';
    ctx.strokeRect(-7 * s, -8 * s, 14 * s, 9 * s);
  } else if (key === CAMP2_SPRITES.dryingRack) {
    ctx.strokeStyle = '#8a5a32';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-8 * s, 0); ctx.lineTo(-5 * s, -12 * s);
    ctx.moveTo(8 * s, 0); ctx.lineTo(5 * s, -12 * s);
    ctx.moveTo(-7 * s, -8 * s); ctx.lineTo(7 * s, -8 * s);
    ctx.stroke();
    ctx.fillStyle = '#a33b32';
    ctx.fillRect(-3 * s, -7 * s, 2 * s, 5 * s);
    ctx.fillRect(2 * s, -7 * s, 2 * s, 5 * s);
  } else if (key === CAMP2_SPRITES.torchLit || key === CAMP2_SPRITES.torchUnlit || key === CAMP2_SPRITES.torchBurnt) {
    ctx.fillStyle = '#6b4423';
    ctx.fillRect(-1.5 * s, -12 * s, 3 * s, 13 * s);
    if (key === CAMP2_SPRITES.torchLit) {
      ctx.fillStyle = '#ffb347';
      ctx.beginPath();
      ctx.arc(0, -14 * s, 4 * s, 0, Math.PI * 2);
      ctx.fill();
    } else if (key === CAMP2_SPRITES.torchBurnt) {
      ctx.fillStyle = '#3a3030';
      ctx.fillRect(-2 * s, -14 * s, 4 * s, 3 * s);
    }
  } else if (String(key).startsWith('wall_')) {
    const broken = String(key).includes('broken');
    const damaged = String(key).includes('damaged');
    const pal = String(key).includes('palisade') || key === CAMP2_SPRITES.gate;
    ctx.fillStyle = broken ? '#5a4636' : (pal ? '#7a5230' : '#a67c45');
    if (key === CAMP2_SPRITES.gate) {
      ctx.fillStyle = '#5c3b22';
      ctx.fillRect(-7 * s, -10 * s, 3 * s, 12 * s);
      ctx.fillRect(4 * s, -10 * s, 3 * s, 12 * s);
      ctx.fillStyle = '#c9a36a';
      ctx.fillRect(-4 * s, -6 * s, 8 * s, 2 * s);
    } else if (broken) {
      ctx.fillRect(-7 * s, -2 * s, 5 * s, 3 * s);
      ctx.fillRect(2 * s, -1 * s, 5 * s, 2 * s);
    } else {
      const h = pal ? 14 : 8;
      ctx.fillRect(-8 * s, -h * s, 16 * s, h * s);
      if (damaged) {
        ctx.fillStyle = '#2b2118';
        ctx.fillRect(-2 * s, -h * s, 3 * s, 5 * s);
      }
    }
  } else if (key === CAMP2_SPRITES.log) {
    ctx.fillStyle = '#7a4e2a';
    ctx.fillRect(-7 * s, -3 * s, 14 * s, 6 * s);
  } else if (key === CAMP2_SPRITES.fat) {
    ctx.fillStyle = '#efe2b0';
    ctx.beginPath();
    ctx.ellipse(0, -2 * s, 5 * s, 3.5 * s, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (key === CAMP2_SPRITES.fibre) {
    ctx.strokeStyle = '#d6c27a';
    ctx.beginPath();
    ctx.moveTo(-5 * s, 0); ctx.lineTo(4 * s, -6 * s);
    ctx.moveTo(-3 * s, 1 * s); ctx.lineTo(5 * s, -3 * s);
    ctx.stroke();
  } else if (key === CAMP2_SPRITES.driedMeat) {
    ctx.fillStyle = '#8d3a32';
    ctx.fillRect(-5 * s, -4 * s, 10 * s, 6 * s);
  }
  ctx.restore();
}

function fallKey(kind) {
  return kind === 'pine' ? 'fx_pine_fall' : kind === 'thicket' ? 'fx_thicket_fall' : 'fx_tree_fall';
}

function camp2Sprite(art, key) {
  return art && art.getSprite ? art.getSprite(key) : null;
}

function drawTileOverlay(ctx, art, key, px, py, scale) {
  const sp = art.getSprite(key);
  if (sp) ctx.drawImage(sp.img, px, py, sp.width * scale, sp.height * scale);
}

function drawAnchored(ctx, sp, x, y, scale) {
  const ax = sp.anchor ? sp.anchor[0] : sp.width / 2;
  const ay = sp.anchor ? sp.anchor[1] : sp.height - 1;
  ctx.drawImage(
    sp.img,
    Math.round(x - ax * scale),
    Math.round(y - ay * scale),
    sp.width * scale,
    sp.height * scale
  );
}

// Campfire talk (Lab): social animation frame for a chatting hunter, timed from the
// moment the pose started (sim ticks are 100 ms). Null when not socialising.
const SOCIAL_ANIM_FPS = { greet: 8, talk: 6, listen: 6, give: 6, receive: 6, teach: 6, laugh: 8, hug: 6, argue: 8, sit_together: 2 };
const SOCIAL_ANIM_LOOP = { talk: true, listen: true, teach: true, laugh: true, argue: true, sit_together: true };
function socialSprite(art, sim, h) {
  const p = h.socialPose;
  if (!p || !p.action || !h.alive) return null;
  if (!h.socializing) return null;
  if (h.pose === 'sleep' || h.inTent) return null;
  const frames = p.action === 'sit_together' ? 2 : 4;
  const fps = SOCIAL_ANIM_FPS[p.action] || 6;
  const elapsed = Math.max(0, sim.tick - (p.startTick ?? sim.tick)) / 10;
  let f = Math.floor(elapsed * fps);
  f = SOCIAL_ANIM_LOOP[p.action] ? f % frames : Math.min(frames - 1, f);
  const base = 'human_social_' + p.action + '_' + (p.dir === 'left' ? 'left' : 'side') + '_f' + f;
  let sp = art.getSprite(base);
  if (h.wearingClothing) {
    const d = art.getSprite(base.replace(/^human_/, 'human_dress_'));
    if (d && !d.placeholder) sp = d;
  }
  return sp && !sp.placeholder ? sp : null;
}

function resolveHumanSprite(art, h, timeSec) {
  const sp = resolveHumanSpriteBase(art, h, timeSec);
  if (!h.wearingClothing || !sp) return sp;
  // Dressed twins: human_<...> -> human_dress_<...>, same frames and anchors.
  const dressed = art.getSprite(sp.key.replace(/^human_/, 'human_dress_'));
  return dressed && !dressed.placeholder ? dressed : sp;
}

function resolveHumanSpriteBase(art, h, timeSec) {
  if (!h.alive || h.pose === 'sleep') {
    return art.getAnim('human_sleep', timeSec);
  }
  const toolSprite = toolAnimation(art, h, timeSec);
  if (toolSprite) return toolSprite;
  const dir = h.facing === 'right' ? 'side' : h.facing; // side, left, down, up
  const horizontal = fallbackDir(h);
  const directional = (pose) => {
    for (const d of [...new Set([dir, horizontal, 'side'])]) {
      const key = 'human_' + pose + '_' + d;
      const sp = art.getAnim(key, timeSec);
      if (sp && !sp.placeholder) return sp;
    }
    return art.getAnim('human_' + pose + '_' + horizontal, timeSec) || art.getAnim('human_' + pose + '_side', timeSec);
  };
  if (h.pose === 'fish' || h.pose === 'skin' || h.pose === 'hammer' || h.pose === 'shoot' || h.pose === 'chop' || h.pose === 'hunt' || h.pose === 'throw' || h.pose === 'eat') {
    if (h.pose === 'throw') return art.getAnim('human_idle_' + dir, timeSec) || art.getAnim('human_idle_side', timeSec);
    return directional(h.pose);
  }
  if (h.pose === 'walk') {
    return art.getAnim(`human_walk_${dir}`, timeSec) || art.getAnim('human_walk_side', timeSec);
  }
  return art.getAnim(`human_idle_${dir}`, timeSec) || art.getAnim('human_idle_side', timeSec);
}

function resolveAnimalSprite(art, a, timeSec) {
  const left = a.facing === 'left';
  if (!a.alive) {
    const ck = carcassSpriteKey(a);
    if (ck) {
      const keyed = art.getSprite(ck + (left ? '_left' : '')) || art.getSprite(ck);
      if (keyed && !keyed.placeholder) return keyed;
    }
    return art.getSprite(`animal_${a.kind}_dead${left ? '_left' : ''}`) || art.getSprite(`animal_${a.kind}_dead`);
  }
  let action = 'idle';
  if (a.kind === 'chicken') {
    if (a.state === 'flee') action = 'flap';
    else if (a.state === 'peck') action = 'peck';
    else if (a.state !== 'idle') action = 'walk';
  } else if ((a.state === 'attack' || a.state === 'hunt') && (a.kind === 'boar' || a.kind === 'wolf' || a.kind === 'bear')) {
    action = 'attack';
  } else if (a.state !== 'idle') {
    action = 'walk';
  }
  const animKey = `animal_${a.kind}_${action}${left ? '_left' : ''}`;
  return art.getAnim(animKey, timeSec) || art.getAnim(`animal_${a.kind}_idle`, timeSec);
}

export function itemArtKey(kind, qty = 1) {
  if (kind === 'cave_torch') return 'item_torch_f0';
  if (kind === 'fire_pit_coal' || kind === 'fire_pit_coal_placeable') return 'item_fire_pit_coal_f0';
  if (kind === 'furnace' || kind === 'furnace_placeable') return 'item_furnace_unlit';
  if (kind === 'anvil' || kind === 'anvil_placeable') return 'item_anvil';
  if (kind === 'arrow_obsidian') return qty >= 2 ? 'item_arrows_obsidian' : 'item_arrow_obsidian';
  if (kind === 'fibre') return CAMP2_SPRITES.fibre;
  if (kind === 'fat') return CAMP2_SPRITES.fat;
  if (kind === 'log') return CAMP2_SPRITES.log;
  if (kind === 'meat_dried') return CAMP2_SPRITES.driedMeat;
  if (kind === 'basket_placeable') return CAMP2_SPRITES.iconBasket;
  if (kind === 'rack_placeable') return CAMP2_SPRITES.iconRack;
  if (kind === 'torch_placeable') return CAMP2_SPRITES.iconTorch;
  if (kind === 'fence_section') return CAMP2_SPRITES.iconFence;
  if (kind === 'palisade_section') return CAMP2_SPRITES.iconPalisade;
  const toolsKey = toolsItemArtKey(kind);
  if (toolsKey) return toolsKey;
  if (kind === 'knife') return 'item_knife_stone';
  if (kind === 'clothing') return 'item_clothing_hide';
  if (kind === 'axe') return 'item_axe_stone';
  if (kind === 'arrow') return qty >= 2 ? 'item_arrows' : 'item_arrow';
  if (kind === 'bed') return 'item_bed_hide';
  if (kind === 'tent') return 'item_tent';
  return `item_${kind}`;
}

function computeNightAlpha(dayProgress, maxAlpha = 0.55) {
  // 0.0 = midnight, 0.25 = dawn, 0.5 = noon, 0.75 = dusk
  const sun = Math.sin((dayProgress - 0.25) * Math.PI * 2);
  if (sun >= 0.15) return 0;
  if (sun <= -0.35) return maxAlpha;
  return ((0.15 - sun) / 0.5) * maxAlpha;
}

function hexToRgba(hex, alpha) {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha.toFixed(3)})`;
}

// Tileable 64x64 weather overlays (fx_rain_f0-3, fx_snow_f0-3), scrolled over time; falls back to
// simple code particles only if the overlay art is missing.
function drawWeatherOverlay(ctx, art, w, h, weather, timeSec, scale) {
  const sp = art.getAnim(`fx_${weather}`, timeSec);
  if (!sp || sp.placeholder) { drawWeatherParticles(ctx, w, h, weather, timeSec); return; }
  const tile = sp.width * scale;
  const speed = weather === 'rain' ? 260 : 46;
  const drift = weather === 'rain' ? -40 : Math.sin(timeSec * 0.6) * 14;
  const ox = -(((timeSec * drift) % tile) + tile) % tile;
  const oy = ((timeSec * speed) % tile);
  ctx.save();
  ctx.globalAlpha = weather === 'rain' ? 0.85 : 0.95;
  for (let y = oy - tile; y < h; y += tile) {
    for (let x = ox - tile; x < w + tile; x += tile) {
      ctx.drawImage(sp.img, Math.round(x), Math.round(y), tile, tile);
    }
  }
  ctx.restore();
  if (weather === 'rain') {
    // Small splashes on the ground, fixed pseudo-random spots that cycle through fx_splash_f0-2.
    for (let i = 0; i < 7; i++) {
      const phase = (timeSec * 1.6 + i * 0.37) % 1;
      const f = Math.min(2, Math.floor(phase * 3));
      const s = art.getSprite(`fx_splash_f${f}`);
      if (!s) break;
      const sx = ((i * 149.3 + Math.floor(timeSec * 1.6 + i * 0.37) * 53.7) % w + w) % w;
      const sy = ((i * 211.7 + Math.floor(timeSec * 1.6 + i * 0.37) * 97.1) % h + h) % h;
      ctx.drawImage(s.img, Math.round(sx), Math.round(sy), s.width * scale, s.height * scale);
    }
  }
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
