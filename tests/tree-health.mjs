import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSim, stepSim, gatherPerceptions } from '../js/sim.js';
import { TILE, BIOME } from '../js/world.js';
import { getBelief } from '../js/memory.js';
import { treeMaxHp, treeSize, damagedTree, keepDamagedTree } from '../js/trees.js';
import { syncReservation, reservationKey, isReservedByOther } from '../js/coop.js';
import { applyFuelRun } from '../js/fuel.js';

export function registerTreeHealthTests(test, tuning) {
  function make(lab = false, axe = 'axe', level = 0) {
    const T = structuredClone(tuning);
    T.sim.decisionIntervalTicks = 100000;
    const sim = createSim({ seed: 1000, biome: 'meadow', genes: { intelligence: 8 }, tuning: T, enableEvents: false,
      ...(lab ? { mode: 'lab', agentCount: 2 } : {}) });
    const w = sim.world;
    w.tiles.fill(TILE.GRASS);
    w.biomes.fill(BIOME.MEADOW);
    w.props.fill(null);
    w.animals = []; w.items = []; w.plants = []; w.fires = [];
    w.camp = null;
    sim.stage.level = 3;
    // Find a large broadleaf tree, away from the map edges.
    let tree = null;
    for (let x = 10; x < 30 && !tree; x++) {
      const idx = 18 * w.width + x;
      if (treeSize(sim, idx) === 'large') tree = { tx: x, ty: 18, idx };
    }
    w.tiles[tree.idx] = TILE.TREE;
    sim.agents.forEach((h, i) => {
      h.x = tree.tx + (i === 0 ? -0.3125 : 1.3125);
      h.y = tree.ty + .75;
      h.inventory = { [axe]: 1, waterskin: 1 };
      h.durability = { [axe]: 100 };
      h.skills.woodcutting = { uses: level * T.skills.woodcutting.usesPerLevel, level };
      Object.assign(h.needs, { hunger: 100, thirst: 100, sleep: 100, stamina: 100, temp: 60 });
    });
    const sounds = [];
    sim.onSound = e => sounds.push(e.key);
    return { sim, w, h: sim.human, tree, sounds, T };
  }

  const chop = tree => ({ type: 'chop', treeTx: tree.tx, treeTy: tree.ty,
    targetPos: { x: tree.tx + .5, y: tree.ty + .5 }, label: 'Chop tree' });

  function rest(h) {
    h.action = { type: 'rest', targetPos: null, label: 'Rest', planStay: true };
    h.path = null;
  }

  // Drive one hunter until that hunter lands exactly one chopping hit.
  function oneHit(c, h = c.h, tree = c.tree) {
    let hit = false;
    const prev = c.sim.onSound;
    c.sim.onSound = e => { prev?.(e); if (e.key === 'sfx_chop_wood') hit = true; };
    const act = h.action?.type === 'chop' && h.action.treeTx === tree.tx ? h.action : chop(tree);
    try {
      for (let i = 0; i < 200; i++) {
        for (const a of c.sim.agents) {
          Object.assign(a.needs, { hunger: 100, thirst: 100, sleep: 100, temp: 60 });
          if (a !== h) rest(a);
        }
        h.action = act;
        stepSim(c.sim);
        if (hit) return;
      }
    } finally {
      c.sim.onSound = prev;
    }
    assert.fail('hunter did not land a chopping hit');
  }

  function trials(h, axe = 'axe') {
    return getBelief(h.memory, axe, 'chop', 'tree')?.trials || 0;
  }

  test('Trees: health depends on tree type and size', () => {
    const c = make();
    const seen = new Set();
    for (let x = 2; x < 40; x++) {
      const idx = 10 * c.w.width + x;
      c.w.tiles[idx] = TILE.TREE;
      for (const kind of ['tree', 'pine', 'thicket']) {
        c.w.biomes[idx] = kind === 'pine' ? BIOME.UPLANDS : BIOME.MEADOW;
        c.w.props[idx] = kind === 'thicket' ? 'thicket' : null;
        const hp = treeMaxHp(c.sim, idx);
        assert.equal(hp, c.T.trees.hp[kind][treeSize(c.sim, idx)]);
        seen.add(hp);
      }
    }
    assert.ok(seen.size >= 3);
  });

  test('Trees: multiple hits, no drops or learning before the final snap', () => {
    const c = make();
    const { sim, w, h, tree, sounds, T } = c;
    // Ensure a log is produced by setting the log chance to certain.
    T.camp2.logChanceOnChop = 1;
    const fire = { id: 999, x: 2.5, y: 2.5, ttl: 500 };
    w.fires.push(fire);
    w.camp = { x: 2.5, y: 2.5, setTick: 0, establishedDay: 1, walls: [], torches: [], tent: null, bed: null, basket: null };
    const expected = Math.ceil(treeMaxHp(sim, tree.idx) / T.trees.damage.axe);
    assert.ok(expected >= 3 && expected <= 5);
    const initialFuel = fire.ttl;
    let prevHp = treeMaxHp(sim, tree.idx);
    let staminaDrops = 0;
    let elapsed = 0;
    for (let n = 1; n < expected; n++) {
      const fuelBefore = fire.ttl;
      h.needs.stamina = 80;
      const tickBefore = sim.tick;
      oneHit(c);
      staminaDrops += 80 - h.needs.stamina;
      elapsed += sim.tick - tickBefore;
      const t = damagedTree(sim, tree.tx, tree.ty);
      assert.ok(t, 'tree still standing and damaged');
      assert.ok(t.hp < prevHp);
      prevHp = t.hp;
      assert.equal(w.tiles[tree.idx], TILE.TREE);
      assert.equal(h.pose, 'chop');
      assert.equal(h.inventory.stick || 0, 0);
      assert.equal(h.inventory.log || 0, 0);
      assert.equal(w.items.filter(i => i.kind === 'log' || i.kind === 'stick').length, 0);
      assert.equal((w.felled || []).length, 0);
      assert.equal(h.skills.woodcutting.uses, 0);
      assert.equal(trials(h), 0);
      assert.ok(fire.ttl <= fuelBefore);
      assert.ok(w.treeShakes.some(s => s.idx === tree.idx));
      assert.equal(sounds.filter(s => s === 'sfx_chop_wood').length, n);
      assert.equal(sounds.includes(T.trees.snapSound), false);
    }
    h.needs.stamina = 80;
    const finalStart = sim.tick;
    oneHit(c);
    staminaDrops += 80 - h.needs.stamina;
    elapsed += sim.tick - finalStart;
    assert.notEqual(w.tiles[tree.idx], TILE.TREE);
    assert.equal(w.felled.length, 1);
    assert.equal(damagedTree(sim, tree.tx, tree.ty), null);
    assert.ok(h.inventory.stick >= T.skills.woodcutting.baseSticks);
    assert.equal(h.inventory.log, 1);
    assert.equal(trials(h), 1);
    assert.equal(h.skills.woodcutting.uses, 1);
    assert.equal(sounds.filter(s => s === 'sfx_chop_wood').length, expected);
    assert.equal(sounds.filter(s => s === T.trees.snapSound).length, 1);
    assert.ok(fire.ttl > initialFuel);
    const mult = T.combat?.enabled ? (T.combat.survival?.[sim.spawnBiome]?.toolWear ?? 1) : 1;
    assert.ok(Math.abs((100 - h.durability.axe) - T.tools.wearChop * T.trees.costMultiplier * mult) < 1e-6);
    assert.ok(staminaDrops > T.skills.woodcutting.staminaCost);
    assert.ok(staminaDrops - elapsed / T.sim.ticksPerSecond * T.needs.decayPerSec.staminaMove < T.skills.woodcutting.staminaCost * T.trees.costMultiplier + .1);
    const manifest = JSON.parse(fs.readFileSync(new URL('../assets/audio/manifest.json', import.meta.url), 'utf8'));
    assert.ok(manifest[T.trees.snapSound]);
  });

  test('Trees: damage persists through interruption and the hunter returns to it', () => {
    const c = make();
    const { sim, w, h, tree } = c;
    oneHit(c);
    const hp = damagedTree(sim, tree.tx, tree.ty).hp;
    rest(h);
    // A fresh tree is now closer to the hunter.
    h.x = tree.tx - 2.5; h.y = tree.ty + .5;
    const fresh = { tx: tree.tx - 3, ty: tree.ty + 1 };
    w.tiles[fresh.ty * w.width + fresh.tx] = TILE.TREE;
    h.path = null;
    for (let i = 0; i < 30; i++) { rest(h); stepSim(sim); }
    assert.equal(damagedTree(sim, tree.tx, tree.ty).hp, hp);
    const n = gatherPerceptions(sim, h).nearestTree;
    assert.deepEqual([n.tx, n.ty], [tree.tx, tree.ty]);
    const redirected = keepDamagedTree(sim, chop({ ...fresh, idx: 0 }), h, gatherPerceptions(sim, h), {});
    assert.deepEqual([redirected.treeTx, redirected.treeTy], [tree.tx, tree.ty]);

    h.inventory.stick = 0;
    sim.tuning.sim.decisionIntervalTicks = 1;
    sim.tuning.planner.enabled = false;
    h.plan = null;
    h.action = null;
    for (let i = 0; i < 150 && w.tiles[tree.idx] === TILE.TREE; i++) {
      Object.assign(h.needs, { hunger: 100, thirst: 100, sleep: 100, stamina: 100, temp: 60 });
      stepSim(sim);
    }
    assert.notEqual(w.tiles[tree.idx], TILE.TREE, 'AI returned and felled the damaged tree');
    assert.equal(w.tiles[fresh.ty * w.width + fresh.tx], TILE.TREE, 'fresh tree was left alone');
    assert.equal(trials(h), 1);

    // Regrown trees start with full health.
    h.x = 2.5; h.y = 2.5;
    w.items = [];
    const f = w.felled.find(e => e.idx === tree.idx);
    f.regrowAt = sim.tick;
    for (let i = 0; i < 20; i++) stepSim(sim);
    assert.equal(w.tiles[tree.idx], TILE.TREE);
    assert.equal(w.treeHealth[tree.idx], undefined);
  });

  test('Trees: better axes and woodcutting skill reduce the number of hits', () => {
    const count = (axe, level) => {
      const c = make(false, axe, level);
      let n = 0;
      while (c.w.tiles[c.tree.idx] === TILE.TREE && n < 10) { oneHit(c); n++; }
      assert.equal(trials(c.h, axe), 1);
      return n;
    };
    const stone = count('axe', 0);
    const iron = count('axe_iron', 0);
    const obsidian = count('axe_obsidian', 0);
    const skilled = count('axe', 3);
    assert.ok(iron < stone, `iron ${iron} < stone ${stone}`);
    assert.ok(obsidian < stone, `obsidian ${obsidian} < stone ${stone}`);
    assert.ok(skilled < stone, `skilled ${skilled} < stone ${stone}`);
  });

  test('Trees: Lab reserves one damaged tree and lets the partner finish an abandoned one', () => {
    const c = make(true);
    const { sim, w, tree } = c;
    const [a, b] = sim.agents;
    oneHit(c, a);
    const hp = damagedTree(sim, tree.tx, tree.ty).hp;
    a.action = chop(tree);
    syncReservation(sim, a);
    const key = reservationKey(a.action);
    assert.equal(isReservedByOther(sim, key, b), true);
    assert.equal(gatherPerceptions(sim, b).nearestTree, null);
    assert.equal([...sim.reservations.keys()].filter(k => k === key).length, 1);

    // Even a stale action aimed at the reserved tree cannot hit it.
    b.action = chop(tree);
    syncReservation(sim, b);
    a.action = chop(tree);
    stepSim(sim);
    assert.equal(damagedTree(sim, tree.tx, tree.ty).hp, hp);

    rest(a);
    syncReservation(sim, a);
    assert.equal(isReservedByOther(sim, key, b), false);
    const n = gatherPerceptions(sim, b).nearestTree;
    assert.deepEqual([n.tx, n.ty], [tree.tx, tree.ty]);
    oneHit(c, b);
    assert.ok(damagedTree(sim, tree.tx, tree.ty).hp < hp);
    while (w.tiles[tree.idx] === TILE.TREE) oneHit(c, b);
    assert.equal(trials(a), 0);
    assert.equal(trials(b), 1);
    assert.equal(w.felled.length, 1);
  });

  test('Trees: fuel runs prefer damaged trees and respect reservations', () => {
    const c = make(true);
    const { sim, w } = c;
    const [a, b] = sim.agents;
    oneHit(c, a);
    rest(a); syncReservation(sim, a);
    w.camp = { x: c.tree.tx + .5, y: c.tree.ty + 2.5, setTick: 0, establishedDay: 1, walls: [], torches: [], tent: null, bed: null, basket: null };
    const fresh = { tx: c.tree.tx + 3, ty: c.tree.ty };
    w.tiles[fresh.ty * w.width + fresh.tx] = TILE.TREE;
    b.x = fresh.tx + .5; b.y = fresh.ty + 1.5;
    // Put b slightly closer to the fresh tree but not on an unreasonable position.
    b.x = c.tree.tx + 2.5;
    b.y = c.tree.ty + .5;
    const fuels = () => {
      b.fuelRun = { phase: 'gather', startTick: sim.tick, target: null, campX: w.camp.x, campY: w.camp.y };
      return applyFuelRun(sim, { chosen: { type: 'explore' }, candidates: [] }, { type: 'explore' }, {}, b);
    };
    sim.isNight = true;
    b.inventory.flint = 1;
    const chosen = fuels();
    assert.equal(chosen.type, 'chop');
    assert.equal(chosen.treeTx, c.tree.tx);

    a.action = chop(c.tree); syncReservation(sim, a);
    const other = fuels();
    assert.equal(other.type, 'chop');
    assert.equal(other.treeTx, fresh.tx);
  });
}
