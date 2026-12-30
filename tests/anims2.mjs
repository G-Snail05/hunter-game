import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSim, stepSim } from '../js/sim.js';
import { TILE } from '../js/world.js';
import { humanCanStand, nextRingSlot } from '../js/camp2.js';
import { chooseBuildSpot, placementTarget } from '../js/placement.js';
import { toolAnimation } from '../js/anims.js';

export function registerAnims2Tests(test, tuning) {
  function make() {
    const sim = createSim({ seed: 1000, biome: 'meadow', genes: { intelligence: 8 }, tuning, enableEvents: false });
    const w = sim.world, h = sim.human;
    w.tiles.fill(TILE.GRASS);
    w.props.fill(null);
    w.animals = []; w.items = []; w.plants = []; w.fires = [];
    h.x = 10.5; h.y = 18.5;
    h.stats.intelligence = 10;
    Object.assign(h.needs, { hunger: 100, thirst: 100, sleep: 100, stamina: 100, temp: 60 });
    w.camp = { x: 20.5, y: 18.5, setTick: 0, establishedDay: 1, markerPos: { x: 20.5, y: 17.5 }, tent: null, bed: null, walls: [], torches: [], basket: null };
    w.fires.push({ id: 9000, x: 20.5, y: 18.5, ttl: 100000, isCampFire: true });
    h.inventory = { stick: 20, fibre: 20, fat: 5, log: 10, hide: 10, axe: 1, hammer: 1, flint: 5 };
    sim.stage.level = 3;
    return sim;
  }

  // Drive one action while keeping the human on it.
  function perform(sim, action, onTick = () => {}) {
    const h = sim.human;
    for (let i = 0; i < 400; i++) {
      h.action = action;
      stepSim(sim);
      onTick(sim);
      if (!h.action) return true;
    }
    return false;
  }

  test('Builder walks next to each camp structure and faces it while building', () => {
    for (const id of ['fence', 'palisade', 'torch', 'drying_rack', 'basket', 'tent', 'bed', 'fire']) {
      const sim = make();
      const h = sim.human;
      if (id === 'fire') sim.world.fires = [];
      const target = placementTarget(sim, tuning.recipes[id]);
      assert.ok(target, id);
      let built = 0;
      const act = { type: 'craft', recipeId: id, targetPos: { x: sim.world.camp.x, y: sim.world.camp.y }, craftSpot: { x: sim.world.camp.x, y: sim.world.camp.y }, label: id };
      // Keep the action stable across decisions by freezing decision changes.
      const done = perform(sim, act, () => {
        if (h.crafting) {
          built++;
          const tx = Math.floor(h.x), ty = Math.floor(h.y);
          assert.equal(Math.abs(tx - target.tx) + Math.abs(ty - target.ty), 1, id + ' should be built from an adjacent tile');
          assert.ok(humanCanStand(sim, tx, ty));
          if (Math.abs(target.x - h.x) > 0.01) assert.equal(h.facing, target.x < h.x ? 'left' : 'right', id);
        }
      });
      assert.ok(done, id + ' finished');
      assert.ok(built > 0, id + ' started building');
    }
  });

  test('Builder uses another reachable neighbour when adjacent tiles are blocked', () => {
    const sim = make();
    const w = sim.world;
    const target = { x: 24.5, y: 18.5, tx: 24, ty: 18 };
    w.tiles[18 * w.width + 23] = TILE.ROCK;
    w.tiles[18 * w.width + 25] = TILE.WATER;
    let s = chooseBuildSpot(sim, target);
    assert.ok(s);
    assert.equal(Math.abs(s.tx - 24) + Math.abs(s.ty - 18), 1);

    // Enclose the remaining orthogonal neighbours so only diagonal ones are usable.
    for (const [x, y] of [[24, 17], [24, 19]]) w.tiles[y * w.width + x] = TILE.ROCK;
    s = chooseBuildSpot(sim, target);
    assert.ok(s);
    assert.equal(s.tier, 1);
    assert.ok(humanCanStand(sim, s.tx, s.ty));

    // Completely surround the target: fall back farther out or report none.
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (dx || dy) w.tiles[(18 + dy) * w.width + 24 + dx] = TILE.ROCK;
    }
    s = chooseBuildSpot(sim, target);
    assert.ok(s);
    assert.equal(s.tier, 2);
  });

  test('Closing a palisade ring does not trap the builder inside', () => {
    const sim = make();
    const c = sim.world.camp, h = sim.human;
    const r = tuning.camp2?.wallRingRadius ?? 3;
    // Build a ring with no gate and one missing segment.
    const missing = { tx: 20, ty: 18 - r };
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      const tx = 20 + dx, ty = 18 + dy;
      if (tx === missing.tx && ty === missing.ty) continue;
      c.walls.push({ tx, ty, kind: 'palisade', state: 'intact', hp: 3, gate: false });
    }
    const target = { x: missing.tx + 0.5, y: missing.ty + 0.5, ...missing, blocks: true };
    const s = chooseBuildSpot(sim, target);
    assert.ok(s);
    assert.ok(!(Math.abs(s.tx - 20) < r && Math.abs(s.ty - 18) < r), 'not inside the ring');

    // A builder inside can walk out through the last gap and close the ring from outside.
    h.x = 20.5; h.y = 17.5;
    const fromInside = chooseBuildSpot(sim, target);
    assert.ok(fromInside);
    assert.ok(!(Math.abs(fromInside.tx - 20) < r && Math.abs(fromInside.ty - 18) < r));

    // With a gate, building from inside remains possible.
    const gate = c.walls.find(wl => wl.tx === 20 && wl.ty === 18 + r);
    gate.gate = true;
    assert.ok(chooseBuildSpot(sim, target));
    assert.ok(nextRingSlot(sim, 'palisade'));
  });

  test('Chopping aligns the human, fells the tree and regrows it', () => {
    const sim = make();
    const w = sim.world, h = sim.human;
    const tx = 14, ty = 18, idx = ty * w.width + tx;
    w.tiles[idx] = TILE.TREE;
    let felled = null;
    for (let n = 0; n < 10 && !felled; n++) {
      h.actionCooldown = 0;
      const act = { type: 'chop', treeTx: tx, treeTy: ty, targetPos: { x: tx + 0.5, y: ty + 0.5 }, label: 'Chop' };
      let checked = false;
      perform(sim, act, () => {
        if (!checked && h.pose === 'chop') {
          checked = true;
          assert.ok(Math.abs(Math.abs(h.x - (tx + 0.5)) * 16 - 13) < 0.01);
          assert.equal(h.facing, h.x < tx + 0.5 ? 'right' : 'left');
        }
      });
      felled = w.felled?.find(f => f.idx === idx) || null;
    }
    assert.ok(felled);
    assert.notEqual(w.tiles[idx], TILE.TREE);
    assert.equal(felled.kind, 'tree');
    h.x = 10.5; h.y = 10.5;
    w.items = [];
    felled.regrowAt = sim.tick;
    for (let i = 0; i < 20; i++) stepSim(sim);
    assert.equal(w.tiles[idx], TILE.TREE);
  });

  test('Tool animations follow material and fall back to old sprites', () => {
    const manifest = JSON.parse(fs.readFileSync(new URL('../assets/pack/manifest.json', import.meta.url), 'utf8'));
    const all = new Set(manifest.assets.map(a => a.key));
    const artFor = set => ({
      getSprite: k => set.has(k) ? { key: k } : null,
      getAnim: (k, t) => {
        const sp = set.has(k + '_f0') ? { key: k + '_f' + (Math.floor(t) % 4) } : null;
        return sp;
      }
    });
    const art = artFor(all);
    const h = { alive: true, pose: 'chop', facing: 'left', inventory: { axe: 1 }, toolMaterials: { axe: 'iron' } };
    assert.equal(toolAnimation(art, h, 0).key, 'human_chop_iron_left_f0');
    h.toolMaterials = {};
    assert.equal(toolAnimation(art, h, 0).key, 'human_chop_stone_left_f0');
    h.pose = 'idle'; h.crafting = { recipeId: 'fence' }; h.inventory.hammer = 1;
    assert.equal(toolAnimation(art, h, 0).key, 'human_craft_hammer_stone_left_f0');
    h.crafting = { recipeId: 'clothing' }; h.inventory.bone_needle = 1;
    assert.equal(toolAnimation(art, h, 0).key, 'human_sew_left_f0');

    const old = new Set([...all].filter(k => !manifest._newKeys_anims2.includes(k) && !manifest._newKeys_anims2.includes(k.replace(/_hc$/, ''))));
    h.crafting = null; h.pose = 'chop';
    assert.equal(toolAnimation(artFor(old), h, 0).key, 'human_chop_left_f0');
  });
}
