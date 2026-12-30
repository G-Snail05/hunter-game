// Belief memory: stores (subject, relation, object) beliefs with Beta-style confidence,
// running average outcomes, decay when unused (slowed by intelligence), discovery timeline,
// sighting (seen) flags, berry tasting state, and journal helper logic.

export function beliefKey(subject, relation, object = '-') {
  return `${subject}|${relation}|${object}`;
}

export function createMemory(tuning) {
  const mem = {
    beliefs: {},        // key -> belief record
    discoveries: {},    // id -> { id, label, tick, day }
    discoveryOrder: [], // ordered list of discovery records
    seen: {
      animals: {},      // kind -> first tick seen
      plants: {},       // kind -> first tick seen
      items: {},        // kind -> first tick seen
      places: {},       // placeKey -> first tick seen
      weather: {}       // weatherKey -> first tick seen
    },
    tastedBerries: { good: false, bad: false },
    k: tuning.learning.confidenceK
  };

  // Instincts: a few hard-coded priors at low confidence. Everything else starts unknown.
  const prior = tuning.learning.instinctPriorConfidence;
  seedInstinct(mem, 'water', 'drink', '-', 0.85, prior, 'Instinct: drink water when thirsty');
  seedInstinct(mem, 'animal', 'hunt', 'food', 0.45, prior, 'Instinct: kill to eat');
  seedInstinct(mem, 'predator', 'flee', 'pain', 0.70, prior, 'Instinct: flee pain');
  seedInstinct(mem, 'cold', 'avoid', 'warmth', 0.65, prior, 'Instinct: cold is bad');

  return mem;
}

function seedInstinct(mem, subject, relation, object, avgOutcome, confidence, note) {
  const key = beliefKey(subject, relation, object);
  mem.beliefs[key] = {
    key,
    subject,
    relation,
    object,
    trials: 0,
    successes: 0,
    avgOutcome,       // -1..+1
    confidence,       // 0..1
    lastSeenTick: 0,
    instinct: true,
    note
  };
}

export function markSeen(mem, category, id, tick = 0) {
  if (!mem || !mem.seen || !mem.seen[category]) return false;
  let newly = false;
  if (mem.seen[category][id] === undefined) {
    mem.seen[category][id] = tick;
    newly = true;
  }
  if (category === 'plants' && (id === 'berry_good' || id === 'berry_bad')) {
    if (mem.seen.plants.berry_mystery === undefined) {
      mem.seen.plants.berry_mystery = tick;
    }
  }
  return newly;
}

export function hasSeen(mem, category, id) {
  return Boolean(mem && mem.seen && mem.seen[category] && mem.seen[category][id] !== undefined);
}

export function markBerryTasted(mem, plantKind) {
  if (!mem || !mem.tastedBerries) return;
  if (plantKind === 'berry_good') mem.tastedBerries.good = true;
  if (plantKind === 'berry_bad') mem.tastedBerries.bad = true;
}

// Berry split rule:
// - Not sighted: single mystery unknown entry.
// - Sighted, not tasted: single shared plant_berry_mystery ("Red berries?").
// - After tasting: splits into sweet (berry_good) and, once tasted, bitter (berry_bad) with warning badge.
export function getBerryJournalEntries(mem) {
  const seenAny = hasSeen(mem, 'plants', 'berry_mystery') || hasSeen(mem, 'plants', 'berry_good') || hasSeen(mem, 'plants', 'berry_bad');
  const tastedGood = Boolean(mem?.tastedBerries?.good);
  const tastedBad = Boolean(mem?.tastedBerries?.bad);
  if (!tastedGood && !tastedBad) {
    if (!seenAny) {
      return [{ id: 'berry_mystery', state: 'unknown', label: '???', artKey: 'plant_berry_mystery_unknown', warning: false }];
    }
    return [{ id: 'berry_mystery', state: 'mystery', label: 'Red berries?', artKey: 'plant_berry_mystery', warning: false }];
  }
  const out = [
    {
      id: 'berry_good',
      state: tastedGood ? 'known' : 'seen',
      label: tastedGood ? 'Sweet Berries' : 'Red berries?',
      artKey: tastedGood ? 'plant_berry_good' : 'plant_berry_mystery',
      warning: false
    }
  ];
  if (tastedBad) {
    out.push({
      id: 'berry_bad',
      state: 'known',
      label: 'Bitter Berries',
      artKey: 'plant_berry_bad',
      warning: true
    });
  }
  return out;
}

// Knowledge pips follow current confidence: <0.25 -> 1, <0.45 -> 2, <0.72 -> 3, <0.86 -> 4, else 5.
export function confidenceToPips(confidence) {
  if (!confidence || confidence <= 0) return 0;
  if (confidence < 0.25) return 1;
  if (confidence < 0.45) return 2;
  if (confidence < 0.72) return 3;
  if (confidence < 0.86) return 4;
  return 5;
}

export function isBeliefFading(belief, tick, tuning) {
  if (!belief || belief.instinct || belief.trials <= 0 || belief.mastered) return false;
  const start = tuning?.learning?.decayStartTicks ?? 2200;
  return (tick - belief.lastSeenTick) > start;
}

// Three recipe states for the journal:
// - 'known': discovered
// - 'locked': idea is reachable/known-of (an ingredient or parent is seen) but a prerequisite is missing
// - 'unknown': not yet discovered or hinted
export function getRecipeState(recipeId, mem, inventory = {}, world = null) {
  if (recipeId === 'pickaxe_stone' && !hasDiscovery(mem, 'pickaxe_stone_found')) {
    return hasSeen(mem, 'places', 'cave_interior')
      ? { state: 'locked', missingPrereq: 'a Stone Pickaxe found in a cave' }
      : { state: 'unknown', missingPrereq: null };
  }
  if (hasDiscovery(mem, recipeId)) {
    return { state: 'known', missingPrereq: null };
  }
  const hasKnife = hasDiscovery(mem, 'knife') || (inventory.knife || 0) > 0;
  const hasFire = hasDiscovery(mem, 'fire') || Boolean(world && world.fires && world.fires.length > 0);
  const hasString = hasDiscovery(mem, 'string') || (inventory.string || 0) > 0;
  const hasCamp = Boolean(world && world.camp);
  const hasBow = hasDiscovery(mem, 'bow') || (inventory.bow || 0) > 0;

  if (recipeId === 'cooking') {
    if ((hasSeen(mem, 'items', 'meat_raw') || (inventory.meat_raw || 0) > 0) && !hasFire) {
      return { state: 'locked', missingPrereq: 'fire' };
    }
  } else if (recipeId === 'clothing') {
    if ((hasSeen(mem, 'items', 'hide') || (inventory.hide || 0) > 0) && !hasKnife && (inventory.hide || 0) < 2) {
      return { state: 'locked', missingPrereq: 'knife' };
    }
  } else if (recipeId === 'string') {
    if ((hasSeen(mem, 'items', 'hide') || (inventory.hide || 0) > 0) && !hasKnife) {
      return { state: 'locked', missingPrereq: 'knife' };
    }
  } else if (recipeId === 'bow') {
    if ((hasSeen(mem, 'items', 'stick') || (inventory.stick || 0) > 0) && !hasString) {
      return { state: 'locked', missingPrereq: 'string' };
    }
  } else if (recipeId === 'axe') {
    if ((hasSeen(mem, 'items', 'stone') || hasSeen(mem, 'items', 'stick')) && !hasString) {
      return { state: 'locked', missingPrereq: 'string' };
    }
  } else if (recipeId === 'arrows') {
    if (hasBow && !hasSeen(mem, 'items', 'feather') && (inventory.feather || 0) <= 0) {
      return { state: 'locked', missingPrereq: 'feather' };
    }
    if ((hasSeen(mem, 'items', 'feather') || (inventory.feather || 0) > 0) && !hasBow) {
      return { state: 'locked', missingPrereq: 'bow' };
    }
  } else if (recipeId === 'bed') {
    if ((hasSeen(mem, 'items', 'hide') || (inventory.hide || 0) > 0) && !hasCamp) {
      return { state: 'locked', missingPrereq: 'camp' };
    }
  } else if (recipeId === 'tent') {
    if ((hasSeen(mem, 'items', 'hide') || (inventory.hide || 0) > 0) && !hasCamp) {
      return { state: 'locked', missingPrereq: 'camp' };
    }
  }
  const knownItem = k => hasSeen(mem, 'items', k) || (inventory[k] || 0) > 0;
  const delveHints = {
    carry_torch: ['stick', null],
    fire_pit_coal: ['coal', null],
    furnace: ['iron_ore', null],
    iron_ingot: ['iron_ore', 'furnace'],
    anvil: ['iron_ingot', null],
    pickaxe_iron: ['iron_ingot', 'anvil'],
    knife_iron: ['iron_ingot', 'anvil'],
    axe_iron: ['iron_ingot', 'anvil'],
    hammer_iron: ['iron_ingot', 'anvil'],
    spear_tip_iron: ['iron_ingot', 'anvil'],
    spear_iron: ['spear_tip_iron', 'anvil'],
    obsidian_shards: ['obsidian', null],
    knife_obsidian: ['obsidian_shards', null],
    arrows_obsidian: ['obsidian_shards', null]
  };
  const hint = delveHints[recipeId];
  if (hint && knownItem(hint[0])) {
    if (recipeId === 'carry_torch') {
      if (!hasSeen(mem, 'places', 'cave_interior') && !hasSeen(mem, 'places', 'cave_mouth')) return { state: 'unknown', missingPrereq: null };
    }
    if (hint[1] && !world?.camp?.[hint[1]]) return { state: 'locked', missingPrereq: hint[1] };
    return { state: 'known', missingPrereq: null };
  }
  return { state: 'unknown', missingPrereq: null };
}

export function getBelief(mem, subject, relation, object = '-') {
  return mem.beliefs[beliefKey(subject, relation, object)] || null;
}

export function confidenceFromTrials(trials, k = 3.0) {
  if (trials <= 0) return 0;
  return trials / (trials + k);
}

export function recordObservation(mem, { subject, relation, object = '-', success, value, tick, intelligence = 5, tuning }) {
  const key = beliefKey(subject, relation, object);
  const k = tuning ? tuning.learning.confidenceK : mem.k;
  let b = mem.beliefs[key];
  const isNew = !b;
  if (!b) {
    b = {
      key,
      subject,
      relation,
      object,
      trials: 0,
      successes: 0,
      avgOutcome: 0,
      confidence: 0,
      lastSeenTick: tick,
      instinct: false,
      note: ''
    };
    mem.beliefs[key] = b;
  }
  const prevConfidence = b.confidence;
  const prevOutcome = b.avgOutcome;

  // Higher intelligence learns slightly faster (more weight on new evidence when trials are low)
  const intelFactor = 1 + Math.max(0, intelligence - 5) * 0.06;
  b.trials += 1;
  if (success) b.successes += 1;
  const alpha = Math.min(0.65, (1 / Math.min(b.trials, 6)) * intelFactor);
  b.avgOutcome = b.trials === 1
    ? clamp(value, -1, 1)
    : clamp(b.avgOutcome + alpha * (clamp(value, -1, 1) - b.avgOutcome), -1, 1);

  const effectiveTrials = b.trials * (0.9 + intelligence * 0.03);
  b.confidence = clamp(confidenceFromTrials(effectiveTrials, k), 0, 0.98);
  b.lastSeenTick = tick;
  b.instinct = false;

  // Rolling window of recent results, used to notice a mastered belief starting to fail.
  const window = tuning?.learning?.masteryRecentWindow ?? MASTERY_DEFAULTS.masteryRecentWindow;
  if (!Array.isArray(b.recent)) b.recent = [];
  b.recent.push(success ? 1 : 0);
  if (b.recent.length > window) b.recent.splice(0, b.recent.length - window);

  const masteryChange = updateMastery(mem, b, tick, intelligence, tuning);

  // Campfire talk (Lab only): a belief first heard from another hunter gets judged
  // the first time its owner tests it firsthand. No-op unless the belief is secondhand.
  if (b.secondhand && !b.secondhand.judged && !b.secondhand.queued && b.trials >= 1) {
    b.secondhand.queued = true;
    const claimed = b.secondhand.tellerOutcome ?? 0;
    const right = claimed < -0.1 ? !success : Boolean(success);
    if (!Array.isArray(mem.socialVerdicts)) mem.socialVerdicts = [];
    mem.socialVerdicts.push({ key: b.key, right });
  }

  return {
    belief: b,
    isNew,
    confidenceDelta: b.confidence - prevConfidence,
    outcomeDelta: b.avgOutcome - prevOutcome,
    masteryChange
  };
}

// ---------------------------------------------------------------------------
// Mastery: a belief proven by enough steady, successful trials locks at 100%
// confidence and stops fading. Thresholds live in tuning.learning.
// ---------------------------------------------------------------------------

export const MASTERY_DEFAULTS = {
  masteryMinTrials: 10,
  masteryMinSuccessRate: 0.9,
  masteryMinAvgOutcome: 0.2,
  masteryIntelTrialRelief: 0.25,
  masteryRecentWindow: 8,
  masteryRevokeSuccessRate: 0.6
};

function masterySetting(tuning, key) {
  const v = tuning?.learning?.[key];
  return typeof v === 'number' ? v : MASTERY_DEFAULTS[key];
}

export function beliefSuccessRate(b) {
  if (!b || !b.trials) return 0;
  return (b.successes || 0) / b.trials;
}

export function recentSuccessRate(b) {
  if (!b || !Array.isArray(b.recent) || !b.recent.length) return null;
  return b.recent.reduce((s, v) => s + v, 0) / b.recent.length;
}

// Trials needed before mastery. Light intelligence influence: each point of
// intelligence above 5 trims masteryIntelTrialRelief trials (never below 60% of the base).
export function masteryTrialsNeeded(tuning, intelligence = 5) {
  const base = masterySetting(tuning, 'masteryMinTrials');
  const relief = masterySetting(tuning, 'masteryIntelTrialRelief');
  const trimmed = base - Math.max(0, intelligence - 5) * relief;
  return Math.max(Math.ceil(base * 0.6), Math.ceil(trimmed));
}

export function isMastered(b) {
  return Boolean(b && b.mastered);
}

export function qualifiesForMastery(b, intelligence, tuning) {
  if (!b || b.instinct || !b.trials) return false;
  return b.trials >= masteryTrialsNeeded(tuning, intelligence)
    && beliefSuccessRate(b) >= masterySetting(tuning, 'masteryMinSuccessRate')
    && b.avgOutcome >= masterySetting(tuning, 'masteryMinAvgOutcome');
}

export function dayForTick(tick, tuning) {
  const dayLen = tuning?.sim?.dayLengthTicks || 1200;
  return Math.floor(0.25 + (tick || 0) / dayLen) + 1;
}

function queueMasteryEvent(mem, type, b, tick, day) {
  if (!Array.isArray(mem.masteryEvents)) mem.masteryEvents = [];
  mem.masteryEvents.push({ type, key: b.key, text: formatBelief(b), tick, day });
}

// Returns 'mastered', 'revoked' or null.
function updateMastery(mem, b, tick, intelligence, tuning) {
  const window = masterySetting(tuning, 'masteryRecentWindow');
  if (b.mastered) {
    b.confidence = 1;
    const recent = recentSuccessRate(b);
    const failingBadly = Array.isArray(b.recent) && b.recent.length >= window
      && recent < masterySetting(tuning, 'masteryRevokeSuccessRate');
    if (!failingBadly) return null;
    b.mastered = false;
    b.revokedAtTrial = b.trials;
    const k = tuning ? tuning.learning.confidenceK : mem.k;
    const effectiveTrials = b.trials * (0.9 + intelligence * 0.03);
    b.confidence = clamp(confidenceFromTrials(effectiveTrials, k), 0, 0.98);
    queueMasteryEvent(mem, 'revoked', b, tick, dayForTick(tick, tuning));
    return 'revoked';
  }
  // After a revocation it must prove itself again over a fresh window of trials.
  const recent = recentSuccessRate(b);
  if (b.revokedAtTrial !== undefined) {
    // Judge the fresh window only, so old failures don't block a belief that works again.
    if (b.trials - b.revokedAtTrial < window) return null;
    if (b.trials < masteryTrialsNeeded(tuning, intelligence)) return null;
    if (b.avgOutcome < masterySetting(tuning, 'masteryMinAvgOutcome')) return null;
  } else if (!qualifiesForMastery(b, intelligence, tuning)) {
    return null;
  }
  if (recent !== null && recent < masterySetting(tuning, 'masteryMinSuccessRate')) return null;
  b.mastered = true;
  b.masteredTick = tick;
  b.masteredDay = dayForTick(tick, tuning);
  b.confidence = 1;
  delete b.revokedAtTrial;
  queueMasteryEvent(mem, 'mastered', b, tick, b.masteredDay);
  return 'mastered';
}

// Drains queued mastery/revocation events (for journal log entries and records).
export function takeMasteryEvents(mem) {
  if (!mem || !Array.isArray(mem.masteryEvents) || !mem.masteryEvents.length) return [];
  const out = mem.masteryEvents;
  mem.masteryEvents = [];
  return out;
}

export function recordDiscovery(mem, id, label, tick, day) {
  if (mem.discoveries[id]) return false;
  const rec = { id, label, tick, day };
  mem.discoveries[id] = rec;
  mem.discoveryOrder.push(rec);
  return true;
}

export function hasDiscovery(mem, id) {
  return Boolean(mem.discoveries[id]);
}

export function decayMemory(mem, tick, intelligence, tuning) {
  const { decayStartTicks, decayPerDay, intelligenceDecayShield, minConfidenceFloor } = tuning.learning;
  const dayLen = tuning.sim.dayLengthTicks;
  const shield = Math.max(0.25, 1 - Math.max(0, intelligence - 3) * intelligenceDecayShield);
  const decayPerTick = (decayPerDay / dayLen) * shield;

  for (const b of Object.values(mem.beliefs)) {
    if (b.instinct || b.trials === 0) continue;
    if (b.mastered) { b.confidence = 1; continue; }
    const age = tick - b.lastSeenTick;
    if (age > decayStartTicks && b.confidence > minConfidenceFloor) {
      b.confidence = Math.max(minConfidenceFloor, b.confidence - decayPerTick);
    }
  }
}

export function confidenceLabel(conf) {
  if (conf >= 0.999) return 'mastered';
  if (conf >= 0.72) return 'sure';
  if (conf >= 0.45) return 'fairly sure';
  if (conf >= 0.25) return 'learning';
  return 'hunch';
}

export function outcomeLabel(b) {
  if (b.relation === 'eat') {
    if (b.avgOutcome >= 0.35) return 'good food';
    if (b.avgOutcome >= -0.1) return 'barely edible';
    return 'poisonous!';
  }
  if (b.relation === 'vs' || b.relation === 'hunt') {
    if (b.avgOutcome >= 0.35) return 'works';
    if (b.avgOutcome >= -0.1) return 'risky';
    return 'dangerous';
  }
  if (b.relation === 'craft' || b.relation === 'cook' || b.relation === 'chop') {
    return b.avgOutcome >= 0.2 ? 'works' : 'failed';
  }
  if (b.relation === 'is' && b.subject === 'camp') {
    return b.avgOutcome >= 0.2 ? 'safe' : (b.avgOutcome >= -0.15 ? 'uncertain' : 'deadly');
  }
  return b.avgOutcome >= 0.2 ? 'helps' : 'bad';
}

const PRETTY_NAMES = {
  berry_good: 'sweet berries',
  berry_bad: 'bitter berries',
  root: 'wild root',
  meat_raw: 'raw meat',
  meat_cooked: 'cooked meat',
  barehanded: 'bare hands',
  spear: 'spear',
  knife: 'stone knife',
  axe: 'stone axe',
  bow: 'bow',
  arrow: 'arrow',
  arrows: 'arrows',
  string: 'string',
  feather: 'feather',
  fire: 'fire',
  clothing: 'hide clothing',
  bed: 'hide bed',
  tent: 'tent',
  camp: 'camp',
  tree: 'tree',
  rabbit: 'rabbit',
  deer: 'deer',
  boar: 'boar',
  wolf: 'wolf',
  bear: 'bear',
  fish: 'fish',
  chicken: 'chicken'
};

export function prettyName(id) {
  return PRETTY_NAMES[id] || String(id).replace(/_/g, ' ');
}

export function formatBelief(b) {
  if (b.instinct && b.note) return b.note;
  const sub = prettyName(b.subject);
  const obj = b.object && b.object !== '-' ? prettyName(b.object) : '';
  const verdict = outcomeLabel(b);
  const seen = b.trials === 1 ? 'seen 1 time' : `seen ${b.trials} times`;
  if (b.relation === 'vs') {
    return `${sub} vs ${obj}: ${verdict} (${seen})`;
  }
  if (b.relation === 'eat') {
    return `eating ${sub}: ${verdict} (${seen})`;
  }
  if (b.relation === 'craft') {
    return `crafting ${sub}: ${verdict} (${seen})`;
  }
  if (b.relation === 'cook') {
    return `cooking ${sub} on fire: ${verdict} (${seen})`;
  }
  if (b.relation === 'hunt') {
    return `hunting ${obj}: ${verdict} (${seen})`;
  }
  if (b.relation === 'drink') {
    return `drinking ${sub}: ${verdict} (${seen})`;
  }
  if (b.relation === 'warm') {
    return `warming by ${sub}: ${verdict} (${seen})`;
  }
  if (b.relation === 'chop') {
    return `chopping ${obj} with ${sub}: ${verdict} (${seen})`;
  }
  if (b.relation === 'is') {
    return `${sub} is ${obj}: ${verdict} (${seen})`;
  }
  const phrase = obj ? `${sub} ${b.relation} ${obj}` : `${sub} ${b.relation}`;
  return `${phrase}: ${verdict} (${seen})`;
}

export function listLearnedBeliefs(mem) {
  return Object.values(mem.beliefs)
    .filter(b => !b.instinct && (b.trials > 0 || (b.secondhand && !b.secondhand.judged)))
    .sort((a, b) => b.confidence - a.confidence || b.lastSeenTick - a.lastSeenTick);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
