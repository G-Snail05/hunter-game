// Belief memory: stores (subject, relation, object) beliefs with Beta-style confidence,
// running average outcomes, decay when unused (slowed by intelligence), and a discovery timeline.

export function beliefKey(subject, relation, object = '-') {
  return `${subject}|${relation}|${object}`;
}

export function createMemory(tuning) {
  const mem = {
    beliefs: {},        // key -> belief record
    discoveries: {},    // id -> { id, label, tick, day }
    discoveryOrder: [], // ordered list of discovery records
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

  return {
    belief: b,
    isNew,
    confidenceDelta: b.confidence - prevConfidence,
    outcomeDelta: b.avgOutcome - prevOutcome
  };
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
    const age = tick - b.lastSeenTick;
    if (age > decayStartTicks && b.confidence > minConfidenceFloor) {
      b.confidence = Math.max(minConfidenceFloor, b.confidence - decayPerTick);
    }
  }
}

export function confidenceLabel(conf) {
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
  if (b.relation === 'craft' || b.relation === 'cook') {
    return b.avgOutcome >= 0.2 ? 'works' : 'failed';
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
  fire: 'fire',
  clothing: 'hide clothing',
  rabbit: 'rabbit',
  deer: 'deer',
  boar: 'boar',
  wolf: 'wolf',
  bear: 'bear',
  fish: 'fish'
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
  const phrase = obj ? `${sub} ${b.relation} ${obj}` : `${sub} ${b.relation}`;
  return `${phrase}: ${verdict} (${seen})`;
}

export function listLearnedBeliefs(mem) {
  return Object.values(mem.beliefs)
    .filter(b => !b.instinct && b.trials > 0)
    .sort((a, b) => b.confidence - a.confidence || b.trials - a.trials);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
