// Selects tool, crafting and felling animations, falling back to older sprite keys.
const has = (inv, k) => (inv?.[k] || 0) > 0;

export function toolMaterial(h, tool) {
  const inv = h.inventory || {};
  const equipped = h.equipped && (typeof h.equipped === 'string' ? h.equipped : h.equipped[tool]);
  const explicit = h.toolMaterials?.[tool];
  if (explicit) return explicit;
  if (typeof equipped === 'string') {
    const m = equipped.match(/(iron|obsidian|stone)/);
    if (m && equipped.includes(tool)) return m[1];
  }
  for (const m of ['iron', 'obsidian', 'stone']) {
    if (has(inv, tool + '_' + m)) return m;
  }
  return 'stone';
}

function real(art, key) {
  const sp = art.getSprite(key);
  return sp && !sp.placeholder ? sp : null;
}

export function firstAnim(art, names, dir, timeSec, horizontal = 'side') {
  for (const name of names) {
    if (!name) continue;
    for (const d of [...new Set([dir, horizontal, 'side'])]) {
      const base = 'human_' + name + '_' + d;
      if (real(art, base + '_f0') || real(art, base)) return art.getAnim(base, timeSec);
    }
  }
  return null;
}

export function craftAnimations(h, recipeId) {
  const inv = h.inventory || {};
  const hammer = toolMaterial(h, 'hammer');
  const axe = toolMaterial(h, 'axe');
  const hammerAnims = ['craft_hammer_' + hammer, ...(hammer === 'stone' ? ['craft_hammer'] : []), 'craft_hammer', 'hammer'];
  const axeAnims = ['craft_axe_' + axe, 'craft_axe_stone', 'craft', 'chop'];
  const hand = ['craft'];

  if (recipeId === 'clothing' || recipeId === 'waterskin' || recipeId === 'bed') {
    if (has(inv, 'bone_needle')) return ['sew', ...hand];
  }
  if (['fence', 'palisade', 'drying_rack', 'tent', 'basket', 'torch'].includes(recipeId)) {
    if (has(inv, 'hammer') && recipeId !== 'basket') return hammerAnims;
    if (has(inv, 'axe') && ['palisade', 'fence', 'drying_rack'].includes(recipeId)) return axeAnims;
    return hand;
  }
  if (['spear', 'bow', 'fishing_rod', 'digging_stick', 'arrows'].includes(recipeId) && has(inv, 'axe')) return axeAnims;
  return hand;
}

// Returns undefined when the existing renderer should handle the pose.
export function toolAnimation(art, h, timeSec) {
  const dir = h.facing === 'up' || h.facing === 'down' || h.facing === 'left' ? h.facing : 'side';
  const horizontal = (dir === 'up' || dir === 'down') && h.horizontalFacing === 'left' ? 'left' : 'side';
  const inv = h.inventory || {};
  let names = null;
  if (h.crafting && h.pose !== 'walk' && h.alive && h.pose !== 'sleep') {
    if (h.crafting.recipeId !== 'cooking') names = craftAnimations(h, h.crafting.recipeId);
  }
  if (!names) {
    switch (h.pose) {
      case 'chop': names = ['chop_' + toolMaterial(h, 'axe'), 'chop']; break;
      case 'hammer':
        if (has(inv, 'hammer')) names = ['hammer_' + toolMaterial(h, 'hammer'), 'hammer'];
        else names = ['craft', 'hammer'];
        break;
      case 'skin': names = ['skin_' + toolMaterial(h, 'knife'), 'skin']; break;
      case 'hunt': {
        const weapon = h.huntWeapon;
        if (weapon === 'axe') names = ['chop_' + toolMaterial(h, 'axe'), 'hunt'];
        else if (weapon === 'knife') names = ['skin_' + toolMaterial(h, 'knife'), 'hunt'];
        else names = ['hunt_' + toolMaterial(h, 'spear'), 'hunt'];
        break;
      }
      case 'shoot': names = h.shotObsidian ? ['shoot_obsidian', 'shoot'] : ['shoot']; break;
      case 'dig': names = ['dig', 'craft', 'eat']; break;
      case 'sew': names = ['sew', 'craft']; break;
      case 'mine': {
        const m = toolMaterial(h, 'pickaxe');
        names = m === 'iron' ? ['mine_iron', 'mine', 'hammer'] : ['mine', 'hammer'];
        break;
      }
    }
  }
  if (!names) return undefined;
  return firstAnim(art, names, dir, timeSec, horizontal) || undefined;
}
