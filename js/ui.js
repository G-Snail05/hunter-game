import { selectedAgent } from './sim.js';
import { boardActive, availableRoles, setRole, assignJob, autoAssignBoard, confirmBriefing, setAutoRunMornings, ROLES, CATEGORY_LABELS } from './board.js';
// Mobile-first DOM UI for Gene Setup, Live HUD, Knowledge/Log/Nudges panels,
// Multiple-Choice Event modal, and Death Summary modal.

import { formatBelief, confidenceLabel, listLearnedBeliefs } from './memory.js';
import { normalizeBiome } from './world.js';
import { tempAtTile } from './sim.js';
import { temperaturePosition, temperatureText, inventoryCount, randomSeed } from './ui-format.js';
import { itemArtKey } from './render.js';
import { WEAR_TOOLS, toolsItemArtKey, durabilityBarKey } from './tools.js';
import { createJournal } from './journal.js';
import { SUGGESTIONS, suggestionsLeft, plannerTier } from './planner.js';
import { createLedgerUI, stageBadge } from './ledger-ui.js';
import { suggestionUnlocked } from './stages.js';
import { createRecordsTracker, loadRecords, renderRecordsHtml } from './records.js';
import { createAudioManager } from './audio.js';

const NEED_META = [
  { key: 'hunger',  label: 'Hunger',  icon: 'icon_need_hunger',  color: '#e65a5a' },
  { key: 'thirst',  label: 'Thirst',  icon: 'icon_need_thirst',  color: '#52a9f5' },
  { key: 'health',  label: 'Health',  icon: 'icon_need_health',  color: '#e65a5a' },
  { key: 'stamina', label: 'Stamina', icon: 'icon_need_stamina', color: '#f2c14e' },
  { key: 'sleep',   label: 'Sleep',   icon: 'icon_need_sleep',   color: '#a67ef2' },
  { key: 'temp',    label: 'Warmth',  icon: 'icon_need_temp',    color: '#f09d51' }
];

const GENE_PRESETS = {
  balanced: { label: 'Balanced', genes: { strength: 5, stamina: 5, intelligence: 5, speed: 5, size: 5 } },
  clever:   { label: 'Clever Forager', genes: { strength: 3, stamina: 5, intelligence: 9, speed: 5, size: 3 } },
  hardy:    { label: 'Hardy Hunter', genes: { strength: 7, stamina: 6, intelligence: 3, speed: 4, size: 5 } }
};

export function createUI(root, { tuning, art, onStart, onSpeed, onNudge, onEventChoice, onRestart, onToggleHC, onFollow, onSuggest, onSelectAgent, audio = createAudioManager() }) {
  let currentAudioClick = null;
  root.addEventListener('click', (e) => {
    const target = e.target;
    if (!target || !target.closest) return;
    const pop = root.querySelector('#audio-popover');
    if (pop && !pop.hidden && !target.closest('#audio-controls')) {
      pop.hidden = true;
      root.querySelector('[data-act="volume"]')?.setAttribute('aria-expanded', 'false');
    }
    const control = target.closest('button, summary, [role="button"]');
    if (!control || control.disabled) return;
    // Wait until the whole click has been dispatched, even if the button was re-rendered.
    const click = { journal: false };
    currentAudioClick = click;
    setTimeout(() => {
      if (!click.journal) audio.play('sfx_ui_click');
      if (currentAudioClick === click) currentAudioClick = null;
    }, 0);
  }, true);
  root.addEventListener('click', (e) => {
    if (e.target && e.target.closest && e.target.closest('[data-jact="records"]')) openRecords();
  });

  let screen = 'setup';
  let setupState = {
    biome: 'meadow',
    genes: { ...tuning.genes.defaults },
    seed: 1000
  };
  let activeTab = 'log';
  let currentSim = null;
  const journal = createJournal({
    art, tuning, onClose() { syncBookButton(); },
    onSound(key) { if (currentAudioClick) currentAudioClick.journal = true;
      audio.play(key); }
  });
  let speed = 1;
  let canvasEl = null;

  function pointsUsed() {
    return Object.values(setupState.genes).reduce((s, v) => s + v, 0);
  }

  function renderSetup() {
    screen = 'setup';
    canvasEl = null;
    const budget = tuning.genes.pointBudget;
    const left = budget - pointsUsed();

    root.innerHTML = `
      <div class="setup-wrap">
        <div class="setup-header">
          <h1>Hunter-Gatherer AI</h1>
          <p>Starts with instincts only. Tune its genes, pick where it spawns, and watch its mind learn.</p>
        </div>

        <div class="card">
          <h2>1. Spawn Biome</h2>
          <div class="climate-row">
            ${Object.values(tuning.biomes).map(b => {
              const iconSrc = art.getIconSrc(b.icon || `icon_biome_${b.id}`);
              return `
              <button class="climate-btn biome-btn ${setupState.biome === b.id ? 'active' : ''}" data-biome="${b.id}">
                <div class="biome-head">
                  ${iconSrc ? `<img class="px biome-ico" src="${iconSrc}" width="24" height="24" alt="" />` : ''}
                  <strong>${b.label}</strong>
                </div>
                <span>${b.description}</span>
              </button>
              `;
            }).join('')}
          </div>
        </div>

        <div class="card">
          <div class="budget-row">
            <h2 style="margin:0">2. Genes Before Birth</h2>
            <span class="budget-pill">Points left: ${left} / ${budget}</span>
          </div>
          <div class="preset-row">
            ${Object.entries(GENE_PRESETS).map(([id, p]) => `
              <button data-preset="${id}">${p.label}</button>
            `).join('')}
          </div>
          ${Object.keys(tuning.genes.defaults).map(k => {
            const val = setupState.genes[k];
            const src = art.getIconSrc(`icon_stat_${k}`);
            return `
              <div class="gene-row">
                ${src ? `<img class="px" src="${src}" width="24" height="24" alt="${k}" />` : '<span></span>'}
                <div class="gene-meta">
                  <strong>${tuning.genes.labels[k]}</strong>
                  <small>${tuning.genes.descriptions[k]}</small>
                </div>
                <div class="gene-ctrl">
                  <button data-gene="${k}" data-delta="-1" ${val <= tuning.genes.min ? 'disabled' : ''}>−</button>
                  <span class="gene-val">${val}</span>
                  <button data-gene="${k}" data-delta="1" ${(val >= tuning.genes.max || left <= 0) ? 'disabled' : ''}>+</button>
                </div>
              </div>
            `;
          }).join('')}
          <div class="seed-row">
            <label for="seed-input" style="color:var(--muted);font-size:12px;">World Seed</label>
            <input id="seed-input" type="number" value="${setupState.seed}" />
            <button type="button" id="seed-random" class="seed-random" aria-label="Random seed" title="Random seed">🎲</button>
          </div>
        </div>

        <button class="primary birth-btn" data-act="birth">Birth Human &amp; Begin</button>
        <div class="setup-secondary-row">
          <button type="button" class="records-btn" data-act="records">★ Need Records</button>
          <button type="button" class="lab-btn" data-act="birth-lab" title="Cooperative 2-hunter Lab mode">⚗ Lab Mode (2)</button>
        </div>
      </div>
      <div id="records-slot"></div>
    `;

    root.querySelectorAll('[data-biome]').forEach(btn => {
      btn.addEventListener('click', () => {
        setupState.biome = normalizeBiome(btn.dataset.biome);
        renderSetup();
      });
    });
    root.querySelectorAll('[data-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        setupState.genes = { ...GENE_PRESETS[btn.dataset.preset].genes };
        renderSetup();
      });
    });
    root.querySelectorAll('[data-gene]').forEach(btn => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.gene;
        const delta = Number(btn.dataset.delta);
        const next = setupState.genes[k] + delta;
        if (next < tuning.genes.min || next > tuning.genes.max) return;
        if (delta > 0 && pointsUsed() >= tuning.genes.pointBudget) return;
        setupState.genes[k] = next;
        renderSetup();
      });
    });
    const seedIn = root.querySelector('#seed-input');
    seedIn.addEventListener('change', () => {
      setupState.seed = Number(seedIn.value) || 1000;
    });
    root.querySelector('#seed-random').addEventListener('click', () => {
      setupState.seed = randomSeed(seedIn.value);
      seedIn.value = String(setupState.seed);
    });
    root.querySelector('[data-act="records"]').addEventListener('click', () => openRecords());
    root.querySelector('[data-act="birth"]').addEventListener('click', () => {
      onStart({
        biome: setupState.biome,
        genes: { ...setupState.genes },
        seed: Number(seedIn.value) || 1000,
        mode: 'normal'
      });
    });
    const labBtn = root.querySelector('[data-act="birth-lab"]');
    if (labBtn) {
      labBtn.addEventListener('click', () => {
        onStart({
          biome: setupState.biome,
          genes: { ...setupState.genes },
          seed: Number(seedIn.value) || 1000,
          mode: 'lab'
        });
      });
    }
  }

  function mountGame(sim) {
    screen = 'game';
    root.innerHTML = `
      <div class="game-shell">
        <div class="topbar hud-frame hud-topbar">
          <div class="status-chips" id="status-chips"></div>
          <div class="speed-group">
            <button data-spd="0" title="Pause" aria-label="Pause"><span class="hud-legacy-icon">⏸</span><span class="hud-icon hud-icon-pause" aria-hidden="true"></span></button>
            <button data-spd="1"><span class="hud-icon hud-icon-play1x" aria-hidden="true"></span>1×</button>
            <button data-spd="4"><span class="hud-icon hud-icon-play4x" aria-hidden="true"></span>4×</button>
            <button data-spd="16"><span class="hud-icon hud-icon-play16x" aria-hidden="true"></span>16×</button>
            <div class="audio-controls" id="audio-controls">
              <button type="button" class="audio-mute" data-act="mute" title="Mute sound" aria-label="Mute sound" aria-pressed="false"><svg class="audio-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" shape-rendering="crispEdges"><path fill="currentColor" d="M1 6h3l4-4v12l-4-4H1z"/><path class="audio-waves" fill="none" stroke="currentColor" stroke-width="1.5" d="M10.5 5.5c1.5 1.5 1.5 3.5 0 5M12.5 3c3 3 3 7 0 10"/><path class="audio-cross" fill="none" stroke="currentColor" stroke-width="1.5" d="M10.5 5.5l4 5m0-5l-4 5"/></svg><span class="audio-mute-label">Sound</span></button>
              <input class="audio-volume audio-volume-inline" type="range" min="0" max="100" step="1" value="80" aria-label="Master volume" title="Master volume" />
              <button type="button" class="audio-volume-toggle" data-act="volume" title="Volume" aria-label="Adjust volume" aria-expanded="false" aria-controls="audio-popover"><svg viewBox="0 0 8 8" width="8" height="8" aria-hidden="true"><path fill="currentColor" d="M0 2h8v1H7v1H6v1H5v1H3V5H2V4H1V3H0z"/></svg></button>
              <div class="audio-popover" id="audio-popover" hidden>
                <label for="audio-volume-mobile">Volume <output id="audio-volume-output">80%</output></label>
                <input id="audio-volume-mobile" class="audio-volume" type="range" min="0" max="100" step="1" value="80" aria-label="Master volume" />
              </div>
            </div>
            <button data-act="hc" title="High Contrast">HC</button>
            <button data-act="new" title="New Life"><span class="hud-icon hud-icon-newlife" aria-hidden="true"></span>New</button>
          </div>
        </div>

        <div class="agent-picker hud-frame hidden" id="agent-picker" role="tablist" aria-label="Select hunter"></div>
        <div class="main-grid">
          <div class="world-col">
            <div class="canvas-box hud-frame hud-map">
              <canvas id="world-canvas"></canvas>
              <button class="follow-btn hidden" id="follow-btn" data-act="follow" title="Snap camera back to human"><span class="hud-legacy-icon">◎ </span><span class="hud-icon hud-icon-follow" aria-hidden="true"></span>Follow</button>
              <div class="thought-pill" id="thought-pill"></div>
            </div>
            <div class="needs-grid hud-frame" id="needs-grid"></div>
            <div class="inv-strip hud-frame" id="inv-strip"></div>
            <div class="plan-col">
              <div class="plan-panel hud-frame" id="plan-panel"></div>
              <div class="stage-panel hud-frame" id="stage-panel"></div>
              <div class="ledger-panel hud-frame" id="ledger-panel"></div>
            </div>
          </div>

          <div class="panel-col hud-frame">
            <div class="tab-bar hud-header">
              <button class="book-btn" data-act="journal" title="Field Journal" aria-label="Open Field Journal">
                <img class="px" id="book-btn-img" src="${art.getIconSrc('journal_btn_book')}" alt="" />
                <span>Journal</span>
              </button>
              <button data-tab="log"><span class="hud-icon hud-icon-log" aria-hidden="true"></span>Log</button>
              <button data-tab="nudges"><span class="hud-icon hud-icon-nudges" aria-hidden="true"></span>Nudges</button>
            </div>
            <div class="tab-body" id="tab-body"></div>
          </div>
        </div>
      </div>
      <div id="journal-slot"></div>
      <div id="records-slot"></div>
      <div id="modal-slot"></div>
    `;

    canvasEl = root.querySelector('#world-canvas');

    root.querySelectorAll('[data-spd]').forEach(btn => {
      btn.addEventListener('click', () => {
        speed = Number(btn.dataset.spd);
        onSpeed(speed);
        syncSpeedButtons();
      });
    });
    root.querySelector('[data-act="hc"]').addEventListener('click', () => {
      onToggleHC();
      syncSpeedButtons();
    });
    const muteBtn = root.querySelector('[data-act="mute"]');
    const volumeBtn = root.querySelector('[data-act="volume"]');
    const volumePop = root.querySelector('#audio-popover');
    muteBtn.addEventListener('click', () => { audio.toggleMute(); });
    volumeBtn.addEventListener('click', () => {
      volumePop.hidden = !volumePop.hidden;
      volumeBtn.setAttribute('aria-expanded', String(!volumePop.hidden));
    });
    root.querySelectorAll('.audio-volume').forEach(input => {
      input.addEventListener('input', () => {
        audio.setVolume(Number(input.value) / 100);
        if (audio.muted && Number(input.value) > 0) audio.setMuted(false);
      });
      input.addEventListener('change', () => audio.play('sfx_ui_click'));
    });
    syncAudioControls();
    root.querySelector('[data-act="new"]').addEventListener('click', () => {
      onRestart();
    });
    const followBtn = root.querySelector('#follow-btn');
    if (followBtn) {
      followBtn.addEventListener('click', () => {
        if (onFollow) onFollow();
      });
    }
    const bookBtn = root.querySelector('[data-act="journal"]');
    if (bookBtn) {
      bookBtn.addEventListener('click', () => {
        journal.setOpen(!journal.isOpen());
        syncBookButton();
        const jSlot = root.querySelector('#journal-slot');
        if (jSlot && currentSim) journal.render(jSlot, currentSim);
      });
    }
    root.querySelectorAll('[data-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        syncTabs();
        updateGame(sim, true);
      });
    });

    syncSpeedButtons();
    syncTabs();
    updateGame(sim, true);
  }

  function syncAudioControls() {
    const group = root.querySelector('#audio-controls');
    if (!group) return;
    const muted = audio.muted;
    group.classList.toggle('is-muted', muted);
    const btn = group.querySelector('[data-act="mute"]');
    btn.setAttribute('aria-pressed', String(muted));
    btn.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
    btn.title = muted ? 'Unmute sound' : 'Mute sound';
    btn.querySelector('.audio-mute-label').textContent = muted ? 'Muted' : 'Sound';
    const pct = String(Math.round(audio.volume * 100));
    group.querySelectorAll('.audio-volume').forEach(input => {
      input.value = pct;
      input.setAttribute('aria-valuetext', pct + '%');
    });
    group.querySelector('#audio-volume-output').textContent = pct + '%';
  }
  audio.subscribe(syncAudioControls);
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const pop = root.querySelector('#audio-popover');
    if (pop && !pop.hidden) {
      pop.hidden = true;
      const btn = root.querySelector('[data-act="volume"]');
      btn.setAttribute('aria-expanded', 'false');
      btn.focus();
    }
  });

  function syncHudContrast() {
    const shell = root.querySelector('.game-shell');
    if (shell) shell.classList.toggle('hc', art.isHighContrast());
  }

  function syncSpeedButtons() {
    syncHudContrast();
    root.querySelectorAll('[data-spd]').forEach(btn => {
      btn.classList.toggle('active', Number(btn.dataset.spd) === speed);
    });
    const hcBtn = root.querySelector('[data-act="hc"]');
    if (hcBtn) hcBtn.classList.toggle('active', art.isHighContrast());
  }

  function syncTabs() {
    root.querySelectorAll('[data-tab]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === activeTab);
    });
  }

  function syncBookButton() {
    const img = root.querySelector('#book-btn-img');
    const btn = root.querySelector('[data-act="journal"]');
    const isOpen = journal.isOpen();
    if (img) img.src = art.getIconSrc(isOpen ? 'journal_btn_book_pressed' : 'journal_btn_book');
    if (btn) btn.classList.toggle('active', isOpen);
  }

  function openJournal(tab = null, entry = null) {
    journal.setOpen(true, tab, entry);
    syncBookButton();
    const jSlot = root.querySelector('#journal-slot');
    if (jSlot && currentSim) journal.render(jSlot, currentSim);
  }

  function closeJournal() {
    journal.setOpen(false);
    syncBookButton();
    const jSlot = root.querySelector('#journal-slot');
    if (jSlot) jSlot.innerHTML = '';
  }

  function setActiveTab(tab) {
    if (tab === 'knowledge' || tab === 'journal') {
      openJournal();
      return;
    }
    activeTab = tab;
    syncTabs();
  }

  function setSpeedDisplay(s) {
    speed = s;
    syncSpeedButtons();
  }

  let lastModalSig = '';

  // Need Records + mastery log entries. The records store is write-only from the
  // game's point of view: nothing in the simulation or AI reads it.
  const recordsTracker = createRecordsTracker();
  let recordsOpen = false;

  function trackRecords(sim) {
    const { events } = recordsTracker.sync(sim);
    for (const ev of events) {
      const text = ev.type === 'mastered'
        ? '★ Mastered: ' + ev.text
        : 'Mastery lost: ' + ev.text;
      sim.log.unshift({ tick: ev.tick, day: ev.day, text, kind: ev.type === 'mastered' ? 'mastery' : 'belief' });
    }
    if (events.length && sim.log.length > sim.tuning.sim.logHistoryLimit) {
      sim.log.length = sim.tuning.sim.logHistoryLimit;
    }
  }

  function openRecords() {
    recordsOpen = true;
    renderRecordsOverlay();
  }

  function closeRecords() {
    recordsOpen = false;
    const slot = root.querySelector('#records-slot');
    if (slot) slot.innerHTML = '';
  }

  function renderRecordsOverlay() {
    const slot = root.querySelector('#records-slot');
    if (!slot) return;
    if (!recordsOpen) { slot.innerHTML = ''; return; }
    slot.innerHTML = '<div class="records-backdrop" data-ract="backdrop">'
      + '<div class="records-card" role="dialog" aria-label="Need Records">'
      + '<div class="records-head"><h2>★ Need Records</h2>'
      + '<button type="button" class="records-close" data-ract="close" aria-label="Close Records">✕</button></div>'
      + '<div class="records-body">' + renderRecordsHtml(loadRecords(), tuning) + '</div>'
      + '</div></div>';
    slot.querySelector('[data-ract="close"]').addEventListener('click', closeRecords);
    slot.querySelector('[data-ract="backdrop"]').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeRecords();
    });
  }

  function updateGame(sim, forceTab = false) {
    if (screen !== 'game') return;
    syncHudContrast();
    trackRecords(sim);
    currentSim = sim;
    const h = selectedAgent(sim);
    const pickerEl = root.querySelector('#agent-picker');
    if (pickerEl && !pickerEl.dataset.bound) {
      // Delegated + on press: the pills are rebuilt whenever HP changes, which
      // swallowed click events that started on a pill that got replaced.
      pickerEl.dataset.bound = '1';
      const activate = (target) => {
        const s = currentSim;
        if (!s) return;
        const btn = target.closest('button');
        if (!btn || !pickerEl.contains(btn)) return;
        if (btn.dataset.act === 'board') {
          s.boardOpen = true;
        } else if (btn.dataset.agentIdx != null) {
          const idx = Number(btn.dataset.agentIdx);
          if (onSelectAgent) onSelectAgent(idx);
          else s.selectedAgentIndex = idx;
        } else return;
        pickerEl.dataset.sig = '';
        updateGame(s, true);
      };
      pickerEl.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        activate(e.target);
      });
      pickerEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(e.target); }
      });
    }
    if (pickerEl) {
      if (sim.agents && sim.agents.length > 1) {
        pickerEl.classList.remove('hidden');
        const sig = sim.agents.map((a, i) => `${i}:${a.name}:${a.alive ? 1 : 0}:${a.downed ? 'D' + Math.ceil(a.bleedOutLeft || 0) : ''}:${Math.round(a.needs.health)}:${i === (sim.selectedAgentIndex || 0) ? 1 : 0}`).join('|');
        if (pickerEl.dataset.sig !== sig) {
          pickerEl.dataset.sig = sig;
          pickerEl.innerHTML = '<span class="agent-picker-label">Lab · Team</span>' + sim.agents.map((a, idx) => {
            const act = idx === (sim.selectedAgentIndex || 0);
            const hp = Math.max(0, Math.round(a.needs.health));
            return `<button type="button" class="agent-pill ${act ? 'active' : ''}${a.alive ? '' : ' dead'}${a.alive && a.downed ? ' down' : ''}" data-agent-idx="${idx}" role="tab" aria-selected="${act}"><span class="agent-dot" style="background:${a.badgeColor || '#f4d35e'}"></span><span>${a.name}</span><small>${a.alive ? (a.downed ? 'DOWN' : hp + ' HP') : 'Dead'}</small></button>`;
          }).join('');
          if (boardActive(sim)) {
            pickerEl.insertAdjacentHTML('beforeend', '<button type="button" class="agent-pill board-open-btn" data-act="board" title="Open the camp job board">📋 Board</button>');
          }
        }
      } else {
        pickerEl.classList.add('hidden');
      }
    }

    // Topbar chips
    const hour = Math.floor(sim.dayProgress * 24);
    const min = Math.floor((sim.dayProgress * 24 - hour) * 60);
    const clock = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    const wLabel = tuning.weather.states[sim.weather].label;
    const tempText = temperatureText(tempAtTile(sim, h.x, h.y));
    const chips = root.querySelector('#status-chips');
    if (chips) {
      const campChip = sim.world.camp
        ? `<span class="chip chip-camp"><span class="hud-icon hud-icon-camp" aria-hidden="true"></span><img class="px camp-chip-ico" src="${art.getIconSrc('icon_camp')}" alt="" />Camp</span>`
        : '';
      chips.innerHTML = `
        <span class="chip">Day ${sim.day} · ${clock}${sim.isNight ? ' 🌙' : ' ☀️'}</span>
        <span class="chip">${h.caveIndex != null && sim.world.caves?.[h.caveIndex] ? ({ shallow: 'Shallow Cave', deep: 'Deep Cave' }[sim.world.caves[h.caveIndex].kind] || 'Cave') : (tuning.biomes?.[sim.currentBiome]?.label || tuning.climates[sim.climateId].label)}</span>
        <span class="chip">${wLabel} · ${tempText}</span>
        ${stageBadge(sim)}
        ${campChip}
      `;
    }

    // Thought pill
    const pill = root.querySelector('#thought-pill');
    if (pill) {
      pill.textContent = h.alive ? (h.downed ? `DOWN: bleeding out (${Math.ceil((h.bleedOutLeft || 0) / 10)}s)` : `Thinking: ${h.thought}`) : `Deceased: ${h.causeOfDeath}`;
    }

    // Needs
    const needsEl = root.querySelector('#needs-grid');
    if (needsEl) {
      needsEl.innerHTML = NEED_META.map(m => {
        const raw = h.needs[m.key];
        const max = m.key === 'health' ? h.stats.maxHealth : 100;
        const pct = Math.max(0, Math.min(100, Math.round((raw / max) * 100)));
        let iconKey = m.icon;
        let fillColor = m.color;
        if (m.key === 'temp') {
          if (raw < tuning.needs.temp.coldThreshold) {
            iconKey = 'icon_need_temp_cold';
            fillColor = '#52a9f5';
          } else if (raw > tuning.needs.temp.hotThreshold) {
            iconKey = 'icon_need_temp_hot';
            fillColor = '#e65a5a';
          }
        }
        const src = art.getIconSrc(iconKey);
        if (m.key === 'temp') {
          const air = tempAtTile(sim, h.x, h.y);
          const pos = temperaturePosition(air);
          const cold = temperaturePosition(5);
          const hot = temperaturePosition(25);
          return `
          <div class="need-item need-temp">
            ${src ? `<img class="px" src="${src}" alt="Temperature" />` : ''}
            <div class="need-bar-wrap">
              <div class="need-label-row"><span>Temperature</span><b>${temperatureText(air)}</b></div>
              <div class="bar-track temp-track" role="meter" aria-label="Air temperature" aria-valuemin="-10" aria-valuemax="35" aria-valuenow="${Math.max(-10, Math.min(35, Math.round(air)))}" aria-valuetext="${temperatureText(air)}" title="Air temperature, −10 to 35°C" style="background:linear-gradient(to right,#4a9fe8 0%,#4a9fe8 ${cold}%,#58b86b ${cold}%,#58b86b ${hot}%,#e05d52 ${hot}%,#e05d52 100%)">
                <div class="temp-needle" style="left:${pos}%"></div>
              </div>
              <div class="temp-body">Body warmth ${pct}%</div>
            </div>
          </div>
          `;
        }
        return `
          <div class="need-item">
            ${src ? `<img class="px" src="${src}" alt="${m.label}" />` : ''}
            <div class="need-bar-wrap">
              <div class="need-label-row"><span>${m.label}</span><b>${pct}%</b></div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${fillColor}"></div></div>
            </div>
          </div>
        `;
      }).join('');
    }

    // Inventory & stats strip
    const invEl = root.querySelector('#inv-strip');
    if (invEl) {
      const itemsHtml = Object.entries(h.inventory)
        .filter(([, qty]) => qty > 0)
        .map(([k, qty]) => {
          const dur = WEAR_TOOLS.includes(k) ? (h.durability?.[k] ?? 100) : null;
          const src = art.getIconSrc(toolsItemArtKey(k, dur, h.waterskinWater || 0) || itemArtKey(k, qty));
          const lbl = tuning.items[k]?.label || k;
          const barKey = dur == null ? null : durabilityBarKey(dur);
          const barSrc = barKey ? (art.getIconSrc(barKey) || art.getSprite && null) : null;
          const barImg = barKey ? art.getIconSrc(barKey) : null;
          const durHtml = dur == null ? '' : ` <span class="dur-wrap">${barImg ? `<img class="dur-bar-img px" src="${barImg}" alt="">` : ''}<span class="dur-num">${Math.round(dur)}%</span></span>`;
          const skin = k === 'waterskin' ? ` (${h.waterskinWater || 0}/3)` : '';
          return `<span class="inv-tag">${src ? `<img class="px" src="${src}" alt="">` : ''}${lbl}${inventoryCount(k, qty, tuning)}${skin}${durHtml}</span>`;
        }).join('');
      const clothHtml = h.wearingClothing
        ? `<span class="inv-tag cloth">Wearing Hide Clothing</span>`
        : '';
      invEl.innerHTML = `
        <span class="hud-inventory-label"><span class="hud-icon hud-icon-inventory" aria-hidden="true"></span>Inventory</span>
        <span class="inv-tag intel">Intel ${h.stats.intelligence.toFixed(1)}</span>
        ${clothHtml}
        ${itemsHtml || '<span style="color:var(--muted)">Carrying nothing yet</span>'}
      `;
    }

    renderPlanPanel(sim);
    renderLedgerUI(sim);

    // Active tab body (Log / Nudges)
    const tabBody = root.querySelector('#tab-body');
    if (tabBody && (forceTab || sim.tick % 5 === 0 || !h.alive)) {
      if (activeTab === 'log') {
        renderLogTab(tabBody, sim);
      } else if (activeTab === 'nudges') {
        renderNudgesTab(tabBody, sim);
      }
    }

    // Journal overlay (refresh on forceTab or periodically when open)
    if (journal.isOpen() && (forceTab || sim.tick % 20 === 0)) {
      const jSlot = root.querySelector('#journal-slot');
      if (jSlot) journal.render(jSlot, sim);
      syncBookButton();
    }

    // Modals (Event or Death Summary — in multi-agent mode, only show death modal once all agents are dead)
    const modalSlot = root.querySelector('#modal-slot');
    const allDead = !sim.agents.some(a => a.alive);
    const deathSummary = allDead ? (h.deathSummary || sim.deathSummary) : null;
    const briefingVisible = boardActive(sim) && !deathSummary && !sim.activeEvent && Boolean(sim.morningBriefing?.pending || sim.boardOpen);
    const modalSig = deathSummary
      ? `death-${sim.tick}`
      : (sim.activeEvent ? `ev-${sim.activeEvent.id}-${sim.tick}`
      : (briefingVisible ? 'brief-' + briefingSig(sim) : 'none'));

    if (modalSlot && modalSig !== lastModalSig) {
      lastModalSig = modalSig;
      if (deathSummary) {
        renderDeathModal(modalSlot, deathSummary);
      } else if (sim.activeEvent) {
        renderEventModal(modalSlot, sim.activeEvent);
      } else if (briefingVisible) {
        renderBriefingModal(modalSlot, sim);
      } else {
        modalSlot.innerHTML = '';
      }
    }
  }

  function renderKnowledgeTab(el, sim) {
    const discIds = ['spear', 'knife', 'fire', 'cooking', 'clothing'];
    const discHtml = discIds.map(id => {
      const rec = selectedAgent(sim).memory.discoveries[id];
      const lbl = tuning.recipes[id].label;
      return `<span class="disc-pill ${rec ? 'known' : ''}">${rec ? `✓ ${lbl} (D${rec.day})` : `? ${lbl}`}</span>`;
    }).join('');

    const learned = listLearnedBeliefs(selectedAgent(sim).memory);
    const beliefsHtml = learned.length
      ? learned.map(b => {
          const pct = Math.round(b.confidence * 100);
          const col = b.avgOutcome >= 0.25 ? 'var(--good)' : (b.avgOutcome >= -0.15 ? 'var(--warn)' : 'var(--bad)');
          return `
            <div class="belief-card">
              <div class="belief-top">
                <span class="belief-text">${escapeHtml(b.secondhand && !(b.trials > 0) ? formatBelief(b).replace(/ \(seen 0 times\)$/, '') : formatBelief(b))}${b.secondhand && !(b.trials > 0) ? ' <span class="j-heard-tag">Heard from ' + escapeHtml(b.secondhand.fromName) + '</span>' : ''}</span>
                <span class="belief-conf-lbl">${confidenceLabel(b.confidence)} · ${pct}%</span>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${col}"></div></div>
            </div>
          `;
        }).join('')
      : '<div class="empty-note">No learned beliefs yet — watching its first experiments...</div>';

    const instincts = Object.values(selectedAgent(sim).memory.beliefs).filter(b => b.instinct);
    el.innerHTML = `
      <div class="disc-row">${discHtml}</div>
      ${beliefsHtml}
      <details class="instincts-box">
        <summary>Starting instincts (${instincts.length})</summary>
        <ul>${instincts.map(b => `<li>${escapeHtml(b.note)}</li>`).join('')}</ul>
      </details>
    `;
  }

  const renderLedgerUI = createLedgerUI(root);

  function renderPlanPanel(sim) {
    const el = root.querySelector('#plan-panel');
    if (!el) return;
    const h = selectedAgent(sim), p = h.plan;
    const left = suggestionsLeft(sim, h);
    const tier = plannerTier(h.stats.intelligence, tuning);
    let list;
    if (p && p.tasks.length) {
      list = '<ul class="plan-list">' + p.tasks.map(t => {
        const mark = t.status === 'done' ? '✓' : t.status === 'skipped' ? '–' : t.status === 'active' ? '▸' : '';
        return '<li class="plan-' + t.status + '"><span class="plan-mark" aria-hidden="true">' + mark + '</span><span>' + escapeHtml(t.label) + '</span></li>';
      }).join('') + '</ul>';
    } else {
      list = '<div class="plan-empty">' + (tier === 'low' ? 'Acting on instinct. Planning improves with intelligence.' : 'No tasks right now.') + '</div>';
    }
    const food = p && typeof p.foodDays === 'number' ? ' · Food ' + p.foodDays.toFixed(1) + 'd' : '';
    const horizon = p && p.tier === 'high' ? 'Tonight & tomorrow' : 'Today';
    const chips = Object.values(SUGGESTIONS).filter(sg => suggestionUnlocked(sim, sg.id)).map(sg => {
      const needsCamp = ['walls', 'camp', 'storage', 'torches'].includes(sg.id) && !sim.world.camp;
      const disabled = left <= 0 || !h.alive || needsCamp;
      return '<button class="suggest-chip" data-suggest="' + sg.id + '"' + (disabled ? ' disabled' : '') + (needsCamp ? ' title="Needs a camp"' : '') + '>' + escapeHtml(sg.label) + '</button>';
    }).join('');
    const html = '<div class="plan-head hud-header"><strong><span class="hud-icon hud-icon-plan" aria-hidden="true"></span>Daily plan</strong><span>' + horizon + food + '</span></div>'
      + list
      + '<div class="plan-head plan-suggest-head hud-header"><strong><span class="hud-icon hud-icon-suggest" aria-hidden="true"></span>Suggest</strong><span>' + left + ' left today</span></div>'
      + '<div class="suggest-chips">' + chips + '</div>';
    if (el.dataset.sig === html) return;
    el.dataset.sig = html;
    el.innerHTML = html;
    el.querySelectorAll('[data-suggest]').forEach(btn => {
      btn.addEventListener('click', () => { if (onSuggest) onSuggest(btn.dataset.suggest); });
    });
  }

  const tabRenderCache = new WeakMap();

  function renderLogTab(el, sim) {
    const prev = tabRenderCache.get(el);
    if (!sim.log.length) {
      const empty = '<div class="empty-note">No events logged yet.</div>';
      if (!prev || prev.tab !== 'log' || prev.html !== empty || !el.firstElementChild) {
        el.innerHTML = empty;
        tabRenderCache.set(el, { tab: 'log', html: empty, sim, entries: [] });
      }
      return;
    }
    const html = `
      <div class="log-list">
        ${sim.log.slice(0, 40).map(entry => {
          const campIco = entry.kind === 'camp'
            ? `<img class="px log-camp-ico" src="${art.getIconSrc('icon_camp')}" alt="" />`
            : '';
          return `
          <div class="log-item ${entry.kind}">
            <span class="log-day">D${entry.day}</span>${campIco}${escapeHtml(entry.text)}
          </div>
        `;
        }).join('')}
      </div>
    `;
    const entries = sim.log.slice(0, 40);
    if (prev && prev.tab === 'log' && prev.html === html && el.firstElementChild) return;

    const oldList = el.querySelector('.log-list');
    const bodyTop = el.scrollTop, bodyHeight = el.scrollHeight;
    const listTop = oldList ? oldList.scrollTop : 0;
    const listHeight = oldList ? oldList.scrollHeight : 0;
    const sameView = Boolean(prev && prev.tab === 'log' && prev.sim === sim);

    el.innerHTML = html;
    tabRenderCache.set(el, { tab: 'log', html, sim, entries });
    if (!sameView) {
      el.scrollTop = 0;
      return;
    }

    // Measure only prepended entries: the capped log also removes old entries
    // from the bottom, which can hide the change in total scroll height.
    const newList = el.querySelector('.log-list');
    let prepended = 0;
    let matched = false;
    if (newList && prev.entries.length) {
      const shift = entries.indexOf(prev.entries[0]);
      if (shift >= 0) {
        matched = true;
        const items = newList.querySelectorAll('.log-item');
        if (shift > 0 && items[shift]) {
          prepended = items[shift].getBoundingClientRect().top - items[0].getBoundingClientRect().top;
        }
      }
    }
    const restore = (node, top, oldHeight) => {
      if (!node) return;
      const delta = matched ? prepended : Math.max(0, node.scrollHeight - oldHeight);
      node.scrollTop = top > 4 ? top + delta : top;
    };
    restore(el, bodyTop, bodyHeight);
    restore(newList, listTop, listHeight);
  }

  function renderNudgesTab(el, sim) {
    const weatherNudges = Object.values(tuning.nudges).filter(n => n.kind === 'weather');
    const animalNudges = Object.values(tuning.nudges).filter(n => n.kind !== 'weather' && n.kind !== 'suggest_camp');
    const campNudges = Object.values(tuning.nudges).filter(n => n.kind === 'suggest_camp');

    const btnHtml = n => {
      const cd = sim.nudgeCooldowns[n.id] || 0;
      const secs = Math.ceil(cd / tuning.sim.ticksPerSecond);
      return `
        <button class="nudge-btn" data-nudge="${n.id}" ${cd > 0 || !selectedAgent(sim).alive ? 'disabled' : ''}>
          <span>${n.label}</span>
          <small>${cd > 0 ? `Cooldown: ${secs}s` : 'Ready'}</small>
        </button>
      `;
    };

    const html = `
      <div class="nudge-section">
        <h3>Weather Nudges</h3>
        <div class="nudge-grid">${weatherNudges.map(btnHtml).join('')}</div>
      </div>
      <div class="nudge-section">
        <h3>Animal Nudges</h3>
        <div class="nudge-grid">${animalNudges.map(btnHtml).join('')}</div>
      </div>
      <div class="nudge-section">
        <h3>Camp Nudges</h3>
        <div class="nudge-grid">${campNudges.map(btnHtml).join('')}</div>
      </div>
    `;

    const prev = tabRenderCache.get(el);
    if (prev && prev.tab === 'nudges' && prev.html === html && el.firstElementChild) return;
    const top = prev && prev.tab === 'nudges' && prev.sim === sim ? el.scrollTop : 0;
    el.innerHTML = html;
    tabRenderCache.set(el, { tab: 'nudges', html, sim });
    el.scrollTop = top;

    el.querySelectorAll('[data-nudge]').forEach(btn => {
      btn.addEventListener('click', () => {
        onNudge(btn.dataset.nudge);
      });
    });
  }


  function briefingSig(sim) {
    const b = sim.campBoard;
    return [
      sim.day, sim.morningBriefing?.pending ? 1 : 0, sim.boardOpen ? 1 : 0, sim.autoRunMornings ? 1 : 0,
      sim.agents.map(a => `${a.id}:${a.role || 'allrounder'}:${a.alive ? 1 : 0}:${Math.round(a.needs.health)}`).join(','),
      (b?.jobs || []).map(j => `${j.id}:${j.assignedTo ?? 'o'}:${j.claimedBy ?? ''}:${j.status}`).join(','),
      availableRoles(sim).length
    ].join('|');
  }

  function renderBriefingModal(slot, sim) {
    const board = sim.campBoard || { jobs: [] };
    const pending = Boolean(sim.morningBriefing?.pending);
    const roles = availableRoles(sim);
    const owner = j => (j.assignedTo != null ? j.assignedTo : j.claimedBy);
    const nameOf = id => sim.agents.find(a => a.id === id)?.name || '';
    const mark = st => st === 'done' ? '✓ ' : st === 'skipped' ? '– ' : '';
    const cards = sim.agents.map(a => {
      const n = a.needs;
      const pct = v => Math.max(0, Math.min(100, Math.round(v)));
      const mine = board.jobs.filter(j => owner(j) === a.id);
      const role = a.role || 'allrounder';
      return `<div class="brief-card${a.alive ? '' : ' dead'}" style="--agent:${a.badgeColor || '#f4d35e'}">
        <div class="brief-card-head"><span class="agent-dot" style="background:${a.badgeColor || '#f4d35e'}"></span><strong>${escapeHtml(a.name)}</strong><small>${a.alive ? pct(n.health) + ' HP' : 'Dead'}</small></div>
        <div class="brief-needs"><span title="Hunger">🍖 ${pct(n.hunger)}</span><span title="Thirst">💧 ${pct(n.thirst)}</span><span title="Warmth">🔥 ${pct(n.temp)}</span><span title="Sleep">🌙 ${pct(n.sleep)}</span></div>
        <div class="brief-roles" role="radiogroup" aria-label="${escapeHtml(a.name)} role">
          ${roles.map(r => `<button type="button" class="role-pill${r.id === role ? ' active' : ''}" data-role-agent="${a.id}" data-role="${r.id}" title="${escapeHtml(r.blurb)}" aria-pressed="${r.id === role}"${a.alive ? '' : ' disabled'}>${escapeHtml(r.label)}</button>`).join('')}
        </div>
        <ul class="brief-jobs-mine">${mine.length ? mine.map(j => `<li class="job-${j.status}">${mark(j.status)}${escapeHtml(j.label)}${j.assignedTo == null ? ' <em>(claimed)</em>' : ''}</li>`).join('') : '<li class="brief-empty">No jobs yet</li>'}</ul>
      </div>`;
    }).join('');
    const rows = board.jobs.map(j => {
      const sel = j.assignedTo;
      const btn = (val, label, color) => `<button type="button" class="assign-btn${(val == null ? sel == null : sel === val) ? ' active' : ''}" data-job="${j.id}" data-assign="${val == null ? 'open' : val}"${color ? ` style="--agent:${color}"` : ''}>${escapeHtml(label)}</button>`;
      return `<li class="brief-job job-${j.status}">
        <div class="brief-job-main"><span class="brief-job-label">${mark(j.status)}${escapeHtml(j.label)}</span><span class="brief-tag tag-${j.category}">${escapeHtml(CATEGORY_LABELS[j.category] || j.category)}</span>${sel == null && j.claimedBy != null ? `<span class="brief-claimed">claimed by ${escapeHtml(nameOf(j.claimedBy))}</span>` : ''}</div>
        <div class="assign-group">${sim.agents.map(a => btn(a.id, a.name, a.badgeColor)).join('')}${btn(null, 'Open')}</div>
      </li>`;
    }).join('');
    slot.innerHTML = `
      <div class="modal-backdrop briefing-backdrop">
        <div class="modal-card briefing-card" role="dialog" aria-modal="true" aria-label="Morning Briefing">
          <div class="brief-head">
            <h2>Day ${sim.day} · ${pending ? 'Morning Briefing' : 'Camp Job Board'}</h2>
            <label class="brief-auto"><input type="checkbox" data-brief="auto"${sim.autoRunMornings ? ' checked' : ''}/> Auto-run mornings</label>
          </div>
          <p class="brief-sub">Pick a role for each hunter and hand out today's camp jobs. Survival stays on them.</p>
          <div class="brief-cards">${cards}</div>
          <h3 class="brief-board-title">Camp Job Board <small>${board.jobs.length} job${board.jobs.length === 1 ? '' : 's'}</small></h3>
          <ul class="brief-board">${rows || '<li class="brief-empty">No camp jobs today.</li>'}</ul>
          <div class="brief-footer">
            <button type="button" data-brief="autoassign">Auto-assign</button>
            <button type="button" class="brief-start" data-brief="start">${pending ? 'Start Day' : 'Apply &amp; Close'}</button>
          </div>
        </div>
      </div>`;
    slot.querySelectorAll('[data-role]').forEach(b => b.addEventListener('click', () => {
      setRole(sim, Number(b.dataset.roleAgent), b.dataset.role);
      updateGame(sim, true);
    }));
    slot.querySelectorAll('[data-assign]').forEach(b => b.addEventListener('click', () => {
      const v = b.dataset.assign;
      assignJob(sim, b.dataset.job, v === 'open' ? null : Number(v));
      updateGame(sim, true);
    }));
    slot.querySelector('[data-brief="autoassign"]').addEventListener('click', () => {
      autoAssignBoard(sim);
      updateGame(sim, true);
    });
    slot.querySelector('[data-brief="auto"]').addEventListener('change', (e) => {
      setAutoRunMornings(sim, e.target.checked);
      try { localStorage.setItem('hunter-lab-auto-mornings', e.target.checked ? '1' : '0'); } catch { /* storage unavailable */ }
      updateGame(sim, true);
    });
    slot.querySelector('[data-brief="start"]').addEventListener('click', () => {
      confirmBriefing(sim);
      updateGame(sim, true);
    });
  }

  function renderEventModal(slot, ev) {
    slot.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-card" role="dialog" aria-label="${escapeHtml(ev.title)}">
          <h2>${escapeHtml(ev.title)}</h2>
          <p>${escapeHtml(ev.text)}</p>
          <div class="choice-stack">
            ${ev.choices.map((c, idx) => `
              <button data-choice="${idx}">${escapeHtml(c.label)}</button>
            `).join('')}
          </div>
        </div>
      </div>
    `;
    slot.querySelectorAll('[data-choice]').forEach(btn => {
      btn.addEventListener('click', () => {
        onEventChoice(Number(btn.dataset.choice));
      });
    });
  }

  function renderDeathModal(slot, sum) {
    const discList = sum.discoveries.length
      ? `<ul class="timeline-list">${sum.discoveries.map(d => `<li><strong>Day ${d.day}:</strong> Discovered ${escapeHtml(d.label)}</li>`).join('')}</ul>`
      : '<p style="color:var(--muted);font-size:13px;">No major discoveries before the end.</p>';

    const beliefList = sum.topBeliefs.length
      ? sum.topBeliefs.slice(0, 6).map(b => `
          <div class="belief-card">
            <div class="belief-top">
              <span class="belief-text">${escapeHtml(b.text)}</span>
              <span class="belief-conf-lbl">${Math.round(b.confidence * 100)}%</span>
            </div>
          </div>
        `).join('')
      : '<p style="color:var(--muted);font-size:13px;">Died with instincts only.</p>';

    slot.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal-card death-card" role="dialog" aria-label="Death Summary">
          <h2>Life Ended — ${escapeHtml(sum.causeOfDeath)}</h2>
          <div class="summary-stats">
            <div class="stat-box"><span>Days Survived</span><strong>${sum.daysSurvived}d (Day ${sum.dayReached})</strong></div>
            <div class="stat-box"><span>Climate</span><strong>${escapeHtml(sum.climate)}</strong></div>
            <div class="stat-box"><span>Hunts Won</span><strong>${sum.huntsWon}</strong></div>
            <div class="stat-box"><span>Final Intel</span><strong>${sum.finalIntelligence} (${sum.cookedMealsEaten} cooked)</strong></div>
          </div>
          <h3 style="margin:6px 0 4px;font-size:13px;color:var(--muted);text-transform:uppercase;">What It Discovered</h3>
          ${discList}
          <h3 style="margin:6px 0 6px;font-size:13px;color:var(--muted);text-transform:uppercase;">Strongest Beliefs</h3>
          ${beliefList}
          <button class="primary birth-btn" data-act="new-life" style="margin-top:10px;">Start New Life</button>
        </div>
      </div>
    `;
    slot.querySelector('[data-act="new-life"]').addEventListener('click', () => {
      onRestart();
    });
  }

  function setFollowVisible(visible) {
    const btn = root.querySelector('#follow-btn');
    if (btn) btn.classList.toggle('hidden', !visible);
  }

  return {
    setFollowVisible,
    renderSetup,
    mountGame,
    updateGame,
    setActiveTab,
    setSpeedDisplay,
    openJournal,
    closeJournal,
    getCanvas: () => canvasEl
  };
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
