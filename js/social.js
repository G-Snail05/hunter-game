// Campfire talk: Lab / multi-agent only. At night, when two hunters are by the lit
// camp fire with their needs met and no threats near, they chat, and each evening
// there is a chance one shares a belief (rarely a crafting recipe) with the other.
// Listeners keep per-(teller, domain) trust, which scales how much they believe a
// shared tip and is updated when they later test that tip themselves.
// Every entry point returns immediately unless sim.agents.length > 1, and nothing
// here draws from sim.rng, so normal single-hunter mode is untouched.

import { isMultiAgent } from './coop.js';
import { beliefKey, recordDiscovery, hasDiscovery, formatBelief } from './memory.js';

export const SOCIAL_DEFAULTS = {
  enabled: true,
  shareChancePerEvening: 0.65,
  recipeShareChance: 0.15,
  chatRadius: 3.6,
  threatRadius: 7,
  minHunger: 40,
  minThirst: 40,
  minTemp: 36,
  minHealthFraction: 0.6,
  chatHoldTicks: 150,
  tellerMinConfidence: 0.45,
  listenerKnowsLittleConfidence: 0.35,
  firmConfidence: 0.6,
  firmTrials: 3,
  baseSecondhandConfidence: 0.8,
  masteryBonus: 1.3,
  minSecondhandConfidence: 0.05,
  maxSecondhandConfidence: 0.7,
  trustStart: 0.5,
  trustRightDelta: 0.08,
  trustWrongDelta: 0.1,
  trustTrackNudge: 0.05,
  trustMin: 0.05,
  trustMax: 0.95
};

export const DOMAIN_LABELS = {
  food: 'foraging',
  hunting: 'hunting',
  crafting: 'crafting',
  fire: 'fire & camp',
  caves: 'caves',
  other: 'other'
};

export function socialConfig(T) {
  return { ...SOCIAL_DEFAULTS, ...((T && T.social) || {}) };
}

export function socialActive(sim) {
  return Boolean(isMultiAgent(sim) && socialConfig(sim.tuning).enabled);
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Small deterministic hash, separate from sim.rng so the shared random stream
// (and every other system) is unaffected by social rolls.
function hashUnit(...parts) {
  let h = 2166136261;
  const s = parts.join('|');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const CAVE_WORDS = /(cave|delve|mine|mining|ore|obsidian|furnace|anvil|iron|coal|pickaxe|torch)/;

export function beliefDomain(b) {
  if (!b) return 'other';
  const rel = b.relation || '';
  const sub = String(b.subject || '');
  const obj = String(b.object || '');
  if (CAVE_WORDS.test(sub) || CAVE_WORDS.test(obj) || rel === 'mine' || rel === 'delve') return 'caves';
  if (rel === 'hunt' || rel === 'vs' || rel === 'flee' || rel === 'fight') return 'hunting';
  if (rel === 'cook' || rel === 'warm' || rel === 'fuel' || sub === 'camp' || sub === 'fire') return 'fire';
  if (rel === 'craft' || rel === 'chop') return 'crafting';
  if (rel === 'eat' || rel === 'drink' || rel === 'store' || rel === 'forage') return 'food';
  return 'other';
}

export function recipeDomain(recipeId) {
  if (CAVE_WORDS.test(String(recipeId))) return 'caves';
  if (recipeId === 'fire' || recipeId === 'cooking') return 'fire';
  return 'crafting';
}

export function recipeBeliefKey(recipeId) {
  return recipeId === 'cooking' ? beliefKey('meat_raw', 'cook', 'fire') : beliefKey(recipeId, 'craft', '-');
}

function ensureSocial(sim) {
  if (!sim.social) {
    sim.social = {
      evening: null,
      rolled: false,
      willShare: false,
      sharedThisEvening: false,
      togetherThisEvening: false,
      chat: null,
      shares: [],
      stats: {
        evenings: 0,
        eveningsTogether: 0,
        beliefShares: 0,
        recipeShares: 0,
        tipsRight: 0,
        tipsWrong: 0,
        chatTicks: 0
      }
    };
  }
  return sim.social;
}

// The evening a night belongs to: night runs from dayProgress 0.78 to 0.22 next day.
export function eveningKey(sim) {
  if (!sim.isNight) return null;
  return sim.dayProgress > 0.5 ? sim.day : sim.day - 1;
}

export function findLitCampFire(sim) {
  const c = sim.world.camp;
  if (!c) return null;
  const r = sim.tuning.camp?.relightRadius ?? 1.6;
  return (sim.world.fires || []).find(f => dist(f, c) <= r && (f.ttl === undefined || f.ttl > 0)) || null;
}

export function threatNearCamp(sim, radius) {
  const c = sim.world.camp;
  if (!c) return false;
  const T = sim.tuning;
  return (sim.world.animals || []).some(a => {
    if (!a.alive || a.retreatingUntil > sim.tick) return false;
    const def = T.animals[a.kind];
    if (!def || def.inWater || def.behavior === 'prey' || !(def.attack > 0)) return false;
    if (def.behavior === 'defensive' && a.state !== 'hunt' && a.state !== 'attack') return false;
    return dist(a, c) < radius || sim.agents.some(h => h.alive && dist(a, h) < radius * 0.7);
  });
}

// Why an agent cannot socialize right now (null = can).
export function agentSocialBlock(sim, h, fire, S = socialConfig(sim.tuning)) {
  if (!h || !h.alive) return 'dead';
  if (h.downed) return 'downed';
  if (h.caveIndex != null) return 'underground';
  if (!fire) return 'no lit fire';
  if (dist(h, fire) > S.chatRadius) return 'not by the fire';
  if (h.fuelRun) return 'on a fuel run';
  const t = h.action?.type;
  if (t === 'fight' || t === 'flee' || h.fleeing || h.action?.recover) return 'in danger';
  if (h.needs.hunger < S.minHunger) return 'hungry';
  if (h.needs.thirst < S.minThirst) return 'thirsty';
  if (h.needs.temp < S.minTemp) return 'cold';
  if (h.needs.health < (h.stats?.maxHealth ?? 100) * S.minHealthFraction) return 'hurt';
  return null;
}

// Pairs of agents who can chat at the fire right now.
export function chatPairs(sim) {
  if (!socialActive(sim) || !sim.isNight || !sim.world.camp) return [];
  const S = socialConfig(sim.tuning);
  const fire = findLitCampFire(sim);
  if (!fire) return [];
  if (threatNearCamp(sim, S.threatRadius)) return [];
  const ready = sim.agents.filter(h => agentSocialBlock(sim, h, fire, S) === null);
  const pairs = [];
  for (let i = 0; i < ready.length; i++) {
    for (let j = i + 1; j < ready.length; j++) pairs.push([ready[i], ready[j]]);
  }
  return pairs;
}

export function getTrust(listener, tellerId, domain, S = SOCIAL_DEFAULTS) {
  const v = listener?.trust?.[tellerId]?.[domain];
  return typeof v === 'number' ? v : (S.trustStart ?? 0.5);
}

// Being rescued: a solid trust boost toward the rescuer in every domain.
export function boostTrustAllDomains(listener, tellerId, delta, T = null) {
  const S = socialConfig(T);
  if (!listener || tellerId == null || !(delta > 0)) return;
  for (const d of Object.keys(DOMAIN_LABELS)) {
    setTrust(listener, tellerId, d, getTrust(listener, tellerId, d, S) + delta, S);
  }
}

function setTrust(listener, tellerId, domain, v, S) {
  if (!listener.trust) listener.trust = {};
  if (!listener.trust[tellerId]) listener.trust[tellerId] = {};
  listener.trust[tellerId][domain] = clamp(v, S.trustMin, S.trustMax);
  return listener.trust[tellerId][domain];
}

// How good the teller is in a domain: success rate across his own firsthand beliefs
// there, plus a bonus for mastered ones. 0.5 when he has no track record.
export function tellerDomainRecord(teller, domain) {
  let trials = 0, succ = 0, mastered = 0, n = 0;
  for (const b of Object.values(teller.memory?.beliefs || {})) {
    if (b.instinct || !(b.trials > 0) || beliefDomain(b) !== domain) continue;
    trials += b.trials;
    succ += b.successes || 0;
    if (b.mastered) mastered++;
    n++;
  }
  if (!trials) return { competence: 0.5, successRate: null, mastered: 0, beliefs: 0 };
  const successRate = succ / trials;
  const competence = clamp(successRate + 0.15 * (mastered / n), 0, 1);
  return { competence, successRate, mastered, beliefs: n };
}

// Starting confidence of a secondhand belief.
export function secondhandConfidence({ trust, tellerMastered, tellerConfidence }, S = SOCIAL_DEFAULTS) {
  const raw = S.baseSecondhandConfidence * trust * (tellerMastered ? S.masteryBonus : 1) * clamp(tellerConfidence, 0, 1);
  return clamp(raw, S.minSecondhandConfidence, S.maxSecondhandConfidence);
}

function listenerHoldsFirmly(lb, S) {
  if (!lb) return false;
  if (lb.mastered) return true;
  if (lb.trials > 0 && (lb.confidence >= S.firmConfidence || lb.trials >= S.firmTrials)) return true;
  return false;
}

function listenerKnowsLittle(lb, S) {
  if (!lb) return true;
  if (listenerHoldsFirmly(lb, S)) return false;
  // Firsthand experience always wins: never replace a belief the listener has tested himself.
  if (lb.trials > 0) return false;
  if (lb.secondhand) return lb.confidence < S.listenerKnowsLittleConfidence;
  return true; // instinct or unseen prior
}

export function beliefShareCandidates(teller, listener, S = SOCIAL_DEFAULTS) {
  const out = [];
  for (const b of Object.values(teller.memory?.beliefs || {})) {
    if (b.instinct || !(b.trials > 0)) continue;
    if (b.confidence < S.tellerMinConfidence) continue;
    const lb = listener.memory?.beliefs?.[b.key];
    if (!listenerKnowsLittle(lb, S)) continue;
    if (lb?.secondhand && lb.secondhand.fromId === teller.id && !(lb.trials > 0)) continue; // already told
    out.push(b);
  }
  out.sort((a, b) => (Number(Boolean(b.mastered)) - Number(Boolean(a.mastered))) || (b.confidence - a.confidence) || a.key.localeCompare(b.key));
  return out;
}

export function recipeShareCandidates(sim, teller, listener) {
  const recipes = sim.tuning.recipes || {};
  const out = [];
  for (const rec of teller.memory?.discoveryOrder || []) {
    if (!recipes[rec.id]) continue;
    if (hasDiscovery(listener.memory, rec.id)) continue;
    const rb = teller.memory.beliefs?.[recipeBeliefKey(rec.id)];
    if (!rb || !rb.mastered) continue;
    out.push({ id: rec.id, label: recipes[rec.id].label || rec.label, belief: rb });
  }
  return out;
}

function beliefText(b) {
  return formatBelief(b).replace(/ \(seen \d+ times?\)$/, '');
}

function fmtTrust(v) {
  return (Math.round(v * 100) / 100).toFixed(2);
}

function log(sim, text, kind) {
  sim.log.unshift({ tick: sim.tick, day: sim.day, text, kind });
  const limit = sim.tuning.sim?.logHistoryLimit ?? 80;
  if (sim.log.length > limit) sim.log.length = limit;
}

function nudgeTrustByRecord(listener, teller, domain, S) {
  const rec = tellerDomainRecord(teller, domain);
  const cur = getTrust(listener, teller.id, domain, S);
  return setTrust(listener, teller.id, domain, cur + S.trustTrackNudge * (rec.competence - 0.5) * 2, S);
}

export function shareBelief(sim, teller, listener, b) {
  const S = socialConfig(sim.tuning);
  const social = ensureSocial(sim);
  const domain = beliefDomain(b);
  const trust = nudgeTrustByRecord(listener, teller, domain, S);
  const conf = secondhandConfidence({ trust, tellerMastered: Boolean(b.mastered), tellerConfidence: b.confidence }, S);
  const mem = listener.memory;
  let lb = mem.beliefs[b.key];
  if (listenerHoldsFirmly(lb, S) || (lb && lb.trials > 0)) return null;
  if (!lb) {
    lb = { key: b.key, subject: b.subject, relation: b.relation, object: b.object, trials: 0, successes: 0, avgOutcome: 0, confidence: 0, lastSeenTick: sim.tick, instinct: false, note: '' };
    mem.beliefs[b.key] = lb;
  }
  lb.instinct = false;
  lb.trials = 0;
  lb.successes = 0;
  lb.avgOutcome = b.avgOutcome;
  lb.confidence = conf;
  lb.lastSeenTick = sim.tick;
  lb.secondhand = {
    fromId: teller.id,
    fromName: teller.name,
    domain,
    heardTick: sim.tick,
    heardDay: sim.day,
    tellerMastered: Boolean(b.mastered),
    tellerOutcome: b.avgOutcome,
    startConfidence: conf,
    judged: false
  };
  const text = beliefText(b);
  const entry = { kind: 'belief', key: b.key, tellerId: teller.id, listenerId: listener.id, domain, trust, confidence: conf, tick: sim.tick, day: sim.day, evening: eveningKey(sim), text };
  social.shares.push(entry);
  social.stats.beliefShares++;
  log(sim, teller.name + ' told ' + listener.name + ': ' + text + ' (trust in ' + DOMAIN_LABELS[domain] + ' ' + fmtTrust(trust) + ')', 'social');
  sim.popups.push({ x: teller.x, y: teller.y - 1.6, text: 'Shared a tip', color: '#c4b5fd', ttl: 30 });
  social.moment = { kind: 'share', tellerId: teller.id, listenerId: listener.id, tick: sim.tick };
  return entry;
}

export function shareRecipe(sim, teller, listener, rec) {
  const S = socialConfig(sim.tuning);
  const social = ensureSocial(sim);
  const domain = recipeDomain(rec.id);
  const trust = nudgeTrustByRecord(listener, teller, domain, S);
  const ok = recordDiscovery(listener.memory, rec.id, rec.label, sim.tick, sim.day);
  if (!ok) return null;
  listener.memory.discoveries[rec.id].heardFrom = { id: teller.id, name: teller.name, domain, judged: false };
  // Seed the related craft belief as a secondhand "this works" tip, so the listener's
  // first attempt at the recipe judges the teller (unless he already knows it firsthand).
  const rk = recipeBeliefKey(rec.id);
  const lb = listener.memory.beliefs[rk];
  if (!listenerHoldsFirmly(lb, S) && !(lb && lb.trials > 0)) {
    const tb = rec.belief;
    const conf = secondhandConfidence({ trust, tellerMastered: Boolean(tb.mastered), tellerConfidence: tb.confidence }, S);
    const nb = lb || { key: rk, subject: rk.split('|')[0], relation: rk.split('|')[1], object: rk.split('|')[2], successes: 0, note: '' };
    Object.assign(nb, {
      instinct: false, trials: 0, successes: 0, avgOutcome: Math.max(0.3, tb.avgOutcome), confidence: conf, lastSeenTick: sim.tick,
      secondhand: { fromId: teller.id, fromName: teller.name, domain, heardTick: sim.tick, heardDay: sim.day, tellerMastered: Boolean(tb.mastered), tellerOutcome: Math.max(0.3, tb.avgOutcome), startConfidence: conf, judged: false, recipe: rec.id }
    });
    listener.memory.beliefs[rk] = nb;
  }
  const entry = { kind: 'recipe', key: rec.id, tellerId: teller.id, listenerId: listener.id, domain, trust, tick: sim.tick, day: sim.day, text: rec.label };
  social.shares.push(entry);
  social.stats.recipeShares++;
  log(sim, teller.name + ' showed ' + listener.name + ' how to make ' + rec.label + ' (trust in ' + DOMAIN_LABELS[domain] + ' ' + fmtTrust(trust) + ')', 'social');
  sim.popups.push({ x: teller.x, y: teller.y - 1.6, text: 'Shared a recipe', color: '#fcd34d', ttl: 30 });
  social.moment = { kind: 'teach', tellerId: teller.id, listenerId: listener.id, tick: sim.tick };
  return entry;
}

// Try one share between a pair, choosing direction by who has something to tell.
export function attemptShare(sim, a, b, evening) {
  const S = socialConfig(sim.tuning);
  const wantRecipe = hashUnit(sim.seed, evening, a.id, b.id, 'recipe') < S.recipeShareChance;
  const dirs = hashUnit(sim.seed, evening, 'dir') < 0.5 ? [[a, b], [b, a]] : [[b, a], [a, b]];
  if (wantRecipe) {
    for (const [teller, listener] of dirs) {
      const recs = recipeShareCandidates(sim, teller, listener);
      if (recs.length) return shareRecipe(sim, teller, listener, recs[0]);
    }
  }
  for (const [teller, listener] of dirs) {
    const cands = beliefShareCandidates(teller, listener, S);
    if (cands.length) return shareBelief(sim, teller, listener, cands[0]);
  }
  return null;
}

function judge(sim, listener, prov, right, what) {
  ensureSocial(sim).react = { listenerId: listener.id, tellerId: prov.fromId, right, tick: sim.tick };
  const S = socialConfig(sim.tuning);
  const social = ensureSocial(sim);
  prov.judged = true;
  prov.verdict = right ? 'right' : 'wrong';
  prov.judgedTick = sim.tick;
  const teller = sim.agents.find(x => x.id === prov.fromId);
  let trust = getTrust(listener, prov.fromId, prov.domain, S);
  trust = setTrust(listener, prov.fromId, prov.domain, trust + (right ? S.trustRightDelta : -S.trustWrongDelta), S);
  if (teller) trust = nudgeTrustByRecord(listener, teller, prov.domain, S);
  if (right) social.stats.tipsRight++; else social.stats.tipsWrong++;
  log(sim, prov.fromName + "'s " + what + ' proved ' + (right ? 'right' : 'wrong') + ' (' + listener.name + "'s trust in " + DOMAIN_LABELS[prov.domain] + ' now ' + fmtTrust(trust) + ')', 'social');
}

// Called from recordObservation: if the observed belief was heard from someone and
// not yet tested firsthand, queue a verdict for the social system to apply.
function processVerdicts(sim) {
  for (const listener of sim.agents) {
    const mem = listener.memory;
    if (!mem || !Array.isArray(mem.socialVerdicts) || !mem.socialVerdicts.length) continue;
    const vs = mem.socialVerdicts;
    mem.socialVerdicts = [];
    for (const v of vs) {
      const b = mem.beliefs[v.key];
      const seededRecipe = b?.secondhand?.recipe || null;
      if (b?.secondhand && !b.secondhand.judged) judge(sim, listener, b.secondhand, v.right, seededRecipe ? 'recipe' : 'tip');
      // A heard recipe is proven when the listener succeeds or fails at the related craft.
      for (const d of Object.values(mem.discoveries || {})) {
        if (d.heardFrom && !d.heardFrom.judged && recipeBeliefKey(d.id) === v.key) {
          if (d.id !== seededRecipe) {
            judge(sim, listener, { ...d.heardFrom, fromId: d.heardFrom.id, fromName: d.heardFrom.name }, v.right, 'recipe');
          }
          d.heardFrom.judged = true;
          d.heardFrom.verdict = v.right ? 'right' : 'wrong';
        }
      }
    }
  }
}

function markChatting(sim, pairs) {
  const social = ensureSocial(sim);
  const S = socialConfig(sim.tuning);
  if (pairs.length) {
    const ids = new Set();
    for (const [a, b] of pairs) { ids.add(a.id); ids.add(b.id); }
    const startTick = social.chat && sim.tick <= social.chat.until ? social.chat.startTick : sim.tick;
    social.chat = { ids: [...ids], until: sim.tick + S.chatHoldTicks, startTick };
  }
  const chatting = Boolean(social.chat && sim.tick <= social.chat.until && sim.isNight);
  for (const h of sim.agents) {
    h.socializing = Boolean(chatting && social.chat.ids.includes(h.id) && h.alive && !h.fuelRun);
  }
  if (pairs.length) social.stats.chatTicks++;
  if (social.chat && sim.tick > social.chat.until) social.chat = null;
  assignSocialPoses(sim, chatting ? social.chat.ids : []);
}

// Visual/audio cue for each chatting hunter (read by render and audio only):
// talk/listen while chatting, give/receive when a belief is shared, teach when a
// recipe is shown, laugh or a doubtful emote when an earlier tip is proven.
export const SOCIAL_MOMENT_TICKS = 45;
export const SOCIAL_REACT_TICKS = 30;
function assignSocialPoses(sim, ids) {
  const social = sim.social;
  const group = ids.map(id => sim.agents.find(a => a.id === id)).filter(h => h && h.socializing);
  for (const h of sim.agents) {
    if (!group.includes(h) && h.socialPose) h.socialPose = null;
  }
  if (group.length < 2) {
    for (const h of group) h.socialPose = null;
    // A tip proven away from the fire still gets a small overhead emote.
    const rc = social.react;
    if (rc && sim.tick - rc.tick < SOCIAL_REACT_TICKS) {
      const l = sim.agents.find(a => a.id === rc.listenerId);
      if (l && l.alive) setPose(l, null, null, rc.tick, rc.right ? 'bond_up' : 'bond_down', rc.tick);
    }
    return;
  }
  group.sort((a, b) => a.x - b.x || a.id - b.id);
  const dirOf = (h, partner) => (partner.x >= h.x ? 'side' : 'left');
  const m = social.moment;
  const rc = social.react;
  const chat = social.chat;
  if (chat.startTick == null) chat.startTick = sim.tick;
  const momentActive = m && sim.tick - m.tick < SOCIAL_MOMENT_TICKS && group.some(h => h.id === m.tellerId) && group.some(h => h.id === m.listenerId);
  const reactActive = rc && sim.tick - rc.tick < SOCIAL_REACT_TICKS && group.some(h => h.id === rc.listenerId);
  // Talker alternates: the sharer talks first, otherwise the lower id.
  const talkerId = m && group.some(h => h.id === m.tellerId) ? m.tellerId : group[0].id;
  for (const h of group) {
    const partner = group.find(o => o.id !== h.id);
    const dir = dirOf(h, partner);
    if (momentActive) {
      if (m.kind === 'teach') {
        if (h.id === m.tellerId) setPose(h, 'teach', dir, m.tick, 'teach', m.tick);
        else setPose(h, 'listen', dir, m.tick, 'question', m.tick);
      } else {
        if (h.id === m.tellerId) setPose(h, 'give', dir, m.tick, 'share', m.tick);
        else setPose(h, 'receive', dir, m.tick, null, null);
      }
    } else if (reactActive) {
      if (h.id === rc.listenerId) setPose(h, rc.right ? 'laugh' : 'listen', dir, rc.tick, rc.right ? 'bond_up' : 'bond_down', rc.tick);
      else setPose(h, rc.right ? 'laugh' : 'talk', dir, rc.tick, null, null);
    } else {
      const turn = Math.floor((sim.tick - chat.startTick) / 120) % 2;
      const talks = (h.id === talkerId) === (turn === 0);
      const start = chat.startTick + Math.floor((sim.tick - chat.startTick) / 120) * 120;
      setPose(h, talks ? 'talk' : 'listen', dir, start, talks ? 'talk' : null, start);
    }
  }
}

function setPose(h, action, dir, startTick, emote, emoteTick) {
  const prev = h.socialPose;
  const same = prev && prev.action === action && prev.startTick === startTick && prev.emote === emote && prev.emoteTick === emoteTick;
  if (same) { prev.dir = dir; return; }
  h.socialPose = { action, dir, startTick, emote, emoteTick };
}

// Once per tick, after all agents have acted.
export function updateSocial(sim) {
  if (!socialActive(sim)) return;
  const social = ensureSocial(sim);
  processVerdicts(sim);

  const ev = eveningKey(sim);
  if (ev === null) {
    if (social.chat) social.chat = null;
    for (const h of sim.agents) { if (h.socializing) h.socializing = false; if (h.socialPose) h.socialPose = null; }
    return;
  }
  if (social.evening !== ev) {
    social.evening = ev;
    social.rolled = false;
    social.willShare = false;
    social.sharedThisEvening = false;
    social.togetherThisEvening = false;
    social.stats.evenings++;
  }

  const pairs = chatPairs(sim);
  markChatting(sim, pairs);
  if (!pairs.length) return;
  if (!social.togetherThisEvening) {
    social.togetherThisEvening = true;
    social.stats.eveningsTogether++;
  }
  const S = socialConfig(sim.tuning);
  if (!social.rolled) {
    social.rolled = true;
    social.willShare = hashUnit(sim.seed, ev, 'share') < S.shareChancePerEvening;
  }
  if (!social.willShare || social.sharedThisEvening) return;
  const [a, b] = pairs[0];
  // If nothing is worth telling yet, they may find a topic later tonight.
  if (attemptShare(sim, a, b, ev)) social.sharedThisEvening = true;
}

export function socialSummary(sim) {
  if (!sim.social) return null;
  const st = sim.social.stats;
  const trusts = [];
  for (const listener of sim.agents) {
    for (const byTeller of Object.values(listener.trust || {})) {
      for (const v of Object.values(byTeller)) trusts.push(v);
    }
  }
  return {
    ...st,
    shares: st.beliefShares + st.recipeShares,
    avgFinalTrust: trusts.length ? trusts.reduce((s, v) => s + v, 0) / trusts.length : null,
    trustEntries: trusts.length
  };
}
