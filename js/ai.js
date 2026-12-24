// Pure utility AI scorer with curiosity bonus and decision trace logging.
// Structured so a future neuron/brain view can render inputs -> beliefs -> action scores,
// or swap this scorer for a tiny neural net without touching sim.js.

import { getBelief, beliefKey, hasDiscovery } from './memory.js';

export function computeUrgencies(needs, isNight, tuning) {
  const ai = tuning.ai;
  const hunger = Math.pow(clamp01(1 - needs.hunger / 100), ai.hungerUrgencyPower);
  const thirst = Math.pow(clamp01(1 - needs.thirst / 100), ai.thirstUrgencyPower);
  const sleepBase = Math.pow(clamp01(1 - needs.sleep / 100), ai.sleepUrgencyPower);
  const sleep = clamp01(sleepBase + (isNight && needs.sleep < 75 ? ai.sleepNightBonus : 0));
  const coldRaw = needs.temp < 48 ? (48 - needs.temp) / 48 : 0;
  const temp = Math.pow(clamp01(coldRaw), ai.tempUrgencyPower);
  const stamina = needs.stamina < ai.staminaRestThreshold
    ? clamp01((ai.staminaRestThreshold - needs.stamina) / ai.staminaRestThreshold)
    : 0;
  const health = clamp01(1 - needs.health / 100);
  return { hunger, thirst, sleep, temp, stamina, health };
}

export function bestHeldWeapon(inventory) {
  if ((inventory.spear || 0) > 0) return 'spear';
  if ((inventory.knife || 0) > 0) return 'knife';
  return 'barehanded';
}

export function canSatisfyRecipe(recipe, inventory, nearFire) {
  if (recipe.requiresNearFire && !nearFire) return false;
  if (recipe.requiresTool && (inventory[recipe.requiresTool] || 0) > 0) {
    if (hasInputs(recipe.inputs, inventory)) return true;
  }
  if (!recipe.requiresTool && hasInputs(recipe.inputs, inventory)) return true;
  if (recipe.altInputs && hasInputs(recipe.altInputs, inventory)) return true;
  return false;
}

function hasInputs(inputs, inventory) {
  for (const [k, qty] of Object.entries(inputs)) {
    if ((inventory[k] || 0) < qty) return false;
  }
  return true;
}

export function goalKeyOf(act) {
  if (!act) return null;
  if (act.targetId !== undefined) return act.type + '#' + act.targetId;
  if (act.recipeId) return act.type + '#' + act.recipeId;
  if (act.type === 'drink') return 'drink';
  return act.type;
}

export function decideAction(inputs, mem, tuning, rng) {
  const {
    tick,
    isNight,
    climateId,
    needs,
    stats,
    pos,
    inventory,
    wearingClothing,
    nearestWaterShore,
    nearestFire,
    nearFire,
    nearbyPlants,
    nearbyItems,
    nearbyAnimals
  } = inputs;

  const climate = tuning.climates[climateId] || tuning.climates.temperate;
  const urgencies = computeUrgencies(needs, isNight, tuning);
  const intel = stats.intelligence;
  const curiosityScale = tuning.learning.curiosityBase * (0.85 + intel * 0.05);
  const weapon = bestHeldWeapon(inventory);

  const candidates = [];

  function pushCandidate(c) {
    const noise = (rng.next() - 0.5) * 2 * tuning.ai.decisionNoise;
    const total = c.needWeight * c.expectedValue + c.curiosity + noise;
    candidates.push({ ...c, noise, total });
  }

  // 1. Flee immediate danger
  for (const a of nearbyAnimals) {
    if (!a.alive) continue;
    const def = tuning.animals[a.kind];
    if (def.attack <= 0) continue;
    const threatDist = a.dist;
    const isAggro = a.state === 'hunt' || a.state === 'attack' || threatDist < tuning.ai.dangerFleeRadius;
    if (!isAggro) continue;
    const fightBelief = getBelief(mem, weapon, 'vs', a.kind);
    const thinksCanWin = fightBelief && fightBelief.avgOutcome > 0.35 && fightBelief.confidence > 0.35 && needs.health > 50;
    if (!thinksCanWin) {
      const danger = clamp01(1.15 - threatDist / (tuning.ai.dangerFleeRadius + 1.5)) + (needs.health < 55 ? 0.55 : 0.15);
      pushCandidate({
        type: 'flee',
        targetId: a.id,
        targetPos: { x: a.x, y: a.y },
        label: `Flee ${def.label}`,
        beliefKey: beliefKey('predator', 'flee', 'pain'),
        needWeight: Math.max(0.55, danger),
        expectedValue: 0.95,
        confidence: 0.7,
        curiosity: 0
      });
    }
  }

  // 2. Drink water
  if (nearestWaterShore) {
    const b = getBelief(mem, 'water', 'drink', '-');
    const distPen = Math.max(0.6, 1 - nearestWaterShore.dist * 0.025);
    pushCandidate({
      type: 'drink',
      targetPos: { x: nearestWaterShore.x, y: nearestWaterShore.y },
      label: 'Drink water',
      beliefKey: beliefKey('water', 'drink', '-'),
      needWeight: urgencies.thirst * 1.15,
      expectedValue: (b ? b.avgOutcome : 0.85) * distPen,
      confidence: b ? b.confidence : 0.25,
      curiosity: 0
    });
  }

  // 3. Warm up by lit fire
  if (nearestFire && needs.temp < 56) {
    const b = getBelief(mem, 'fire', 'warm', '-');
    const distPen = Math.max(0.55, 1 - nearestFire.dist * 0.03);
    pushCandidate({
      type: 'warm',
      targetId: nearestFire.id,
      targetPos: { x: nearestFire.x, y: nearestFire.y },
      label: 'Warm by fire',
      beliefKey: beliefKey('fire', 'warm', '-'),
      needWeight: urgencies.temp * 1.35 + (climateId === 'cold' ? 0.14 : 0),
      expectedValue: (b ? Math.max(0.5, b.avgOutcome) : 0.85) * distPen,
      confidence: b ? b.confidence : 0.35,
      curiosity: b ? 0 : 0.1
    });
  }

  // 4. Sleep
  if (needs.sleep < 65 || (isNight && needs.sleep < 80)) {
    pushCandidate({
      type: 'sleep',
      targetPos: nearestFire ? { x: nearestFire.x, y: nearestFire.y } : { x: pos.x, y: pos.y },
      label: 'Sleep',
      beliefKey: 'instinct|sleep|-',
      needWeight: urgencies.sleep * 1.05,
      expectedValue: 0.85,
      confidence: 0.8,
      curiosity: 0
    });
  }

  // 5. Rest if stamina low
  if (needs.stamina < tuning.ai.staminaRestThreshold + 8) {
    pushCandidate({
      type: 'rest',
      targetPos: { x: pos.x, y: pos.y },
      label: 'Catch breath',
      beliefKey: 'instinct|rest|-',
      needWeight: urgencies.stamina * 0.9,
      expectedValue: 0.75,
      confidence: 0.8,
      curiosity: 0
    });
  }

  // 6. Eat carried food (cooked meat or raw meat)
  for (const foodKind of ['meat_cooked', 'meat_raw']) {
    if ((inventory[foodKind] || 0) <= 0) continue;
    const b = getBelief(mem, foodKind, 'eat', '-');
    const exp = b ? b.avgOutcome : (foodKind === 'meat_cooked' ? 0.85 : 0.55);
    const conf = b ? b.confidence : 0.2;
    const cur = b ? curiosityScale * (1 - conf) * 0.4 : curiosityScale * 0.8;
    // Slight preference to hold raw meat if near fire and not starving, so cooking can happen
    const holdForCook = foodKind === 'meat_raw' && nearestFire && needs.hunger > 22 ? 0.72 : 1.0;
    pushCandidate({
      type: 'eat_item',
      itemKind: foodKind,
      label: `Eat ${tuning.items[foodKind].label}`,
      beliefKey: beliefKey(foodKind, 'eat', '-'),
      needWeight: Math.max(0.18, urgencies.hunger * 1.2) * holdForCook,
      expectedValue: exp,
      confidence: conf,
      curiosity: cur
    });
  }

  // 7. Cook raw meat near fire (known or experiment)
  if ((inventory.meat_raw || 0) > 0 && nearestFire) {
    const known = hasDiscovery(mem, 'cooking');
    const b = getBelief(mem, 'meat_raw', 'cook', 'fire');
    const conf = b ? b.confidence : 0;
    const exp = known ? 0.95 : 0.48;
    const cur = known ? 0.05 : curiosityScale * 1.35 + (intel * 0.02);
    pushCandidate({
      type: known ? 'craft' : 'experiment',
      recipeId: 'cooking',
      targetId: nearestFire.id,
      targetPos: { x: nearestFire.x, y: nearestFire.y },
      label: known ? 'Cook meat on fire' : 'Hold meat near fire',
      beliefKey: beliefKey('meat_raw', 'cook', 'fire'),
      needWeight: Math.max(0.32, urgencies.hunger * 1.15 + 0.18),
      expectedValue: exp,
      confidence: conf,
      curiosity: cur
    });
  }

  // 8. Forage nearby plants (good berries, bad berries, roots)
  for (const p of nearbyPlants) {
    if (!p.available) continue;
    const b = getBelief(mem, p.kind, 'eat', '-');
    const conf = b ? b.confidence : 0;
    // Unknown plants look tempting; bad berries become avoided once learned
    const exp = b ? b.avgOutcome : 0.42;
    const distPen = Math.max(0.55, 1 - p.dist * 0.035);
    const cur = b
      ? (b.avgOutcome < -0.15 ? 0 : curiosityScale * (1 - conf) * 0.35)
      : tuning.learning.curiosityUnknownBonus * (0.75 + intel * 0.04);
    pushCandidate({
      type: 'forage',
      targetId: p.id,
      plantKind: p.kind,
      targetPos: { x: p.x, y: p.y },
      label: `Forage ${tuning.plants[p.kind].visibleName}`,
      beliefKey: beliefKey(p.kind, 'eat', '-'),
      needWeight: Math.max(0.12, urgencies.hunger * 1.05),
      expectedValue: exp * distPen,
      confidence: conf,
      curiosity: cur
    });
  }

  // 9. Hunt nearby animals with current best weapon
  for (const a of nearbyAnimals) {
    if (!a.alive) continue;
    const def = tuning.animals[a.kind];
    const b = getBelief(mem, weapon, 'vs', a.kind);
    const conf = b ? b.confidence : 0;
    // Instinct prior: kill to eat (moderate optimism on unknown prey, cautious on large animals)
    const sizeCaution = def.hp > 50 ? 0.18 : 0.42;
    const exp = b ? b.avgOutcome : sizeCaution;
    const distPen = Math.max(0.5, 1 - a.dist * 0.035);
    const cur = b
      ? (b.avgOutcome < -0.25 ? 0 : curiosityScale * (1 - conf) * 0.55)
      : tuning.learning.curiosityUnknownBonus * 0.9 * (0.8 + intel * 0.04);
    // Want hide in cold climate if not wearing clothing
    const hideNeed = (!wearingClothing && def.hide > 0 && climateId === 'cold') ? 0.22 : 0;
    // Don't hunt if critically injured
    const healthGate = needs.health < 30 ? 0.35 : 1.0;
    pushCandidate({
      type: 'hunt',
      targetId: a.id,
      animalKind: a.kind,
      weapon,
      targetPos: { x: a.x, y: a.y },
      label: `Hunt ${def.label} (${weapon === 'barehanded' ? 'bare hands' : weapon})`,
      beliefKey: beliefKey(weapon, 'vs', a.kind),
      needWeight: (Math.max(0.18, urgencies.hunger * 1.15) + hideNeed) * healthGate,
      expectedValue: exp * distPen,
      confidence: conf,
      curiosity: cur * healthGate
    });
  }

  // 10. Craft or experiment with held items (spear, knife, fire, clothing)
  for (const recipeId of ['fire', 'clothing', 'spear', 'knife']) {
    const recipe = tuning.recipes[recipeId];
    if (!canSatisfyRecipe(recipe, inventory, nearFire)) continue;
    // Skip redundant items
    if (recipeId === 'spear' && (inventory.spear || 0) >= 1) continue;
    if (recipeId === 'knife' && (inventory.knife || 0) >= 1) continue;
    if (recipeId === 'clothing' && wearingClothing) continue;
    if (recipeId === 'fire' && nearestFire && nearestFire.dist < 5.5) continue;

    const known = hasDiscovery(mem, recipeId);
    const b = getBelief(mem, recipeId, 'craft', '-');
    const conf = b ? b.confidence : 0;

    let needW = 0.35;
    if (recipeId === 'fire') {
      needW = urgencies.temp * 1.3 + (climateId === 'cold' ? tuning.ai.coldFirePriorityBoost : (isNight ? 0.25 : 0.16));
    } else if (recipeId === 'clothing') {
      needW = urgencies.temp * 1.2 + (climateId === 'cold' ? tuning.ai.coldClothingPriorityBoost : 0.18);
    } else if (recipeId === 'spear') {
      needW = Math.max(0.32, urgencies.hunger * 0.9 + 0.22);
    } else if (recipeId === 'knife') {
      needW = 0.30 + ((inventory.hide || 0) > 0 ? 0.22 : 0);
    }

    const climateExpMult = recipe.category === 'warmth' ? climate.coldExperimentBoost : 1.0;
    const exp = known ? 0.92 : 0.52;
    const cur = known
      ? 0.04
      : Math.min(0.95, (curiosityScale * 1.15 + intel * 0.025) * climateExpMult);

    pushCandidate({
      type: known ? 'craft' : 'experiment',
      recipeId,
      targetPos: { x: pos.x, y: pos.y },
      label: known ? `Craft ${recipe.label}` : `Experiment: ${recipe.label}?`,
      beliefKey: beliefKey(recipeId, 'craft', '-'),
      needWeight: needW,
      expectedValue: exp,
      confidence: conf,
      curiosity: cur
    });
  }

  // 11. Gather ground materials (stone, stick, flint)
  const totalInv = Object.values(inventory).reduce((s, n) => s + n, 0);
  if (totalInv < tuning.sim.maxInventory) {
    for (const it of nearbyItems) {
      const held = inventory[it.kind] || 0;
      if (held >= 3) continue;
      let want = tuning.ai.gatherBonusWhenEmpty * (held === 0 ? 1.35 : 0.65);
      // Cold climate pushes gathering flint & sticks for fire
      if (climateId === 'cold' && (it.kind === 'flint' || it.kind === 'stick') && held < 2) {
        want += 0.35 + urgencies.temp * 0.50;
      } else if (isNight && (it.kind === 'flint' || it.kind === 'stick') && held < 1) {
        want += 0.22;
      }
      // Want stone & stick if no spear yet
      if ((inventory.spear || 0) === 0 && (it.kind === 'stone' || it.kind === 'stick') && held === 0) {
        want += 0.16;
      }
      const distPen = Math.max(0.55, 1 - it.dist * 0.035);
      pushCandidate({
        type: 'gather',
        targetId: it.id,
        itemKind: it.kind,
        targetPos: { x: it.x, y: it.y },
        label: `Pick up ${tuning.items[it.kind].label}`,
        beliefKey: beliefKey(it.kind, 'gather', '-'),
        needWeight: want,
        expectedValue: 0.72 * distPen,
        confidence: 0.4,
        curiosity: held === 0 ? curiosityScale * 0.45 : 0.05
      });
    }
  }

  // 12. Explore (always available fallback)
  pushCandidate({
    type: 'explore',
    label: 'Explore the clearing',
    beliefKey: 'instinct|explore|-',
    needWeight: 0.22,
    expectedValue: 0.45,
    confidence: 0.5,
    curiosity: curiosityScale * 0.35
  });

  candidates.sort((a, b) => b.total - a.total);
  // Goals abandoned because no safe route existed are on a short cooldown (set by sim.js).
  const cooldowns = inputs.goalCooldowns || null;
  const cooled = c => cooldowns && c.type !== 'flee' && cooldowns[goalKeyOf(c)] > inputs.tick;
  const chosen = candidates.find(c => !cooled(c)) || candidates.find(c => c.type === 'explore') || candidates[0];

  const trace = {
    tick,
    inputs: {
      needs: { ...needs },
      urgencies,
      climateId,
      isNight,
      weapon,
      wearingClothing,
      nearFire: Boolean(nearFire),
      perceivedCounts: {
        plants: nearbyPlants.length,
        items: nearbyItems.length,
        animals: nearbyAnimals.length
      }
    },
    candidates: candidates.slice(0, 8).map(c => ({
      type: c.type,
      label: c.label,
      beliefKey: c.beliefKey,
      needWeight: round3(c.needWeight),
      expectedValue: round3(c.expectedValue),
      confidence: round3(c.confidence),
      curiosity: round3(c.curiosity),
      total: round3(c.total)
    })),
    chosen: {
      type: chosen.type,
      label: chosen.label,
      total: round3(chosen.total)
    }
  };

  return { chosen, trace, candidates };
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}
