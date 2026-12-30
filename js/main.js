// Entry point: loads tuning.json and assets/pack/manifest.json, runs fixed-timestep sim + rAF render.

import { loadTuning } from './tuning.js';
import { createArtLoader } from './art.js';
import { createSim, stepSim, applyNudge, resolveEventChoice, triggerRandomEvent, suggestTask, selectedAgent } from './sim.js';
import { normalizeBiome } from './world.js';
import { renderWorld } from './render.js';
import { createUI } from './ui.js';
import { createAudioManager, drainSounds } from './audio.js';
import { confirmBriefing } from './board.js';

const root = document.getElementById('app');
const tuning = await loadTuning('./data/tuning.json');
const art = createArtLoader('./assets/pack');
await art.init();

let sim = null;
let speed = 1;
let accum = 0;
let lastFrameMs = performance.now();

const camera = {
  mode: 'follow', // 'follow' | 'pan'
  x: 24,
  y: 18,
  zoom: 1,
  lastStep: 32,
  clampedX: 24,
  clampedY: 18,
  lastPanMs: 0,
  snapBackMs: 4500,
  dragging: false,
  pointerId: null,
  dragStartClientX: 0,
  dragStartClientY: 0,
  dragStartCamX: 24,
  dragStartCamY: 18,
  follow() {
    this.mode = 'follow';
    this.dragging = false;
    this.pointerId = null;
    ui.setFollowVisible(false);
  },
  panTo(tx, ty, { snapBack = true } = {}) {
    this.mode = 'pan';
    this.x = tx;
    this.y = ty;
    this.lastPanMs = snapBack ? performance.now() : Infinity;
    ui.setFollowVisible(true);
  }
};

function attachCanvasPan(canvas) {
  if (!canvas || canvas.dataset.panBound === '1') return;
  canvas.dataset.panBound = '1';

  canvas.addEventListener('pointerdown', (e) => {
    if (!sim) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    camera.dragging = true;
    camera.pointerId = e.pointerId;
    camera.dragStartClientX = e.clientX;
    camera.dragStartClientY = e.clientY;
    const sel = selectedAgent(sim);
    camera.dragStartCamX = camera.mode === 'pan' ? camera.clampedX : sel.x;
    camera.dragStartCamY = camera.mode === 'pan' ? camera.clampedY : sel.y;
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!camera.dragging || e.pointerId !== camera.pointerId || !sim) return;
    const dx = e.clientX - camera.dragStartClientX;
    const dy = e.clientY - camera.dragStartClientY;
    if (camera.mode !== 'pan' && Math.hypot(dx, dy) < 6) return;
    const step = camera.lastStep || (tuning.sim.tileSize * 2 * camera.zoom);
    camera.mode = 'pan';
    camera.x = Math.max(0, Math.min(sim.world.width, camera.dragStartCamX - dx / step));
    camera.y = Math.max(0, Math.min(sim.world.height, camera.dragStartCamY - dy / step));
    camera.lastPanMs = performance.now();
    ui.setFollowVisible(true);
  });

  const endDrag = (e) => {
    if (!camera.dragging || e.pointerId !== camera.pointerId) return;
    camera.dragging = false;
    camera.pointerId = null;
    if (camera.mode === 'pan') {
      camera.lastPanMs = performance.now();
    }
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  // Trackpad / mouse wheel: two-finger swipe pans, pinch (ctrlKey wheel) zooms.
  canvas.addEventListener('wheel', (e) => {
    if (!sim) return;
    e.preventDefault();
    const scale = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? canvas.clientHeight : 1);
    if (e.ctrlKey) {
      const z = camera.zoom * Math.exp(-e.deltaY * scale * 0.01);
      camera.zoom = Math.max(0.5, Math.min(2, z));
      return;
    }
    const step = camera.lastStep || (tuning.sim.tileSize * 2 * camera.zoom);
    const sel = selectedAgent(sim);
    const bx = camera.mode === 'pan' ? (camera.clampedX ?? camera.x) : sel.x;
    const by = camera.mode === 'pan' ? (camera.clampedY ?? camera.y) : sel.y;
    camera.mode = 'pan';
    camera.x = Math.max(0, Math.min(sim.world.width, bx + (e.deltaX * scale) / step));
    camera.y = Math.max(0, Math.min(sim.world.height, by + (e.deltaY * scale) / step));
    camera.lastPanMs = performance.now();
    ui.setFollowVisible(true);
  }, { passive: false });
}

const audio = createAudioManager();
audio.bindUnlock(window);

const ui = createUI(root, {
  tuning,
  art,
  audio,
  onStart({ biome, climate, genes, seed, mode = 'normal', agentCount = null }) {
    startRun({ biome: normalizeBiome(biome || climate || 'meadow'), genes, seed, mode, agentCount: agentCount ?? (mode === 'lab' ? urlAgents : null) });
  },
  onSpeed(newSpeed) {
    speed = newSpeed;
    audio.setSpeed(speed);
  },
  onNudge(nudgeId) {
    if (!sim) return;
    applyNudge(sim, nudgeId);
    ui.updateGame(sim, true);
  },
  onSuggest(id) {
    if (!sim) return;
    suggestTask(sim, id);
    ui.updateGame(sim, true);
  },
  onEventChoice(idx) {
    if (!sim) return;
    resolveEventChoice(sim, idx);
    ui.updateGame(sim, true);
  },
  onRestart() {
    sim = null;
    speed = 1;
    audio.stopAll();
    audio.setSpeed(speed);
    camera.mode = 'follow';
    camera.zoom = 1;
    ui.renderSetup();
  },
  onToggleHC() {
    art.setHighContrast(!art.isHighContrast());
    if (sim) ui.updateGame(sim, true);
  },
  onFollow() {
    camera.follow();
  },
  onSelectAgent(idx) {
    if (!sim || !sim.agents || !sim.agents[idx]) return;
    sim.selectedAgentIndex = idx;
    const sel = selectedAgent(sim);
    camera.mode = 'follow';
    camera.x = sel.x;
    camera.y = sel.y;
    ui.setFollowVisible(false);
    ui.updateGame(sim, true);
  }
});

function briefingPaused(sim) {
  return Boolean(sim && sim.mode === 'lab' && (sim.morningBriefing?.pending || sim.boardOpen));
}

function startRun({ biome = 'meadow', climate = null, genes = {}, seed = 1000, enableEvents = true, mode = 'normal', agentCount = null }) {
  const noBriefing = new URLSearchParams(window.location.search).get('nobriefing') === '1';
  const spawnBiome = normalizeBiome(biome || climate || 'meadow');
  audio.stopAll();
  sim = createSim({ seed, biome: spawnBiome, genes, tuning, enableEvents, mode, agentCount, enableBriefing: mode === 'lab' && !noBriefing });
  if (sim.mode === 'lab') {
    try { sim.autoRunMornings = localStorage.getItem('hunter-lab-auto-mornings') === '1'; } catch { /* storage unavailable */ }
    if (sim.autoRunMornings && sim.morningBriefing?.pending) confirmBriefing(sim);
  }
  speed = 1;
  audio.setSpeed(speed);
  accum = 0;
  camera.mode = 'follow';
  camera.zoom = 1;
  const sel = selectedAgent(sim);
  camera.x = sel.x;
  camera.y = sel.y;
  ui.mountGame(sim);
  ui.setSpeedDisplay(speed);
  ui.setFollowVisible(false);
  attachCanvasPan(ui.getCanvas());
  window.__game = { sim, art, tuning, camera, audio, stepSim, triggerRandomEvent, applyNudge, suggestTask, ui };
}

// URL params for quick testing / demos / screenshots (supports ?biome=... and legacy ?climate=temperate|cold)
const params = new URLSearchParams(window.location.search);
const urlMode = params.get('mode') === 'lab' ? 'lab' : 'normal';
const urlAgents = params.get('agents') ? Math.max(1, Number(params.get('agents'))) : null;
if (params.get('autostart') === '1' || urlMode === 'lab') {
  const seed = Number(params.get('seed')) || 1000;
  const biome = normalizeBiome(params.get('biome') || params.get('climate') || 'meadow');
  const disableEv = params.get('noevents') === '1';
  startRun({ biome, seed, enableEvents: !disableEv, mode: urlMode, agentCount: urlAgents });
  if (params.get('agent')) {
    const idx = Math.max(0, Math.min(sim.agents.length - 1, Number(params.get('agent')) || 0));
    sim.selectedAgentIndex = idx;
  }

  const ff = Number(params.get('ff')) || 0;
  for (let i = 0; i < ff && sim.agents.some(a => a.alive); i++) {
    if (sim.activeEvent) resolveEventChoice(sim, 0);
    stepSim(sim);
  }
  if (params.get('kill') === '1') {
    for (let i = 0; i < 30000 && sim.agents.some(a => a.alive); i++) {
      if (sim.activeEvent) resolveEventChoice(sim, 0);
      stepSim(sim);
    }
  }
  if (params.get('weather')) {
    sim.weather = params.get('weather');
  }
  if (params.get('night') === '1') {
    sim.dayProgress = 0.04;
    sim.isNight = true;
  }
  if (params.get('event') === '1' && sim.agents.some(a => a.alive)) {
    triggerRandomEvent(sim);
  }
  if (params.get('hc') === '1') {
    art.setHighContrast(true);
  }
  if (params.get('zoom')) {
    const z = Number(params.get('zoom'));
    if (Number.isFinite(z) && z >= 0.2 && z <= 2) camera.zoom = z;
  }
  if (params.get('pan')) {
    const parts = params.get('pan').split(',').map(Number);
    if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      camera.panTo(parts[0], parts[1], { snapBack: false });
    }
  }
  if (params.get('tab')) {
    ui.setActiveTab(params.get('tab'));
  }
  if (params.get('journal') === '1') {
    const jtab = params.get('jtab') || 'animals';
    const jentryId = params.get('jentry');
    const jentry = jentryId ? { tab: jtab, id: jentryId, title: jentryId[0].toUpperCase() + jentryId.slice(1) } : null;
    ui.openJournal(jtab, jentry);
  }
  if (params.get('pause') === '1') {
    speed = 0;
    ui.setSpeedDisplay(0);
  }
  audio.setSpeed(speed);
  drainSounds(sim); // Discard sounds from the initial fast-forward.
  ui.updateGame(sim, true);
} else {
  ui.renderSetup();
  window.__game = { art, tuning, camera, audio, ui };
}

function frame(now) {
  const dtSec = Math.min(0.1, (now - lastFrameMs) / 1000);
  lastFrameMs = now;

  if (sim && sim.agents.some(a => a.alive) && !sim.activeEvent && !briefingPaused(sim) && speed > 0) {
    const tickDt = 1 / tuning.sim.ticksPerSecond;
    accum += dtSec * speed;
    let steps = 0;
    const maxSteps = Math.max(4, speed * 4);
    while (accum >= tickDt && steps < maxSteps && sim.agents.some(a => a.alive) && !sim.activeEvent && !briefingPaused(sim)) {
      stepSim(sim);
      accum -= tickDt;
      steps++;
    }
    if (steps > 0) {
      ui.updateGame(sim, false);
    }
  }

  if (sim) {
    if (audio.speed !== speed) audio.setSpeed(speed);
    audio.drain(sim);
    audio.updateSoundscape(sim, camera, dtSec);
  }

  // Auto snap-back to following human a few seconds after panning ends
  if (sim && camera.mode === 'pan' && !camera.dragging && Number.isFinite(camera.lastPanMs)) {
    if (now - camera.lastPanMs >= camera.snapBackMs) {
      camera.follow();
    }
  }

  const canvas = ui.getCanvas();
  if (sim && canvas) {
    renderWorld(canvas, sim, art, now / 1000, camera);
  }
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
