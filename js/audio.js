// Browser audio playback and a pure simulation sound queue.
// Importing this module in Node never touches browser APIs.

export const AUDIO_MUTED_KEY = 'hunter_audio_muted';
export const AUDIO_VOLUME_KEY = 'hunter_audio_volume';
const QUEUE_LIMIT = 64;

const MILESTONES = new Set(['sfx_discovery', 'sfx_stage_up']);
const UI = new Set(['sfx_ui_click', 'sfx_journal_open', 'sfx_journal_page']);
export const VARIED_SOUNDS = new Set([
  'sfx_chop_wood', 'sfx_plank_break', 'sfx_mine_rock', 'sfx_mine_obsidian',
  'sfx_dig', 'sfx_craft_knap', 'sfx_craft_build', 'sfx_swing_melee',
  'sfx_hit_flesh', 'sfx_hit_heavy', 'sfx_anvil_forge', 'sfx_ore_pop',
  'sfx_eat', 'sfx_drink', 'sfx_pickup', 'sfx_bow_release', 'sfx_spear_throw', 'sfx_dodge'
]);

export function emitSound(sim, key) {
  if (!sim || !key) return false;
  if (!Array.isArray(sim.soundQueue)) sim.soundQueue = [];
  const event = { key, tick: sim.tick ?? 0 };
  sim.soundQueue.push(event);
  // Headless runs never drain the queue, so keep it bounded.
  if (sim.soundQueue.length > QUEUE_LIMIT) sim.soundQueue.splice(0, sim.soundQueue.length - QUEUE_LIMIT);
  if (typeof sim.onSound === 'function') sim.onSound(event);
  return true;
}

export function drainSounds(sim) {
  if (!sim || !Array.isArray(sim.soundQueue) || !sim.soundQueue.length) return [];
  return sim.soundQueue.splice(0, sim.soundQueue.length);
}

export function craftSound(recipe) {
  if (!recipe) return 'sfx_craft_knap';
  if (recipe.id === 'iron_ingot') return 'sfx_furnace_smelt';
  if (recipe.requiresStructure === 'anvil') return 'sfx_anvil_forge';
  if (recipe.output === 'fire_tile') return 'sfx_fire_ignite';
  if (/_placeable$|_section$/.test(recipe.output || '')) return 'sfx_craft_build';
  return 'sfx_craft_knap';
}

const clamp01 = v => Math.max(0, Math.min(1, v));

function defaultStorage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function soundCooldown(key, speed = 1) {
  if (UI.has(key)) return 50;
  if (MILESTONES.has(key)) return speed >= 16 ? 1200 : speed >= 4 ? 600 : 350;
  if (speed >= 4) return 300;
  return 100;
}

export class AudioManager {
  constructor(options = {}) {
    this.baseUrl = options.baseUrl || './assets/audio/';
    this.storage = 'storage' in options ? options.storage : defaultStorage();
    this.now = options.now || (() => (globalThis.performance?.now ? globalThis.performance.now() : Date.now()));
    this.random = options.random || Math.random;
    this.fetch = options.fetch || ((...args) => globalThis.fetch(...args));
    this.createContext = options.createContext || null;
    this.maxVoices = options.maxVoices || 5;
    this.muted = false;
    this.volume = 0.8;
    this.speed = 1;
    this.manifest = null;
    this.ctx = null;
    this.master = null;
    this.buffers = new Map();
    this.lastPlayed = new Map();
    this.voices = new Set();
    this.loadPromise = null;
    this.pendingUI = null;
    this.listeners = new Set();
    this.playedCount = 0;
    this.lastSound = null;
    try {
      const m = this.storage?.getItem(AUDIO_MUTED_KEY);
      if (m != null) this.muted = m === 'true' || m === '1';
      const v = this.storage?.getItem(AUDIO_VOLUME_KEY);
      if (v != null && v !== '' && Number.isFinite(Number(v))) this.volume = clamp01(Number(v));
    } catch { /* Storage may be unavailable in private browsing. */ }
  }

  save(key, value) {
    try { this.storage?.setItem(key, String(value)); } catch { /* Ignore unavailable storage. */ }
  }

  getState() {
    return {
      muted: this.muted, volume: this.volume, speed: this.speed,
      contextState: this.ctx?.state || 'locked',
      loaded: this.buffers.size, activeVoices: this.voices.size,
      playedCount: this.playedCount, lastSound: this.lastSound
    };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  applyVolume() {
    if (this.master && this.ctx) this.master.gain.setValueAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime);
    for (const fn of this.listeners) fn(this.getState());
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this.save(AUDIO_MUTED_KEY, this.muted);
    if (this.muted) {
      this.pendingUI = null;
      this.stopAll();
    }
    this.applyVolume();
    return this.muted;
  }

  toggleMute() { return this.setMuted(!this.muted); }

  setVolume(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return this.volume;
    this.volume = clamp01(n);
    this.save(AUDIO_VOLUME_KEY, this.volume);
    this.applyVolume();
    return this.volume;
  }

  isPriority(key) {
    const cat = this.manifest?.[key]?.category;
    return MILESTONES.has(key) || UI.has(key) || cat === 'ui' || cat === 'milestone';
  }

  setSpeed(speed) {
    this.speed = Number(speed) || 0;
    if (this.speed === 0 || this.speed >= 16) {
      for (const v of [...this.voices]) if (!v.priority) this.stopVoice(v);
    }
  }

  available() {
    if (this.createContext) return true;
    return typeof window !== 'undefined' && Boolean(window.AudioContext || window.webkitAudioContext);
  }

  // Call synchronously from a user gesture to satisfy Safari, iOS and WKWebView.
  unlock() {
    if (!this.available()) return Promise.resolve(false);
    try {
      if (!this.ctx) {
        const Ctor = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
        this.ctx = this.createContext ? this.createContext() : new Ctor();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.muted ? 0 : this.volume;
        if (typeof this.ctx.createDynamicsCompressor === 'function') {
          const limiter = this.ctx.createDynamicsCompressor();
          limiter.threshold.value = -6;
          limiter.knee.value = 6;
          limiter.ratio.value = 12;
          limiter.attack.value = 0.003;
          limiter.release.value = 0.15;
          this.master.connect(limiter);
          limiter.connect(this.ctx.destination);
        } else {
          this.master.connect(this.ctx.destination);
        }
      }
      const ctx = this.ctx;
      let resumed = null;
      if (ctx.state !== 'running') {
        try {
          const silent = ctx.createBufferSource();
          silent.buffer = ctx.createBuffer(1, 1, 22050);
          silent.connect(ctx.destination);
          silent.start(0);
        } catch { /* The silent buffer is only an iOS unlock aid. */ }
        if (typeof ctx.resume === 'function') {
          resumed = Promise.resolve(ctx.resume()).catch(() => {});
        }
      }
      const loading = this.load();
      return Promise.all([loading, resumed]).then(([ok]) => Boolean(ok));
    } catch {
      return Promise.resolve(false);
    }
  }

  bindUnlock(target = typeof window !== 'undefined' ? window : null) {
    if (!target?.addEventListener || !this.available()) return () => {};
    const handler = () => {
      if (!this.ctx || this.ctx.state !== 'running' || !this.loadPromise) this.unlock();
    };
    const events = ['pointerdown', 'pointerup', 'touchend', 'mousedown', 'click', 'keydown'];
    for (const e of events) target.addEventListener(e, handler, true);
    return () => { for (const e of events) target.removeEventListener(e, handler, true); };
  }

  load() {
    if (!this.ctx) return Promise.resolve(false);
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        try {
          const res = await this.fetch(this.baseUrl + 'manifest.json');
          if (!res.ok) throw new Error('Audio manifest: ' + res.status);
          this.manifest = await res.json();
          await Promise.all(Object.entries(this.manifest).map(async ([key, def]) => {
            try {
              const r = await this.fetch(this.baseUrl + def.file);
              if (!r.ok) throw new Error('Audio file: ' + r.status);
              const data = await r.arrayBuffer();
              const buffer = await new Promise((resolve, reject) => {
                const p = this.ctx.decodeAudioData(data, resolve, reject);
                if (p && typeof p.then === 'function') p.then(resolve, reject);
              });
              this.buffers.set(key, buffer);
            } catch (err) {
              console.warn('Could not load sound ' + key + ':', err?.message || err);
            }
          }));
          const pending = this.pendingUI;
          this.pendingUI = null;
          if (pending && this.now() - pending.at < 2000) this.play(pending.key);
          return true;
        } catch (err) {
          console.warn('Could not load audio:', err?.message || err);
          this.loadPromise = null;
          return false;
        }
      })();
    }
    return this.loadPromise;
  }

  play(key, options = {}) {
    if (this.muted || this.volume <= 0) return false;
    const speed = options.speed ?? this.speed;
    const priority = this.isPriority(key);
    if (!priority && (speed <= 0 || speed >= 16)) return false;
    if (!this.ctx) {
      if (priority && this.available()) this.pendingUI = { key, at: this.now() };
      return false;
    }
    const def = this.manifest?.[key];
    const buffer = this.buffers.get(key);
    if (!def || !buffer) {
      if (priority && !this.manifest) this.pendingUI = { key, at: this.now() };
      return false;
    }

    const now = this.now();
    const last = this.lastPlayed.get(key);
    if (last !== undefined && now - last < soundCooldown(key, speed)) return false;

    const same = [...this.voices].filter(v => v.key === key);
    if (same.length >= 2) return false;

    const cap = !priority && speed >= 4 ? Math.min(3, this.maxVoices) : this.maxVoices;
    if (this.voices.size >= cap) {
      if (!priority) return false;
      const victim = [...this.voices].find(v => !v.priority) || [...this.voices].find(v => !MILESTONES.has(v.key));
      if (!victim) return false;
      this.stopVoice(victim);
    }

    try {
      const ctx = this.ctx;
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      source.buffer = buffer;
      source.loop = false;
      const rate = VARIED_SOUNDS.has(key) ? 0.96 + this.random() * 0.08 : 1;
      source.playbackRate.value = rate;
      gain.gain.value = typeof def.volume === 'number' ? def.volume : 1;
      source.connect(gain);
      gain.connect(this.master);
      const voice = { key, source, gain, priority };
      this.voices.add(voice);
      source.onended = () => {
        this.voices.delete(voice);
        try { source.disconnect(); gain.disconnect(); } catch { /* Already disconnected. */ }
      };
      source.start(0);
      this.lastPlayed.set(key, now);
      this.playedCount++;
      this.lastSound = key;
      return true;
    } catch {
      for (const v of [...this.voices]) if (v.key === key && !v.source.buffer) this.voices.delete(v);
      return false;
    }
  }

  drain(sim) {
    const events = drainSounds(sim);
    let played = 0;
    for (const e of events) if (this.play(typeof e === 'string' ? e : e.key)) played++;
    return played;
  }

  stopVoice(v) {
    this.voices.delete(v);
    try { v.source.stop(); } catch { /* Already stopped. */ }
    try { v.source.disconnect(); v.gain.disconnect(); } catch { /* Already disconnected. */ }
  }

  stopAll() {
    for (const v of [...this.voices]) this.stopVoice(v);
    if (this.layers || this.socialLoops) this.stopLoops();
  }
}

export function createAudioManager(options) {
  return new AudioManager(options);
}

// ---------------------------------------------------------------------------
// Looping layers (ambient beds, social talk/teach loops) and schedulers.
// Uses Web Audio buffer sources with source.loop = true and loopStart/loopEnd
// from the packs' loops.json files (never the HTML <audio loop> attribute).
// ---------------------------------------------------------------------------

export const TALK_VOICES = ['sfx_talk_loop_a', 'sfx_talk_loop_b', 'sfx_talk_loop_c'];

const AMBIENT_LOOPS = ['amb_day', 'amb_night', 'amb_rain_light', 'amb_rain_heavy', 'amb_snow', 'amb_wind', 'amb_campfire', 'amb_cave', 'amb_water', 'amb_fireside'];

function ramp(param, value, seconds, now) {
  try {
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    param.linearRampToValueAtTime(value, now + Math.max(0.001, seconds));
  } catch {
    param.value = value;
  }
}

Object.assign(AudioManager.prototype, {
  // Load loop points once the manifest is loaded.
  async loadLoopPoints() {
    if (this.loopPoints) return this.loopPoints;
    this.loopPoints = {};
    for (const f of ['social/loops.json', 'ambient/loops.json']) {
      try {
        const r = await this.fetch(this.baseUrl + f);
        if (r.ok) Object.assign(this.loopPoints, await r.json());
      } catch { /* Loop points fall back to buffer duration. */ }
    }
    return this.loopPoints;
  },

  ensureLayers() {
    if (!this.layers) this.layers = new Map();
    if (!this.socialLoops) this.socialLoops = new Map();
    if (!this.pendingSocial) this.pendingSocial = [];
  },

  startLoopSource(key, gainValue = 0) {
    const ctx = this.ctx;
    const buffer = this.buffers.get(key);
    if (!ctx || !buffer || !this.master) return null;
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    src.buffer = buffer;
    src.loop = true;
    const lp = this.loopPoints?.[key];
    src.loopStart = lp?.loopStart ?? 0;
    // If the decoder kept MP3 padding the buffer is longer than the loop; stop at loopEnd.
    src.loopEnd = lp?.loopEnd && lp.loopEnd <= buffer.duration + 0.05 ? lp.loopEnd : buffer.duration;
    gain.gain.value = gainValue;
    src.connect(gain);
    gain.connect(this.master);
    src.start(0);
    return { key, src, gain, level: gainValue };
  },

  // Ambient layer gain: target in 0..1 multiplied by the manifest volume.
  setLayer(key, target, fadeSec) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.ensureLayers();
    let layer = this.layers.get(key);
    if (!layer) {
      if (target <= 0.001) return;
      layer = this.startLoopSource(key, 0);
      if (!layer) return;
      this.layers.set(key, layer);
    }
    const vol = this.manifest?.[key]?.volume;
    const v = Math.max(0, target) * (typeof vol === 'number' ? vol : 1);
    if (Math.abs(v - layer.level) < 0.002) return;
    layer.level = v;
    ramp(layer.gain.gain, v, fadeSec, this.ctx.currentTime);
  },

  // Social loop tied to an id (e.g. a colonist). Restarts if the key changes.
  setSocialLoop(id, key, on, fadeSec = 0.08) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.ensureLayers();
    const cur = this.socialLoops.get(id);
    if (cur && (!on || cur.key !== key)) {
      this.fadeOutLoop(cur, fadeSec);
      this.socialLoops.delete(id);
    }
    if (!on || !key) return;
    if (this.socialLoops.get(id)) return;
    if (this.speed <= 0 || this.speed >= 16) return;
    const loop = this.startLoopSource(key, 0);
    if (!loop) return;
    const vol = this.manifest?.[key]?.volume;
    ramp(loop.gain.gain, typeof vol === 'number' ? vol : 0.45, 0.06, this.ctx.currentTime);
    this.socialLoops.set(id, loop);
  },

  fadeOutLoop(loop, fadeSec = 0.08) {
    if (!loop || !this.ctx) return;
    const now = this.ctx.currentTime;
    const f = Math.max(0.05, Math.min(0.1, fadeSec));
    ramp(loop.gain.gain, 0, f, now);
    try { loop.src.stop(now + f + 0.02); } catch { /* Already stopped. */ }
  },

  stopLoops() {
    this.ensureLayers();
    for (const l of this.layers.values()) this.fadeOutLoop(l, 0.1);
    for (const l of this.socialLoops.values()) this.fadeOutLoop(l, 0.08);
    this.layers.clear();
    this.socialLoops.clear();
    this.pendingSocial = [];
  },

  // Delay from the pack's triggerMs (ms after the animation starts), in sim ticks (100 ms).
  cueDelayTicks(key) {
    const ms = this.manifest?.[key]?.triggerMs;
    return typeof ms === 'number' && ms > 0 ? Math.round(ms / 100) : 0;
  },

  // Play a one-shot even if it is a social/ambient key, bypassing voice cooldowns.
  playCue(key, gainMult = 1) {
    if (this.muted || this.volume <= 0 || !this.ctx || this.ctx.state !== 'running') return false;
    const buffer = this.buffers.get(key);
    if (!buffer) return false;
    try {
      const src = this.ctx.createBufferSource();
      const gain = this.ctx.createGain();
      src.buffer = buffer;
      src.loop = false;
      const vol = this.manifest?.[key]?.volume;
      gain.gain.value = (typeof vol === 'number' ? vol : 1) * gainMult;
      src.connect(gain);
      gain.connect(this.master);
      src.start(0);
      this.playedCount++;
      this.lastSound = key;
      return true;
    } catch { return false; }
  },

  // Called once per animation frame from main.js. Reads sim state only.
  updateSoundscape(sim, camera = null, dtSec = 0.016) {
    if (!sim || !this.ctx || this.ctx.state !== 'running' || !this.manifest) return;
    this.ensureLayers();
    if (!this.loopPoints) { this.loadLoopPoints(); return; }
    const dt = Math.max(0.001, Math.min(0.25, dtSec));
    this.updateAmbient(sim, camera, dt);
    this.updateSocialAudio(sim);
  },

  updateAmbient(sim, camera, dt) {
    const speed = this.speed;
    const paused = speed <= 0;
    const fast = speed >= 16;
    const master = paused || fast ? 0 : 1;
    const sel = sim.agents?.[Math.max(0, Math.min((sim.agents.length || 1) - 1, sim.selectedAgentIndex || 0))] || sim.human;
    const inCave = sel?.caveIndex != null;
    const night = Boolean(sim.isNight);
    const weather = sim.weather;

    // Cave blend 1.2 s.
    this.caveMix = approach(this.caveMix ?? (inCave ? 1 : 0), inCave ? 1 : 0, dt / 1.2);
    // Day/night crossfade ~7 s.
    this.nightMix = approach(this.nightMix ?? (night ? 1 : 0), night ? 1 : 0, dt / 7);
    // Weather crossfade ~4 s.
    this.weatherMix ||= { rain: 0, snow: 0, wind: 0 };
    for (const w of ['rain', 'snow', 'wind']) {
      this.weatherMix[w] = approach(this.weatherMix[w], weather === w ? 1 : 0, dt / 4);
    }
    const wm = this.weatherMix;
    const outdoor = (1 - this.caveMix) * master;
    const duck = 1 - 0.6 * wm.rain - 0.7 * wm.snow - 0.3 * wm.wind;

    const cx = camera && Number.isFinite(camera.x) ? camera.x : sel?.x ?? 0;
    const cy = camera && Number.isFinite(camera.y) ? camera.y : sel?.y ?? 0;

    // Campfire proximity.
    let fireGain = 0;
    for (const f of sim.world.fires || []) {
      if (f.ttl !== undefined && f.ttl <= 0) continue;
      const d = Math.hypot(f.x - cx, f.y - cy);
      fireGain = Math.max(fireGain, Math.max(0, Math.min(1, (10 - d) / 6)));
    }
    // Sitting together by the fire: amb_fireside comes up, amb_campfire drops back.
    const fireside = sim.agents.length > 1 && sim.agents.some(a => a.socializing);
    this.firesideMix = approach(this.firesideMix ?? 0, fireside ? 1 : 0, dt / 1.5);

    // Water proximity (sampled coarsely around the camera).
    let waterGain = 0;
    const w = sim.world;
    if (w?.tiles) {
      let best = Infinity;
      const R = 9;
      for (let ty = Math.floor(cy) - R; ty <= Math.floor(cy) + R; ty += 1) {
        for (let tx = Math.floor(cx) - R; tx <= Math.floor(cx) + R; tx += 1) {
          if (tx < 0 || ty < 0 || tx >= w.width || ty >= w.height) continue;
          if (w.tiles[ty * w.width + tx] !== 'water') continue;
          best = Math.min(best, Math.hypot(tx + 0.5 - cx, ty + 0.5 - cy));
        }
      }
      waterGain = Math.max(0, Math.min(1, (9 - best) / 6));
    }

    const fade = 0.5;
    this.setLayer('amb_day', (1 - this.nightMix) * duck * outdoor, fade);
    this.setLayer('amb_night', this.nightMix * duck * outdoor, fade);
    this.setLayer('amb_rain_light', wm.rain * outdoor, fade);
    this.setLayer('amb_snow', wm.snow * outdoor, fade);
    this.setLayer('amb_wind', wm.wind * 0.8 * outdoor, fade);
    this.setLayer('amb_cave', this.caveMix * master, fade);
    this.setLayer('amb_campfire', fireGain * (1 - 0.65 * this.firesideMix) * outdoor, fade);
    this.setLayer('amb_fireside', this.firesideMix * Math.max(fireGain, 0.5) * outdoor, fade);
    this.setLayer('amb_water', waterGain * outdoor, fade);

    this.scheduleAmbientOneShots(sim, dt, { outdoor, night, weather, paused: paused || fast });
  },

  scheduleAmbientOneShots(sim, dt, env) {
    const m = this.manifest || {};
    this.ambNext ||= {};
    const groups = {
      birds: ['sfx_bird_chirp_a', 'sfx_bird_chirp_b', 'sfx_bird_chirp_c'],
      chicken: ['sfx_chicken_cluck'],
      deer: ['sfx_deer_call_far'],
      owl: ['sfx_owl_hoot'],
      frog: ['sfx_frog'],
      wolves: ['sfx_wolf_howl_a', 'sfx_wolf_howl_b', 'sfx_wolf_howl_c'],
      boar: ['sfx_boar_grunt_far'],
      bear: ['sfx_bear_growl_far'],
      branch: ['sfx_branch_creak']
    };
    const t = this.now() / 1000;
    for (const [g, keys] of Object.entries(groups)) {
      const def = m[keys[0]];
      if (!def) continue;
      const gap = () => (def.minGapS ?? 10) + this.random() * ((def.maxGapS ?? 30) - (def.minGapS ?? 10));
      if (this.ambNext[g] == null) { this.ambNext[g] = t + gap() * 0.5; continue; }
      if (t < this.ambNext[g]) continue;
      this.ambNext[g] = t + gap();
      if (env.paused || env.outdoor < 0.5) continue;
      const time = def.time || 'any';
      if (time === 'day' && env.night) continue;
      if (time === 'night' && !env.night) continue;
      const birds = g === 'birds' || g === 'chicken';
      if (birds && env.weather === 'snow') continue;
      if (env.weather === 'rain' && this.random() < 0.6) continue; // wildlife quieter in rain
      if (g === 'chicken' && !(sim.world.animals || []).some(a => a.alive && a.kind === 'chicken')) continue;
      if (g === 'bear' && !(sim.world.animals || []).some(a => a.alive && a.kind === 'bear')) continue;
      if ((g === 'deer' || g === 'boar') && !(sim.world.animals || []).some(a => a.alive && a.kind === g)) continue;
      const key = keys[Math.floor(this.random() * keys.length)];
      this.playCue(key);
    }
  },

  updateSocialAudio(sim) {
    const m = this.manifest || {};
    const quiet = this.speed <= 0 || this.speed >= 16;
    const seen = new Set();
    this.socialSeen ||= new Map();
    for (const h of sim.agents || []) {
      const p = h.socialPose;
      const id = 'agent' + h.id;
      if (!p || !p.action || !h.socializing || quiet) {
        if (this.socialLoops.has(id)) this.setSocialLoop(id, null, false);
        if (!p || !p.action) this.socialSeen.delete(h.id);
        continue;
      }
      seen.add(id);
      const voice = TALK_VOICES[h.id % TALK_VOICES.length];
      const loopKey = p.action === 'talk' ? voice : p.action === 'teach' ? 'sfx_teach_loop' : p.action === 'laugh' ? 'sfx_laugh_loop' : p.action === 'argue' ? 'sfx_argue_loop' : null;
      this.setSocialLoop(id, loopKey, Boolean(loopKey && m[loopKey]));

      const tag = p.action + '@' + p.startTick + '|' + (p.emote || '') + '@' + p.emoteTick;
      if (this.socialSeen.get(h.id) !== tag) {
        const prev = this.socialSeen.get(h.id);
        this.socialSeen.set(h.id, tag);
        const fresh = sim.tick - (p.startTick ?? sim.tick) < 10;
        if (fresh && (!prev || !prev.startsWith(p.action + '@' + p.startTick))) {
          if (p.action === 'listen') this.pendingSocial.push({ key: 'sfx_listen_hmm', at: p.startTick + this.cueDelayTicks('sfx_listen_hmm') });
          if (p.action === 'give') this.pendingSocial.push({ key: 'sfx_give', at: p.startTick + this.cueDelayTicks('sfx_give') });
          if (p.action === 'receive') this.pendingSocial.push({ key: 'sfx_receive', at: p.startTick + this.cueDelayTicks('sfx_receive') });
        }
        if (p.emote && sim.tick - (p.emoteTick ?? sim.tick) < 10 && (!prev || !prev.endsWith((p.emote || '') + '@' + p.emoteTick))) {
          const k = 'sfx_emote_' + p.emote;
          if (m[k]) this.pendingSocial.push({ key: k, at: p.emoteTick + this.cueDelayTicks(k) });
        }
      }
    }
    for (const id of [...this.socialLoops.keys()]) if (!seen.has(id)) this.setSocialLoop(id, null, false);
    // Fire delayed cues once their animation beat arrives (triggerMs from the pack).
    for (let i = this.pendingSocial.length - 1; i >= 0; i--) {
      const c = this.pendingSocial[i];
      if (sim.tick >= c.at) {
        if (!quiet) this.playCue(c.key);
        this.pendingSocial.splice(i, 1);
      }
    }
  }
});

function approach(cur, target, step) {
  if (cur < target) return Math.min(target, cur + step);
  if (cur > target) return Math.max(target, cur - step);
  return cur;
}
