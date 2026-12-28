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
  }
}

export function createAudioManager(options) {
  return new AudioManager(options);
}
