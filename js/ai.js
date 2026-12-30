// Pure utility AI scorer with curiosity bonus and decision trace logging.
// Structured so a future neuron/brain view can render inputs -> beliefs -> action scores,
// or swap this scorer for a tiny neural net without touching sim.js.

import { getBelief, beliefKey, hasDiscovery } from './memory.js';
import { camp2Candidates } from './camp2.js';
import { toolsCandidates } from './tools.js';
import { adjustHunt } from './planner.js';
import { filterStageCandidates } from './stages.js';
import { combatOn, chooseWeapon, assessFight } from './combat.js';
import { WEAR_TOOLS, bestTool } from './tools.js';
import { campHasWarmth as hasCampWarmth, fuelConfig, fuelWeight } from './fuel.js';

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
  if ((inventory.bow || 0) > 0 && ((inventory.arrow || 0) > 0 || (inventory.arrow_obsidian || 0) > 0)) return 'bow';
  for (const id of ['spear_iron', 'spear_obsidian', 'spear', 'axe_iron', 'axe_obsidian', 'axe', 'knife_obsidian', 'knife_iron', 'knife']) {
    if ((inventory[id] || 0) > 0) return id;
  }
  return 'barehanded';
}

export function canSatisfyRecipe(recipe, inventory, nearFire, hasCamp = false) {
  if (!recipe) return false;
  if (recipe.id === 'drying_rack') {
    if (recipe.requiresCamp && !hasCamp) return false;
    const sticks = (inventory.stick || 0) >= (recipe.inputs.stick || 3);
    const bind = (inventory.fibre || 0) >= (recipe.inputs.fibre || 2) || (inventory.string || 0) >= 1;
    return sticks && bind;
  }
  if (recipe.requiresNearFire && !nearFire) return false;
  if (recipe.requiresCamp && !hasCamp) return false;
  if ((recipe.category === 'delve' || recipe.id === 'carry_torch') && recipe.altInputs) {
    return [recipe.inputs, recipe.altInputs, ...(recipe.moreInputs || [])].some(o => hasInputs(o, inventory));
  }
  if (recipe.requiresTools) {
    for (const tool of recipe.requiresTools) if ((inventory[tool] || 0) <= 0) return false;
  }
  if (recipe.requiresTool) {
    if ((inventory[recipe.requiresTool] || 0) > 0 && hasInputs(recipe.inputs, inventory)) return true;
    if (recipe.altInputs && hasInputs(recipe.altInputs, inventory)) return true;
    return false;
  }
  return hasInputs(recipe.inputs, inventory);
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
    dayProgress = 0.5,
    climateId,
    currentBiome,
    ambientTempC,
    weather = 'clear',
    needs,
    stats,
    pos,
    inventory,
    wearingClothing,
    wetness = 0,
    camp = null,
    campFireLit = false,
    nearestWaterShore,
    nearestFire,
    nearFire,
    nearestTree = null,
    nearbyPlants,
    nearbyItems,
    nearbyAnimals
  } = inputs;

  const isCold = currentBiome === 'uplands' || (ambientTempC != null && ambientTempC <= 6) || climateId === 'cold';
  const climate = (tuning.biomes && tuning.biomes[currentBiome]) || tuning.climates[climateId] || tuning.climates.temperate;
  const urgencies = computeUrgencies(needs, isNight, tuning);
  const intel = stats.intelligence;
  const curiosityScale = tuning.learning.curiosityBase * (0.85 + intel * 0.05);
  const weapon = combatOn(tuning) ? chooseWeapon({ inventory, stats }, mem, tuning, { melee: true }) : bestHeldWeapon(inventory);
  const campCfg = tuning.camp;
  const isDusk = dayProgress >= (campCfg?.duskStartProgress ?? 0.70) || isNight;
  const campDist = camp ? Math.hypot(pos.x - camp.x, pos.y - camp.y) : Infinity;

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
    if (combatOn(tuning) && a.retreatingUntil > tick) continue;
    const fightBelief = getBelief(mem, weapon, 'vs', a.kind);
    let thinksCanWin = fightBelief && fightBelief.avgOutcome > 0.35 && fightBelief.confidence > 0.35 && needs.health > 50;
    if (combatOn(tuning) && def.behavior !== 'prey') {
      const D = tuning.combat.decision;
      const group = nearbyAnimals.filter(o => o.alive && !(o.retreatingUntil > tick)
        && tuning.animals[o.kind].attack > 0 && tuning.animals[o.kind].behavior !== 'prey'
        && o.dist <= D.packRadius);
      const ordered = [a, ...group.filter(o => o !== a)];
      const assessment = assessFight({ inventory, stats, needs }, mem, tuning, ordered);
      const passive = def.behavior === 'defensive' && a.state !== 'hunt' && a.state !== 'attack';
      thinksCanWin = assessment.fight && !passive;
      if (thinksCanWin && threatDist <= D.engageRadius) {
        pushCandidate({
          type: 'fight',
          targetId: a.id,
          targetPos: { x: a.x, y: a.y },
          label: 'Fight ' + def.label,
          beliefKey: beliefKey(weapon, 'vs', a.kind),
          needWeight: 1.1,
          expectedValue: 0.95,
          confidence: 0.7,
          curiosity: 0
        });
      }
    }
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

  // 3. Warm up by lit fire (or shelter in tent during rain/snow/cold)
  if (nearestFire && needs.temp < 56) {
    const b = getBelief(mem, 'fire', 'warm', '-');
    const distPen = Math.max(0.55, 1 - nearestFire.dist * 0.03);
    pushCandidate({
      type: 'warm',
      targetId: nearestFire.id,
      targetPos: { x: nearestFire.x, y: nearestFire.y },
      label: 'Warm by fire',
      beliefKey: beliefKey('fire', 'warm', '-'),
      needWeight: urgencies.temp * 1.35 + (isCold ? 0.14 : 0),
      expectedValue: (b ? Math.max(0.5, b.avgOutcome) : 0.85) * distPen,
      confidence: b ? b.confidence : 0.35,
      curiosity: b ? 0 : 0.1
    });
  } else if (camp && camp.tent && (needs.temp < 50 || ((weather === 'rain' || weather === 'snow') && wetness > 0.2))) {
    const dTent = Math.hypot(pos.x - camp.tent.x, pos.y - camp.tent.y);
    const distPen = Math.max(0.6, 1 - dTent * 0.025);
    pushCandidate({
      type: 'warm',
      targetPos: { x: camp.tent.x, y: camp.tent.y },
      label: 'Shelter in tent',
      beliefKey: beliefKey('camp', 'is', 'safe'),
      needWeight: urgencies.temp * 1.15 + (wetness > 0.2 ? 0.32 : 0) + (isCold ? 0.12 : 0),
      expectedValue: 0.82 * distPen,
      confidence: 0.6,
      curiosity: 0
    });
  }

  // 3b. Return to home camp at dusk, when tired, when cold, or when wet
  if (camp && campDist > (campCfg?.radius ?? 3.4) * 0.8) {
    const campB = getBelief(mem, 'camp', 'is', 'safe');
    const campSafeVal = campB ? Math.max(0.2, campB.avgOutcome) : 0.65;
    const campConf = campB ? campB.confidence : 0.25;
    const tiredPull = needs.sleep < (campCfg?.tiredSleepThreshold ?? 55) ? urgencies.sleep * 0.85 : 0;
    const campHasWarmth = hasCampWarmth(inputs, tuning);
    const fuelNeeded = Boolean(inputs.fuel?.suppressReturn);
    const coldPull = (campHasWarmth && needs.temp < (campCfg?.coldTempThreshold ?? 44)) ? urgencies.temp * 0.95 : 0;
    const duskPull = isDusk && !fuelNeeded ? 0.32 + (camp.tent ? 0.12 : 0) : 0;
    const wetPull = (camp.tent && (weather === 'rain' || weather === 'snow')) ? 0.28 : 0;
    const climatePull = isCold && (isDusk || needs.temp < 48) && !fuelNeeded ? (tuning.ai.coldCampPullBoost ?? 0.26) : 0;
    const pull = duskPull + tiredPull + coldPull + wetPull + climatePull;
    if (pull > 0.15) {
      const target = camp.tent || camp.bed || { x: camp.x, y: camp.y };
      pushCandidate({
        type: 'return_camp',
        targetPos: { x: target.x, y: target.y },
        label: 'Head back to camp',
        beliefKey: beliefKey('camp', 'is', 'safe'),
        needWeight: clamp01(pull * (0.75 + campConf * 0.45)),
        expectedValue: campSafeVal,
        confidence: campConf,
        curiosity: 0
      });
    }
  }

  // 4. Sleep (prefer tent > bed > camp > nearestFire > here)
  if (needs.sleep < 65 || (isNight && needs.sleep < 80)) {
    const sleepSpot = (camp && camp.tent)
      ? { x: camp.tent.x, y: camp.tent.y }
      : (camp && camp.bed)
        ? { x: camp.bed.x, y: camp.bed.y }
        : camp
          ? { x: camp.x, y: camp.y }
          : nearestFire
            ? { x: nearestFire.x, y: nearestFire.y }
            : { x: pos.x, y: pos.y };
    const restBonus = (camp?.tent ? 0.08 : 0) + (camp?.bed ? 0.08 : 0);
    pushCandidate({
      type: 'sleep',
      targetPos: sleepSpot,
      label: camp?.tent ? 'Sleep in tent' : (camp?.bed ? 'Sleep on bed' : 'Sleep'),
      beliefKey: 'instinct|sleep|-',
      needWeight: urgencies.sleep * 1.05 + restBonus,
      expectedValue: 0.85 + restBonus * 0.5,
      confidence: 0.8,
      curiosity: 0
    });
  }

  // 5. Rest if stamina low (prefer bed if close)
  if (needs.stamina < tuning.ai.staminaRestThreshold + 8) {
    const restSpot = (camp && camp.bed && Math.hypot(pos.x - camp.bed.x, pos.y - camp.bed.y) < 4.5)
      ? { x: camp.bed.x, y: camp.bed.y }
      : { x: pos.x, y: pos.y };
    pushCandidate({
      type: 'rest',
      targetPos: restSpot,
      label: 'Catch breath',
      beliefKey: 'instinct|rest|-',
      needWeight: urgencies.stamina * 0.9,
      expectedValue: 0.75,
      confidence: 0.8,
      curiosity: 0
    });
  }

  // 6. Eat carried food (cooked meat or raw meat)
  for (const foodKind of ['meat_dried', 'meat_cooked', 'fish_cooked', 'meat_raw', 'fish_raw']) {
    if ((inventory[foodKind] || 0) <= 0) continue;
    const b = getBelief(mem, foodKind, 'eat', '-');
    const exp = b ? b.avgOutcome : (foodKind === 'meat_cooked' || foodKind === 'meat_dried' ? 0.85 : 0.55);
    const conf = b ? b.confidence : 0.2;
    const cur = b ? curiosityScale * (1 - conf) * 0.4 : curiosityScale * 0.8;
    const holdForCook = (foodKind === 'meat_raw' || foodKind === 'fish_raw') && nearestFire && needs.hunger > 22 ? 0.72 : 1.0;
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
  if (((inventory.meat_raw || 0) > 0 || (inventory.fish_raw || 0) > 0) && nearestFire) {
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
    // Use spear for fish even if holding bow
    const useWeapon = (def.requiresSpear && (inventory.spear || 0) > 0) ? 'spear' : weapon;
    const b = getBelief(mem, useWeapon, 'vs', a.kind);
    const conf = b ? b.confidence : 0;
    const sizeCaution = def.hp > 50 ? 0.18 : (a.kind === 'chicken' ? 0.52 : 0.42);
    const exp = b ? b.avgOutcome : sizeCaution;
    const distPen = Math.max(0.5, 1 - a.dist * (useWeapon === 'bow' ? 0.02 : 0.035));
    const cur = b
      ? (b.avgOutcome < -0.25 ? 0 : curiosityScale * (1 - conf) * 0.55)
      : tuning.learning.curiosityUnknownBonus * 0.9 * (0.8 + intel * 0.04);
    const baseHideNeed = (def.hide > 0 && ((!wearingClothing && isCold) || (camp && !camp.tent && (inventory.hide || 0) < 2))) ? 0.22 : 0;
    const adj = adjustHunt(inputs, tuning, a, def, { hideNeed: baseHideNeed, foodNeed: Math.max(0.18, urgencies.hunger * 1.15), curiosity: cur });
    const hideNeed = adj.hideNeed;
    const featherNeed = (a.kind === 'chicken' && (inventory.feather || 0) < 2 && ((inventory.bow || 0) > 0 || hasDiscovery(mem, 'string'))) ? 0.22 : 0;
    const healthGate = needs.health < 30 ? 0.35 : 1.0;
    pushCandidate({
      type: 'hunt',
      targetId: a.id,
      animalKind: a.kind,
      weapon: useWeapon,
      targetPos: { x: a.x, y: a.y },
      label: `Hunt ${def.label} (${useWeapon === 'barehanded' ? 'bare hands' : useWeapon})`,
      beliefKey: beliefKey(useWeapon, 'vs', a.kind),
      needWeight: (adj.foodNeed + hideNeed + featherNeed) * healthGate,
      expectedValue: exp * distPen,
      confidence: conf,
      curiosity: adj.curiosity * healthGate,
      ...(adj.reduced ? { abundanceReduced: true } : {})
    });
  }

  // 10. Craft or experiment with held items
  const craftOrder = ['fire', 'tent', 'bed', 'clothing', 'string', 'bow', 'arrows', 'axe', 'spear', 'knife'];
  for (const recipeId of craftOrder) {
    const recipe = tuning.recipes[recipeId];
    if (!recipe) continue;
    if (!canSatisfyRecipe(recipe, inventory, nearFire, Boolean(camp))) continue;
    const minIntel = tuning.crafting?.minIntel?.[recipeId];
    if (minIntel !== undefined && intel < minIntel) continue;
    if (inputs.blockedCrafts && inputs.blockedCrafts.includes(recipeId)) continue;
    // Skip redundant items
    if (recipeId === 'spear' && bestTool(inventory, 'spear')) continue;
    if (recipeId === 'knife' && bestTool(inventory, 'knife')) continue;
    if (recipeId === 'bow' && (inventory.bow || 0) >= 1) continue;
    if (recipeId === 'axe' && bestTool(inventory, 'axe')) continue;
    if (recipeId === 'string' && (inventory.string || 0) >= 2) continue;
    const wallNeed = Boolean(camp && ((camp.walls?.length || 0) < 8));
    if (recipeId === 'arrows' && ((inventory.arrow || 0) >= 9 || (wallNeed && (inventory.fibre || 0) >= 1 && (inventory.stick || 0) <= 2 && (inventory.arrow || 0) >= 3) || ((inventory.flint || 0) <= 1 && !campFireLit && (isCold || needs.temp < 52)))) continue;
    if (recipeId === 'clothing' && wearingClothing) continue;
    if (recipeId === 'bed' && camp && camp.bed) continue;
    if (recipeId === 'tent' && camp && camp.tent) continue;
    const campDistNow = camp ? Math.hypot(pos.x - camp.x, pos.y - camp.y) : 999;
    const freezingFar = needs.temp < 26 && campDistNow > 8;
    if (recipeId === 'fire' && ((nearestFire && nearestFire.dist < 5.5) || (camp && campFireLit && !freezingFar))) continue;

    const known = hasDiscovery(mem, recipeId);
    const b = getBelief(mem, recipeId, 'craft', '-');
    const conf = b ? b.confidence : 0;

    let needW = 0.35;
    let targetPos = { x: pos.x, y: pos.y };
    let label = known ? `Craft ${recipe.label}` : `Experiment: ${recipe.label}?`;

    if (recipeId === 'fire') {
      needW = urgencies.temp * 1.3 + (isCold ? tuning.ai.coldFirePriorityBoost : (isNight ? 0.25 : 0.16));
      if (camp && !campFireLit && !freezingFar) {
        targetPos = { x: camp.x, y: camp.y };
        label = known ? 'Relight camp fire' : 'Relight fire at camp?';
        needW += 0.15;
      }
    } else if (recipeId === 'tent') {
      needW = urgencies.temp * 1.25 + (isCold ? (tuning.ai.coldTentPriorityBoost ?? 0.58) : 0.34) + (weather === 'rain' || weather === 'snow' ? 0.24 : 0);
      targetPos = { x: camp.x, y: camp.y };
      label = known ? 'Build Tent at camp' : 'Experiment: Tent?';
    } else if (recipeId === 'bed') {
      needW = urgencies.sleep * 0.8 + (isCold ? (tuning.ai.coldBedPriorityBoost ?? 0.28) : 0.32);
      targetPos = { x: camp.x, y: camp.y };
      label = known ? 'Build Hide Bed at camp' : 'Experiment: Hide Bed?';
    } else if (recipeId === 'clothing') {
      needW = urgencies.temp * 1.2 + (isCold ? tuning.ai.coldClothingPriorityBoost : 0.18);
    } else if (recipeId === 'string') {
      needW = ((inventory.bow || 0) === 0 || (inventory.axe || 0) === 0) ? 0.40 : 0.18;
    } else if (recipeId === 'bow') {
      needW = Math.max(0.38, urgencies.hunger * 0.8 + 0.24);
    } else if (recipeId === 'arrows') {
      needW = ((inventory.bow || 0) > 0 && (inventory.arrow || 0) < 3) ? 0.55 : 0.36;
    } else if (recipeId === 'axe') {
      needW = 0.38 + ((inventory.stick || 0) < 2 ? 0.14 : 0);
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

    // Prefer crafting at camp, or beside a fire, when one is reasonably close.
    let craftSpot = null;
    if (!recipe.requiresCamp && recipe.output !== 'fire_tile') {
      if (camp && Math.hypot(pos.x - camp.x, pos.y - camp.y) < 10) craftSpot = { x: camp.x, y: camp.y };
      else if (nearestFire && nearestFire.dist < 8) craftSpot = { x: nearestFire.x, y: nearestFire.y };
    }
    if (craftSpot) targetPos = craftSpot;

    const intelAttempt = 1 + (intel - 5) * (tuning.crafting?.intelAttemptSlope ?? 0.07);
    pushCandidate({
      type: known ? 'craft' : 'experiment',
      recipeId,
      targetPos,
      craftSpot,
      label,
      beliefKey: beliefKey(recipeId, 'craft', '-'),
      needWeight: needW,
      expectedValue: exp,
      confidence: conf,
      curiosity: Math.max(0.02, cur * Math.max(0.35, intelAttempt))
    });
  }

  // 10b. Chop tree with stone axe for sticks & fuel
  if (bestTool(inventory, 'axe') && nearestTree && (inventory.stick || 0) < (inputs.stage === 3 ? 6 : 4) && needs.stamina > 20) {
    const b = getBelief(mem, 'axe', 'chop', 'tree');
    const conf = b ? b.confidence : 0;
    const stickNeed = (inventory.stick || 0) < 2 ? 0.44 : 0.26;
    let coldFuel = (isCold || isNight) ? 0.16 : 0;
    if (inputs.fuel?.suppressReturn && camp && Math.hypot(nearestTree.x - camp.x, nearestTree.y - camp.y) <= fuelConfig(tuning).safeRadius) {
      coldFuel = Math.max(coldFuel, fuelWeight(tuning, needs) - stickNeed);
    }
    const distPen = Math.max(0.55, 1 - nearestTree.dist * 0.035);
    pushCandidate({
      type: 'chop',
      treeTx: nearestTree.tx,
      treeTy: nearestTree.ty,
      targetPos: { x: nearestTree.x, y: nearestTree.y },
      label: 'Chop tree (axe)',
      beliefKey: beliefKey('axe', 'chop', 'tree'),
      needWeight: stickNeed + coldFuel,
      expectedValue: (b ? Math.max(0.5, b.avgOutcome) : 0.72) * distPen,
      confidence: conf,
      curiosity: b ? 0.03 : curiosityScale * 0.7
    });
  }

  // 11. Gather ground materials (stone, stick, flint, recovered arrow, feather)
  const totalInv = Object.entries(inventory).reduce((s, [k, n]) => s + (['fat', 'fibre', 'log', 'meat_dried'].includes(k) ? 0 : n), 0);
  {
    for (const it of nearbyItems) {
      const wallsCount = camp?.walls?.length || 0;
      const wallsLeft = inputs.perimeterRemaining != null ? inputs.perimeterRemaining > 0 : wallsCount < 8;
      const needWalls = Boolean(camp && (wallsCount < 8 || ((inputs.stage ?? 0) >= 3 && wallsLeft)) && needs.sleep >= 35 && needs.hunger >= 35 && needs.thirst >= 35);
      if (it.kind === 'fibre' && (!camp || it.dist > (needWalls ? 6.5 : 3.6))) continue;
      const isEssentialFireMat = (it.kind === 'stick' || it.kind === 'flint') && (inventory[it.kind] || 0) < 2;
      if (totalInv >= tuning.sim.maxInventory && !isEssentialFireMat) continue;
      const held = inventory[it.kind] || 0;
      if (combatOn(tuning) && held > 0 && (WEAR_TOOLS.includes(it.kind) || tuning.combat.weapons[it.kind] || it.kind === 'waterskin')) continue;
      const cap = it.kind === 'arrow' ? 12 : (it.kind === 'fibre' ? 6 : (it.kind === 'stick' && needWalls ? 4 : 3));
      if (held >= cap) continue;
      let want = tuning.ai.gatherBonusWhenEmpty * (held === 0 ? 1.35 : 0.65);
      if (it.kind === 'arrow' && (inventory.bow || 0) > 0) {
        want += 0.35;
      }
      if (isCold && (it.kind === 'flint' || it.kind === 'stick') && held < 2) {
        want += 0.35 + urgencies.temp * 0.50;
      } else if (isNight && (it.kind === 'flint' || it.kind === 'stick') && held < 1) {
        want += 0.22;
      }
      if ((inventory.spear || 0) === 0 && (it.kind === 'stone' || it.kind === 'stick') && held === 0) {
        want += 0.16;
      }
      if (it.kind === 'fibre' && camp && held < 4) want += needWalls ? 0.24 : 0.06;
      if (it.kind === 'stick' && needWalls && held < 3) want += 0.24;
      const fuelItem = inputs.fuel?.suppressReturn && camp
        && (it.kind === 'stick' || (it.kind === 'flint' && !campFireLit && (inventory.flint || 0) < (tuning.recipes.fire?.inputs?.flint ?? 1)))
        && Math.hypot(it.x - camp.x, it.y - camp.y) <= fuelConfig(tuning).safeRadius;
      if (fuelItem) want = Math.max(want, fuelWeight(tuning, needs));
      const distPen = Math.max(0.55, 1 - it.dist * 0.035);
      pushCandidate({
        type: 'gather',
        targetId: it.id,
        itemKind: it.kind,
        targetPos: { x: it.x, y: it.y },
        label: `Pick up ${tuning.items[it.kind].label}`,
        beliefKey: beliefKey(it.kind, 'gather', '-'),
        ...(fuelItem ? { fuelRun: true } : {}),
        needWeight: want,
        expectedValue: 0.72 * distPen,
        confidence: 0.4,
        curiosity: held === 0 ? curiosityScale * 0.45 : 0.05
      });
    }
  }

  // 11b. Camp storage, torches, fences and walls
  if (!tuning.camp2?.disableAi) camp2Candidates(inputs, mem, tuning, pushCandidate);
  toolsCandidates(inputs, mem, tuning, pushCandidate);
  if ((inputs.stage || 1) >= 4 && inputs.delveAction) {
    pushCandidate({
      ...inputs.delveAction,
      needWeight: 0.65, expectedValue: 0.9, confidence: 0.7, curiosity: 0.08
    });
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

  const stageFiltered = filterStageCandidates(candidates, inputs, tuning);
  candidates.sort((a, b) => b.total - a.total);
  const cooldowns = inputs.goalCooldowns || null;
  const cooled = c => cooldowns && c.type !== 'flee' && cooldowns[goalKeyOf(c)] > inputs.tick;
  const chosen = candidates.find(c => !cooled(c)) || candidates.find(c => c.type === 'explore') || candidates[0];

  const trace = {
    tick,
    ...(inputs.stage ? { stage: inputs.stage, stageFiltered } : {}),
    inputs: {
      needs: { ...needs },
      urgencies,
      climateId,
      isNight,
      weapon,
      wearingClothing,
      nearFire: Boolean(nearFire),
      hasCamp: Boolean(camp),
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
