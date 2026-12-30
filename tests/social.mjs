import assert from 'node:assert/strict';
import { createSim, stepSim } from '../js/sim.js';
import { recordObservation, recordDiscovery, beliefKey } from '../js/memory.js';
import {
  socialConfig, chatPairs, agentSocialBlock, findLitCampFire, beliefDomain, shareBelief, shareRecipe,
  secondhandConfidence, getTrust, beliefShareCandidates, recipeShareCandidates, attemptShare,
  updateSocial, socialSummary, recipeBeliefKey
} from '../js/social.js';

// Build a Lab sim at night with a camp and a lit fire, both hunters beside it and content.
function nightCampSim(tuning, { seed = 3, biome = 'meadow' } = {}) {
  const sim = createSim({ seed, biome, tuning, enableEvents: false, mode: 'lab' });
  const w = sim.world;
  const spot = { x: Math.floor(w.spawn.x) + 0.5, y: Math.floor(w.spawn.y) + 0.5 };
  w.camp = { x: spot.x, y: spot.y, establishedDay: 1, nightsSurvived: 0 };
  w.fires.push({ id: 9999, x: spot.x, y: spot.y, ttl: 5000 });
  sim.isNight = true;
  sim.dayProgress = 0.9;
  sim.tick = 100;
  sim.agents.forEach((h, i) => {
    h.x = spot.x + (i === 0 ? -0.8 : 0.8);
    h.y = spot.y + 0.6;
    h.needs.hunger = 80; h.needs.thirst = 80; h.needs.temp = 60; h.needs.health = h.stats.maxHealth;
    h.action = { type: 'rest', label: 'Rest at camp' };
    h.fuelRun = null;
    h.caveIndex = null;
  });
  // Keep predators away from camp for the scenario.
  for (const a of w.animals) {
    const def = tuning.animals[a.kind];
    if (def && def.attack > 0 && def.behavior !== 'prey') { a.x = 1; a.y = 1; if (Math.hypot(a.x - spot.x, a.y - spot.y) < 10) a.alive = false; }
  }
  return sim;
}

function learn(sim, h, subject, relation, object, { n = 6, success = true, value = 0.8 } = {}) {
  let res;
  for (let i = 0; i < n; i++) {
    res = recordObservation(h.memory, { subject, relation, object, success, value, tick: sim.tick, intelligence: h.stats.intelligence, tuning: sim.tuning });
  }
  return res.belief;
}

export function registerSocialTests(test, tuning) {
  const S = socialConfig(tuning);

  test('Social: tuning.json has a social block with all numbers', () => {
    assert.ok(tuning.social, 'social block present');
    for (const k of ['shareChancePerEvening', 'recipeShareChance', 'chatRadius', 'minHunger', 'trustStart', 'trustRightDelta', 'trustWrongDelta', 'masteryBonus', 'baseSecondhandConfidence']) {
      assert.equal(typeof tuning.social[k], 'number', k);
    }
    assert.ok(tuning.social.recipeShareChance < tuning.social.shareChancePerEvening, 'recipes are rarer than beliefs');
  });

  test('Social: two content hunters by the lit fire at night can chat', () => {
    const sim = nightCampSim(tuning);
    assert.equal(chatPairs(sim).length, 1);
  });

  test('Social: share conditions block daytime, no fire, distance, needs, fuel runs and threats', () => {
    let sim = nightCampSim(tuning);
    sim.isNight = false;
    assert.equal(chatPairs(sim).length, 0, 'daytime');

    sim = nightCampSim(tuning);
    sim.world.fires.length = 0;
    assert.equal(chatPairs(sim).length, 0, 'no lit fire');

    sim = nightCampSim(tuning);
    sim.agents[1].x += S.chatRadius + 2;
    assert.equal(chatPairs(sim).length, 0, 'one hunter away from the fire');

    for (const [need, val, why] of [['hunger', S.minHunger - 5, 'hungry'], ['thirst', S.minThirst - 5, 'thirsty'], ['temp', S.minTemp - 5, 'cold']]) {
      sim = nightCampSim(tuning);
      sim.agents[0].needs[need] = val;
      assert.equal(chatPairs(sim).length, 0, why);
    }
    sim = nightCampSim(tuning);
    sim.agents[1].needs.health = sim.agents[1].stats.maxHealth * (S.minHealthFraction - 0.1);
    assert.equal(chatPairs(sim).length, 0, 'badly hurt');

    sim = nightCampSim(tuning);
    sim.agents[0].fuelRun = { phase: 'gather' };
    assert.equal(chatPairs(sim).length, 0, 'on a fuel run');

    sim = nightCampSim(tuning);
    sim.agents[1].action = { type: 'flee' };
    assert.equal(chatPairs(sim).length, 0, 'fleeing');

    sim = nightCampSim(tuning);
    const wolf = sim.world.animals.find(a => a.kind === 'wolf') || sim.world.animals.find(a => tuning.animals[a.kind]?.attack > 0 && tuning.animals[a.kind]?.behavior !== 'prey');
    assert.ok(wolf, 'a predator exists');
    wolf.alive = true; wolf.x = sim.world.camp.x + 2; wolf.y = sim.world.camp.y;
    wolf.retreatingUntil = 0; wolf.state = 'hunt';
    assert.equal(chatPairs(sim).length, 0, 'threat near camp');
  });

  test('Social: domains map belief subjects and relations', () => {
    assert.equal(beliefDomain({ subject: 'berry_good', relation: 'eat', object: '-' }), 'food');
    assert.equal(beliefDomain({ subject: 'spear', relation: 'vs', object: 'wolf' }), 'hunting');
    assert.equal(beliefDomain({ subject: 'spear', relation: 'craft', object: '-' }), 'crafting');
    assert.equal(beliefDomain({ subject: 'fire', relation: 'craft', object: '-' }), 'fire');
    assert.equal(beliefDomain({ subject: 'camp', relation: 'is', object: 'safe' }), 'fire');
    assert.equal(beliefDomain({ subject: 'iron_ore', relation: 'mine', object: '-' }), 'caves');
  });

  test('Social: a shared belief is secondhand, lower confidence than firsthand, with provenance', () => {
    const sim = nightCampSim(tuning);
    const [a, b] = sim.agents;
    const tb = learn(sim, a, 'berry_good', 'eat', '-');
    const e = shareBelief(sim, a, b, tb);
    assert.ok(e);
    const lb = b.memory.beliefs[tb.key];
    assert.equal(lb.trials, 0);
    assert.equal(lb.secondhand.fromName, a.name);
    assert.equal(lb.secondhand.domain, 'food');
    assert.equal(lb.secondhand.heardTick, sim.tick);
    assert.ok(lb.confidence < tb.confidence, 'secondhand starts below the teller firsthand confidence');
    assert.ok(lb.confidence <= S.maxSecondhandConfidence);
    assert.ok(sim.log.some(l => l.kind === 'social' && l.text.startsWith(a.name + ' told ' + b.name + ':') && /trust in foraging \d\.\d\d/.test(l.text)), 'log line');
  });

  test('Social: starting confidence scales with trust, teller mastery and teller confidence', () => {
    const base = secondhandConfidence({ trust: 0.5, tellerMastered: false, tellerConfidence: 0.6 }, S);
    assert.ok(secondhandConfidence({ trust: 0.8, tellerMastered: false, tellerConfidence: 0.6 }, S) > base, 'higher trust');
    assert.ok(secondhandConfidence({ trust: 0.2, tellerMastered: false, tellerConfidence: 0.6 }, S) < base, 'lower trust');
    assert.ok(secondhandConfidence({ trust: 0.5, tellerMastered: true, tellerConfidence: 0.6 }, S) > base, 'mastered teller');
    assert.ok(secondhandConfidence({ trust: 0.5, tellerMastered: false, tellerConfidence: 0.45 }, S) < base, 'less confident teller');

    // End to end: same tip, listener trusts the teller differently.
    const conf = (trust) => {
      const sim = nightCampSim(tuning);
      const [a, b] = sim.agents;
      const tb = learn(sim, a, 'root', 'eat', '-');
      b.trust = { [a.id]: { food: trust } };
      shareBelief(sim, a, b, tb);
      return b.memory.beliefs[tb.key].confidence;
    };
    assert.ok(conf(0.85) > conf(0.5) && conf(0.5) > conf(0.15), 'listener trust changes received confidence');
  });

  test('Social: never overwrites a belief the listener holds firmly, and picks what the listener lacks', () => {
    const sim = nightCampSim(tuning);
    const [a, b] = sim.agents;
    const tb = learn(sim, a, 'berry_good', 'eat', '-');
    const firm = learn(sim, b, 'berry_good', 'eat', '-', { n: 5, success: false, value: -0.7 });
    const before = firm.confidence;
    assert.equal(shareBelief(sim, a, b, tb), null);
    assert.equal(b.memory.beliefs[tb.key].confidence, before);
    assert.ok(!beliefShareCandidates(a, b, S).some(x => x.key === tb.key));
  });

  test('Social: firsthand trial overrides secondhand confidence and judges the tip (right raises trust)', () => {
    const sim = nightCampSim(tuning);
    const [a, b] = sim.agents;
    const tb = learn(sim, a, 'berry_good', 'eat', '-');
    shareBelief(sim, a, b, tb);
    const startTrust = getTrust(b, a.id, 'food', S);
    const lb = b.memory.beliefs[tb.key];
    const startConf = lb.confidence;
    recordObservation(b.memory, { subject: 'berry_good', relation: 'eat', object: '-', success: true, value: 0.8, tick: sim.tick + 1, intelligence: 5, tuning });
    assert.equal(lb.trials, 1);
    assert.ok(Math.abs(lb.avgOutcome - 0.8) < 1e-9, 'firsthand outcome replaces the heard one');
    updateSocial(sim);
    assert.equal(lb.secondhand.judged, true);
    assert.equal(lb.secondhand.verdict, 'right');
    assert.ok(getTrust(b, a.id, 'food', S) > startTrust, 'trust rose');
    assert.ok(sim.log.some(l => l.text.includes(a.name + "'s tip proved right")));
    void startConf;
  });

  test('Social: a wrong tip lowers trust in that teller and domain only', () => {
    const sim = nightCampSim(tuning);
    const [a, b] = sim.agents;
    const tb = learn(sim, a, 'mushroom', 'eat', '-');
    shareBelief(sim, a, b, tb);
    const startTrust = getTrust(b, a.id, 'food', S);
    const huntBefore = getTrust(b, a.id, 'hunting', S);
    recordObservation(b.memory, { subject: 'mushroom', relation: 'eat', object: '-', success: false, value: -0.8, tick: sim.tick + 1, intelligence: 5, tuning });
    updateSocial(sim);
    assert.equal(b.memory.beliefs[tb.key].secondhand.verdict, 'wrong');
    assert.ok(getTrust(b, a.id, 'food', S) < startTrust, 'trust fell');
    assert.equal(getTrust(b, a.id, 'hunting', S), huntBefore, 'other domains untouched');
    assert.ok(sim.log.some(l => l.text.includes(a.name + "'s tip proved wrong")));
  });

  test('Social: trust is nudged by the teller track record in the domain and stays clamped', () => {
    const mk = (good) => {
      const sim = nightCampSim(tuning);
      const [a, b] = sim.agents;
      for (const k of ['rabbit', 'deer', 'boar']) learn(sim, a, 'spear', 'vs', k, good ? { n: 8, success: true, value: 0.8 } : { n: 8, success: false, value: -0.5 });
      const tb = learn(sim, a, 'spear', 'vs', 'wolf', { n: 6, success: true, value: 0.7 });
      shareBelief(sim, a, b, tb);
      return getTrust(b, a.id, 'hunting', S);
    };
    assert.ok(mk(true) > mk(false), 'a successful hunter is trusted more on hunting tips');

    const sim = nightCampSim(tuning);
    const [a, b] = sim.agents;
    b.trust = { [a.id]: { food: S.trustMax } };
    const tb = learn(sim, a, 'berry_good', 'eat', '-');
    shareBelief(sim, a, b, tb);
    for (let i = 0; i < 3; i++) {
      b.memory.beliefs[tb.key].secondhand.judged = false;
      b.memory.socialVerdicts = [{ key: tb.key, right: true }];
      updateSocial(sim);
    }
    assert.ok(getTrust(b, a.id, 'food', S) <= S.trustMax);
  });

  test('Social: recipe shares need the teller to have discovered it and mastered the related belief', () => {
    const sim = nightCampSim(tuning);
    const [a, b] = sim.agents;
    recordDiscovery(a.memory, 'bow', 'Bow', sim.tick, sim.day);
    assert.equal(recipeShareCandidates(sim, a, b).length, 0, 'discovered but not mastered');
    const rb = a.memory.beliefs[recipeBeliefKey('bow')] || null;
    learn(sim, a, 'bow', 'craft', '-', { n: 14, success: true, value: 0.9 });
    assert.ok(a.memory.beliefs[recipeBeliefKey('bow')].mastered, 'related belief mastered');
    assert.equal(recipeShareCandidates(sim, a, b).length, 1, 'mastered recipe can be shared');
    recordDiscovery(b.memory, 'bow', 'Bow', sim.tick, sim.day);
    assert.equal(recipeShareCandidates(sim, a, b).length, 0, 'listener already knows it');
    void rb;
  });

  test('Social: recipe rarity gate, and a heard recipe is judged when the listener tries it', () => {
    const mk = () => {
      const sim = nightCampSim(tuning);
      const [a, b] = sim.agents;
      recordDiscovery(a.memory, 'bow', 'Bow', sim.tick, sim.day);
      learn(sim, a, 'bow', 'craft', '-', { n: 14, success: true, value: 0.9 });
      learn(sim, a, 'berry_good', 'eat', '-');
      return sim;
    };
    let sim = mk();
    sim.tuning = { ...tuning, social: { ...tuning.social, recipeShareChance: 1 } };
    let e = attemptShare(sim, sim.agents[0], sim.agents[1], 1);
    assert.equal(e.kind, 'recipe');
    const listener = sim.agents.find(h => h.id === e.listenerId);
    const teller = sim.agents.find(h => h.id === e.tellerId);
    assert.ok(listener.memory.discoveries.bow.heardFrom.name === teller.name);
    const seeded = listener.memory.beliefs[recipeBeliefKey('bow')];
    assert.equal(seeded.secondhand.recipe, 'bow');
    recordObservation(listener.memory, { subject: 'bow', relation: 'craft', object: '-', success: true, value: 0.9, tick: sim.tick + 5, intelligence: 5, tuning });
    updateSocial(sim);
    assert.equal(listener.memory.discoveries.bow.heardFrom.judged, true);
    assert.equal(socialSummary(sim).tipsRight, 1, 'recipe judged once');

    sim = mk();
    sim.tuning = { ...tuning, social: { ...tuning.social, recipeShareChance: 0 } };
    e = attemptShare(sim, sim.agents[0], sim.agents[1], 1);
    assert.equal(e.kind, 'belief', 'recipe chance 0 shares a belief instead');
  });

  test('Social: an evening shares at most once, and shares happen in Lab runs', () => {
    let shares = 0, eveningsWithShare = 0;
    for (const biome of ['meadow', 'woodland', 'shore', 'uplands']) {
      for (let seed = 1; seed <= 6; seed++) {
        const sim = createSim({ seed, biome, tuning, enableEvents: false, mode: 'lab' });
        for (let t = 0; t < 20000 && sim.agents.some(a => a.alive); t++) stepSim(sim);
        const list = sim.social?.shares || [];
        shares += list.length;
        const byEvening = new Map();
        for (const s of list) {
          const k = s.evening;
          byEvening.set(k, (byEvening.get(k) || 0) + 1);
        }
        for (const n of byEvening.values()) assert.ok(n <= 1, 'one share per evening');
        eveningsWithShare += byEvening.size;
      }
    }
    assert.ok(shares > 0, 'some shares happened');
    assert.equal(shares, eveningsWithShare);
  });

  test('Social: no sharing, trust or social state in normal single-hunter mode', () => {
    for (const biome of ['meadow', 'uplands']) {
      const sim = createSim({ seed: 1000, biome, tuning, enableEvents: false });
      for (let t = 0; t < 12000 && sim.human.alive; t++) stepSim(sim);
      assert.equal(sim.agents.length, 1);
      assert.equal(sim.social, undefined);
      assert.equal(sim.human.trust, undefined);
      assert.equal(sim.human.socializing, undefined);
      assert.ok(!sim.log.some(l => l.kind === 'social'));
      assert.ok(!Object.values(sim.memory.beliefs).some(b => b.secondhand));
      assert.equal(chatPairs(sim).length, 0);
    }
  });
}
