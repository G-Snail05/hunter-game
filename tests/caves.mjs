import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSim, stepSim, suggestTask } from '../js/sim.js';
import { TILE, isWalkable } from '../js/world.js';
import { perimeterProgress, ringTiles, placeCampOutput } from '../js/camp2.js';
import { updateStages, stageProgress, suggestionUnlocked } from '../js/stages.js';
import { generatePlan } from '../js/planner.js';
import { generateCave, caveAutotile, caveWalkable, cavePath, caveTile, depositSprite, currentCave } from '../js/caves.js';
import * as D from '../js/delve.js';
import { getRecipeState, recordObservation } from '../js/memory.js';
import { buildItemCatalogue, groupedItemCatalogue, itemDiscovery, itemStats, itemBeliefs, itemRecipes, catalogueArt } from '../js/journal-items.js';
import { toolsItemArtKey, toolDurability, hammerSpeed } from '../js/tools.js';
import { toolAnimation } from '../js/anims.js';

export function registerCaveTests(test, tuning) {
  function make(level = 4, seed = 1000) {
    const sim = createSim({ seed, biome: 'meadow', tuning, enableEvents: false });
    const h = sim.human;
    sim.world.animals = [];
    sim.stage.level = level;
    sim.stage.replanned = true;
    Object.assign(h.needs, { hunger: 95, thirst: 95, sleep: 95, stamina: 95, temp: 60 });
    sim.world.camp = {
      x: Math.floor(h.x) + .5, y: Math.floor(h.y) + .5, setTick: 0, establishedDay: 1,
      tent: null, bed: null, nightsSurvived: 0, walls: [], torches: []
    };
    return sim;
  }
  function atMouth(sim, i = 0) {
    const p = D.caveFront(sim, i);
    sim.human.x = p.x; sim.human.y = p.y;
  }
  function open(sim, i = 0) {
    const h = sim.human;
    const had = h.inventory.axe || 0;
    h.inventory.axe = 1;
    atMouth(sim, i);
    let guard = 0;
    while (sim.world.caveMouths[i].state !== 'open' && guard++ < 10) assert.ok(D.chopCaveMouth(sim, i));
    if (!had) h.inventory.axe = 0;
  }
  function standBy(sim, d) {
    const c = currentCave(sim), h = sim.human;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (caveWalkable(c, d.x + dx, d.y + dy)) {
        h.x = d.x + dx + .5; h.y = d.y + dy + .5;
        return;
      }
    }
    throw new Error('no adjacent tile');
  }

  test('Caves: assets for caves, mining and opening cave mouths are synced with high-contrast twins', () => {
    const m = JSON.parse(fs.readFileSync(new URL('../assets/pack/manifest.json', import.meta.url), 'utf8'));
    const byKey = new Map(m.assets.map(a => [a.key, a]));
    for (const [g, n] of [['caves', 300], ['mining', 95], ['cave_mouth_open', 6]]) {
      assert.equal(m['_newKeys_' + g].length, n, g);
      for (const k of m['_newKeys_' + g]) {
        for (const key of [k, k + '_hc']) {
          const a = byKey.get(key);
          assert.ok(a, 'missing ' + key);
          assert.ok(fs.existsSync(new URL('../assets/pack/' + a.files.native, import.meta.url)), 'missing file ' + key);
        }
      }
    }
  });

  test('Caves: full perimeter at the map edge unlocks Stage 4 and its daily plan', () => {
    const sim = make(3), c = sim.world.camp, w = sim.world;
    c.x = 1.5; c.y = 1.5;
    for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) w.tiles[y * w.width + x] = TILE.GRASS;
    w.tiles[4 * w.width + 4] = TILE.WATER;
    w.tiles[0 * w.width + 4] = TILE.MOUNTAIN;
    let p = perimeterProgress(sim);
    assert.equal(p.total, 24);
    assert.ok(p.automatic >= 2);
    assert.equal(p.complete, false);
    c.torches = [{ x: c.x, y: c.y, state: 'lit', fuel: 900, maxFuel: 900 }];

    const advance = ticks => {
      for (let i = 0; i < ticks; i += 20) { sim.tick += 20; updateStages(sim); }
    };
    const ring = ringTiles(sim);
    for (let i = 0; i < 4; i++) assert.ok(placeCampOutput(sim, 'fence'));
    advance(tuning.sim.dayLengthTicks * 3);
    assert.equal(sim.stage.level, 3, 'four sections are no longer enough');
    assert.match(stageProgress(sim).requirements.find(r => r.id === 'walls').label, /\d+\/24 perimeter/);

    while (perimeterProgress(sim).remaining > 1) assert.ok(placeCampOutput(sim, 'fence'));
    const last = ring.find(t => !c.walls.some(x => x.tx === t.tx && x.ty === t.ty));
    c.walls.push({ tx: last.tx, ty: last.ty, kind: 'palisade', state: 'intact', hp: 3, gate: true, dx: last.dx, dy: last.dy });
    p = perimeterProgress(sim);
    assert.equal(p.complete, true);
    assert.equal(p.filled, 24);

    const saved = sim.stage.greenTicks;
    sim.stage.greenTicks = 0;
    sim.stage.lastTick = sim.tick;
    updateStages(sim);
    assert.equal(sim.stage.level, 3, 'green days are still required');
    sim.stage.greenTicks = saved;
    advance(20);
    assert.equal(sim.stage.level, 4);
    assert.ok(suggestionUnlocked(sim, 'delve'));
    const plan = generatePlan(sim, 'test');
    assert.ok(plan.tasks.some(t => t.label === 'Investigate a cave entrance'), JSON.stringify(plan.tasks.map(t => t.label)));
    assert.ok(suggestTask(sim, 'delve', { roll: 1 }).ok);
  });

  test('Caves: only an axe opens a boarded cave mouth, passing through damaged', () => {
    const sim = make(), h = sim.human;
    for (const m of sim.world.caveMouths) {
      assert.equal(m.state, 'boarded');
      assert.equal(m.plankHp, tuning.caves.plankHp);
    }
    atMouth(sim, 0);
    assert.equal(D.chopCaveMouth(sim, 0), false);
    assert.equal(D.enterCave(sim, 0), false);
    h.inventory.knife = 1;
    assert.equal(D.chopCaveMouth(sim, 0), false);
    h.inventory.axe = 1;
    const states = [];
    while (sim.world.caveMouths[0].state !== 'open') {
      assert.ok(D.chopCaveMouth(sim, 0));
      states.push(sim.world.caveMouths[0].state);
    }
    assert.equal(states[0], 'boarded');
    assert.ok(states.includes('damaged'));
    assert.equal(states.at(-1), 'open');
    assert.ok(sim.world.caveFx.some(f => f.base === 'fx_plank_break' && f.fps === 10));
    assert.ok(sim.log.some(l => l.kind === 'milestone' && /opened/.test(l.text)));

    if (sim.world.caveMouths[1]) {
      h.inventory.axe = 0;
      h.inventory.axe_iron = 1;
      atMouth(sim, 1);
      assert.ok(D.chopCaveMouth(sim, 1));
      assert.equal(sim.world.caveMouths[1].state, 'boarded');
    }
    const art = { getSprite: k => ({ key: k }), getAnim: k => ({ key: k }) };
    h.inventory.axe_iron = 1;
    h.pose = 'chop';
    assert.equal(toolAnimation(art, h, 0).key.startsWith('human_chop_iron'), true);
  });

  test('Caves: first opened cave holds the Stone Pickaxe, which unlocks its recipe', () => {
    const sim = make(), h = sim.human;
    h.inventory = { stick: 4, stone: 4, string: 2 };
    assert.equal(D.craftDelve(sim, 'pickaxe_stone'), false);
    assert.notEqual(getRecipeState('pickaxe_stone', sim.memory, h.inventory, sim.world).state, 'known');

    // The generic crafting action must respect the same lock.
    h.action = { type: 'craft', recipeId: 'pickaxe_stone', label: 'Make pickaxe' };
    stepSim(sim);
    assert.equal(h.inventory.pickaxe_stone || 0, 0);

    const first = sim.world.caveMouths.length - 1;
    open(sim, first);
    assert.equal(sim.world.caves[first].items.filter(i => i.kind === 'pickaxe_stone').length, 1);
    if (first !== 0) {
      open(sim, 0);
      assert.equal(sim.world.caves[0].items.filter(i => i.kind === 'pickaxe_stone').length, 0);
    }
    atMouth(sim, first);
    assert.ok(D.enterCave(sim, first));
    const cave = currentCave(sim);
    assert.equal(cave.index, first);
    const pick = cave.items.find(i => i.kind === 'pickaxe_stone');
    h.x = pick.x + .5; h.y = pick.y + .5;
    assert.ok(D.collectCaveItem(sim, pick));
    assert.equal(h.inventory.pickaxe_stone, 1);
    assert.ok(sim.memory.discoveries.pickaxe_stone_found);
    assert.equal(getRecipeState('pickaxe_stone', sim.memory, h.inventory, sim.world).state, 'known');

    assert.ok(D.exitCave(sim));
    assert.deepEqual({ x: h.x, y: h.y }, D.caveFront(sim, first));
    h.inventory.pickaxe_stone = 0;
    assert.ok(D.craftDelve(sim, 'pickaxe_stone'));
    assert.equal(h.inventory.pickaxe_stone, 1);
  });

  test('Caves: procedural layouts are deterministic, connected and use valid autotiles', () => {
    const m = JSON.parse(fs.readFileSync(new URL('../assets/pack/manifest.json', import.meta.url), 'utf8'));
    const keys = new Set(m.assets.map(a => a.key));
    assert.deepEqual(generateCave(42, 1, 2), generateCave(42, 1, 2));
    assert.notDeepEqual(generateCave(42, 1, 2).tiles, generateCave(43, 1, 2).tiles);

    for (let seed = 1; seed <= 12; seed++) {
      const shallow = generateCave(seed, 0, 2), deep = generateCave(seed, 1, 2), single = generateCave(seed, 0, 1);
      assert.equal(shallow.kind, 'shallow');
      assert.equal(deep.kind, 'deep');
      assert.equal(single.kind, 'combined');
      assert.ok(deep.main.length > shallow.main.length);
      for (const c of [shallow, deep, single]) {
        assert.ok(c.forks.length >= 1 && c.forks.length <= 2);
        assert.ok(c.tiles.includes('water'));
        for (const t of ['coal', 'iron']) assert.ok(c.deposits.some(d => d.type === t), c.kind + ' ' + t);
        if (c.kind === 'shallow') {
          assert.ok(!c.tiles.includes('lava'));
          assert.ok(!c.tiles.includes('deep'));
        } else {
          assert.ok(c.tiles.includes('lava'));
          assert.ok(c.tiles.includes('deep'));
          const ob = c.deposits.filter(d => d.type === 'obsidian');
          assert.ok(ob.length > 0);
          for (const d of ob) {
            assert.ok([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => caveTile(c, d.x + dx, d.y + dy) === 'lava'));
          }
        }
        for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
          const k = caveAutotile(c, x, y, 1);
          assert.ok(keys.has(k), 'missing autotile ' + k);
          const t = caveTile(c, x, y);
          if (['deep', 'lava', 'rock', 'boulder', 'stalagmite'].includes(t)) assert.equal(caveWalkable(c, x, y), false);
        }
        const water = c.tiles.findIndex((t, i) => t === 'water');
        assert.ok(caveWalkable(c, water % c.width, Math.floor(water / c.width)));
        assert.ok(cavePath(c, c.spawn.x, c.spawn.y, [{ x: water % c.width, y: Math.floor(water / c.width) }]));
      }
    }

    // Exact autotile cases.
    const c = { width: 3, height: 3, tiles: Array(9).fill('rock'), variants: Array(9).fill(0), deposits: [] };
    assert.equal(caveAutotile(c, 1, 1), 'tile_cave_rock');
    c.tiles[2 * 3 + 1] = 'floor';
    assert.equal(caveAutotile(c, 1, 1), 'tile_cave_wall_s');
    c.tiles[2 * 3 + 1] = 'rock';
    c.tiles[0] = 'floor';
    assert.equal(caveAutotile(c, 1, 1), 'tile_cave_wall_inner_nw');
    c.tiles[2] = 'floor';
    assert.equal(caveAutotile(c, 1, 1), 'tile_cave_wall_inner_nw');
    c.tiles[1] = 'floor';
    assert.equal(caveAutotile(c, 1, 1), 'tile_cave_wall_n');
  });

  test('Caves: mining damages deposits in stages and respects pickaxe tiers', () => {
    const sim = make(), h = sim.human;
    const i = sim.world.caveMouths.length > 1 ? 1 : 0;
    open(sim, i);
    assert.ok(D.enterCave(sim, i));
    const c = currentCave(sim);
    const coal = c.deposits.find(d => d.type === 'coal' && !d.wall);
    const ob = c.deposits.find(d => d.type === 'obsidian');
    standBy(sim, coal);
    assert.equal(D.mineStrike(sim, coal), false, 'mining needs a pickaxe');
    h.inventory.pickaxe_stone = 1;
    assert.equal(caveWalkable(c, coal.x, coal.y), false);
    assert.ok(D.mineStrike(sim, coal));
    assert.equal(coal.state, 'cracked');
    assert.equal(depositSprite(coal), 'tile_cave_coal_cracked');
    assert.equal(caveWalkable(c, coal.x, coal.y), false);
    assert.ok(sim.world.caveFx.some(f => f.base === 'fx_mine_spark' && f.fps === 12));
    assert.ok(sim.world.caveFx.some(f => f.base === 'fx_mine_chips_coal' && f.fps === 10));
    assert.ok(D.mineStrike(sim, coal));
    assert.equal(coal.state, 'depleted');
    assert.equal(caveWalkable(c, coal.x, coal.y), true);
    assert.ok(sim.world.caveFx.some(f => f.base === 'fx_ore_pop_coal' && f.fps === 8));
    const drop = c.items.find(it => it.kind === 'coal');
    assert.equal(D.collectCaveItem(sim, drop), false, 'waits for ore pop');
    sim.tick = drop.readyAt;
    assert.ok(D.collectCaveItem(sim, drop));
    assert.equal(h.inventory.coal, 2);

    standBy(sim, ob);
    assert.equal(D.mineStrike(sim, ob), false, 'stone pickaxe cannot mine obsidian');
    h.inventory.pickaxe_iron = 1;
    assert.ok(tuning.caves.pickaxes.pickaxe_iron.strikeTicks < tuning.caves.pickaxes.pickaxe_stone.strikeTicks);
    assert.ok(toolDurability(sim, 'pickaxe_iron') > toolDurability(sim, 'pickaxe_stone'));
    for (let n = 0; n < 4; n++) assert.ok(D.mineStrike(sim, ob));
    assert.equal(ob.state, 'depleted');

    const wall = c.deposits.find(d => d.wall);
    if (wall) {
      standBy(sim, wall);
      while (wall.state !== 'depleted') assert.ok(D.mineStrike(sim, wall));
      assert.equal(caveWalkable(c, wall.x, wall.y), false);
      assert.match(depositSprite(wall), /_wall_depleted$/);
    }

    // Persistence across leaving and re-entering.
    D.exitCave(sim);
    assert.ok(D.enterCave(sim, i));
    assert.equal(currentCave(sim), c);
    assert.equal(c.deposits.find(d => d.id === coal.id).state, 'depleted');

    for (const id of ['pickaxe_stone', 'pickaxe_iron', 'knife_iron', 'axe_iron', 'hammer_iron', 'spear_iron', 'knife_obsidian']) {
      assert.equal(toolsItemArtKey(id, 20), 'item_' + id + '_worn');
      assert.equal(toolsItemArtKey(id, 0), 'item_' + id + '_broken');
    }
  });

  test('Caves: coal fire pit burns three times longer; furnace smelts and anvil forges', () => {
    const sim = make(), h = sim.human, c = sim.world.camp;
    h.inventory = { stone: 10, coal: 8, iron_ore: 6, stick: 10, obsidian: 1, feather: 1 };
    assert.equal(D.craftDelve(sim, 'iron_ingot'), false);
    assert.ok(D.craftDelve(sim, 'fire_pit_coal'));
    const fire = sim.world.fires.find(f => f.kind === 'coal_pit');
    assert.ok(fire && c.firePit);
    let before = fire.ttl;
    assert.ok(D.fuelFirePit(sim, 'stick'));
    assert.equal(fire.ttl - before, tuning.caves.firePit.woodFuelTicks * 3);
    before = fire.ttl;
    assert.ok(D.fuelFirePit(sim, 'coal'));
    assert.equal(fire.ttl - before, tuning.caves.firePit.coalFuelTicks * 3);
    assert.ok(tuning.caves.firePit.warmthRadius > tuning.sim.fireWarmthRadius);

    assert.ok(D.craftDelve(sim, 'furnace'));
    const ore = h.inventory.iron_ore, coal = h.inventory.coal;
    assert.ok(D.craftDelve(sim, 'iron_ingot'));
    assert.equal(h.inventory.iron_ore, ore - 1);
    assert.equal(h.inventory.coal, coal - 1);
    assert.equal(h.inventory.iron_ingot, 1);
    assert.equal(D.craftDelve(sim, 'knife_iron'), false, 'forging needs an anvil');
    assert.ok(D.craftDelve(sim, 'iron_ingot'));
    assert.ok(D.craftDelve(sim, 'anvil'));
    for (let n = 0; n < 4; n++) assert.ok(D.craftDelve(sim, 'iron_ingot'));
    assert.ok(D.craftDelve(sim, 'pickaxe_iron'));
    assert.ok(D.craftDelve(sim, 'knife_iron'));
    assert.ok(D.craftDelve(sim, 'spear_tip_iron'));
    assert.ok(D.craftDelve(sim, 'spear_iron'));
    h.inventory.iron_ingot += 3;
    assert.ok(D.craftDelve(sim, 'axe_iron'));
    assert.ok(D.craftDelve(sim, 'hammer_iron'));
    assert.ok(hammerSpeed(sim) < tuning.tools.hammerBuildFactor);
    for (const base of ['knife', 'axe', 'hammer', 'spear']) {
      assert.ok(tuning.combat.weapons[base + '_iron'].damage > tuning.combat.weapons[base].damage);
    }

    assert.ok(D.craftDelve(sim, 'obsidian_shards'));
    assert.equal(h.inventory.obsidian_shards, 2);
    assert.ok(D.craftDelve(sim, 'knife_obsidian'));
    assert.ok(D.craftDelve(sim, 'arrows_obsidian'));
    assert.equal(h.inventory.arrow_obsidian, 3);
    assert.ok(tuning.combat.weapons.knife_obsidian.damage > tuning.combat.weapons.knife.damage);

    fire.ttl = 1;
    stepSim(sim);
    assert.ok(c.firePit, 'unlit coal fire pit remains');
  });

  test('Caves: AI opens a cave, collects the pickaxe, mines and returns to camp', () => {
    const sim = make(), h = sim.human;
    h.inventory = { axe: 1, stick: 3, fibre: 3, stone: 1 };
    let sawInside = false, sawMine = false, sawTorch = false;
    for (let t = 0; t < 1600 && h.alive; t++) {
      // Keep survival needs comfortable for this integration test.
      Object.assign(h.needs, { hunger: 90, thirst: 90, sleep: 90, temp: 60 });
      stepSim(sim);
      if (h.caveIndex != null) {
        sawInside = true;
        const c = currentCave(sim);
        assert.ok(caveWalkable(c, Math.floor(h.x), Math.floor(h.y)), 'hunter stands on a walkable cave tile');
        if (h.pose === 'mine') sawMine = true;
        if (h.caveTorchTicks > 0) sawTorch = true;
      }
      if (sawInside && h.caveIndex == null && (h.delveStats?.trips || 0) > 0 && h.action?.type !== 'delve') break;
    }
    assert.ok(sawInside, 'entered a cave');
    assert.ok(sim.memory.discoveries.pickaxe_stone_found);
    assert.ok(sawTorch, 'used a torch');
    assert.ok(sawMine, 'mined');
    assert.equal(h.caveIndex, null);
    assert.ok((h.delveStats?.trips || 0) >= 1);
  });

  test('Caves: hunter leaves when needs drop or the torch runs low', () => {
    for (const reason of ['hunger', 'torch']) {
      const sim = make(), h = sim.human;
      open(sim, 0);
      D.enterCave(sim, 0);
      const c = currentCave(sim);
      h.inventory.pickaxe_stone = 1;
      sim.memory.discoveries.pickaxe_stone_found = true;
      const deep = c.deposits.find(d => d.y >= c.deepStartY && d.type !== 'obsidian');
      standBy(sim, deep);
      h.inventory.cave_torch = 1;
      D.lightCaveTorch(sim);
      if (reason === 'hunger') h.needs.hunger = 20;
      else h.caveTorchTicks = 5;
      stepSim(sim);
      assert.equal(h.action.mode, 'leave');
      assert.equal(h.action.reason, reason);
      for (let t = 0; t < 400 && h.caveIndex != null; t++) stepSim(sim);
      assert.equal(h.caveIndex, null);
    }
  });

  test('Caves: journal items include all cave, iron and obsidian entries', () => {
    const sim = make(), h = sim.human;
    const all = buildItemCatalogue(tuning);
    const m = JSON.parse(fs.readFileSync(new URL('../assets/pack/manifest.json', import.meta.url), 'utf8'));
    const keys = new Set(m.assets.map(a => a.key));
    const art = { getIconSrc: k => keys.has(k) ? k : null };
    const ids = ['coal', 'iron_ore', 'obsidian', 'obsidian_shards', 'iron_ingot', 'spear_tip_iron',
      'pickaxe_stone', 'pickaxe_iron', 'knife_iron', 'axe_iron', 'hammer_iron', 'spear_iron',
      'knife_obsidian', 'arrow_obsidian', 'cave_torch', 'fire_pit_coal', 'furnace', 'anvil',
      'cave_coal', 'cave_coal_wall', 'cave_iron', 'cave_iron_wall', 'cave_obsidian'];
    for (const id of ids) {
      const it = all.find(x => x.id === id);
      assert.ok(it, 'missing ' + id);
      assert.equal(itemDiscovery(sim, it).state, 'unknown', id);
      const key = catalogueArt(it, art);
      assert.ok(keys.has(key), id + ' art ' + key);
      assert.ok(m.journal_unknown_map[key] || keys.has(key + '_unknown'), id + ' silhouette ' + key);
      for (const [k, v] of itemStats(sim, it)) assert.ok(!/undefined|NaN/.test(v), id + ' ' + k + ': ' + v);
      itemRecipes(tuning, id);
    }
    assert.ok(groupedItemCatalogue(tuning).some(g => g.id === 'deposits'));
    h.inventory.pickaxe_iron = 1;
    const p = all.find(x => x.id === 'pickaxe_iron');
    assert.equal(itemDiscovery(sim, p).state, 'known');
    recordObservation(sim.memory, { subject: 'pickaxe_iron', relation: 'mine', object: 'obsidian', success: true, value: .9, tick: 1, intelligence: 5, tuning });
    assert.equal(itemBeliefs(sim, p).length, 1);
  });
}
