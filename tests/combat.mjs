import { ANIMAL_STAT_KEYS, animalName, animalReceiveDamage, provokeAnimal, retaliationChance } from '../js/animal-combat.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSim, stepSim, chooseFleeSpot, deriveStats, applyNudge } from '../js/sim.js';
import { TILE, spawnAnimal } from '../js/world.js';
import { getBelief, recordObservation } from '../js/memory.js';
import {
  swingStats, combatReserveMax, chooseWeapon, assessFight, throwSpear, dropArrow,
  smartFleeSpot, checkWolfRetreat, addHitFx, dodgeChance, beginSwing, tryDodge
} from '../js/combat.js';
import { combatHumanSprite, drawCombatAnimal, drawSpearFlight, drawGroundWeapon, COMBAT_DIRS } from '../js/combat-render.js';

export function registerCombatTests(test, tuning) {
  function make(genes = {}, t = tuning) {
    const sim = createSim({ seed: 1000, biome: 'meadow', genes: { ...genes }, tuning: t, enableEvents: false });
    const w = sim.world, h = sim.human;
    w.tiles.fill(TILE.GRASS);
    w.props.fill(null);
    w.animals = []; w.items = []; w.plants = []; w.fires = [];
    w.camp = null;
    h.x = 24.5; h.y = 18.5;
    h.inventory = {};
    Object.assign(h.needs, { hunger: 100, thirst: 100, sleep: 100, stamina: 100, temp: 60 });
    sim.tick = 2400 * 6;
    return sim;
  }
  function wolf(sim, dx, dy = 0) {
    const h = sim.human;
    const a = spawnAnimal(sim.world, 'wolf', sim.tuning.animals.wolf, sim.rng, { x: h.x + dx, y: h.y + dy });
    a.state = 'hunt'; a.targetX = h.x; a.targetY = h.y;
    return a;
  }
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  test('Combat: cornered human fights back and learns whether his weapon works against wolves', () => {
    const sim = make();
    const h = sim.human, w = sim.world;
    h.x = 0.5; h.y = 0.5;
    h.inventory.knife = 1;
    h.needs.health = 45;
    // Seal the corner with trees, leaving the wolf inside.
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      if (y > 0 || x > 2) w.tiles[y * w.width + x] = TILE.TREE;
    }
    const a = wolf(sim, 1.8, 0);
    h.action = { type: 'flee', targetId: a.id, targetPos: { x: a.x, y: a.y }, label: 'Flee Wolf' };
    h.fleeing = true; h.fleeStartTick = sim.tick;
    assert.equal(chooseFleeSpot(sim, h.action), null);
    let fought = false;
    for (let i = 0; i < 30 && h.alive && a.alive; i++) {
      stepSim(sim);
      if (h.action?.type === 'fight' || h.combatStats?.defensiveStrikes) fought = true;
    }
    assert.ok(fought, 'cornered human should fight');
    const b = getBelief(sim.memory, 'knife', 'vs', 'wolf');
    assert.ok(b && b.trials > 0, 'fight should record a vs belief');
  });

  test('Combat: wolf in contact triggers a strike and successful fights build a confident belief', () => {
    const sim = make();
    const h = sim.human;
    h.inventory.spear = 1;
    let wins = 0;
    for (let n = 0; n < 4; n++) {
      sim.world.animals = [];
      h.action = null;
      h.needs.health = h.stats.maxHealth;
      h.needs.stamina = 100;
      h.actionCooldown = 0;
      const a = wolf(sim, 1.0);
      for (let i = 0; i < 80 && a.alive && !(a.retreatingUntil > sim.tick) && h.alive; i++) stepSim(sim);
      if (!a.alive || a.retreatingUntil > sim.tick) wins++;
    }
    assert.ok(h.combatStats.defensiveStrikes > 0);
    assert.ok(wins >= 2, 'should defeat or drive off most single wolves');
    const b = getBelief(sim.memory, 'spear', 'vs', 'wolf');
    assert.ok(b.avgOutcome > 0.35, 'average outcome ' + b.avgOutcome);
    assert.ok(b.confidence > 0.35, 'confidence ' + b.confidence);
  });

  test('Combat: fight-or-flee weighs weapon, health, stats and packs', () => {
    const sim = make();
    const h = sim.human;
    const a = wolf(sim, 3.5);
    h.inventory = { spear: 1 };
    assert.equal(assessFight(h, sim.memory, tuning, [a]).fight, true);
    h.inventory = {};
    const bare = assessFight(h, sim.memory, tuning, [a]);
    h.inventory = { spear: 1 };
    const armed = assessFight(h, sim.memory, tuning, [a]);
    assert.ok(armed.score > bare.score);
    const b = wolf(sim, 3.5, 1);
    const pack = assessFight(h, sim.memory, tuning, [a, b]);
    assert.equal(pack.pack, true);
    assert.equal(pack.fight, false);
    stepSim(sim);
    assert.equal(h.action.type, 'flee');

    sim.world.animals = [a];
    h.needs.health = 20;
    assert.equal(assessFight(h, sim.memory, tuning, [a]).fight, false);
    h.needs.health = h.stats.maxHealth;
    const before = assessFight(h, sim.memory, tuning, [a]).score;
    h.stats.strength += 3;
    assert.ok(assessFight(h, sim.memory, tuning, [a]).score > before);
  });

  test('Combat: fleeing looks further ahead, avoids corners and favours camp and fire', () => {
    const sim = make();
    const h = sim.human;
    h.x = 2.5; h.y = 2.5;
    const a = wolf(sim, 3, 0);
    const act = { type: 'flee', targetId: a.id, targetPos: { x: a.x, y: a.y } };
    const spot = chooseFleeSpot(sim, act);
    assert.ok(spot);
    assert.ok(spot.x >= 4 && spot.y >= 4, 'escape should move away from the corner: ' + JSON.stringify(spot));

    const s2 = make();
    const w2 = wolf(s2, -3, 0);
    s2.world.fires.push({ id: 8000, x: s2.human.x + 1, y: s2.human.y + 6, ttl: 1000 });
    s2.world.camp = { x: s2.human.x + 1, y: s2.human.y + 6, walls: [], torches: [] };
    const p2 = smartFleeSpot(s2, { type: 'flee', targetId: w2.id, targetPos: { x: w2.x, y: w2.y } });
    assert.ok(p2);
    assert.ok(Math.hypot(p2.x - s2.world.camp.x, p2.y - s2.world.camp.y) <= tuning.combat.fire.fireRadius + 1,
      'should flee toward camp and fire: ' + JSON.stringify(p2));
    assert.ok(tuning.combat.flee.searchRadiusTiles > 6);
  });

  test('Combat: fleeing rejects a dead end', () => {
    const sim = make();
    const h = sim.human, w = sim.world;
    // Build a horizontal dead-end corridor to the east, open only at the west.
    for (let x = 25; x <= 34; x++) {
      w.tiles[17 * w.width + x] = TILE.TREE;
      w.tiles[19 * w.width + x] = TILE.TREE;
    }
    for (let y = 17; y <= 19; y++) w.tiles[y * w.width + 35] = TILE.TREE;
    const a = wolf(sim, -2.5, 0);
    const spot = smartFleeSpot(sim, { type: 'flee', targetId: a.id, targetPos: { x: a.x, y: a.y } });
    assert.ok(spot);
    const inside = Math.floor(spot.y) === 18 && spot.x >= 25;
    assert.equal(inside, false, 'chose dead end ' + JSON.stringify(spot));
  });

  test('Combat: lit fires and held torches keep wolves at a distance', () => {
    for (const mode of ['fire', 'torch']) {
      const sim = make();
      const h = sim.human;
      if (mode === 'fire') sim.world.fires.push({ id: 8000, x: h.x, y: h.y, ttl: 1000 });
      else h.heldTorchUntil = sim.tick + 500;
      const a = wolf(sim, 2.6);
      const hp = h.needs.health;
      for (let i = 0; i < 30; i++) {
        h.action = { type: 'rest', targetPos: { x: h.x, y: h.y }, label: 'Rest' };
        stepSim(sim);
      }
      const r = mode === 'fire' ? tuning.combat.fire.fireRadius : tuning.combat.fire.torchRadius;
      assert.ok(d(a, h) >= r - 0.01, mode + ' distance ' + d(a, h));
      assert.equal(h.needs.health >= hp - 0.01, true);
    }
  });

  test('Combat: wounded wolf retreats and stops attacking', () => {
    const sim = make();
    const h = sim.human;
    const a = wolf(sim, 1.5);
    a.combatScaled = true;
    a.hp = Math.floor(a.maxHp * tuning.combat.wolf.retreatHealthFraction);
    assert.equal(checkWolfRetreat(sim, a, 'spear'), true);
    const start = d(a, h);
    for (let i = 0; i < 15; i++) stepSim(sim);
    assert.equal(a.state, 'retreat');
    assert.ok(d(a, h) > start);
    assert.equal(h.needs.health, h.stats.maxHealth);
  });

  test('Combat: weapon weight, strength, stamina and speed affect swings', () => {
    for (const id of ['barehanded', 'knife', 'spear', 'axe', 'hammer', 'spear_iron', 'knife_iron', 'axe_iron', 'hammer_iron', 'knife_obsidian']) {
      const w = tuning.combat.weapons[id];
      assert.ok(w && Number.isFinite(w.damage) && w.reach > 0 && w.weight > 0, id);
    }
    const base = deriveStats({ speed: 5 }, tuning);
    const strong = deriveStats({ strength: 10, speed: 5 }, tuning);
    const agile = deriveStats({ speed: 10 }, tuning);
    const enduring = deriveStats({ stamina: 10, speed: 5 }, tuning);
    assert.ok(swingStats(base, tuning, 'hammer').interval > swingStats(base, tuning, 'knife').interval);
    assert.ok(swingStats(base, tuning, 'hammer').stamina > swingStats(base, tuning, 'knife').stamina);
    assert.ok(swingStats(strong, tuning, 'hammer').stamina < swingStats(base, tuning, 'hammer').stamina);
    assert.ok(swingStats(strong, tuning, 'hammer').interval <= swingStats(base, tuning, 'hammer').interval);
    assert.equal(swingStats(strong, tuning, 'knife').stamina, swingStats(base, tuning, 'knife').stamina);
    assert.ok(combatReserveMax(enduring, tuning) > combatReserveMax(base, tuning));
    assert.ok(swingStats(enduring, tuning, 'axe').stamina < swingStats(base, tuning, 'axe').stamina);
    const knifeGain = 1 - swingStats(agile, tuning, 'knife').speedFactor ** -1;
    const hammerGain = 1 - swingStats(agile, tuning, 'hammer').speedFactor ** -1;
    assert.ok(knifeGain > hammerGain && hammerGain > 0);
    assert.ok(agile.moveSpeed > base.moveSpeed);
  });

  test('Combat: no separate agility gene; Speed alone sets movement speed', () => {
    for (const k of ['defaults', 'labels', 'descriptions']) assert.equal('agility' in tuning.genes[k], false);
    const sim = createSim({ seed: 1000, biome: 'meadow', genes: { speed: 8 }, tuning, enableEvents: false });
    assert.equal('agility' in sim.human.stats, false);
    const e = tuning.genes.effects;
    assert.equal(sim.human.stats.moveSpeed, e.baseSpeedTilesPerSec + 8 * e.speedPerPoint);
  });

  test('Combat: dodge chance scales with Speed, drops when tired, and respects the cap', () => {
    const sim = make({ speed: 5 });
    const h = sim.human;
    const D = tuning.combat.dodge;
    const mid = dodgeChance(h, tuning);
    h.stats.speed = 1;
    assert.ok(dodgeChance(h, tuning) < mid);
    h.stats.speed = 10;
    assert.ok(dodgeChance(h, tuning) > mid);
    h.stats.speed = 100;
    assert.equal(dodgeChance(h, tuning), D.cap);
    h.stats.speed = 5;
    h.needs.stamina = 0;
    assert.ok(dodgeChance(h, tuning) < mid);
  });

  test('Combat: dodging an animal attack prevents damage and shows feedback', () => {
    for (const dodge of [true, false]) {
      const t = structuredClone(tuning);
      t.combat.dodge.baseChance = dodge ? 1 : 0;
      t.combat.dodge.perSpeedPoint = 0;
      t.combat.dodge.cap = 1;
      const sim = make({}, t);
      const h = sim.human;
      const a = wolf(sim, 0.8);
      a.attackCooldown = 0;
      const before = h.needs.health;
      stepSim(sim);
      assert.equal(h.combatStats.incomingAttacks, 1);
      if (dodge) {
        assert.equal(h.combatStats.dodges, 1);
        assert.ok(h.needs.health >= before);
        assert.equal(h.animalHarm.wolf || 0, 0);
        assert.ok(sim.log.some(l => /Dodged the wolf/.test(l.text)));
        assert.ok(sim.popups.some(p => p.text === 'Dodge!'));
      } else {
        assert.equal(h.combatStats.dodges || 0, 0);
        assert.ok(h.needs.health < before);
      }
    }
  });

  test('Combat: spear hits first and holds a wolf at bay', () => {
    const sim = make();
    const h = sim.human;
    h.inventory.spear = 1;
    sim.rng.chance = () => true;
    const a = wolf(sim, 1.8);
    if (a.combat) a.combat.dodgeChance = 0;
    stepSim(sim);
    assert.ok(a.hp < a.maxHp, 'spear should land the first hit');
    assert.ok(a.heldUntil > sim.tick);
    assert.equal(h.needs.health, h.stats.maxHealth);
  });

  test('Combat: learned weapon fit changes which weapon he prefers', () => {
    const sim = make();
    const h = sim.human;
    h.inventory = { knife: 1, axe: 1 };
    const first = chooseWeapon(h, sim.memory, tuning, { melee: true });
    const other = first === 'knife' ? 'axe' : 'knife';
    for (let i = 0; i < 8; i++) {
      recordObservation(sim.memory, { subject: first, relation: 'suits', object: 'me', success: false, value: -0.8, tick: sim.tick, tuning });
      recordObservation(sim.memory, { subject: other, relation: 'suits', object: 'me', success: true, value: 0.9, tick: sim.tick, tuning });
    }
    assert.equal(chooseWeapon(h, sim.memory, tuning, { melee: true }), other);
  });

  test('Combat: thrown spear does less damage, wears more, lands and is picked up', () => {
    const sim = make();
    const h = sim.human;
    h.inventory.spear = 1;
    h.durability = { spear: 100 };
    const deer = spawnAnimal(sim.world, 'deer', tuning.animals.deer, sim.rng, { x: h.x + 4, y: h.y });
    deer.hp = 200; deer.maxHp = 200;
    sim.rng.chance = () => true;
    throwSpear(sim, deer, 'spear');
    assert.equal(h.inventory.spear, 0);
    assert.equal(h.combatAnim.kind, 'throw');
    const p = sim.world.projectiles.find(p => p.kind === 'spear');
    assert.ok(p);
    assert.ok(p.dmg < (h.stats.baseAttack + tuning.combat.weapons.spear.damage) * 0.85);
    assert.ok(tuning.combat.throwing.durabilityLoss > tuning.tools.wearHunt);
    let landed = null;
    for (let i = 0; i < 30 && !landed; i++) {
      stepSim(sim);
      landed = sim.world.items.find(it => it.kind === 'spear' && it.thrown) || null;
    }
    assert.ok(landed, 'spear should land on the ground');
    assert.equal(landed.durability, 100 - tuning.combat.throwing.durabilityLoss);
    for (let i = 0; i < 150 && !(h.inventory.spear > 0); i++) stepSim(sim);
    assert.equal(h.inventory.spear, 1, 'human should walk back and pick up the spear');
    assert.equal(h.durability.spear, 100 - tuning.combat.throwing.durabilityLoss);
  });

  test('Combat: fired arrows remain intact or become sticks and are collected', () => {
    const sim = make();
    const h = sim.human;
    const p = { x: h.x + 3, y: h.y, ammo: 'arrow' };
    const original = sim.rng.chance;
    sim.rng.chance = () => true;
    const intact = dropArrow(sim, p, 'hit');
    sim.rng.chance = () => false;
    const broken = dropArrow(sim, { ...p, y: h.y + 1 }, 'miss');
    sim.rng.chance = original;
    assert.equal(intact.kind, 'arrow');
    assert.equal(broken.kind, 'stick');
    for (let i = 0; i < 150 && (h.recoverables || []).length; i++) stepSim(sim);
    assert.equal(h.inventory.arrow, 1);
    assert.equal(h.inventory.stick, 1);
  });

  test('Combat: each weapon type has a distinct strike animation and a throw animation', () => {
    const sim = make();
    const h = sim.human;
    const art = {
      getSprite(key) {
        if (/^human_(idle|skin|hunt|chop|hammer)_side_f[0-3]$/.test(key)) return { key, width: 24, height: 24, anchor: [12, 23] };
        return null;
      }
    };
    const keys = new Set();
    for (const weapon of ['barehanded', 'knife', 'spear', 'axe', 'hammer']) {
      h.combatAnim = { kind: 'strike', weapon, type: weapon, tick: sim.tick, duration: 6 };
      const c = combatHumanSprite(art, sim);
      assert.ok(c, weapon);
      keys.add(c.sp.key);
    }
    assert.equal(keys.size, 5);
    h.combatAnim = { kind: 'throw', weapon: 'spear', type: 'spear', tick: sim.tick, duration: 6 };
    assert.equal(combatHumanSprite(art, sim).anim.kind, 'throw');
  });

  test('Combat: artist animations use weapon material, four facings and dressed variants', () => {
    const manifest = JSON.parse(fs.readFileSync(new URL('../assets/pack/manifest.json', import.meta.url), 'utf8'));
    const entries = new Map(manifest.assets.map(a => [a.key, a]));
    const art = {
      getSprite(key) {
        const a = entries.get(key);
        if (!a) return null;
        return { key, width: a.native_size[0], height: a.native_size[1], anchor: a.anchor, fps: a.fps, frames: a.frames, impactFrame: a.impact_frame, releaseFrame: a.release_frame };
      }
    };
    const sim = make();
    const h = sim.human;
    const cases = [
      ['knife', 'strike', 'strike_knife_stone'],
      ['knife_iron', 'strike', 'strike_knife_iron'],
      ['knife_obsidian', 'strike', 'strike_knife_obsidian'],
      ['spear', 'strike', 'strike_spear_stone'],
      ['spear_iron', 'strike', 'strike_spear_iron'],
      ['axe', 'strike', 'strike_axe_stone'],
      ['axe_iron', 'strike', 'strike_axe_iron'],
      ['spear', 'throw', 'hunt_throw_stone'],
      ['spear_iron', 'throw', 'hunt_throw_iron']
    ];
    const targets = { side: [2, 0], left: [-2, 0], down: [0, 2], up: [0, -2] };
    for (const dressed of [false, true]) {
      h.wearingClothing = dressed;
      for (const [dir, [dx, dy]] of Object.entries(targets)) {
        const target = { x: h.x + dx, y: h.y + dy, kind: 'wolf' };
        for (const [weapon, kind, expected] of cases) {
          h.inventory = { [weapon]: 1 };
          h.actionCooldown = 0;
          sim.world.projectiles = [];
          if (kind === 'throw') {
            const far = { ...target, id: 99999, kind: 'wolf', alive: true };
            throwSpear(sim, far, weapon);
          } else {
            h.knifeSwings = 0;
            beginSwing(sim, weapon, target);
          }
          for (let f = 0; f < 4; f++) {
            const c = combatHumanSprite(art, sim);
            assert.ok(c, weapon + ' ' + dir + ' frame ' + f);
            assert.equal(c.dedicated, true);
            assert.equal(c.sp.key, (dressed ? 'human_dress_' : 'human_') + expected + '_' + dir + '_f' + f);
            sim.tick++;
          }
          sim.tick -= 4;
        }
        h.knifeSwings = 1;
        beginSwing(sim, 'knife_obsidian', target);
        assert.equal(combatHumanSprite(art, sim).sp.key, (dressed ? 'human_dress_' : 'human_') + 'stab_knife_obsidian_' + dir + '_f0');

        h.combatAnim = null;
        const rng = sim.rng.chance;
        sim.rng.chance = () => true;
        tryDodge(sim, target);
        sim.rng.chance = rng;
        assert.equal(combatHumanSprite(art, sim).sp.key, (dressed ? 'human_dress_' : 'human_') + 'dodge_' + dir + '_f0');
        assert.equal(h.dodgeX, h.x);
        assert.equal(h.dodgeY, h.y);
        h.dodgeTick = null;
      }
    }

    // Without dedicated hammer art, vertical facing falls back to the last horizontal direction.
    h.wearingClothing = false;
    h.horizontalFacing = 'left';
    beginSwing(sim, 'hammer', { x: h.x, y: h.y - 2 });
    assert.equal(h.facing, 'up');
    const legacyArt = { getSprite(key) { return key.startsWith('human_strike_hammer') ? null : art.getSprite(key); } };
    const fallback = combatHumanSprite(legacyArt, sim);
    assert.equal(fallback.dedicated, false);
    assert.match(fallback.sp.key, /^human_hammer_stone_left_f/);

    for (const key of manifest._newKeys_combat) {
      for (const k of [key, key + '_hc']) {
        const a = entries.get(k);
        assert.ok(a, 'missing manifest entry ' + k);
        assert.ok(fs.existsSync(new URL('../assets/pack/' + a.files.native, import.meta.url)), 'missing file ' + k);
      }
    }
  });

  test('Combat: thrown spear is released on frame 2 of the throw animation', () => {
    const sim = make();
    const h = sim.human;
    h.inventory.spear_iron = 1;
    const deer = spawnAnimal(sim.world, 'deer', tuning.animals.deer, sim.rng, { x: h.x, y: h.y - 4 });
    deer.hp = 200; deer.maxHp = 200;
    sim.rng.chance = () => true;
    throwSpear(sim, deer, 'spear_iron');
    const p = sim.world.projectiles.find(p => p.kind === 'spear');
    const start = sim.tick;
    const x = p.x, y = p.y;
    assert.equal(p.pending, true);
    stepSim(sim);
    assert.equal(sim.tick - start, 1);
    assert.equal(p.pending, true);
    assert.deepEqual([p.x, p.y], [x, y]);
    stepSim(sim);
    assert.equal(sim.tick - start, 2);
    assert.equal(p.pending, false);
    stepSim(sim);
    assert.ok(p.y < y, 'released spear should travel north');
  });


  test('Animals: every species rolls correlated combat stats within its species brackets', () => {
    const sim = make();
    for (const [kind, def] of Object.entries(tuning.animals)) {
      assert.ok(def.combat, kind + ' has combat stats');
      const seen = new Set();
      const animals = [];
      for (let i = 0; i < 60; i++) {
        const a = spawnAnimal(sim.world, kind, def, sim.rng, { x: 10.5, y: 10.5 });
        assert.ok(a.combat, kind + ' rolled stats');
        for (const key of ANIMAL_STAT_KEYS) {
          const range = def.combat[key];
          assert.equal(range.length, 2, kind + '.' + key);
          assert.ok(range[0] <= range[1], kind + '.' + key);
          assert.ok(a.combat[key] >= range[0] && a.combat[key] <= range[1], kind + '.' + key + '=' + a.combat[key]);
        }
        assert.equal(a.hp, a.combat.health);
        assert.equal(a.maxHp, a.combat.health);
        seen.add(a.combat.variant);
        animals.push(a);
      }
      assert.deepEqual([...seen].sort(), ['average', 'large', 'small']);
      animals.sort((a, b) => a.combat.roll - b.combat.roll);
      const small = animals[0], large = animals[animals.length - 1];
      assert.ok(large.hp > small.hp, kind + ' larger animal is tougher');
      assert.ok(large.combat.damage >= small.combat.damage);
      assert.ok(large.combat.spriteScale > small.combat.spriteScale);
      assert.equal(animalName(large, def), 'Large ' + def.label.toLowerCase());
    }
    const A = tuning.animals;
    assert.ok(A.wolf.combat.moveSpeed[0] > A.bear.combat.moveSpeed[1]);
    assert.ok(A.wolf.combat.attackIntervalTicks[1] < A.bear.combat.attackIntervalTicks[0]);
    assert.ok(A.bear.combat.health[0] > A.wolf.combat.health[1]);
    assert.ok(A.bear.combat.damage[0] > A.wolf.combat.damage[1]);
    for (const prey of ['rabbit', 'deer', 'fish', 'chicken']) assert.ok(A[prey].combat.damage[1] < A.wolf.combat.damage[0]);
  });

  test('Animals: stat rolls and subsequent simulation are deterministic for a seed', () => {
    const run = seed => {
      const sim = createSim({ seed, biome: 'woodland', tuning, enableEvents: false });
      const initial = structuredClone(sim.world.animals.map(a => [a.kind, a.combat]));
      for (let i = 0; i < 600 && sim.human.alive; i++) stepSim(sim);
      applyNudge(sim, Object.keys(tuning.nudges).find(k => tuning.nudges[k].kind === 'spawn_animal'));
      return { initial, later: sim.world.animals.map(a => [a.id, a.kind, a.x, a.y, a.hp, a.combat]) };
    };
    const a = run(1234), b = run(1234), c = run(4321);
    assert.deepEqual(a, b);
    assert.notDeepEqual(a.initial, c.initial);
    assert.ok(a.later.every(x => x[5] && typeof x[5].roll === 'number'));
  });

  test('Animals: retaliation depends on reach, and toughness and dodging reduce damage', () => {
    const sim = make();
    const a = wolf(sim, 1);
    const knife = retaliationChance(sim, a, tuning.combat.weapons.knife.reach, 1);
    const spear = retaliationChance(sim, a, tuning.combat.weapons.spear.reach, 1.8);
    assert.ok(knife > spear);

    const bear = spawnAnimal(sim.world, 'bear', tuning.animals.bear, sim.rng, { x: 10.5, y: 10.5 });
    bear.combat.dodgeChance = 0;
    assert.equal(animalReceiveDamage(sim, bear, 20), Math.round(20 * (1 - bear.combat.toughness)));
    bear.combat.dodgeChance = 1;
    assert.equal(animalReceiveDamage(sim, bear, 20), null);
  });

  test('Animals: boars stay passive until provoked, then charge', () => {
    const sim = make();
    const h = sim.human;
    const boar = spawnAnimal(sim.world, 'boar', tuning.animals.boar, sim.rng, { x: h.x + 3, y: h.y });
    stepSim(sim);
    assert.equal(boar.chargeUntil, undefined);
    assert.notEqual(boar.state, 'hunt');
    boar.x = h.x + 3; boar.y = h.y;
    provokeAnimal(sim, boar);
    assert.ok(boar.chargeUntil > sim.tick);
    const before = d(boar, h);
    stepSim(sim);
    assert.equal(boar.state, 'hunt');
    assert.ok(d(boar, h) < before || h.needs.health < h.stats.maxHealth);
  });


  test('Combat2: all second-batch animations, projectiles and wolf states map to real art', () => {
    const manifest = JSON.parse(fs.readFileSync(new URL('../assets/pack/manifest.json', import.meta.url), 'utf8'));
    const entries = new Map(manifest.assets.map(a => [a.key, a]));
    const keys = manifest._newKeys_combat2;
    assert.equal(keys.length, 249);
    for (const key of keys) {
      for (const k of [key, key + '_hc']) {
        const a = entries.get(k);
        assert.ok(a, 'missing manifest entry ' + k);
        for (const scale of ['native', '1x', '2x', '3x']) {
          assert.ok(fs.existsSync(new URL('../assets/pack/' + a.files[scale], import.meta.url)), 'missing file ' + k + ' ' + scale);
        }
      }
    }

    const used = new Set();
    const art = {
      getSprite(key) {
        const a = entries.get(key);
        if (!a) return null;
        return { key, img: { key }, width: a.native_size[0], height: a.native_size[1], anchor: a.anchor, fps: a.fps, frames: a.frames };
      },
      getAnim() { return null; }
    };
    const drawn = [];
    const ctx = {
      save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
      drawImage(img) { drawn.push(img.key); used.add(img.key); }
    };
    const sim = make();
    const h = sim.human;
    const cases = [
      ['barehanded', 'strike', 'strike_barehanded'],
      ['hammer', 'strike', 'strike_hammer_stone'],
      ['hammer_iron', 'strike', 'strike_hammer_iron'],
      ['hammer_obsidian', 'strike', 'strike_hammer_obsidian'],
      ['spear_obsidian', 'strike', 'strike_spear_obsidian'],
      ['axe_obsidian', 'strike', 'strike_axe_obsidian'],
      ['spear_obsidian', 'throw', 'hunt_throw_obsidian']
    ];
    const targets = { side: [2, 0], left: [-2, 0], down: [0, 2], up: [0, -2] };
    for (const dressed of [false, true]) {
      h.wearingClothing = dressed;
      for (const [dir, [dx, dy]] of Object.entries(targets)) {
        for (const [weapon, kind, expected] of cases) {
          h.inventory = weapon === 'barehanded' ? {} : { [weapon]: 1 };
          h.actionCooldown = 0;
          h.nextThrowTick = 0;
          sim.world.projectiles = [];
          const target = { x: h.x + dx, y: h.y + dy, id: 99999, kind: 'wolf', alive: true };
          if (kind === 'throw') {
            throwSpear(sim, target, weapon);
            assert.equal(sim.world.projectiles.length, 1);
            const p = sim.world.projectiles[0];
            assert.equal(p.pending, true);
            assert.equal(p.releaseTick - sim.tick, 2);
          } else {
            beginSwing(sim, weapon, target);
          }
          for (let f = 0; f < 4; f++) {
            const c = combatHumanSprite(art, sim);
            const key = (dressed ? 'human_dress_' : 'human_') + expected + '_' + dir + '_f' + f;
            assert.ok(c, key);
            assert.equal(c.dedicated, true, key);
            assert.equal(c.sp.key, key);
            used.add(c.sp.key);
            sim.tick++;
          }
          sim.tick -= 4;
        }
      }
    }

    for (let i = 0; i < COMBAT_DIRS.length; i++) {
      const angle = i * Math.PI / 4;
      drawSpearFlight(ctx, art, { x: 1, y: 1, vx: Math.cos(angle), vy: Math.sin(angle), weapon: 'spear_obsidian', material: 'obsidian' }, 16, 1);
      assert.equal(drawn.at(-1), 'fx_spear_obsidian_flight_' + COMBAT_DIRS[i]);
    }
    drawGroundWeapon(ctx, art, { x: 1, y: 1, kind: 'spear_obsidian', thrown: true, material: 'obsidian' }, 16, 1, 1);
    assert.equal(drawn.at(-1), 'item_spear_obsidian_ground');

    for (const facing of ['right', 'left']) {
      const suffix = facing === 'left' ? '_left' : '';
      const w = wolf(sim, 2);
      w.facing = facing;
      addHitFx(sim, w, 'knife', 5);
      const hurtFrames = new Set();
      for (let i = 0; i < 6; i++) {
        assert.equal(drawCombatAnimal(ctx, art, sim, w, 0, 16, 1), true);
        hurtFrames.add(drawn.at(-1));
        sim.tick++;
      }
      assert.deepEqual([...hurtFrames], [0, 1, 2, 3].map(f => 'animal_wolf_hurt' + suffix + '_f' + f));
      w.hp = 1;
      assert.equal(checkWolfRetreat(sim, w, 'knife'), true);
      w.facing = facing;
      for (let f = 0; f < 4; f++) {
        assert.equal(drawCombatAnimal(ctx, art, sim, w, f / 10 + 0.001, 16, 1), true);
        assert.equal(drawn.at(-1), 'animal_wolf_retreat' + suffix + '_f' + f);
      }
    }
    assert.deepEqual(keys.filter(k => !used.has(k)), [], 'every combat2 key is used by the renderer');
  });

}
