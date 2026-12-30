import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSim, stepSim } from '../js/sim.js';
import { TILE, spawnAnimal } from '../js/world.js';
import { createAudioManager, drainSounds, emitSound, soundCooldown, AUDIO_MUTED_KEY, AUDIO_VOLUME_KEY } from '../js/audio.js';
import * as D from '../js/delve.js';
import * as C from '../js/combat.js';
import { currentCave, caveWalkable } from '../js/caves.js';
import { perimeterProgress, placeCampOutput } from '../js/camp2.js';
import { updateStages } from '../js/stages.js';
import { drinkWaterskin } from '../js/tools.js';

export function registerAudioTests(test, tuning) {
  const audioUrl = new URL('../assets/audio/', import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', audioUrl), 'utf8'));

  function storage() {
    const data = new Map();
    return { getItem: k => data.has(k) ? data.get(k) : null, setItem: (k, v) => data.set(k, String(v)) };
  }
  function mockAudio(store = storage()) {
    let time = 1000;
    const sources = [];
    const node = () => ({ connect() {}, disconnect() {} });
    const ctx = {
      state: 'running', currentTime: 0, destination: node(),
      createGain() { return { ...node(), gain: { value: 1, setValueAtTime(v) { this.value = v; } } }; },
      createBuffer() { return {}; },
      createBufferSource() {
        const s = { ...node(), playbackRate: { value: 1 }, start(t) { this.started = t; }, stop() { this.stopped = true; } };
        sources.push(s);
        return s;
      },
      resume() { return Promise.resolve(); }
    };
    const a = createAudioManager({ storage: store, now: () => time, random: () => 0.25, createContext: () => ctx });
    a.ctx = ctx;
    a.master = ctx.createGain();
    a.master.gain.value = a.muted ? 0 : a.volume;
    a.manifest = manifest;
    for (const k of Object.keys(manifest)) a.buffers.set(k, { key: k });
    return { a, ctx, sources, store, advance(ms) { time += ms; } };
  }

  function make() {
    const sim = createSim({ seed: 1000, biome: 'meadow', tuning, enableEvents: false });
    const h = sim.human, w = sim.world;
    sim.stage.level = 4;
    sim.stage.replanned = true;
    w.animals = [];
    Object.assign(h.needs, { hunger: 95, thirst: 95, sleep: 95, stamina: 95, temp: 60 });
    w.camp = {
      x: Math.floor(h.x) + .5, y: Math.floor(h.y) + .5, setTick: 0, establishedDay: 1,
      tent: null, bed: null, nightsSurvived: 0, walls: [], torches: []
    };
    const heard = [];
    sim.onSound = e => heard.push(e.key);
    return { sim, h, w, heard };
  }
  function take(sim) { return drainSounds(sim).map(e => e.key); }
  function act(sim, action, done, limit = 300) {
    const h = sim.human;
    const current = { ...action };
    for (let i = 0; i < limit; i++) {
      if (!(h.crafting && action.type === 'craft')) h.action = current;
      stepSim(sim);
      if (done()) return;
    }
    assert.fail('action did not complete: ' + action.type);
  }
  function openCave(sim, i = 0) {
    const h = sim.human;
    h.inventory.axe = 1;
    const f = D.caveFront(sim, i);
    h.x = f.x; h.y = f.y;
    for (let n = 0; n < 10 && sim.world.caveMouths[i].state !== 'open'; n++) assert.ok(D.chopCaveMouth(sim, i));
    assert.equal(sim.world.caveMouths[i].state, 'open');
  }

  test('Audio: all 28 manifest sounds exist and are referenced by game code', () => {
    const keys = Object.keys(manifest).filter(k => !manifest[k].file.includes('/'));
    assert.equal(keys.length, 28);
    const js = new URL('../js/', import.meta.url);
    const code = fs.readdirSync(js).filter(f => f.endsWith('.js') && f !== 'audio.js')
      .map(f => fs.readFileSync(new URL(f, js), 'utf8')).join('\n');
    const audio = fs.readFileSync(new URL('audio.js', js), 'utf8');
    const craft = audio.slice(audio.indexOf('export function craftSound'), audio.indexOf('const clamp01'));
    for (const [key, def] of Object.entries(manifest).filter(([k]) => keys.includes(k))) {
      assert.equal(def.file, key + '.mp3');
      const file = new URL(def.file, audioUrl);
      assert.ok(fs.existsSync(file), 'missing ' + def.file);
      assert.ok(fs.statSync(file).size > 0, 'empty ' + def.file);
      assert.ok(code.includes("'" + key + "'") || craft.includes("'" + key + "'"), 'unwired ' + key);
    }
    assert.deepEqual(fs.readdirSync(audioUrl).filter(f => f.endsWith('.py')), []);
  });

  test('Audio: Node fallback, mute and volume persistence', () => {
    const noop = createAudioManager({ storage: null });
    assert.equal(noop.play('sfx_ui_click'), false);
    assert.equal(noop.getState().contextState, 'locked');
    noop.setMuted(true);
    noop.setVolume(.3);

    const { a, store, sources } = mockAudio();
    assert.equal(a.muted, false);
    assert.equal(a.volume, .8);
    assert.ok(a.play('sfx_chop_wood'));
    const v = [...a.voices][0];
    assert.equal(v.gain.gain.value, manifest.sfx_chop_wood.volume);
    assert.equal(a.master.gain.value, .8);
    assert.equal(sources[0].started, 0);
    assert.ok(Math.abs(sources[0].playbackRate.value - .98) < 1e-9);
    a.random = () => 1;
    assert.ok(a.play('sfx_mine_rock'));
    assert.ok(Math.abs(sources[1].playbackRate.value - 1.04) < 1e-9);
    assert.ok(a.play('sfx_ui_click'));
    assert.equal(sources[2].playbackRate.value, 1);

    a.setVolume(.35);
    a.setMuted(true);
    assert.equal(a.voices.size, 0);
    assert.equal(a.master.gain.value, 0);
    assert.equal(a.play('sfx_discovery'), false);
    assert.equal(store.getItem(AUDIO_MUTED_KEY), 'true');
    assert.equal(store.getItem(AUDIO_VOLUME_KEY), '0.35');
    const restored = createAudioManager({ storage: store });
    assert.equal(restored.muted, true);
    assert.equal(restored.volume, .35);
    a.toggleMute();
    assert.equal(a.muted, false);
    assert.equal(a.master.gain.value, .35);
    a.setVolume(4);
    assert.equal(a.volume, 1);
    a.setVolume(-1);
    assert.equal(a.volume, 0);
  });

  test('Audio: cooldowns, voice cap and speed-aware suppression', () => {
    const { a, advance } = mockAudio();
    assert.ok(a.play('sfx_chop_wood'));
    advance(99);
    assert.equal(a.play('sfx_chop_wood'), false);
    advance(1);
    assert.ok(a.play('sfx_chop_wood'));
    a.stopAll();

    a.setSpeed(4);
    assert.ok(soundCooldown('sfx_chop_wood', 4) > soundCooldown('sfx_chop_wood', 1));
    advance(150);
    assert.equal(a.play('sfx_chop_wood'), false);
    advance(150);
    assert.ok(a.play('sfx_chop_wood'));
    a.stopAll();

    a.setSpeed(1);
    const world = ['sfx_dig', 'sfx_eat', 'sfx_drink', 'sfx_pickup', 'sfx_mine_rock', 'sfx_swing_melee'];
    for (const k of world) a.play(k);
    assert.equal(a.voices.size, a.maxVoices);
    assert.ok(a.play('sfx_stage_up'), 'milestones can replace a world sound');
    assert.equal(a.voices.size, a.maxVoices);

    for (const speed of [16, 0]) {
      a.setSpeed(speed);
      assert.ok([...a.voices].every(v => v.priority));
      a.stopAll();
      advance(2000);
      for (const k of ['sfx_chop_wood', 'sfx_hit_flesh', 'sfx_mine_rock', 'sfx_mine_obsidian']) assert.equal(a.play(k), false, k + ' at ' + speed);
      for (const k of ['sfx_ui_click', 'sfx_journal_open', 'sfx_discovery', 'sfx_stage_up']) assert.ok(a.play(k), k + ' at ' + speed);
    }

    const sim = { tick: 3, soundQueue: [] };
    for (let i = 0; i < 200; i++) emitSound(sim, 'sfx_dig');
    assert.ok(sim.soundQueue.length <= 64);
    a.setSpeed(1);
    a.stopAll();
    assert.equal(a.drain(sim), 1);
    assert.equal(sim.soundQueue.length, 0);
  });

  test('Audio: gathering, eating, drinking and crafting emit sounds', () => {
    const { sim, h, w } = make();
    sim.stage.level = 3;
    w.tiles.fill(TILE.GRASS);
    if (w.props) w.props.fill(null);
    w.camp = null;
    w.fires = [];
    h.x = 24.5; h.y = 18.5;
    h.inventory = { axe: 1, meat_cooked: 1, waterskin: 1 };
    w.tiles[18 * w.width + 25] = TILE.TREE;
    act(sim, { type: 'chop', treeTx: 25, treeTy: 18, targetPos: { x: 25.5, y: 18.5 }, label: 'Chop' },
      () => sim.soundQueue.some(e => e.key === 'sfx_chop_wood'));
    take(sim);

    h.needs.hunger = 40;
    act(sim, { type: 'eat_item', itemKind: 'meat_cooked', label: 'Eat' }, () => !(h.inventory.meat_cooked > 0));
    assert.ok(take(sim).includes('sfx_eat'));

    act(sim, { type: 'drink', targetPos: { x: h.x, y: h.y }, label: 'Drink' }, () => sim.soundQueue.some(e => e.key === 'sfx_drink'));
    take(sim);
    h.waterskinWater = 1;
    assert.ok(drinkWaterskin(sim));
    assert.deepEqual(take(sim), ['sfx_drink']);

    w.items.push({ id: w.nextId++, kind: 'stick', x: h.x, y: h.y });
    const item = w.items[w.items.length - 1];
    act(sim, { type: 'gather', targetId: item.id, label: 'Gather' }, () => !w.items.includes(item));
    assert.ok(take(sim).includes('sfx_pickup'));

    h.stats.intelligence = 10;
    h.inventory = { stick: 12, flint: 6, stone: 6, fibre: 6 };
    const craft = id => {
      let finished = false;
      for (let i = 0; i < 400 && !finished; i++) {
        if (!h.crafting) h.action = { type: 'craft', recipeId: id, targetPos: { x: h.x, y: h.y }, label: id };
        stepSim(sim);
        finished = sim.soundQueue.some(e => ['sfx_craft_knap', 'sfx_fire_ignite', 'sfx_craft_build'].includes(e.key));
      }
      assert.ok(finished, 'craft ' + id);
      return take(sim);
    };
    sim.rng.chance = () => true;
    const fire = craft('fire');
    assert.ok(fire.includes('sfx_fire_ignite'), JSON.stringify(fire));
    assert.ok(fire.includes('sfx_discovery'), JSON.stringify(fire));
    const knife = craft('knife');
    assert.ok(knife.includes('sfx_craft_knap'), JSON.stringify(knife));
  });

  test('Audio: digging roots emits the digging sound', () => {
    const { sim, h, w } = make();
    h.inventory.digging_stick = 1;
    h.needs.hunger = 40;
    const p = { id: w.nextId++, kind: 'root', x: h.x, y: h.y, available: true };
    w.plants = [p];
    act(sim, { type: 'forage', targetId: p.id, label: 'Forage' }, () => !p.available, 30);
    assert.ok(take(sim).includes('sfx_dig'));
  });

  test('Audio: cave opening, transitions, mining and ore drops emit sounds', () => {
    const { sim, h, heard } = make();
    const i = sim.world.caveMouths.length > 1 ? 1 : 0;
    openCave(sim, i);
    let s = take(sim);
    assert.equal(s.filter(k => k === 'sfx_plank_break').length, tuning.caves.plankHp);
    assert.ok(s.includes('sfx_discovery'));
    assert.ok(D.enterCave(sim, i));
    assert.deepEqual(take(sim), ['sfx_cave_enter']);
    const c = currentCave(sim);
    h.inventory.pickaxe_iron = 1;
    const stand = d => {
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (caveWalkable(c, d.x + dx, d.y + dy)) { h.x = d.x + dx + .5; h.y = d.y + dy + .5; return; }
      }
      assert.fail('no adjacent tile');
    };
    const coal = c.deposits.find(d => d.type === 'coal');
    stand(coal);
    assert.ok(D.mineStrike(sim, coal));
    assert.deepEqual(take(sim), ['sfx_mine_rock']);
    while (coal.state !== 'depleted') assert.ok(D.mineStrike(sim, coal));
    s = take(sim);
    assert.deepEqual(s.slice(-2), ['sfx_mine_rock', 'sfx_ore_pop']);

    const ob = c.deposits.find(d => d.type === 'obsidian');
    stand(ob);
    assert.ok(D.mineStrike(sim, ob));
    assert.deepEqual(take(sim), ['sfx_mine_obsidian']);

    const drop = c.items.find(it => it.kind === 'coal');
    sim.tick = drop.readyAt;
    h.x = drop.x + .5; h.y = drop.y + .5;
    assert.ok(D.collectCaveItem(sim, drop));
    assert.ok(take(sim).includes('sfx_pickup'));
    assert.ok(D.exitCave(sim));
    assert.deepEqual(take(sim), ['sfx_cave_exit']);
    assert.ok(heard.includes('sfx_cave_exit'));
  });

  test('Audio: workshop building, smelting and forging emit sounds', () => {
    const { sim, h } = make();
    h.inventory = { stone: 10, coal: 8, iron_ore: 6, stick: 10 };
    assert.equal(D.craftDelve(sim, 'iron_ingot'), false);
    assert.deepEqual(take(sim), []);
    assert.ok(D.craftDelve(sim, 'furnace'));
    assert.ok(take(sim).includes('sfx_craft_build'));
    assert.ok(D.craftDelve(sim, 'iron_ingot'));
    assert.ok(take(sim).includes('sfx_furnace_smelt'));
    h.inventory.iron_ingot = 5;
    h.inventory.stone = 20;
    assert.ok(D.craftDelve(sim, 'anvil'));
    take(sim);
    h.inventory.iron_ingot = 3;
    assert.ok(D.craftDelve(sim, 'knife_iron'));
    assert.ok(take(sim).includes('sfx_anvil_forge'));
  });

  test('Audio: completing a stage emits the stage-up sound', () => {
    const { sim } = make();
    sim.stage.level = 3;
    const c = sim.world.camp;
    c.torches = [{ x: c.x, y: c.y, state: 'lit', fuel: 900, maxFuel: 900 }];
    for (let i = 0; i < 40 && perimeterProgress(sim).remaining > 0; i++) {
      if (!placeCampOutput(sim, 'fence')) break;
    }
    assert.ok(perimeterProgress(sim).complete);
    sim.stage.greenTicks = tuning.sim.dayLengthTicks * 10;
    sim.tick += 20;
    updateStages(sim);
    assert.equal(sim.stage.level, 4);
    assert.deepEqual(take(sim), ['sfx_stage_up']);
  });

  test('Audio: combat emits swing, bow, spear, impact, dodge and hurt sounds', () => {
    const setup = () => {
      const x = make();
      x.w.tiles.fill(TILE.GRASS);
      if (x.w.props) x.w.props.fill(null);
      x.w.camp = null; x.w.items = []; x.w.plants = [];
      x.h.x = 24.5; x.h.y = 18.5;
      return x;
    };
    {
      const { sim, h, w } = setup();
      const a = spawnAnimal(w, 'wolf', tuning.animals.wolf, sim.rng, { x: h.x + .8, y: h.y });
      C.beginSwing(sim, 'knife', a);
      C.addHitFx(sim, a, 'knife', 5);
      C.addHitFx(sim, a, 'hammer', 25);
      assert.deepEqual(take(sim), ['sfx_swing_melee', 'sfx_hit_flesh', 'sfx_hit_heavy']);
      sim.rng.chance = () => true;
      assert.ok(C.tryDodge(sim, a));
      assert.deepEqual(take(sim), ['sfx_dodge']);
    }
    {
      const { sim, h, w } = setup();
      h.inventory.spear = 1;
      const a = spawnAnimal(w, 'deer', tuning.animals.deer, sim.rng, { x: h.x + 4, y: h.y });
      C.throwSpear(sim, a, 'spear');
      const p = w.projectiles.find(p => p.kind === 'spear');
      if (p.pending) {
        assert.equal(take(sim).includes('sfx_spear_throw'), false);
        sim.tick = p.releaseTick;
        C.releasePendingSpear(sim, p);
      }
      assert.ok(take(sim).includes('sfx_spear_throw'));
    }
    {
      const { sim, h, w } = setup();
      h.inventory = { bow: 1, arrow: 3 };
      const a = spawnAnimal(w, 'deer', tuning.animals.deer, sim.rng, { x: h.x + 3, y: h.y });
      act(sim, { type: 'hunt', targetId: a.id, label: 'Hunt' }, () => sim.soundQueue.some(e => e.key === 'sfx_bow_release'), 30);
    }
    {
      const t = structuredClone(tuning);
      t.combat.dodge.baseChance = 0; t.combat.dodge.perSpeedPoint = 0;
      const sim = createSim({ seed: 1000, biome: 'meadow', tuning: t, enableEvents: false });
      const h = sim.human, w = sim.world;
      w.tiles.fill(TILE.GRASS); w.animals = [];
      const a = spawnAnimal(w, 'wolf', t.animals.wolf, sim.rng, { x: h.x + .8, y: h.y });
      a.state = 'hunt'; a.targetX = h.x; a.targetY = h.y; a.attackCooldown = 0;
      stepSim(sim);
      assert.ok(take(sim).includes('sfx_human_hurt'));
    }
  });

  test('Audio: social and ambient pack files and loop points are in the game audio folder', () => {
    const extra = Object.entries(manifest).filter(([, def]) => def.file.includes('/'));
    assert.equal(extra.filter(([, d]) => d.file.startsWith('social/')).length, 27);
    assert.equal(extra.filter(([, d]) => d.file.startsWith('ambient/')).length, 24);
    for (const [, def] of extra) {
      const file = new URL(def.file, audioUrl);
      assert.ok(fs.existsSync(file) && fs.statSync(file).size > 0, 'missing ' + def.file);
    }
    const sl = JSON.parse(fs.readFileSync(new URL('social/loops.json', audioUrl), 'utf8'));
    const al = JSON.parse(fs.readFileSync(new URL('ambient/loops.json', audioUrl), 'utf8'));
    for (const k of ['sfx_talk_loop_a', 'sfx_talk_loop_b', 'sfx_talk_loop_c', 'sfx_teach_loop', 'sfx_laugh_loop', 'sfx_argue_loop', 'amb_fireside']) {
      assert.equal(manifest[k].loop, true, k);
      assert.ok(sl[k] && sl[k].loopEnd > 0, 'loop points ' + k);
    }
    for (const k of ['amb_day', 'amb_night', 'amb_rain_light', 'amb_snow', 'amb_wind', 'amb_campfire', 'amb_cave', 'amb_water']) assert.ok(al[k] && al[k].loopEnd > 0, 'loop points ' + k);
  });
}
