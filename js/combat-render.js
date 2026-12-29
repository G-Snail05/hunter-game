// Combat visuals. Dedicated artist keys are used when present; otherwise existing art is animated as a stand-in.
export const COMBAT_DIRS = ['e', 'se', 's', 'sw', 'w', 'nw', 'n', 'ne'];

function real(art, key) {
  const sp = art.getSprite(key);
  return sp && !sp.placeholder ? sp : null;
}

export function facingDir(facing) {
  if (facing === 'up' || facing === 'down' || facing === 'left') return facing;
  return 'side';
}

export function fallbackDir(h) {
  if (h.facing === 'left') return 'left';
  if (h.facing === 'up' || h.facing === 'down') return h.horizontalFacing === 'left' ? 'left' : 'side';
  return 'side';
}

function directions(h, facing = h.facing) {
  const dir = facingDir(facing);
  const horizontal = dir === 'left' ? 'left'
    : (dir === 'up' || dir === 'down') && h.horizontalFacing === 'left' ? 'left' : 'side';
  return [...new Set([dir, horizontal, 'side'])];
}

export function activeCombatAnim(sim, agent = sim.human) {
  const h = agent;
  const a = h.combatAnim;
  if (!a || !h.alive || h.inTent) return null;
  const elapsed = sim.tick - a.tick;
  if (elapsed < 0 || elapsed >= a.duration) return null;
  return { ...a, elapsed, progress: (elapsed + 0.5) / a.duration };
}

function materialOf(weapon, h = null) {
  if (!weapon) return 'stone';
  if (weapon.endsWith('_iron')) return 'iron';
  if (weapon.endsWith('_obsidian')) return 'obsidian';
  const m = h?.toolMaterials?.[weapon];
  return m === 'iron' || m === 'obsidian' ? m : 'stone';
}

function countFrames(art, base) {
  let count = 0;
  while (count < 16 && real(art, base + '_f' + count)) count++;
  return count;
}

function dodgeActive(sim, agent = sim.human) {
  const h = agent;
  if (!h.alive || h.inTent || h.dodgeTick == null) return false;
  const elapsed = sim.tick - h.dodgeTick;
  const tps = sim.tuning?.sim?.ticksPerSecond || 10;
  return elapsed >= 0 && elapsed < Math.ceil(4 / 12 * tps);
}

function selectDedicated(art, h, names, facing) {
  const dirs = directions(h, facing);
  // Prefer the requested direction, then the previous horizontal direction.
  for (const dir of dirs) {
    for (const n of names) {
      const base = 'human_' + n + '_' + dir;
      if (!real(art, base + '_f0')) continue;
      const dressed = 'human_dress_' + n + '_' + dir;
      const chosen = h.wearingClothing && real(art, dressed + '_f0') ? dressed : base;
      return { base: chosen, dir };
    }
    // A material fallback should still be tried before changing direction.
  }
  return null;
}

export function combatHumanSprite(art, sim, agent = sim.human) {
  const h = agent;
  const tps = sim.tuning?.sim?.ticksPerSecond || 10;
  let a = activeCombatAnim(sim, h);

  if (dodgeActive(sim, h)) {
    const throwingWindup = a?.kind === 'throw' && a.elapsed < (a.releaseTicks ?? 2);
    if (!throwingWindup) {
      const facing = h.dodgeFacing || h.facing;
      const sel = selectDedicated(art, h, ['dodge'], facing);
      if (sel) {
        const first = real(art, sel.base + '_f0');
        const count = countFrames(art, sel.base);
        const fps = first.fps || 12;
        const elapsed = sim.tick - h.dodgeTick;
        const frame = Math.floor(elapsed / tps * fps + 1e-6);
        if (frame < count) {
          return {
            sp: real(art, sel.base + '_f' + frame), dedicated: true, dir: sel.dir, frame,
            anim: { kind: 'dodge', tick: h.dodgeTick, elapsed, progress: frame / count }
          };
        }
      }
    }
  }
  if (!a) return null;

  const facing = a.facing || h.facing;
  const mat = a.material || materialOf(a.weapon, h);
  let names;
  if (a.kind === 'throw') {
    names = ['hunt_throw_' + mat, 'hunt_throw_stone', 'hunt_throw', 'throw'];
  } else if (a.type === 'knife' && a.variant === 'stab') {
    names = ['stab_knife_' + mat, 'strike_knife_' + mat, 'stab_knife_stone', 'strike_knife_stone', 'stab_knife', 'strike_knife'];
  } else if (a.type === 'barehanded') {
    names = ['strike_barehanded'];
  } else {
    names = ['strike_' + a.type + '_' + mat, 'strike_' + a.type + '_stone', 'strike_' + a.type];
  }
  names = [...new Set(names)];

  // Prefer the exact material across directions before substituting another material.
  let sel = null;
  const exact = a.kind === 'throw' ? 'hunt_throw_' + mat
    : a.type === 'knife' && a.variant === 'stab' ? 'stab_knife_' + mat
    : a.type === 'barehanded' ? 'strike_barehanded'
    : 'strike_' + a.type + '_' + mat;
  sel = selectDedicated(art, h, [exact], facing) || selectDedicated(art, h, names, facing);

  if (sel) {
    const first = real(art, sel.base + '_f0');
    const count = countFrames(art, sel.base);
    const fps = first.fps || 10;
    const elapsed = sim.tick - a.tick;
    const frame = Math.floor(elapsed / tps * fps + 1e-6);
    if (frame >= count) return null;
    return {
      sp: real(art, sel.base + '_f' + frame), dedicated: true, dir: sel.dir, frame,
      anim: { ...a, progress: (frame + 0.5) / count }
    };
  }

  const fallback = {
    barehanded: ['idle'],
    knife: ['skin_' + mat, 'skin_stone', 'skin'],
    spear: ['hunt_' + mat, 'hunt_stone', 'hunt'],
    axe: ['chop_' + mat, 'chop_stone', 'chop'],
    hammer: ['hammer_' + mat, 'hammer_stone', 'hammer']
  };
  const list = (a.kind === 'throw' ? ['hunt_' + mat, 'hunt'] : (fallback[a.type] || ['hunt']));
  for (const dir of directions(h, facing)) {
    for (const n of list) {
      const base = 'human_' + n + '_' + dir;
      const count = countFrames(art, base);
      if (!count) continue;
      let frame = Math.min(count - 1, Math.floor(a.progress * count));
      if (a.type === 'barehanded') frame = 0;
      let key = base + '_f' + frame;
      if (h.wearingClothing) {
        const dressed = key.replace(/^human_/, 'human_dress_');
        if (real(art, dressed)) key = dressed;
      }
      return { sp: real(art, key), dedicated: false, dir, frame, anim: a };
    }
  }
  return null;
}

function draw(ctx, sp, x, y, scale) {
  const ax = sp.anchor ? sp.anchor[0] : sp.width / 2;
  const ay = sp.anchor ? sp.anchor[1] : sp.height - 1;
  ctx.drawImage(sp.img, Math.round(x - ax * scale), Math.round(y - ay * scale), sp.width * scale, sp.height * scale);
}

const VECTORS = { side: [1, 0], left: [-1, 0], down: [0, 1], up: [0, -1] };

export function drawCombatHuman(ctx, art, sim, step, scale, agent = sim.human) {
  const c = combatHumanSprite(art, sim, agent);
  if (!c) return false;
  const h = agent, a = c.anim;
  const dir = c.dir === 'left' ? -1 : 1;
  const wave = Math.sin(Math.PI * a.progress);
  let dx = 0, dy = 0;
  if (a.kind === 'dodge') {
    const tps = sim.tuning?.sim?.ticksPerSecond || 10;
    const p = Math.min(1, (a.elapsed + 0.5) / (4 / 12 * tps));
    const shift = 5 * Math.sin(Math.PI * p);
    dx = (h.dodgeVX ?? h.dodgeDir ?? 1) * shift;
    dy = (h.dodgeVY ?? 0) * shift;
  } else if (!c.dedicated) {
    if (a.kind === 'throw') { dx = dir * (a.progress < 0.35 ? -2 : 3) * wave; dy = -1 * wave; }
    else if (a.type === 'spear') dx = dir * 4 * wave;
    else if (a.type === 'knife') { dx = dir * 3 * wave; dy = -1 * wave; }
    else if (a.type === 'barehanded') dx = dir * 3 * wave;
    else if (a.type === 'axe') { dx = dir * 2 * wave; dy = 1 * wave; }
    else if (a.type === 'hammer') { dx = dir * 1.5 * wave; dy = a.progress < 0.4 ? -2 : 1; }
  }
  const x = h.x * step + dx * scale, y = h.y * step + 4 + dy * scale;
  draw(ctx, c.sp, x, y, scale);

  if (c.dedicated && a.kind === 'strike' && a.type === 'knife' && a.variant !== 'stab') {
    const impact = c.sp.impactFrame ?? real(art, c.sp.key.replace(/_f\d+(_hc)?$/, '_f0'))?.impactFrame ?? 2;
    if (c.frame >= impact) {
      const mat = a.material || materialOf(a.weapon, h);
      const slashDir = facingDir(a.facing || h.facing);
      const base = 'fx_slash_' + mat + '_' + slashDir;
      const first = real(art, base + '_f0');
      if (first) {
        const tps = sim.tuning?.sim?.ticksPerSecond || 10;
        const since = Math.max(0, (sim.tick - a.tick) / tps - impact / (c.sp.fps || 10));
        const frame = Math.floor(since * (first.fps || 15) + 1e-6);
        const sp = real(art, base + '_f' + frame);
        if (sp) {
          const [vx, vy] = VECTORS[slashDir];
          draw(ctx, sp, h.x * step + vx * 12.5 * scale, h.y * step - 7 * scale + vy * 12.5 * scale, scale);
        }
      }
    }
  }

  if (!c.dedicated) {
    ctx.save();
    ctx.translate(x, y - 11 * scale);
    ctx.scale(dir * scale, scale);
    ctx.lineCap = 'round';
    if (a.kind === 'throw') {
      // Wind-up: spear held back over the shoulder; release: forward motion lines.
      if (a.progress < 0.4) {
        drawSpearShape(ctx, -3, -6, 0, materialOf(a.weapon, h));
      } else {
        ctx.strokeStyle = 'rgba(255,245,220,0.75)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(5, -5); ctx.lineTo(11, -6);
        ctx.moveTo(5, -1); ctx.lineTo(9, -1);
        ctx.stroke();
      }
    } else if (a.type === 'barehanded') {
      ctx.fillStyle = '#1a1030';
      ctx.fillRect(3 + 6 * wave, -3, 5, 5);
      ctx.fillStyle = '#d8a478';
      ctx.fillRect(4 + 6 * wave, -2, 3, 3);
    } else {
      ctx.strokeStyle = a.type === 'knife' ? 'rgba(235,245,255,0.9)' : 'rgba(255,240,205,0.8)';
      ctx.lineWidth = a.type === 'hammer' ? 2 : 1.2;
      ctx.beginPath();
      if (a.type === 'spear') {
        ctx.moveTo(8, -1); ctx.lineTo(12 + 5 * wave, -1);
      } else if (a.type === 'knife') {
        ctx.moveTo(5, 3); ctx.lineTo(11, -4);
        ctx.moveTo(7, 4); ctx.lineTo(12, -1);
      } else if (a.type === 'axe') {
        ctx.arc(3, 0, 11, -1.3, -1.3 + 2.1 * a.progress);
      } else if (a.type === 'hammer') {
        ctx.arc(2, 0, 12, -1.7, -1.7 + 2.3 * a.progress);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  return true;
}

function drawSpearShape(ctx, x, y, angle, material = 'stone') {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = '#1a1030';
  ctx.fillRect(-11, -1.5, 17, 3);
  ctx.fillStyle = '#9c6a3c';
  ctx.fillRect(-10, -0.5, 15, 1.5);
  ctx.fillStyle = '#1a1030';
  ctx.beginPath(); ctx.moveTo(11, 0); ctx.lineTo(4, -3); ctx.lineTo(4, 3); ctx.closePath(); ctx.fill();
  ctx.fillStyle = material === 'iron' ? '#c8ccd8' : material === 'obsidian' ? '#6b4c8a' : '#b8b8c8';
  ctx.beginPath(); ctx.moveTo(9.5, 0); ctx.lineTo(5, -1.8); ctx.lineTo(5, 1.8); ctx.closePath(); ctx.fill();
  ctx.restore();
}

export function drawHeldTorch(ctx, art, sim, timeSec, step, scale, agent = sim.human) {
  const h = agent;
  if (!h.alive || h.inTent) return;
  if (!((h.heldTorchUntil || 0) > sim.tick || (h.inventory.torch || 0) > 0 || (h.caveIndex != null && (h.caveTorchTicks || 0) > 0))) return;
  if (h.caveIndex != null && h.pose === 'mine') return;
  const dir = fallbackDir(h) === 'left' ? -1 : 1;
  const sp = art.getAnim('item_torch', timeSec);
  const x = h.x * step + dir * 7 * scale, y = h.y * step - 1 * scale;
  if (sp) draw(ctx, sp, x, y, scale * 0.7);
  else {
    ctx.fillStyle = '#f2a33a';
    ctx.fillRect(x - 2 * scale, y - 14 * scale, 4 * scale, 5 * scale);
  }
}

export function drawCombatAnimal(ctx, art, sim, a, timeSec, step, scale) {
  if (!a.alive || a.kind !== 'wolf') return false;
  const hurt = (a.hurtUntil || 0) > sim.tick;
  const retreat = (a.retreatingUntil || 0) > sim.tick;
  if (!hurt && !retreat) return false;
  const left = a.facing === 'left';
  const state = hurt ? 'hurt' : 'retreat';
  const elapsed = hurt ? (a.hurtUntil - sim.tick) : sim.tick;
  let sp = null, dedicated = false;
  for (const suffix of left ? ['_left', ''] : ['']) {
    const base = 'animal_wolf_' + state + suffix;
    if (real(art, base + '_f0')) {
      let count = 0;
      while (count < 16 && real(art, base + '_f' + count)) count++;
      const duration = sim.tuning.combat?.swing.animationTicks || 6;
      const f = hurt ? Math.min(count - 1, Math.floor((1 - elapsed / duration) * count)) : Math.floor(timeSec * (real(art, base + '_f0').fps || 10)) % count;
      sp = real(art, base + '_f' + f);
      dedicated = true;
      break;
    }
  }
  if (!sp) {
    const base = hurt ? 'animal_wolf_idle' : 'animal_wolf_walk';
    sp = art.getAnim(base + (left ? '_left' : ''), timeSec) || art.getAnim(base, timeSec);
  }
  if (!sp) return false;
  const h = sim.human;
  const away = a.x < h.x ? -1 : 1;
  const x = a.x * step + (!dedicated && hurt ? away * 2 * scale : 0);
  const y = a.y * step + 4;
  ctx.save();
  if (!dedicated && hurt) {
    ctx.translate(x, y);
    ctx.rotate(away * 0.12);
    ctx.scale(1.05, 0.88);
    draw(ctx, sp, 0, 0, scale);
  } else if (!dedicated && retreat) {
    ctx.translate(x, y);
    ctx.scale(1, 0.9);
    draw(ctx, sp, 0, 0, scale);
  } else draw(ctx, sp, x, y, scale);
  ctx.restore();

  if (!dedicated) {
    ctx.save();
    if (hurt) {
      ctx.fillStyle = '#ff6b6b';
      ctx.fillRect(x - 2 * scale, y - 20 * scale, 4 * scale, 2 * scale);
      ctx.fillRect(x - 5 * scale, y - 18 * scale, 2 * scale, 2 * scale);
      ctx.fillRect(x + 3 * scale, y - 18 * scale, 2 * scale, 2 * scale);
    } else {
      // Small sweat drop to show the wolf is fleeing wounded.
      const bob = Math.floor(timeSec * 6) % 2;
      ctx.fillStyle = '#bfe6ff';
      ctx.fillRect(x + 5 * scale, y - (19 + bob) * scale, 2 * scale, 3 * scale);
    }
    ctx.restore();
  }
  return true;
}

export function drawGroundWeapon(ctx, art, it, step, scale, zoom) {
  if (!it.thrown) return false;
  const mat = it.material || materialOf(it.kind);
  const keys = mat === 'stone' ? ['item_spear_ground'] : ['item_spear_' + mat + '_ground', 'item_spear_ground'];
  for (const k of keys) {
    const sp = real(art, k);
    if (sp) { draw(ctx, sp, it.x * step, it.y * step + 3 * zoom, scale); return true; }
  }
  ctx.save();
  ctx.translate(it.x * step, it.y * step + 2 * scale);
  ctx.scale(scale, scale);
  ctx.fillStyle = 'rgba(20,14,36,0.28)';
  ctx.beginPath(); ctx.ellipse(0, 1, 10, 2.5, 0, 0, Math.PI * 2); ctx.fill();
  drawSpearShape(ctx, 0, 0, 0.18, mat);
  ctx.restore();
  return true;
}

export function drawSpearFlight(ctx, art, p, step, scale) {
  if (p.pending) return;
  const idx = Math.round(Math.atan2(p.vy, p.vx) / (Math.PI / 4)) & 7;
  const mat = p.material || materialOf(p.weapon);
  const d = COMBAT_DIRS[idx];
  const sp = (mat !== 'stone' && real(art, 'fx_spear_' + mat + '_flight_' + d)) || real(art, 'fx_spear_flight_' + d);
  const x = p.x * step, y = p.y * step - 8;
  if (sp) { draw(ctx, sp, x, y, scale); return; }
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  drawSpearShape(ctx, 0, 0, Math.atan2(p.vy, p.vx), mat);
  ctx.restore();
}

export function drawCombatFx(ctx, art, sim, step, scale) {
  const duration = sim.tuning.combat?.swing.hitFxTicks || 5;
  for (const f of sim.world.combatFx || []) {
    const elapsed = sim.tick - f.tick;
    if (elapsed < 0 || elapsed >= duration) continue;
    const progress = (elapsed + 0.5) / duration;
    const x = f.x * step, y = f.y * step - 7 * scale;
    let sp = null;
    for (const base of ['fx_combat_hit_' + f.type, 'fx_combat_hit']) {
      if (real(art, base + '_f0')) {
        const first = real(art, base + '_f0');
        const count = countFrames(art, base);
        const tps = sim.tuning.sim.ticksPerSecond || 10;
        const frame = first.fps ? Math.floor(elapsed / tps * first.fps + 1e-6) : Math.floor(progress * count);
        if (frame >= count) { sp = 'done'; break; }
        sp = real(art, base + '_f' + frame);
        break;
      }
    }
    if (sp === 'done') continue;
    if (sp) { draw(ctx, sp, x, y, scale); continue; }
    // Reuse the mining spark for metal and blunt impacts; otherwise draw a simple burst.
    if (f.type === 'hammer' || f.type === 'axe') {
      const frame = Math.min(3, Math.floor(progress * 4));
      const spark = real(art, 'fx_mine_spark_f' + frame);
      if (spark) { draw(ctx, spark, x, y, scale); continue; }
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.globalAlpha = 1 - progress * 0.65;
    ctx.strokeStyle = progress < 0.4 ? '#fff6d8' : '#ffd27a';
    ctx.lineWidth = 1.5;
    const inner = 2 + progress * 3, outer = 4 + progress * 6;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const ang = i * Math.PI / 3 + 0.3;
      ctx.moveTo(Math.cos(ang) * inner, Math.sin(ang) * inner);
      ctx.lineTo(Math.cos(ang) * outer, Math.sin(ang) * outer);
    }
    ctx.stroke();
    ctx.restore();
  }
}

export function drawDodgeFx(ctx, art, sim, step, scale, progress, agent = sim.human) {
  const h = agent;
  const first = real(art, 'fx_dodge_f0');
  if (first) {
    const tps = sim.tuning?.sim?.ticksPerSecond || 10;
    const elapsed = sim.tick - h.dodgeTick;
    const frame = Math.floor(elapsed / tps * (first.fps || 12) + 1e-6);
    const sp = frame >= 0 ? real(art, 'fx_dodge_f' + frame) : null;
    if (sp) {
      const x = (h.dodgeX ?? h.x) * step;
      const y = (h.dodgeY ?? h.y) * step + 4;
      draw(ctx, sp, x, y, scale);
    }
    return;
  }
  const x = h.x * step, y = h.y * step + 4;
  ctx.save();
  ctx.globalAlpha = 1 - progress;
  ctx.strokeStyle = '#dff4ff';
  ctx.lineWidth = scale;
  const dir = h.dodgeDir || 1;
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const yy = y - (5 + i * 4) * scale;
    ctx.moveTo(x - dir * 7 * scale, yy);
    ctx.lineTo(x - dir * (11 + (i % 2) * 2) * scale, yy);
  }
  ctx.stroke();
  ctx.restore();
}
