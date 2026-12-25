// Entry point: loads tuning.json and assets/pack/manifest.json, runs fixed-timestep sim + rAF render.

import { loadTuning } from './tuning.js';
import { createArtLoader } from './art.js';
import { createSim, stepSim, applyNudge, resolveEventChoice, triggerRandomEvent } from './sim.js';
import { renderWorld } from './render.js';
import { createUI } from './ui.js';

const root = document.getElementById('app');
const tuning = await loadTuning('./data/tuning.json');
const art = createArtLoader('./assets/pack');
await art.init();

let sim = null;
let speed = 1;
let accum = 0;
let lastFrameMs = performance.now();

const ui = createUI(root, {
  tuning,
  art,
  onStart({ climate, genes, seed }) {
    startRun({ climate, genes, seed });
  },
  onSpeed(newSpeed) {
    speed = newSpeed;
  },
  onNudge(nudgeId) {
    if (!sim) return;
    applyNudge(sim, nudgeId);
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
    ui.renderSetup();
  },
  onToggleHC() {
    art.setHighContrast(!art.isHighContrast());
    if (sim) ui.updateGame(sim, true);
  }
});

function startRun({ climate = 'temperate', genes = {}, seed = 1000, enableEvents = true }) {
  sim = createSim({ seed, climate, genes, tuning, enableEvents });
  speed = 1;
  accum = 0;
  ui.mountGame(sim);
  ui.setSpeedDisplay(speed);
  window.__game = { sim, art, tuning, stepSim, triggerRandomEvent, applyNudge, ui };
}

// URL params for quick testing / demos / screenshots
const params = new URLSearchParams(window.location.search);
if (params.get('autostart') === '1') {
  const seed = Number(params.get('seed')) || 1000;
  const climate = params.get('climate') || 'temperate';
  const disableEv = params.get('noevents') === '1';
  startRun({ climate, seed, enableEvents: !disableEv });

  const ff = Number(params.get('ff')) || 0;
  for (let i = 0; i < ff && sim.human.alive; i++) {
    if (sim.activeEvent) resolveEventChoice(sim, 0);
    stepSim(sim);
  }
  if (params.get('kill') === '1') {
    for (let i = 0; i < 30000 && sim.human.alive; i++) {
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
  if (params.get('event') === '1' && sim.human.alive) {
    triggerRandomEvent(sim);
  }
  if (params.get('hc') === '1') {
    art.setHighContrast(true);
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
  ui.updateGame(sim, true);
} else {
  ui.renderSetup();
  window.__game = { art, tuning, ui };
}

function frame(now) {
  const dtSec = Math.min(0.1, (now - lastFrameMs) / 1000);
  lastFrameMs = now;

  if (sim && sim.human.alive && !sim.activeEvent && speed > 0) {
    const tickDt = 1 / tuning.sim.ticksPerSecond;
    accum += dtSec * speed;
    let steps = 0;
    const maxSteps = Math.max(4, speed * 4);
    while (accum >= tickDt && steps < maxSteps && sim.human.alive && !sim.activeEvent) {
      stepSim(sim);
      accum -= tickDt;
      steps++;
    }
    if (steps > 0) {
      ui.updateGame(sim, false);
    }
  }

  const canvas = ui.getCanvas();
  if (sim && canvas) {
    renderWorld(canvas, sim, art, now / 1000);
  }
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
