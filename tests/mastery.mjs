// Tests for belief mastery and the permanent Need Records store.
import assert from 'node:assert/strict';
import {
  createMemory, recordObservation, decayMemory, getBelief, isBeliefFading,
  takeMasteryEvents, masteryTrialsNeeded, confidenceLabel
} from '../js/memory.js';
import { createSim, stepSim } from '../js/sim.js';
import {
  RECORDS_KEY, emptyRecords, loadRecords, saveRecords, applyMasteredBelief, applyRun,
  removeBeliefFromRecords, createRecordsTracker, needsForBelief, renderRecordsHtml, BEST_RUNS_LIMIT
} from '../js/records.js';

function mockStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem(k) { return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
    setItem(k, v) { data[k] = String(v); },
    removeItem(k) { delete data[k]; }
  };
}

const throwingStorage = {
  getItem() { throw new Error('blocked'); },
  setItem() { throw new Error('quota'); }
};

function feed(mem, tuning, n, { subject = 'meat_cooked', relation = 'eat', object = '-', success = true, value = 0.95, intelligence = 5, startTick = 0 } = {}) {
  let res;
  for (let i = 0; i < n; i++) {
    res = recordObservation(mem, { subject, relation, object, success, value, tick: startTick + i * 10, intelligence, tuning });
  }
  return res;
}

export function registerMasteryTests(test, tuning) {
  test('Mastery: a proven belief reaches 100% confidence and logs a mastery event', () => {
    const mem = createMemory(tuning);
    feed(mem, tuning, 9);
    let b = getBelief(mem, 'meat_cooked', 'eat');
    assert.equal(b.mastered, undefined, 'not mastered before enough trials');
    assert.ok(b.confidence <= 0.98);
    feed(mem, tuning, 1, { startTick: 90 });
    b = getBelief(mem, 'meat_cooked', 'eat');
    assert.equal(b.mastered, true);
    assert.equal(b.confidence, 1);
    assert.equal(Math.round(b.confidence * 100), 100);
    assert.equal(confidenceLabel(b.confidence), 'mastered');
    const events = takeMasteryEvents(mem);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'mastered');
    assert.equal(events[0].key, 'meat_cooked|eat|-');
    assert.equal(takeMasteryEvents(mem).length, 0, 'events drain once');
  });

  test('Mastery: needs a high success rate and a positive outcome', () => {
    const mem = createMemory(tuning);
    // 12 trials, 9 successes = 75%: not mastered.
    for (let i = 0; i < 12; i++) {
      recordObservation(mem, { subject: 'spear', relation: 'vs', object: 'rabbit', success: i % 4 !== 0, value: i % 4 !== 0 ? 0.8 : -0.18, tick: i * 10, intelligence: 5, tuning });
    }
    assert.ok(!getBelief(mem, 'spear', 'vs', 'rabbit').mastered);
    // Always succeeds but barely helps (avg outcome below 0.2): not mastered.
    feed(mem, tuning, 14, { subject: 'root', value: 0.1 });
    assert.ok(!getBelief(mem, 'root', 'eat').mastered);
    // Bad berries never get mastered.
    feed(mem, tuning, 14, { subject: 'berry_bad', success: false, value: -0.85 });
    assert.ok(!getBelief(mem, 'berry_bad', 'eat').mastered);
  });

  test('Mastery: mastered beliefs do not decay or show as fading', () => {
    const mem = createMemory(tuning);
    feed(mem, tuning, 12, { subject: 'water', relation: 'drink' });
    feed(mem, tuning, 4, { subject: 'berry_good' });
    const water = getBelief(mem, 'water', 'drink');
    const berry = getBelief(mem, 'berry_good', 'eat');
    assert.equal(water.mastered, true);
    const berryBefore = berry.confidence;
    const farTick = tuning.learning.decayStartTicks + tuning.sim.dayLengthTicks * 20;
    for (let t = 0; t < 5000; t++) decayMemory(mem, farTick + t, 3, tuning);
    assert.equal(water.confidence, 1);
    assert.equal(isBeliefFading(water, farTick + 5000, tuning), false);
    assert.ok(berry.confidence < berryBefore, 'unmastered belief still decays');
    // Another success keeps it at 100%.
    feed(mem, tuning, 1, { subject: 'water', relation: 'drink', startTick: farTick + 6000 });
    assert.equal(getBelief(mem, 'water', 'drink').confidence, 1);
  });

  test('Mastery: revoked only when recent trials fail badly, then can be re-earned', () => {
    const mem = createMemory(tuning);
    feed(mem, tuning, 12);
    const b = getBelief(mem, 'meat_cooked', 'eat');
    assert.equal(b.mastered, true);
    takeMasteryEvents(mem);
    // Two failures out of the last 8 (75%) is not "failing badly".
    feed(mem, tuning, 2, { success: false, value: -0.3, startTick: 200 });
    assert.equal(b.mastered, true);
    assert.equal(b.confidence, 1);
    // Two more failures: 4 of last 8 failed (50% < 0.6) -> revoked.
    feed(mem, tuning, 2, { success: false, value: -0.3, startTick: 230 });
    assert.equal(b.mastered, false);
    assert.ok(b.confidence <= 0.98);
    const ev = takeMasteryEvents(mem);
    assert.equal(ev.length, 1);
    assert.equal(ev[0].type, 'revoked');
    // Not re-mastered straight away even if the next try works.
    feed(mem, tuning, 3, { startTick: 300 });
    assert.equal(b.mastered, false);
    // After a fresh window of successes it is mastered again.
    feed(mem, tuning, 6, { startTick: 340 });
    assert.equal(b.mastered, true);
    assert.equal(b.confidence, 1);
  });

  test('Mastery: intelligence lightly lowers the trials needed', () => {
    assert.equal(masteryTrialsNeeded(tuning, 5), 10);
    assert.equal(masteryTrialsNeeded(tuning, 3), 10);
    assert.equal(masteryTrialsNeeded(tuning, 9), 9);
    assert.ok(masteryTrialsNeeded(tuning, 30) >= 6);
    const mem = createMemory(tuning);
    feed(mem, tuning, 9, { intelligence: 9 });
    assert.equal(getBelief(mem, 'meat_cooked', 'eat').mastered, true);
  });

  test('Mastery: in a real run cooked meat or water reaches 100%, and survival is unaffected by records', () => {
    let masteredSeen = 0;
    for (const seed of [1000, 1037, 1074, 1111]) {
      const sim = createSim({ seed, biome: 'meadow', tuning, enableEvents: false });
      for (let t = 0; t < tuning.sim.dayLengthTicks * 30 && sim.human.alive; t++) stepSim(sim);
      for (const b of Object.values(sim.memory.beliefs)) {
        if (b.mastered) {
          masteredSeen++;
          assert.equal(b.confidence, 1);
        } else {
          assert.ok(b.confidence <= 0.98);
        }
      }
    }
    assert.ok(masteredSeen > 0, 'at least one belief gets mastered across sample runs');
  });

  test('Records: maps beliefs to needs', () => {
    assert.deepEqual(needsForBelief({ subject: 'meat_cooked', relation: 'eat', object: '-' }), ['hunger']);
    assert.deepEqual(needsForBelief({ subject: 'water', relation: 'drink', object: '-' }), ['thirst']);
    assert.deepEqual(needsForBelief({ subject: 'fire', relation: 'warm', object: '-' }), ['warmth']);
    assert.deepEqual(needsForBelief({ subject: 'bed', relation: 'craft', object: '-' }), ['sleep']);
    assert.deepEqual(needsForBelief({ subject: 'spear', relation: 'vs', object: 'wolf' }), []);
  });

  test('Records: stores and loads from localStorage, safe when storage is missing or broken', () => {
    const st = mockStorage();
    assert.deepEqual(loadRecords(st), emptyRecords());
    const rec = emptyRecords();
    rec.runs.push({ runId: 'a', seed: 1, biome: 'meadow', daysSurvived: 3 });
    assert.equal(saveRecords(rec, st), true);
    assert.ok(st.data[RECORDS_KEY]);
    assert.equal(loadRecords(st).runs.length, 1);
    assert.deepEqual(loadRecords(null), emptyRecords());
    assert.deepEqual(loadRecords(throwingStorage), emptyRecords());
    assert.equal(saveRecords(rec, throwingStorage), false);
    assert.equal(saveRecords(rec, null), false);
    assert.deepEqual(loadRecords(mockStorage({ [RECORDS_KEY]: '{not json' })), emptyRecords());
    assert.deepEqual(loadRecords(mockStorage({ [RECORDS_KEY]: JSON.stringify({ version: 99, runs: [1] }) })), emptyRecords());
  });

  test('Records: best proven fix per need updates only when a better mastered fix arrives', () => {
    const mk = (key, avgOutcome, successRate = 1, mastered = true) => {
      const [subject, relation, object] = key.split('|');
      return { key, subject, relation, object, trials: 12, successes: Math.round(12 * successRate), avgOutcome, mastered, masteredDay: 4 };
    };
    let rec = emptyRecords();
    let res = applyMasteredBelief(rec, mk('meat_raw|eat|-', 0.6), { day: 3, seed: 1000, biome: 'meadow' });
    rec = res.records;
    assert.equal(res.changed, true);
    assert.equal(rec.needs.hunger.best.key, 'meat_raw|eat|-');
    assert.equal(rec.needs.hunger.best.day, 3);
    assert.equal(rec.needs.hunger.best.seed, 1000);
    assert.equal(rec.needs.hunger.best.biome, 'meadow');

    res = applyMasteredBelief(rec, mk('berry_good|eat|-', 0.5), { day: 5, seed: 2, biome: 'shore' });
    rec = res.records;
    assert.equal(rec.needs.hunger.best.key, 'meat_raw|eat|-', 'worse fix does not replace the best');

    res = applyMasteredBelief(rec, mk('meat_cooked|eat|-', 0.95), { day: 6, seed: 3, biome: 'woodland' });
    rec = res.records;
    assert.equal(rec.needs.hunger.best.key, 'meat_cooked|eat|-');
    assert.equal(rec.needs.hunger.best.avgOutcome, 0.95);
    assert.ok(rec.needs.hunger.others.some(o => o.key === 'meat_raw|eat|-'));

    // Not mastered -> ignored.
    res = applyMasteredBelief(rec, mk('fish_cooked|eat|-', 0.99, 1, false), { day: 7 });
    assert.equal(res.records.needs.hunger.best.key, 'meat_cooked|eat|-');

    // Tie on outcome: higher success rate wins.
    rec = emptyRecords();
    rec = applyMasteredBelief(rec, mk('water|drink|-', 0.9, 0.9)).records;
    rec = applyMasteredBelief(rec, { ...mk('water|drink|-', 0.9, 1) }).records;
    assert.equal(rec.needs.thirst.best.successRate, 1);

    // Revoked mastery removes the fix.
    rec = applyMasteredBelief(rec, mk('meat_cooked|eat|-', 0.95)).records;
    res = removeBeliefFromRecords(rec, 'meat_cooked|eat|-');
    assert.equal(res.changed, true);
    assert.equal(res.records.needs.hunger, undefined);
  });

  test('Records: keeps a short list of the best runs, updating the same run in place', () => {
    let rec = emptyRecords();
    for (let i = 0; i < 7; i++) rec = applyRun(rec, { runId: 'r' + i, seed: i, biome: 'meadow', daysSurvived: i + 1 }).records;
    assert.equal(rec.runs.length, BEST_RUNS_LIMIT);
    assert.deepEqual(rec.runs.map(r => r.daysSurvived), [7, 6, 5, 4, 3]);
    rec = applyRun(rec, { runId: 'r6', seed: 6, biome: 'meadow', daysSurvived: 12, ended: true }).records;
    assert.equal(rec.runs.length, BEST_RUNS_LIMIT);
    assert.equal(rec.runs[0].daysSurvived, 12);
    assert.equal(rec.runs.filter(r => r.runId === 'r6').length, 1);
  });

  test('Records: tracker records mastered fixes and runs, and never changes the simulation', () => {
    // Try a few seeds so the test does not depend on one character surviving long enough.
    let st, sim, logged = 0, seed = 1000;
    for (let i = 0; i < 12; i++) {
      seed = 1000 + i * 37;
      st = mockStorage();
      const tracker = createRecordsTracker({ storage: st });
      sim = createSim({ seed, biome: 'meadow', tuning, enableEvents: false });
      const ref = createSim({ seed, biome: 'meadow', tuning, enableEvents: false });
      logged = 0;
      for (let t = 0; t < tuning.sim.dayLengthTicks * 12 && sim.human.alive; t++) {
        stepSim(sim);
        stepSim(ref);
        logged += tracker.sync(sim).events.length;
      }
      tracker.sync(sim);
      // Same trajectory as a sim that was never tracked.
      assert.equal(sim.tick, ref.tick);
      assert.equal(sim.human.alive, ref.human.alive);
      assert.deepEqual(sim.human.needs, ref.human.needs);
      assert.equal(JSON.stringify(sim.memory.beliefs), JSON.stringify(ref.memory.beliefs));
      if (Object.values(sim.memory.beliefs).some(b => b.mastered)) break;
    }
    const rec = loadRecords(st);
    const mastered = Object.values(sim.memory.beliefs).filter(b => b.mastered);
    assert.ok(mastered.length > 0, 'run mastered something');
    assert.ok(logged > 0);
    const recordedKeys = Object.values(rec.needs).flatMap(s => [s.best, ...(s.others || [])]).filter(Boolean).map(e => e.key);
    assert.ok(recordedKeys.length > 0);
    for (const k of recordedKeys) assert.ok(sim.memory.beliefs[k], 'recorded fix exists: ' + k);
    assert.ok(rec.runs.length >= 1);
    assert.equal(rec.runs[0].seed, seed);
    assert.equal(rec.runs[0].biome, 'meadow');
    const html = renderRecordsHtml(rec, tuning);
    assert.ok(html.includes('Hunger') && html.includes('Best runs'));

    // A new life starts fresh: its memory holds only instincts, whatever the records say.
    const fresh = createSim({ seed, biome: 'meadow', tuning, enableEvents: false });
    assert.ok(Object.values(fresh.memory.beliefs).every(b => b.instinct));
  });
}
