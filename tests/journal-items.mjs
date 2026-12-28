import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ITEM_CATEGORIES, buildItemCatalogue, groupedItemCatalogue, itemDiscovery,
  itemStats, itemBeliefs, itemRecipes, catalogueArt
} from '../js/journal-items.js';
import { createSim } from '../js/sim.js';
import { recordObservation, recordDiscovery, markSeen, markBerryTasted } from '../js/memory.js';

export function registerJournalItemsTests(test, tuning) {
  test('Journal items: every game item is grouped exactly once and has artwork', () => {
    const all = buildItemCatalogue(tuning);
    const ids = all.map(i => i.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of [...Object.keys(tuning.items), ...Object.keys(tuning.plants)]) {
      assert.ok(ids.includes(id), 'missing item ' + id);
    }
    for (const [rid, r] of Object.entries(tuning.recipes)) {
      const output = tuning.items[r.output] ? r.output : rid;
      assert.ok(ids.includes(output), 'missing recipe output ' + rid);
    }
    const groups = groupedItemCatalogue(tuning);
    assert.deepEqual(groups.flatMap(g => g.items.map(i => i.id)).sort(), [...ids].sort());
    const manifest = JSON.parse(fs.readFileSync(new URL('../assets/pack/manifest.json', import.meta.url), 'utf8'));
    const keys = new Set(manifest.assets.map(a => a.key));
    const art = { getIconSrc: k => keys.has(k) ? k : null };
    for (const item of all) {
      assert.ok(ITEM_CATEGORIES.some(c => c.id === item.category), item.id);
      assert.ok(keys.has(catalogueArt(item, art)), 'missing art for ' + item.id);
    }
    const cat = id => all.find(i => i.id === id).category;
    assert.equal(cat('spear'), 'weapons');
    assert.equal(cat('spear_obsidian'), 'weapons');
    assert.equal(cat('digging_stick'), 'tools');
    assert.equal(cat('clothing'), 'gear');
    assert.equal(cat('meat_cooked'), 'food');
    assert.equal(cat('berry_good'), 'food');
    assert.equal(cat('stick'), 'materials');
    assert.equal(cat('tent'), 'camp');
  });

  test('Journal items: discovery, stats, recipes and beliefs come from game state', () => {
    const sim = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false });
    const find = id => buildItemCatalogue(tuning).find(i => i.id === id);
    const spear = find('spear');
    assert.equal(itemDiscovery(sim, spear).state, 'unknown');
    assert.deepEqual(itemBeliefs(sim, spear), []);
    recordDiscovery(sim.memory, 'spear', 'Spear', 0, 1);
    assert.equal(itemDiscovery(sim, spear).state, 'known');
    markSeen(sim.memory, 'plants', 'berry_bad', 0);
    assert.equal(itemDiscovery(sim, find('berry_bad')).state, 'seen');
    markBerryTasted(sim.memory, 'berry_bad');
    assert.equal(itemDiscovery(sim, find('berry_bad')).state, 'known');
    const stats = Object.fromEntries(itemStats(sim, spear));
    assert.equal(stats.Reach, tuning.combat.weapons.spear.reach + ' tiles');
    assert.ok(stats.Throwable.startsWith('Yes'));
    assert.equal(itemRecipes(tuning, 'arrow')[0].id, 'arrows');
    recordObservation(sim.memory, { subject: 'spear', relation: 'vs', object: 'wolf', success: true, value: 0.8, tick: 1, intelligence: 5, tuning });
    recordObservation(sim.memory, { subject: 'spear_iron', relation: 'vs', object: 'wolf', success: true, value: 0.8, tick: 1, intelligence: 5, tuning });
    assert.deepEqual(itemBeliefs(sim, spear).map(b => b.key), ['spear|vs|wolf']);
    for (const item of buildItemCatalogue(tuning)) {
      for (const [k, v] of itemStats(sim, item)) {
        assert.ok(!/undefined|NaN/.test(v), item.id + ' ' + k + ': ' + v);
      }
    }
  });
}
