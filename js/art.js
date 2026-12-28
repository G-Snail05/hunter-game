// Manifest-driven Style A 16-bit pixel art loader with generated pixel-art placeholders.
// Drives native sizes, anchors, frame counts, and fps from asset-pack/manifest.json.

const OUTLINE = '#1a1030';

export const PLACEHOLDER_DEFS = {
  // Missing animal sprites (boar 24x16, bear 32x24, fish 16x16, wolf attack 32x16)
  animal_boar_idle:   { size: [24, 16], anchor: [12, 15], frames: 2, fps: 2.5, draw: drawBoar },
  animal_boar_walk:   { size: [24, 16], anchor: [12, 15], frames: 4, fps: 7,   draw: drawBoar },
  animal_boar_attack: { size: [24, 16], anchor: [12, 15], frames: 2, fps: 7,   draw: drawBoar },
  animal_boar_dead:   { size: [24, 16], anchor: [12, 15], frames: 1, fps: 1,   draw: drawBoarDead },

  animal_bear_idle:   { size: [32, 24], anchor: [16, 23], frames: 2, fps: 2,   draw: drawBear },
  animal_bear_walk:   { size: [32, 24], anchor: [16, 23], frames: 4, fps: 6,   draw: drawBear },
  animal_bear_attack: { size: [32, 24], anchor: [16, 23], frames: 2, fps: 6,   draw: drawBear },
  animal_bear_dead:   { size: [32, 24], anchor: [16, 23], frames: 1, fps: 1,   draw: drawBearDead },

  animal_wolf_attack: { size: [32, 16], anchor: [16, 15], frames: 2, fps: 7,   draw: drawWolfAttack },

  animal_fish_idle:   { size: [16, 16], anchor: [8, 12],  frames: 2, fps: 3,   draw: drawFish },
  animal_fish_walk:   { size: [16, 16], anchor: [8, 12],  frames: 2, fps: 5,   draw: drawFish },
  animal_fish_dead:   { size: [16, 16], anchor: [8, 12],  frames: 1, fps: 1,   draw: drawFishDead },

  // Plants (16x16)
  plant_berry_good:       { size: [16, 16], anchor: [8, 15], frames: 1, fps: 1, draw: (c) => drawBerry(c, false, false) },
  plant_berry_bad:        { size: [16, 16], anchor: [8, 15], frames: 1, fps: 1, draw: (c) => drawBerry(c, true, false) },
  plant_berry_good_empty: { size: [16, 16], anchor: [8, 15], frames: 1, fps: 1, draw: (c) => drawBerry(c, false, true) },
  plant_berry_bad_empty:  { size: [16, 16], anchor: [8, 15], frames: 1, fps: 1, draw: (c) => drawBerry(c, true, true) },
  plant_root:             { size: [16, 16], anchor: [8, 15], frames: 1, fps: 1, draw: drawRoot },

  // Items (16x16) — using Ælfstan's exact renames: item_knife_stone, item_clothing_hide
  item_stone:         { size: [16, 16], anchor: [8, 14], frames: 1, fps: 1, draw: drawStone },
  item_stick:         { size: [16, 16], anchor: [8, 14], frames: 1, fps: 1, draw: drawStick },
  item_flint:         { size: [16, 16], anchor: [8, 14], frames: 1, fps: 1, draw: drawFlint },
  item_spear:         { size: [16, 16], anchor: [8, 14], frames: 1, fps: 1, draw: drawSpear },
  item_knife_stone:   { size: [16, 16], anchor: [8, 14], frames: 1, fps: 1, draw: drawKnife },
  item_meat_raw:      { size: [16, 16], anchor: [8, 14], frames: 1, fps: 1, draw: (c) => drawMeat(c, false) },
  item_meat_cooked:   { size: [16, 16], anchor: [8, 14], frames: 1, fps: 1, draw: (c) => drawMeat(c, true) },
  item_hide:          { size: [16, 16], anchor: [8, 14], frames: 1, fps: 1, draw: drawHide },
  item_clothing_hide: { size: [16, 16], anchor: [8, 14], frames: 1, fps: 1, draw: drawClothing },

  // Stat icons (16x16)
  icon_stat_strength:     { size: [16, 16], anchor: [8, 8], frames: 1, fps: 1, draw: (c) => drawStatIcon(c, '#e65a5a', 'S') },
  icon_stat_stamina:      { size: [16, 16], anchor: [8, 8], frames: 1, fps: 1, draw: (c) => drawStatIcon(c, '#f2c14e', 'E') },
  icon_stat_intelligence: { size: [16, 16], anchor: [8, 8], frames: 1, fps: 1, draw: (c) => drawStatIcon(c, '#9b72e6', 'I') },
  icon_stat_speed:        { size: [16, 16], anchor: [8, 8], frames: 1, fps: 1, draw: (c) => drawStatIcon(c, '#4eb3f2', 'V') },
  icon_stat_size:         { size: [16, 16], anchor: [8, 8], frames: 1, fps: 1, draw: (c) => drawStatIcon(c, '#63c774', 'M') },

};

export function createArtLoader(basePath = './assets/pack') {
  const entries = new Map();     // key -> manifest entry
  const images = new Map();      // key -> HTMLImageElement or HTMLCanvasElement
  const animMeta = new Map();    // animName -> { frames, fps, size, anchor }
  const placeholderKeys = new Set();
  const realKeys = new Set();
  let highContrast = false;
  let manifestTop = {};
  const missingImages = new Set();

  async function init() {
    let manifest = null;
    try {
      const res = await fetch(`${basePath}/manifest.json`);
      if (res.ok) { manifest = await res.json(); manifestTop = manifest; }
    } catch (_) {
      manifest = null;
    }

    const loadPromises = [];
    if (manifest && Array.isArray(manifest.assets)) {
      for (const a of manifest.assets) {
        entries.set(a.key, a);
        if (!a.hc_of) realKeys.add(a.key);
        if (a.anim && !a.hc_of && !animMeta.has(a.anim)) {
          animMeta.set(a.anim, {
            frames: a.frames || 1,
            fps: a.fps || 2,
            size: a.native_size || a.canvas || [16, 16],
            anchor: a.anchor || [Math.floor((a.native_size?.[0] || 16) / 2), (a.native_size?.[1] || 16) - 1]
          });
        }
        // Preload native PNGs for crisp canvas drawing & 1x for UI
        const src = `${basePath}/${a.files.native}`;
        loadPromises.push(loadImg(src).then(img => {
          if (img) images.set(a.key, img); else missingImages.add(a.key);
        }));
      }
    }

    await Promise.all(loadPromises);

    // Generate Style A pixel-art placeholders for any key missing from the manifest
    if (typeof document !== 'undefined') {
      for (const [baseKey, def] of Object.entries(PLACEHOLDER_DEFS)) {
        const hasReal = def.frames > 1
          ? images.has(`${baseKey}_f0`)
          : images.has(baseKey);
        if (hasReal) continue;

        placeholderKeys.add(baseKey);
        animMeta.set(baseKey, {
          frames: def.frames,
          fps: def.fps,
          size: def.size,
          anchor: def.anchor
        });

        for (let f = 0; f < def.frames; f++) {
          const k = def.frames > 1 ? `${baseKey}_f${f}` : baseKey;
          const canvas = makeCanvas(def.size[0], def.size[1]);
          const ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = false;
          def.draw(ctx, f, false);
          images.set(k, canvas);
          entries.set(k, {
            key: k,
            native_size: def.size,
            anchor: def.anchor,
            frames: def.frames,
            fps: def.fps,
            placeholder: true
          });

          // Mirror _left variant for animals and human_dress_side
          if (baseKey.startsWith('animal_') || baseKey === 'human_dress_side') {
            const leftBase = baseKey === 'human_dress_side' ? 'human_dress_left' : `${baseKey}_left`;
            const lk = def.frames > 1 ? `${leftBase}_f${f}` : leftBase;
            const lc = makeCanvas(def.size[0], def.size[1]);
            const lctx = lc.getContext('2d');
            lctx.translate(def.size[0], 0);
            lctx.scale(-1, 1);
            lctx.drawImage(canvas, 0, 0);
            images.set(lk, lc);
            entries.set(lk, {
              key: lk,
              native_size: def.size,
              anchor: def.anchor,
              frames: def.frames,
              fps: def.fps,
              placeholder: true
            });
            if (f === 0) {
              animMeta.set(leftBase, { frames: def.frames, fps: def.fps, size: def.size, anchor: def.anchor });
            }
          }
        }
      }
    }
  }

  function getSprite(key) {
    const k = highContrast && images.has(`${key}_hc`) ? `${key}_hc` : key;
    const img = images.get(k);
    if (!img) return null;
    const entry = entries.get(k) || entries.get(key) || {};
    const size = entry.native_size || [img.width || 16, img.height || 16];
    const anchor = entry.anchor || [Math.floor(size[0] / 2), size[1] - 1];
    return { img, width: size[0], height: size[1], anchor, key: k, placeholder: Boolean(entry.placeholder), fps: entry.fps, frames: entry.frames, impactFrame: entry.impact_frame, releaseFrame: entry.release_frame };
  }

  function getAnim(animName, timeSec) {
    const meta = animMeta.get(animName);
    if (meta && meta.frames > 1) {
      const f = Math.floor(timeSec * meta.fps) % meta.frames;
      const sp = getSprite(`${animName}_f${f}`);
      if (sp) return sp;
    }
    return getSprite(animName) || getSprite(`${animName}_f0`);
  }

  function getIconSrc(key) {
    const k = highContrast && entries.has(`${key}_hc`) ? `${key}_hc` : key;
    const e = entries.get(k);
    if (e && e.files && e.files['1x']) return `${basePath}/${e.files['1x']}`;
    const img = images.get(k);
    if (img && typeof img.toDataURL === 'function') return img.toDataURL();
    return null;
  }

  return {
    init,
    getSprite,
    getNormalSprite(key) {
      const img = images.get(key);
      if (!img) return null;
      const entry = entries.get(key) || {};
      const size = entry.native_size || [img.width || 16, img.height || 16];
      return { img, width: size[0], height: size[1], anchor: entry.anchor || [size[0] / 2, size[1] - 1], key };
    },
    getAnim,
    getIconSrc,
    setHighContrast(v) { highContrast = Boolean(v); },
    isHighContrast() { return highContrast; },
    listPlaceholderKeys() { return [...placeholderKeys].sort(); },
    listRealKeys() { return [...realKeys].sort(); },
    listMissingImages() { return [...missingImages].sort(); },
    getUnknownKey(key) {
      const m = manifestTop.journal_unknown_map || {};
      return m[key] || (entries.has(`${key}_unknown`) ? `${key}_unknown` : null);
    },
    getDimmedKey(key) {
      const m = manifestTop.journal_dimmed_map || {};
      return m[key] || (entries.has(`${key}_dimmed`) ? `${key}_dimmed` : null);
    },
    manifestInfo() { return { stage: manifestTop.stage, nightTint: manifestTop.night_tint || null, baseKeys: realKeys.size }; },
    basePath
  };
}

function loadImg(src) {
  return new Promise(resolve => {
    if (typeof Image === 'undefined') return resolve(null);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function px(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

// --- Style A 16-bit placeholder painters ---

function drawBoar(ctx, frame) {
  const bob = frame % 2;
  px(ctx, 4, 5 + bob, 14, 7, OUTLINE);
  px(ctx, 5, 6 + bob, 12, 5, '#5a3a2a');
  px(ctx, 6, 6 + bob, 10, 2, '#7a5236');
  // Head & snout (facing right)
  px(ctx, 16, 6 + bob, 5, 5, OUTLINE);
  px(ctx, 17, 7 + bob, 3, 3, '#7a5236');
  px(ctx, 20, 8 + bob, 2, 2, '#d89468');
  px(ctx, 19, 9 + bob, 2, 1, '#f4f4f8'); // tusk
  px(ctx, 18, 7 + bob, 1, 1, '#ffffff'); // eye
  // Legs
  const step = frame % 2 === 0 ? 0 : 1;
  px(ctx, 6 + step, 12, 2, 3, OUTLINE);
  px(ctx, 14 - step, 12, 2, 3, OUTLINE);
}

function drawBoarDead(ctx) {
  px(ctx, 4, 9, 15, 5, OUTLINE);
  px(ctx, 5, 10, 13, 3, '#5a3a2a');
  px(ctx, 19, 11, 2, 1, '#f4f4f8');
}

function drawBear(ctx, frame) {
  const bob = frame % 2;
  px(ctx, 5, 6 + bob, 18, 12, OUTLINE);
  px(ctx, 6, 7 + bob, 16, 10, '#4a2e22');
  px(ctx, 7, 7 + bob, 13, 4, '#6e4630');
  // Head
  px(ctx, 20, 7 + bob, 8, 7, OUTLINE);
  px(ctx, 21, 8 + bob, 6, 5, '#5a3a2a');
  px(ctx, 22, 6 + bob, 2, 2, '#4a2e22'); // ear
  px(ctx, 26, 10 + bob, 2, 2, '#a8764a'); // snout
  px(ctx, 24, 9 + bob, 1, 1, '#ffffff'); // eye
  // Legs
  const step = frame % 2 === 0 ? 0 : 1;
  px(ctx, 7 + step, 18, 4, 5, OUTLINE);
  px(ctx, 8 + step, 18, 2, 4, '#4a2e22');
  px(ctx, 17 - step, 18, 4, 5, OUTLINE);
  px(ctx, 18 - step, 18, 2, 4, '#4a2e22');
}

function drawBearDead(ctx) {
  px(ctx, 4, 14, 22, 8, OUTLINE);
  px(ctx, 5, 15, 20, 6, '#4a2e22');
  px(ctx, 7, 16, 14, 2, '#6e4630');
}

function drawWolfAttack(ctx, frame) {
  const lunge = frame % 2 === 0 ? 0 : 2;
  px(ctx, 6 + lunge, 5, 15, 6, OUTLINE);
  px(ctx, 7 + lunge, 6, 13, 4, '#55556e');
  px(ctx, 19 + lunge, 4, 8, 5, OUTLINE);
  px(ctx, 20 + lunge, 5, 6, 3, '#74748e');
  px(ctx, 25 + lunge, 7, 2, 1, '#ffffff'); // fangs
  px(ctx, 8 + lunge, 11, 2, 4, OUTLINE);
  px(ctx, 18 + lunge, 11, 2, 4, OUTLINE);
}

function drawFish(ctx, frame) {
  const wag = frame % 2;
  px(ctx, 4, 6, 8, 5, OUTLINE);
  px(ctx, 5, 7, 6, 3, '#7cc6ff');
  px(ctx, 6, 7, 4, 1, '#b4e4ff');
  px(ctx, 2, 6 + wag, 2, 4, '#3d8ef0'); // tail
  px(ctx, 10, 7, 1, 1, OUTLINE); // eye
}

function drawFishDead(ctx) {
  px(ctx, 4, 8, 8, 4, OUTLINE);
  px(ctx, 5, 9, 6, 2, '#9aa4cc');
}

function drawBerry(ctx, bad, empty) {
  // Bush foliage
  px(ctx, 2, 5, 12, 9, OUTLINE);
  px(ctx, 3, 6, 10, 7, bad ? '#28643a' : '#2f7a40');
  px(ctx, 4, 6, 8, 3, bad ? '#387d45' : '#5cb356');
  if (bad) {
    // Subtle pointed leaf tip
    px(ctx, 7, 4, 2, 2, '#28643a');
  }
  if (!empty) {
    const col = bad ? '#d93b6b' : '#e64545';
    const hi = bad ? '#521b47' : '#ff9f9f';
    px(ctx, 4, 8, 2, 2, col);
    px(ctx, 9, 7, 2, 2, col);
    px(ctx, 7, 10, 2, 2, col);
    px(ctx, 4, 8, 1, 1, hi);
    px(ctx, 9, 7, 1, 1, hi);
  }
}

function drawRoot(ctx) {
  px(ctx, 6, 3, 4, 4, '#5cb356');
  px(ctx, 5, 7, 6, 6, OUTLINE);
  px(ctx, 6, 8, 4, 4, '#a8764a');
  px(ctx, 7, 12, 2, 2, '#8a5c3c');
}

function drawStone(ctx) {
  px(ctx, 4, 7, 8, 6, OUTLINE);
  px(ctx, 5, 8, 6, 4, '#9a9ab0');
  px(ctx, 6, 8, 3, 2, '#c0c0d0');
}

function drawStick(ctx) {
  for (let i = 0; i < 8; i++) {
    px(ctx, 3 + i, 12 - i, 3, 2, OUTLINE);
    px(ctx, 4 + i, 12 - i, 1, 1, '#9c6a3c');
  }
}

function drawFlint(ctx) {
  px(ctx, 5, 6, 6, 7, OUTLINE);
  px(ctx, 6, 7, 4, 5, '#3a3a52');
  px(ctx, 7, 7, 2, 2, '#b4e4ff'); // glassy glint
}

function drawSpear(ctx) {
  for (let i = 0; i < 10; i++) {
    px(ctx, 2 + i, 13 - i, 2, 2, '#7a5030');
  }
  px(ctx, 11, 2, 3, 3, OUTLINE);
  px(ctx, 12, 2, 2, 2, '#d6d6e6');
}

function drawKnife(ctx) {
  px(ctx, 4, 10, 4, 3, '#7a5030');
  px(ctx, 7, 5, 5, 6, OUTLINE);
  px(ctx, 8, 6, 3, 4, '#c0c0d0');
}

function drawMeat(ctx, cooked) {
  px(ctx, 3, 6, 10, 7, OUTLINE);
  px(ctx, 4, 7, 8, 5, cooked ? '#9c5228' : '#d94c4c');
  px(ctx, 5, 8, 4, 2, cooked ? '#c97a40' : '#ff9494');
  px(ctx, 11, 8, 2, 3, '#f4f4f8'); // bone
}

function drawHide(ctx) {
  px(ctx, 3, 5, 10, 8, OUTLINE);
  px(ctx, 4, 6, 8, 6, '#9c6e46');
  px(ctx, 5, 7, 5, 3, '#c09060');
}

function drawClothing(ctx) {
  px(ctx, 3, 4, 10, 10, OUTLINE);
  px(ctx, 4, 5, 8, 8, '#7a5236');
  px(ctx, 6, 5, 4, 2, '#c09060'); // fur collar
  px(ctx, 5, 8, 6, 4, '#9c6e46');
}

function drawStatIcon(ctx, bg, letter) {
  px(ctx, 1, 1, 14, 14, OUTLINE);
  px(ctx, 2, 2, 12, 12, bg);
  px(ctx, 3, 3, 10, 2, 'rgba(255,255,255,0.35)');
  ctx.fillStyle = '#1a1030';
  ctx.font = 'bold 9px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(letter, 8, 9);
}

function drawHumanDress(ctx, frame) {
  const bob = frame % 2;
  px(ctx, 9, 4 + bob, 6, 5, OUTLINE);
  px(ctx, 10, 5 + bob, 4, 3, '#d89468');
  px(ctx, 8, 9 + bob, 8, 8, OUTLINE);
  px(ctx, 9, 10 + bob, 6, 6, '#9c6e46'); // hide tunic
  px(ctx, 9, 17, 2, 5, OUTLINE);
  px(ctx, 13, 17, 2, 5, OUTLINE);
}
