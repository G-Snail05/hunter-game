import { selectedAgent } from './sim.js';
// Rendering for cave interiors, cave effects and the camp workshop.
import { caveAutotile, caveFloorKey, caveTile, depositSprite, hasLitTorch } from './caves.js';

const real = (art, key) => {
  const sp = art.getSprite(key);
  return sp && !sp.placeholder ? sp : null;
};

export function anchored(ctx, sp, x, y, scale) {
  if (!sp) return;
  const ax = sp.anchor ? sp.anchor[0] : sp.width / 2;
  const ay = sp.anchor ? sp.anchor[1] : sp.height - 1;
  ctx.drawImage(sp.img, Math.round(x - ax * scale), Math.round(y - ay * scale), sp.width * scale, sp.height * scale);
}

export function miningSprite(art, h, sim) {
  if (!h.alive || h.pose !== 'mine' || !h.mineAnim) return null;
  const a = h.mineAnim;
  const elapsed = Math.max(0, (sim ? sim.tick : a.start) - a.start);
  const strike = Math.max(1, Math.round(a.cycle / 2));
  let f;
  if (elapsed >= strike + 1) f = 3;
  else if (elapsed >= strike) f = 2;
  else if (elapsed >= Math.max(1, Math.floor(strike / 2))) f = 1;
  else f = 0;
  const left = h.facing === 'left' || ((h.facing === 'up' || h.facing === 'down') && h.horizontalFacing === 'left');
  const dir = left ? 'left' : 'side';
  return (h.wearingClothing && real(art, 'human_dress_mine_' + dir + '_f' + f)) || real(art, 'human_mine_' + dir + '_f' + f);
}

export function drawCaveFx(ctx, sim, art, step, scale) {
  const tps = sim.tuning.sim.ticksPerSecond || 10;
  const cave = selectedAgent(sim).caveIndex ?? null;
  for (const f of sim.world.caveFx || []) {
    if ((f.cave ?? null) !== cave) continue;
    const age = (sim.tick - f.start) / tps;
    const frame = Math.floor(age * f.fps);
    if (frame < 0 || frame >= f.frames) continue;
    const sp = real(art, f.base + '_f' + frame);
    if (sp) anchored(ctx, sp, f.x * step, f.y * step, scale);
    else if (f.base === 'fx_plank_break') {
      ctx.fillStyle = '#a97845';
      for (let i = 0; i < 5; i++) {
        const a = i * 1.256;
        const d = (frame + 1) * 2.2 * scale;
        ctx.fillRect(f.x * step + Math.cos(a) * d, f.y * step + Math.sin(a) * d, 2 * scale, 1.5 * scale);
      }
    }
  }
}

let darkCanvas = null;

export function renderCave(ctx, sim, art, timeSec, view, helpers) {
  const h = selectedAgent(sim);
  const cave = sim.world.caves[h.caveIndex];
  const { cssW, cssH, step, scale, camera } = view;
  const T = sim.tuning;
  const w = cave.width * step, ht = cave.height * step;
  let camX = h.x * step - cssW / 2;
  let camY = h.y * step - cssH / 2;
  camX = w <= cssW ? -(cssW - w) / 2 : Math.max(0, Math.min(w - cssW, camX));
  camY = ht <= cssH ? -(cssH - ht) / 2 : Math.max(0, Math.min(ht - cssH, camY));
  camX = Math.round(camX); camY = Math.round(camY);
  if (camera) {
    camera.lastStep = step;
    camera.clampedX = (camX + cssW / 2) / step;
    camera.clampedY = (camY + cssH / 2) / step;
  }

  ctx.fillStyle = '#100c16';
  ctx.fillRect(0, 0, cssW, cssH);
  ctx.save();
  ctx.translate(-camX, -camY);

  const lavaFrame = Math.floor((sim.tick / (T.sim.ticksPerSecond || 10)) * 3) % 3;
  const deposits = new Map(cave.deposits.map(d => [d.y * cave.width + d.x, d]));
  const tile = (key, x, y) => {
    const sp = real(art, key);
    if (sp) ctx.drawImage(sp.img, x * step, y * step, step, step);
    else {
      ctx.fillStyle = key.includes('lava') ? '#e8641e' : key.includes('water') ? '#397ca8' : key.includes('rock') || key.includes('wall') ? '#383044' : '#6b4b35';
      ctx.fillRect(x * step, y * step, step, step);
    }
  };

  const x0 = Math.max(0, Math.floor(camX / step) - 1), x1 = Math.min(cave.width - 1, Math.ceil((camX + cssW) / step) + 1);
  const y0 = Math.max(0, Math.floor(camY / step) - 1), y1 = Math.min(cave.height - 1, Math.ceil((camY + cssH) / step) + 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = deposits.get(y * cave.width + x);
      if (d) { tile(depositSprite(d), x, y); continue; }
      tile(caveAutotile(cave, x, y, lavaFrame), x, y);
    }
  }
  const ent = real(art, 'tile_cave_entrance_inside');
  if (ent) ctx.drawImage(ent.img, cave.entrance.x * step, cave.entrance.y * step, 2 * step, 2 * step);
  else {
    ctx.fillStyle = '#d8e6b0';
    ctx.fillRect(cave.entrance.x * step, cave.entrance.y * step, 2 * step, 2 * step);
  }

  for (const it of cave.items) {
    if (sim.tick < (it.readyAt || 0)) continue;
    const sp = real(art, helpers.itemArtKey(it.kind, it.qty));
    const x = it.drawX ?? it.x + .5, y = it.drawY ?? it.y + .85;
    anchored(ctx, sp, x * step, y * step, scale);
  }

  const list = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const t = caveTile(cave, x, y);
    if (t === 'boulder' || t === 'stalagmite') {
      list.push({ y: y + 1, draw() { tile('tile_cave_' + t, x, y); } });
    }
  }
  list.push({
    y: h.y + .3,
    draw() {
      ctx.fillStyle = 'rgba(20, 14, 36, 0.35)';
      ctx.beginPath();
      ctx.ellipse(h.x * step, h.y * step + 3, 10, 4, 0, 0, Math.PI * 2);
      ctx.fill();
      const sp = helpers.humanSprite(art, h, timeSec, sim);
      anchored(ctx, sp, h.x * step, h.y * step + 4, scale);
      helpers.drawHeldTorch(ctx, art, sim, timeSec, step, scale);
    }
  });
  list.sort((a, b) => a.y - b.y);
  for (const o of list) o.draw();
  drawCaveFx(ctx, sim, art, step, scale);
  ctx.restore();

  // Darkness overlay with soft holes for daylight, torch and lava.
  const cw = ctx.canvas.width, ch = ctx.canvas.height;
  if (!darkCanvas) darkCanvas = document.createElement('canvas');
  if (darkCanvas.width !== cw || darkCanvas.height !== ch) { darkCanvas.width = cw; darkCanvas.height = ch; }
  const dc = darkCanvas.getContext('2d');
  const ratio = cw / cssW;
  dc.setTransform(1, 0, 0, 1, 0, 0);
  dc.globalCompositeOperation = 'source-over';
  dc.clearRect(0, 0, cw, ch);
  dc.fillStyle = 'rgba(10, 7, 20, 0.72)';
  dc.fillRect(0, 0, cw, ch);
  dc.globalCompositeOperation = 'destination-out';

  const lights = [];
  lights.push({ x: cave.entrance.x + 1, y: cave.entrance.y + 1.2, r: T.caves.daylightRadius + .8, kind: 'day' });
  if (hasLitTorch(sim)) lights.push({ x: h.x, y: h.y - .3, r: T.caves.torchRadius, kind: 'torch' });
  else lights.push({ x: h.x, y: h.y, r: 1.3, kind: 'self' });
  for (let y = y0 - 2; y <= y1 + 2; y++) for (let x = x0 - 2; x <= x1 + 2; x++) {
    if (caveTile(cave, x, y) === 'lava') lights.push({ x: x + .5, y: y + .5, r: 2.8, kind: 'lava' });
  }
  for (const l of lights) {
    const x = (l.x * step - camX) * ratio, y = (l.y * step - camY) * ratio, r = l.r * step * ratio;
    const g = dc.createRadialGradient(x, y, r * .15, x, y, r);
    g.addColorStop(0, 'rgba(0,0,0,0.95)');
    g.addColorStop(.55, 'rgba(0,0,0,0.65)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    dc.fillStyle = g;
    dc.fillRect(x - r, y - r, r * 2, r * 2);
  }
  dc.globalCompositeOperation = 'source-over';
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(darkCanvas, 0, 0);
  ctx.restore();

  // Warm glows above the darkness.
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  for (const l of lights) {
    if (l.kind !== 'torch' && l.kind !== 'lava') continue;
    const x = l.x * step - camX, y = l.y * step - camY;
    const r = (l.kind === 'lava' ? 1.8 : 2.4) * step;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, l.kind === 'lava' ? 'rgba(255, 120, 30, 0.20)' : 'rgba(255, 184, 84, 0.20)');
    g.addColorStop(1, 'rgba(255, 120, 30, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  ctx.font = 'bold 12px "Pixelify Sans", ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  for (const p of sim.popups) {
    ctx.globalAlpha = Math.min(1, p.ttl / 10);
    const x = p.x * step - camX, y = p.y * step - camY;
    ctx.fillStyle = '#1a1030'; ctx.fillText(p.text, x + 1, y + 1);
    ctx.fillStyle = p.color; ctx.fillText(p.text, x, y);
  }
  ctx.restore();
}

export function workshopSprite(sim, kind, timeSec) {
  const c = sim.world.camp;
  const f = Math.floor(timeSec * 8) % 3;
  if (kind === 'firePit') {
    const lit = sim.world.fires.some(x => x.kind === 'coal_pit' && x.ttl > 0);
    return lit ? 'item_fire_pit_coal_f' + f : 'item_fire_pit_coal_unlit';
  }
  if (kind === 'furnace') return c?.furnace?.smelting ? 'item_furnace_f' + f : 'item_furnace_unlit';
  return 'item_anvil';
}

export function addWorkshopDrawables(drawList, ctx, sim, art, timeSec, step, scale) {
  const c = sim.world.camp;
  if (!c) return;
  for (const kind of ['firePit', 'furnace', 'anvil']) {
    const o = c[kind];
    if (!o) continue;
    drawList.push({
      y: o.y * step,
      draw() {
        const sp = real(art, workshopSprite(sim, kind, timeSec));
        anchored(ctx, sp, o.x * step, o.y * step + 4, scale);
      }
    });
  }
}

export function drawWorkshopGlows(ctx, sim, art, timeSec, step, scale, camX, camY) {
  const c = sim.world.camp;
  if (!c) return;
  const f = Math.floor(timeSec * 8) % 3;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  for (const [kind, glowKey, dy] of [['firePit', 'fx_fire_pit_coal_glow', -20], ['furnace', 'fx_furnace_glow', -10]]) {
    const o = c[kind];
    if (!o) continue;
    const key = workshopSprite(sim, kind, timeSec);
    if (key.endsWith('_unlit')) continue;
    const base = real(art, key);
    const glow = art.getNormalSprite ? art.getNormalSprite(glowKey) : real(art, glowKey);
    if (!base || !glow) continue;
    const left = o.x * step - base.anchor[0] * scale;
    const top = o.y * step + 4 - base.anchor[1] * scale;
    ctx.globalAlpha = [1, .9, .96][f];
    ctx.drawImage(glow.img, Math.round(left - 16 * scale - camX), Math.round(top + dy * scale - camY), glow.width * scale, glow.height * scale);
  }
  ctx.restore();
}

export { caveFloorKey };
