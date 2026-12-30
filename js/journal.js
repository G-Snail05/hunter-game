import { selectedAgent } from './sim.js';
// Portrait book-style Journal UI (Aelfstan's journal pack, 168x280 native, 8 right-hand tabs).
// All text is rendered in the DOM over text-free pixel art. HC mode uses _hc twins via art.getIconSrc.

import { inventoryCount } from './ui-format.js';
import { chooseWeapon, weaponLabel } from './combat.js';
import { animalName } from './animal-combat.js';
import {
  hasSeen,
  getBerryJournalEntries,
  confidenceToPips,
  isBeliefFading,
  getRecipeState,
  listLearnedBeliefs,
  formatBelief,
  confidenceLabel
} from './memory.js';
import { itemArtKey } from './render.js';
import {
  ITEM_CATEGORIES, buildItemCatalogue, groupedItemCatalogue, catalogueArt,
  itemRecipes, itemCounts, itemDiscovery, itemStats, itemBeliefs
} from './journal-items.js';

export const JOURNAL_TABS = [
  { id: 'animals',     label: 'Animals',     icon: 'journal_tab_animals' },
  { id: 'plants',      label: 'Plants',      icon: 'journal_tab_plants' },
  { id: 'crafting',    label: 'Crafting',    icon: 'journal_tab_crafting' },
  { id: 'stats',       label: 'Stats',       icon: 'journal_tab_stats' },
  { id: 'skills',      label: 'Skills',      icon: 'journal_tab_skills' },
  { id: 'places',      label: 'Places',      icon: 'journal_tab_places' },
  { id: 'weather',     label: 'Weather',     icon: 'journal_tab_weather' },
  { id: 'discoveries', label: 'Discoveries', icon: 'journal_tab_discoveries' },
];

const ANIMAL_META = [
  { id: 'rabbit',  label: 'Rabbit',  art: 'animal_rabbit_idle_f0' },
  { id: 'chicken', label: 'Chicken', art: 'animal_chicken_idle_f0' },
  { id: 'deer',    label: 'Deer',    art: 'animal_deer_idle_f0' },
  { id: 'boar',    label: 'Boar',    art: 'animal_boar_idle_f0' },
  { id: 'wolf',    label: 'Wolf',    art: 'animal_wolf_idle_f0' },
  { id: 'bear',    label: 'Bear',    art: 'animal_bear_idle_f0' },
  { id: 'fish',    label: 'Fish',    art: 'animal_fish_idle_f0' },
];

const SKILL_META = [
  { id: 'spear_hunting', label: 'Spear Hunting', art: 'item_spear' },
  { id: 'knapping',    label: 'Knapping',      art: 'item_knife_stone', crafts: 'Knife, spear, arrows, axe, bow' },
  { id: 'firemaking',  label: 'Firemaking',    art: 'item_fire_f0', crafts: 'Fire, torch' },
  { id: 'cooking',     label: 'Cooking',       art: 'item_meat_cooked', crafts: 'Cooking meat' },
  { id: 'sewing',      label: 'Sewing',        art: 'item_clothing_hide', crafts: 'String, clothing, tent, bed, basket, rack' },
  { id: 'archery',     label: 'Archery',       art: 'item_bow' },
  { id: 'woodcutting', label: 'Woodcutting',   art: 'item_axe_stone', crafts: 'Fence, palisade' },
  { id: 'fishing',     label: 'Fishing',       art: 'item_rod', crafts: 'Fishing rod' },
  { id: 'skinning',    label: 'Skinning',      art: 'item_knife_stone', crafts: 'Carcasses' },
];

const RECIPE_ORDER = [
  'fire', 'knife', 'spear', 'string', 'bow', 'arrows', 'axe', 'cooking', 'clothing', 'bed', 'tent',
  'basket', 'drying_rack', 'torch', 'fence', 'palisade',
  'hammer', 'bone_hook', 'fishing_rod', 'bone_needle', 'waterskin', 'digging_stick',
  'carry_torch', 'pickaxe_stone', 'fire_pit_coal', 'furnace', 'iron_ingot', 'anvil',
  'pickaxe_iron', 'knife_iron', 'axe_iron', 'hammer_iron', 'spear_tip_iron', 'spear_iron',
  'obsidian_shards', 'knife_obsidian', 'arrows_obsidian'
];

const PLACE_META = [
  { id: 'camp',  label: 'Home Camp',    icon: 'icon_camp',               desc: 'A sheltered hearth that feels like home.' },
  { id: 'water', label: 'Water',        icon: 'journal_icon_place_water', desc: 'Streams and pools for drinking and fishing.' },
  { id: 'grass', label: 'Grassland',    icon: 'journal_icon_place_grass', desc: 'Open meadow where prey grazes and berries grow.' },
  { id: 'tree',  label: 'Forest',       icon: 'journal_icon_place_tree',  desc: 'Tall trees yielding sticks, shade, and fuel.' },
  { id: 'rock',  label: 'Rocky Ground', icon: 'journal_icon_place_rock',  desc: 'Boulders rich with stone and sharp flint.' },
  { id: 'snow',  label: 'Snowfield',    icon: 'journal_icon_place_snow',  desc: 'Bitter frozen ground that saps warmth fast.' },
  { id: 'fire',  label: 'Hearth Fire',  icon: 'journal_icon_place_fire',  desc: 'A crackling blaze that warms, dries, and cooks.' },
  { id: 'cave_interior', label: 'Cave Interior', icon: 'journal_icon_place_cave_interior', desc: 'Tunnels beneath the mountains, rich in coal and iron.' },
  { id: 'cave_wall', label: 'Cave Wall', icon: 'journal_icon_place_cave_wall', desc: 'Solid rock walls; some hold veins of coal or iron.' },
  { id: 'cave_shallow_water', label: 'Shallow Cave Water', icon: 'journal_icon_place_cave_shallow_water', desc: 'Clear, shallow water that can be waded through.' },
  { id: 'cave_deep_water', label: 'Deep Cave Water', icon: 'journal_icon_place_cave_deep_water', desc: 'Dark pools too deep to cross.' },
  { id: 'cave_lava', label: 'Lava Chamber', icon: 'journal_icon_place_cave_lava', desc: 'Glowing molten rock, ringed with obsidian crystals.' },
  { id: 'cave_entrance_inside', label: 'Cave Exit', icon: 'journal_icon_place_cave_entrance_inside', desc: 'Daylight spilling in from the surface.' },
];

const WEATHER_META = [
  { id: 'clear',      label: 'Clear Skies', icon: 'journal_icon_weather_clear',      desc: 'Calm skies and easy visibility.' },
  { id: 'rain',       label: 'Rain',        icon: 'journal_icon_weather_rain',       desc: 'Soaks clothing and chills the bone unless sheltered.' },
  { id: 'wind',       label: 'High Wind',   icon: 'journal_icon_weather_wind',       desc: 'Biting gusts that carry away body heat.' },
  { id: 'snow',       label: 'Snowfall',    icon: 'journal_icon_weather_snow',       desc: 'Freezing flakes that slow travel and chill deeply.' },
  { id: 'cold_night', label: 'Cold Night',  icon: 'journal_icon_weather_cold_night', desc: 'Darkness and plunging temperatures after dusk.' },
];

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function imgTag(art, key, cls = '', alt = '') {
  const src = art.getIconSrc(key);
  if (!src) return '';
  return '<img class="px ' + cls + '" src="' + src + '" alt="' + esc(alt) + '" />';
}

function resolveArtKey(art, baseKey, state = 'known') {
  if (state === 'unknown') {
    return art.getUnknownKey(baseKey) || 'journal_slot';
  }
  if (state === 'locked') {
    return art.getDimmedKey(baseKey) || baseKey;
  }
  return baseKey;
}

function renderConfidencePips(art, confidence, fading = false, style = 'star') {
  const count = confidenceToPips(confidence);
  const onKey = fading ? ('journal_pip_' + style + '_faded') : ('journal_pip_' + style + '_on');
  const offKey = 'journal_pip_' + style + '_off';
  let html = '<span class="j-pips" aria-label="' + count + ' of 5 confidence">';
  for (let i = 0; i < 5; i++) {
    html += imgTag(art, i < count ? onKey : offKey, 'j-pip');
  }
  html += '</span>';
  return html;
}

function renderRankPips(art, level, fading = false) {
  const lv = Math.max(0, Math.min(3, level || 0));
  const onKey = fading ? 'journal_pip_rank_faded' : 'journal_pip_rank_on';
  let html = '<span class="j-rank-pips" aria-label="Skill level ' + lv + ' of 3">';
  for (let i = 0; i < 3; i++) {
    html += imgTag(art, i < lv ? onKey : 'journal_pip_rank_off', 'j-rank-pip');
  }
  html += '</span>';
  return html;
}

function combineBeliefs(list) {
  if (!list.length) return null;
  let wSum = 0, conf = 0, out = 0, trials = 0, lastSeenTick = 0;
  for (const b of list) {
    const w = Math.max(1, b.trials || 1);
    wSum += w;
    conf += b.confidence * w;
    out += b.avgOutcome * w;
    trials += b.trials || 0;
    lastSeenTick = Math.max(lastSeenTick, b.lastSeenTick || 0);
  }
  return {
    confidence: conf / wSum,
    avgOutcome: out / wSum,
    trials,
    lastSeenTick,
    instinct: false,
    object: list.some(b => b.object === 'dangerous') ? 'dangerous' : list[0].object,
  };
}

// Beliefs the human holds about one animal: "<weapon> vs <animal>" from spear/bow/knife/axe/bare hands,
// plus event beliefs like "hunting deer".
export function beliefsAboutAnimal(sim, animalId) {
  return Object.values(selectedAgent(sim).memory.beliefs || {}).filter(b =>
    !b.instinct && b.trials > 0 && b.object === animalId && (b.relation === 'vs' || b.relation === 'hunt')
  );
}

export function getAnimalJournalData(sim, animalId) {
  const attempts = selectedAgent(sim).animalAttempts?.[animalId] || 0;
  const kills = selectedAgent(sim).animalKills?.[animalId] || 0;
  const rows = animalBeliefRows(sim, animalId);
  return {
    attempts,
    kills,
    seen: hasSeen(selectedAgent(sim).memory, 'animals', animalId),
    filledRows: rows.filter(r => r.known).map(r => r.id),
    rows,
  };
}

function animalBeliefRows(sim, animalId) {
  const relevant = beliefsAboutAnimal(sim, animalId);
  const huntB = combineBeliefs(relevant);
  const harm = selectedAgent(sim).animalHarm?.[animalId] || 0;
  const kills = selectedAgent(sim).animalKills?.[animalId] || 0;
  const attempts = selectedAgent(sim).animalAttempts?.[animalId] || 0;

  const dangerList = relevant.filter(b => b.avgOutcome < -0.15);
  let dangerB = combineBeliefs(dangerList);
  if (!dangerB && harm > 0 && huntB) dangerB = { ...huntB, avgOutcome: -0.6 };
  // A successful hunt still teaches that the animal was manageable.
  if (!dangerB && huntB && kills > 0) dangerB = huntB;

  const speedB = attempts > 0 ? huntB : null;
  const meatB = combineBeliefs(Object.values(selectedAgent(sim).memory.beliefs || {}).filter(b =>
    !b.instinct && b.trials > 0 && b.relation === 'eat' && (b.subject === 'meat_raw' || b.subject === 'meat_cooked')
  ));
  const foodB = kills > 0 ? (meatB || huntB) : null;
  const catchB = huntB;

  const row = (id, label, icon, belief, descFn) => {
    if (!belief) {
      return { id, label, icon, known: false, confidence: 0, fading: false, note: 'Unobserved' };
    }
    return {
      id, label, icon,
      known: true,
      confidence: belief.confidence,
      fading: isBeliefFading(belief, sim.tick, sim.tuning),
      note: descFn(belief),
    };
  };

  return [
    row('danger', 'Danger', 'journal_row_icon_danger', dangerB, b =>
      (harm > 0 || b.avgOutcome < -0.35) ? 'Dangerous' : 'Not much threat'),
    row('speed',  'Speed',  'journal_row_icon_speed',  speedB, b =>
      (attempts > kills && b.avgOutcome < 0.25) ? 'Hard to corner' : 'Manageable pace'),
    row('food',   'Food',   'journal_row_icon_food',   foodB, () => 'Yields meat'),
    row('catch',  'Catch',  'journal_row_icon_catch',  catchB, b =>
      b.avgOutcome >= 0.3 ? 'Reliable prey' : (b.avgOutcome >= 0 ? 'Uncertain' : 'Elusive')),
  ];
}

function preferredWeaponLabel(sim) { return weaponLabel(sim.tuning, chooseWeapon(selectedAgent(sim), selectedAgent(sim).memory, sim.tuning, { melee: true })); }

export function createJournal({ art, tuning, onClose, onSound, onSelectAgent }) {
  let lastRender = null;
  let open = false;
  let activeTab = 'animals';
  let selectedEntry = null;
  let craftingView = 'recipes';
  let selectedItem = null;
  let craftingSim = null;
  let restoreCraftingScroll = null;
  const craftingScroll = { recipes: 0, items: 0 };

  function setOpen(nextOpen, tab = null, entry = null) {
    const wasOpen = open;
    open = Boolean(nextOpen);
    if (open && !wasOpen) onSound?.('sfx_journal_open');
    if (tab && JOURNAL_TABS.some(t => t.id === tab)) {
      activeTab = tab;
      selectedEntry = entry || null;
    } else if (!open) {
      selectedEntry = null;
    }
    if (!open) lastRender = null;
  }

  function isOpen() { return open; }
  function getState() { return { open, activeTab, selectedEntry, craftingView, selectedItem }; }

  function render(container, sim) {
    if (!open || !sim) {
      if (container.innerHTML) container.innerHTML = '';
      lastRender = null;
      return;
    }
    if (craftingSim && craftingSim !== sim) {
      selectedItem = null;
      craftingScroll.recipes = 0;
      craftingScroll.items = 0;
    }
    craftingSim = sim;
    const hcClass = art.isHighContrast() ? 'journal-hc' : '';
    const bookSrc = art.getIconSrc('journal_book');
    const divSrc = art.getIconSrc('journal_doodle_divider');
    const tabMeta = JOURNAL_TABS.find(t => t.id === activeTab) || JOURNAL_TABS[0];

    const bodyHtml = selectedEntry
      ? renderDetailView(sim, selectedEntry)
      : renderTabBody(sim, activeTab);

    const headerLeft = selectedEntry
      ? '<button class="j-icon-btn" data-jact="back" aria-label="Back">' + imgTag(art, 'journal_btn_back', 'j-btn-img', 'Back') + '</button>'
      : '<span class="j-header-icon">' + imgTag(art, tabMeta.icon, 'j-hdr-ico') + '</span>';

    const tabsHtml = JOURNAL_TABS.map(t => {
      const isAct = t.id === activeTab;
      const tabKey = isAct ? (t.icon + '_active') : t.icon;
      const tabSrc = art.getIconSrc(tabKey);
      return '<button class="j-tab ' + (isAct ? 'active' : '') + '" data-jtab="' + t.id + '" title="' + t.label + '" aria-label="' + t.label + '">'
        + '<img class="px j-tab-full" src="' + tabSrc + '" alt="' + t.label + '" />'
        + '</button>';
    }).join('');

    const titleText = esc(selectedEntry ? selectedEntry.title : tabMeta.label);
    const pickerHtml = (sim.agents && sim.agents.length > 1)
      ? '<div class="agent-picker agent-picker-journal" role="tablist" aria-label="Select hunter">'
        + sim.agents.map((a, idx) => {
            const act = idx === (sim.selectedAgentIndex || 0);
            const dot = '<span class="agent-dot" style="background:' + esc(a.badgeColor || '#f4d35e') + '"></span>';
            return '<button type="button" class="agent-pill ' + (act ? 'active' : '') + (a.alive ? '' : ' dead') + '" data-jagent="' + idx + '" role="tab" aria-selected="' + act + '">'
              + dot + '<span>' + esc(a.name) + (a.alive ? '' : ' ✕') + '</span></button>';
          }).join('')
        + '</div>'
      : '';
    const html =
      '<div class="journal-backdrop ' + hcClass + '" data-jact="backdrop">'
      + '<div class="journal-stage" role="dialog" aria-label="Field Journal">'
      +   '<div class="journal-book hud-frame" style="background-image:url(\'' + bookSrc + '\')">'
      +     '<div class="journal-page">'
      +       '<div class="j-header hud-header">'
      +         '<div class="j-header-left">' + headerLeft + '<h2 class="j-title">' + titleText + '</h2></div>'
      +         '<button class="j-icon-btn" data-jact="close" aria-label="Close Journal">' + imgTag(art, 'journal_btn_close', 'j-btn-img', 'Close') + '</button>'
      +       '</div>'
      +       pickerHtml
      +       '<div class="j-divider" style="background-image:url(\'' + divSrc + '\')"></div>'
      +       '<div class="j-scroll">' + bodyHtml + '</div>'
      +     '</div>'
      +   '</div>'
      +   '<nav class="journal-tabs" aria-label="Journal Sections">' + tabsHtml + '</nav>'
      + '</div>'
      + '</div>';

    if (lastRender && lastRender.container === container && lastRender.sim === sim
        && lastRender.html === html && container.firstElementChild) return;

    const view = activeTab + ':' + (selectedEntry ? selectedEntry.id : '')
      + (activeTab === 'crafting' ? ':' + craftingView + ':' + (craftingView === 'items' ? (selectedItem || '') : '') : '');
    const sameView = Boolean(lastRender && lastRender.container === container && lastRender.sim === sim && lastRender.view === view);
    const selectors = ['.journal-backdrop', '.journal-stage', '.journal-book', '.journal-page', '.j-scroll'];
    const saved = sameView ? selectors.map(selector => {
      const node = container.querySelector(selector);
      return node ? { selector, top: node.scrollTop, height: node.scrollHeight } : null;
    }).filter(Boolean) : [];
    const containerTop = sameView ? container.scrollTop : 0;
    if (lastRender && lastRender.view !== view) onSound?.('sfx_journal_page');

    container.innerHTML = html;
    lastRender = { container, sim, view, html };

    for (const state of saved) {
      const node = container.querySelector(state.selector);
      if (node) node.scrollTop = state.top;
    }
    if (sameView) container.scrollTop = containerTop;
    if (!sameView && restoreCraftingScroll != null) {
      const node = container.querySelector('.j-scroll');
      if (node) node.scrollTop = restoreCraftingScroll;
    }
    restoreCraftingScroll = null;

    container.querySelector('[data-jact="backdrop"]').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) {
        open = false;
        selectedEntry = null;
        render(container, sim);
        if (onClose) onClose();
      }
    });
    container.querySelector('[data-jact="close"]').addEventListener('click', () => {
      open = false;
      selectedEntry = null;
      render(container, sim);
      if (onClose) onClose();
    });
    container.querySelectorAll('[data-jagent]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.jagent);
        if (onSelectAgent) onSelectAgent(idx);
        else sim.selectedAgentIndex = idx;
        render(container, sim);
      });
    });
    const backBtn = container.querySelector('[data-jact="back"]');
    if (backBtn) {
      backBtn.addEventListener('click', () => {
        selectedEntry = null;
        render(container, sim);
      });
    }
    container.querySelectorAll('[data-jtab]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.jtab;
        selectedEntry = null;
        render(container, sim);
      });
    });
    container.querySelectorAll('[data-jcraft]').forEach(btn => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.jcraft;
        if (next === craftingView) return;
        const current = container.querySelector('.j-scroll')?.scrollTop || 0;
        if (craftingView === 'recipes' || !selectedItem) craftingScroll[craftingView] = current;
        craftingView = next;
        if (next === 'items') selectedItem = null;
        restoreCraftingScroll = craftingScroll[next] || 0;
        render(container, sim);
      });
    });
    container.querySelectorAll('[data-jitem]').forEach(btn => {
      btn.addEventListener('click', () => {
        craftingScroll.items = container.querySelector('.j-scroll')?.scrollTop || 0;
        selectedItem = btn.dataset.jitem;
        render(container, sim);
      });
    });
    container.querySelector('[data-jact="all-items"]')?.addEventListener('click', () => {
      selectedItem = null;
      restoreCraftingScroll = craftingScroll.items || 0;
      render(container, sim);
    });
    container.querySelectorAll('[data-jentry]').forEach(card => {
      card.addEventListener('click', () => {
        selectedEntry = {
          tab: activeTab,
          id: card.dataset.jentry,
          title: card.dataset.jtitle || tabMeta.label,
        };
        render(container, sim);
      });
    });
  }

  function renderTabBody(sim, tab) {
    if (tab === 'animals') return renderAnimalsTab(sim);
    if (tab === 'plants') return renderPlantsTab(sim);
    if (tab === 'crafting') {
      const selector = '<div class="j-craft-switch" role="group" aria-label="Crafting view">'
        + [['recipes', 'Recipes'], ['items', 'Items']].map(([id, label]) =>
          '<button type="button" data-jcraft="' + id + '" class="' + (craftingView === id ? 'active' : '') + '" aria-pressed="' + (craftingView === id) + '">' + label + '</button>'
        ).join('') + '</div>';
      if (craftingView !== 'items') return selector + renderCraftingTab(sim);
      const item = selectedItem ? buildItemCatalogue(sim.tuning).find(i => i.id === selectedItem) : null;
      return selector + (item ? renderItemDetail(sim, item) : renderItemsGrid(sim));
    }
    if (tab === 'stats') return renderStatsTab(sim);
    if (tab === 'skills') return renderSkillsTab(sim);
    if (tab === 'places') return renderPlacesTab(sim);
    if (tab === 'weather') return renderWeatherTab(sim);
    if (tab === 'discoveries') return renderDiscoveriesTab(sim);
    return '';
  }

  function renderAnimalsTab(sim) {
    const frameSrc = art.getIconSrc('journal_portrait_frame');
    const cards = ANIMAL_META.map(a => {
      const seen = hasSeen(selectedAgent(sim).memory, 'animals', a.id);
      const artKey = resolveArtKey(art, a.art, seen ? 'known' : 'unknown');
      const kills = selectedAgent(sim).animalKills?.[a.id] || 0;
      const attempts = selectedAgent(sim).animalAttempts?.[a.id] || 0;
      const sub = !seen
        ? 'Not yet sighted'
        : (kills > 0 ? (kills + ' caught' + (a.id !== 'fish' ? ' · carcass to skin' : '')) : (attempts > 0 ? (attempts + ' tried') : 'Sighted'));
      return '<button class="j-card ' + (seen ? '' : 'is-unknown') + '" data-jentry="' + a.id + '" data-jtitle="' + (seen ? a.label : 'Unknown Creature') + '">'
        + '<div class="j-portrait" style="background-image:url(\'' + frameSrc + '\')">'
        +   imgTag(art, artKey, 'j-portrait-img', seen ? a.label : 'Unknown')
        + '</div>'
        + '<div class="j-card-name">' + (seen ? a.label : '???') + '</div>'
        + '<div class="j-card-sub">' + sub + '</div>'
        + '</button>';
    }).join('');
    return '<div class="j-grid">' + cards + '</div>';
  }

  function renderPlantsTab(sim) {
    const berries = getBerryJournalEntries(selectedAgent(sim).memory);
    const frameSrc = art.getIconSrc('journal_portrait_frame');

    const berryCards = berries.map(b => {
      const isKnown = b.state !== 'unknown';
      const badge = b.warning ? imgTag(art, 'journal_badge_warning', 'j-badge-corner', 'Warning') : '';
      const sub = b.state === 'unknown' ? 'Not yet sighted'
        : (b.state === 'known' ? (b.warning ? 'Made sick' : 'Safe to eat') : 'Untasted');
      return '<div class="j-card static ' + (isKnown ? '' : 'is-unknown') + '">'
        + '<div class="j-portrait" style="background-image:url(\'' + frameSrc + '\')">'
        +   imgTag(art, b.artKey, 'j-portrait-img', b.label)
        +   badge
        + '</div>'
        + '<div class="j-card-name">' + esc(b.label) + '</div>'
        + '<div class="j-card-sub">' + sub + '</div>'
        + '</div>';
    });

    const otherPlants = [
      { id: 'root',     label: 'Wild Root',   art: 'plant_root',     note: 'Dug from earth for steady food.' },
      { id: 'tree',     label: 'Timber Tree', art: 'tile_tree',      note: 'Source of sticks and firewood.' },
    ].map(p => {
      const seen = hasSeen(selectedAgent(sim).memory, 'plants', p.id) || (p.id === 'tree' && hasSeen(selectedAgent(sim).memory, 'places', 'tree'));
      const artKey = resolveArtKey(art, p.art, seen ? 'known' : 'unknown');
      return '<div class="j-card static ' + (seen ? '' : 'is-unknown') + '">'
        + '<div class="j-portrait" style="background-image:url(\'' + frameSrc + '\')">'
        +   imgTag(art, artKey, 'j-portrait-img', seen ? p.label : 'Unknown')
        + '</div>'
        + '<div class="j-card-name">' + (seen ? p.label : '???') + '</div>'
        + '<div class="j-card-sub">' + (seen ? p.note : 'Not yet sighted') + '</div>'
        + '</div>';
    });

    return '<div class="j-grid">' + berryCards.join('') + otherPlants.join('') + '</div>';
  }

  function renderCraftingTab(sim) {
    const slotSrc = art.getIconSrc('journal_recipe_slot');
    const slotDimSrc = art.getIconSrc('journal_recipe_slot_dimmed');
    const plusImg = imgTag(art, 'journal_glyph_plus', 'j-op');
    const arrowImg = imgTag(art, 'journal_glyph_arrow', 'j-op');
    const lockImg = imgTag(art, 'journal_overlay_padlock', 'j-padlock', 'Locked');
    const tpd = sim.tuning.sim.dayLengthTicks;

    const rows = RECIPE_ORDER.map(id => {
      const r = tuning.recipes[id];
      if (!r) return '';
      const st = getRecipeState(id, selectedAgent(sim).memory, selectedAgent(sim).inventory, sim.world);
      const camp2Icons = { basket: 'icon_basket', drying_rack: 'icon_drying_rack', torch: 'icon_torch', fence: 'icon_fence', palisade: 'icon_palisade' };
      const outKey = camp2Icons[id] ? camp2Icons[id]
        : id === 'fire' ? 'item_fire_f0'
        : (id === 'cooking' ? 'item_meat_cooked' : itemArtKey(r.output, r.outputQty || 1));

      if (st.state === 'unknown') {
        const unkKey = resolveArtKey(art, outKey, 'unknown');
        return '<div class="j-recipe is-unknown">'
          + '<div class="j-recipe-top"><span class="j-recipe-name">???</span><span class="j-recipe-tag">Undiscovered</span></div>'
          + '<div class="j-recipe-flow">'
          +   '<div class="j-slot" style="background-image:url(\'' + slotSrc + '\')">' + imgTag(art, unkKey, 'j-slot-img') + '</div>'
          +   '<span class="j-recipe-hint">Not yet conceived</span>'
          + '</div>'
          + '</div>';
      }

      const ingKeys = Object.entries(r.inputs || {}).map(([k, qty]) => ({ k, qty, artKey: itemArtKey(k, qty) }));
      const isLocked = st.state === 'locked';
      const usedSlot = isLocked ? slotDimSrc : slotSrc;
      const outArtKey = resolveArtKey(art, outKey, isLocked ? 'locked' : 'known');

      const ingHtml = ingKeys.map((ing, idx) => {
        const k = resolveArtKey(art, ing.artKey, isLocked ? 'locked' : 'known');
        return (idx > 0 ? plusImg : '')
          + '<div class="j-slot" style="background-image:url(\'' + usedSlot + '\')">'
          +   imgTag(art, k, 'j-slot-img')
          +   (ing.qty > 1 ? '<span class="j-qty">' + ing.qty + '</span>' : '')
          + '</div>';
      }).join('');

      const b = selectedAgent(sim).memory.beliefs?.[id + '|craft|-'];
      const pips = (!isLocked && b)
        ? renderConfidencePips(art, b.confidence, isBeliefFading(b, sim.tick, sim.tuning), 'dot')
        : '';

      const prereqText = isLocked
        ? (st.missingPrereq === 'camp' ? 'Needs Camp'
          : ('Needs ' + (tuning.recipes[st.missingPrereq]?.label || tuning.items[st.missingPrereq]?.label || st.missingPrereq)))
        : ('Day ' + (selectedAgent(sim).memory.discoveries[id]?.day || '?'));

      return '<div class="j-recipe ' + (isLocked ? 'is-locked' : 'is-known') + '">'
        + '<div class="j-recipe-top"><span class="j-recipe-name">' + esc(r.label) + '</span><span class="j-recipe-tag">' + esc(prereqText) + '</span></div>'
        + '<div class="j-recipe-flow">'
        +   ingHtml + arrowImg
        +   '<div class="j-slot j-slot-out" style="background-image:url(\'' + usedSlot + '\')">'
        +     imgTag(art, outArtKey, 'j-slot-img', r.label)
        +     (isLocked ? lockImg : '')
        +     ((r.outputQty || 1) > 1 ? '<span class="j-qty">' + r.outputQty + '</span>' : '')
        +   '</div>'
        +   pips
        + '</div>'
        + '</div>';
    }).join('');

    return '<div class="j-recipe-list">' + rows + '</div>';
  }

  function itemVisual(sim, item, cls) {
    const disc = itemDiscovery(sim, item);
    const key = catalogueArt(item, art);
    if (disc.state === 'known') {
      return { disc, label: item.label, html: imgTag(art, key, cls, item.label) };
    }
    if (disc.state === 'seen') {
      return { disc, label: 'Red berries?', html: imgTag(art, 'plant_berry_mystery', cls + ' j-item-dim', 'Red berries?') };
    }
    const dimmed = art.getDimmedKey(key);
    if (disc.state === 'locked' && dimmed) {
      return { disc, label: '???', html: imgTag(art, dimmed, cls + ' j-item-dim', 'Unknown item') };
    }
    return { disc, label: '???', html: imgTag(art, key, cls + ' j-item-silhouette', 'Unknown item') };
  }

  function renderItemsGrid(sim) {
    return '<div class="j-items">' + groupedItemCatalogue(sim.tuning).map(group => {
      const cards = group.items.map(item => {
        const v = itemVisual(sim, item, 'j-item-img');
        const c = itemCounts(sim, item);
        const count = v.disc.state === 'known' ? c.carried + c.stored : 0;
        return '<button type="button" class="j-item-card ' + (v.disc.state === 'known' ? '' : 'is-unknown') + '" data-jitem="' + esc(item.id) + '" aria-label="' + esc(v.label) + '">'
          + v.html
          + '<span class="j-item-name">' + esc(v.label) + '</span>'
          + (count > 0 ? '<span class="j-item-count">' + count + '</span>' : '')
          + '</button>';
      }).join('');
      return '<section class="j-item-group" data-category="' + group.id + '"><h3 class="j-subhead">' + esc(group.label) + '</h3>'
        + '<div class="j-item-grid">' + cards + '</div></section>';
    }).join('') + '</div>';
  }

  function renderItemDetail(sim, item) {
    const T = sim.tuning;
    const v = itemVisual(sim, item, 'j-item-large');
    const known = v.disc.state === 'known';
    const category = ITEM_CATEGORIES.find(c => c.id === item.category)?.label || '';
    const c = itemCounts(sim, item);
    const catalogue = new Map(buildItemCatalogue(T).map(i => [i.id, i]));
    const labelOf = id => catalogue.get(id)?.label || T.recipes?.[id]?.label || T.items?.[id]?.label || String(id).replace(/_/g, ' ');

    let html = '<div class="j-item-detail">'
      + '<button type="button" class="j-items-back" data-jact="all-items">← All items</button>';
    const counts = [];
    if (c.carried > 0) counts.push('Carrying ' + c.carried);
    if (c.worn) counts.push('Wearing');
    if (c.stored > 0) counts.push((item.id === 'fire' ? 'In world ' : 'At camp ') + c.stored);
    html += '<div class="j-detail-hero"><div class="j-item-hero-art">' + v.html + '</div>'
      + '<div class="j-detail-meta"><div class="j-detail-name">' + esc(v.label) + '</div>'
      + '<span class="j-item-badge">' + esc(category) + '</span>'
      + (known && counts.length ? '<div class="j-detail-sub">' + esc(counts.join(' · ')) + '</div>' : '')
      + '</div></div>';

    if (!known) {
      html += '<div class="j-section j-item-note">Not yet discovered.</div>';
      if (v.disc.state === 'locked' && v.disc.missingPrereq) {
        const p = v.disc.missingPrereq;
        html += '<div class="j-section j-item-note">Needs ' + esc(p === 'camp' ? 'Camp' : labelOf(p)) + '.</div>';
      } else if (v.disc.state === 'seen') {
        html += '<div class="j-section j-item-note">Seen, but not yet tasted.</div>';
      }
      return html + '</div>';
    }

    const recipes = itemRecipes(T, item.id);
    const ingredientList = inputs => '<div class="j-item-ingredients">' + Object.entries(inputs || {})
      .filter(([, qty]) => qty > 0)
      .map(([id, qty]) => {
        const ing = catalogue.get(id);
        const icon = ing ? imgTag(art, catalogueArt(ing, art), 'j-inline-ico') : imgTag(art, itemArtKey(id), 'j-inline-ico');
        return '<span class="j-item-ingredient">' + icon + '<span>' + esc(labelOf(id)) + ' ×' + qty + '</span></span>';
      }).join('') + '</div>';

    if (recipes.length) {
      html += '<div class="j-section"><div class="j-subhead">Recipe &amp; Mastery</div>';
      for (const { id, recipe: r } of recipes) {
        const st = getRecipeState(id, selectedAgent(sim).memory, selectedAgent(sim).inventory, sim.world);
        if (st.state !== 'known') {
          html += '<div class="j-item-note">Recipe not yet discovered.</div>';
          continue;
        }
        html += '<div class="j-item-box">' + ingredientList(r.inputs);
        if (r.altInputs) html += '<div class="j-item-note">' + (r.category === 'delve' || r.id === 'carry_torch' ? 'Or:' : 'Or without a tool:') + '</div>' + ingredientList(r.altInputs);
        for (const alt of r.moreInputs || []) html += '<div class="j-item-note">Or:</div>' + ingredientList(alt);
        if (r.requiresStructure) html += '<div class="j-item-note">Requires ' + esc(labelOf(r.requiresStructure)) + '.</div>';
        const req = [];
        const tools = r.requiresTools || (r.requiresTool ? [r.requiresTool] : []);
        if (tools.length) req.push('Tool: ' + tools.map(labelOf).join(', '));
        if (r.requiresNearFire) req.push('Near fire');
        if (r.requiresCamp) req.push('At camp');
        if ((r.outputCount || 1) > 1) req.push('Makes ' + r.outputCount);
        if (req.length) html += '<div class="j-item-note">' + esc(req.join(' · ')) + '</div>';

        const b = item.id === 'meat_cooked' ? selectedAgent(sim).memory.beliefs?.['meat_raw|cook|fire']
          : item.id === 'fish_cooked' ? selectedAgent(sim).memory.beliefs?.['fish_raw|cook|fire']
          : selectedAgent(sim).memory.beliefs?.[id + '|craft|-'];
        html += '<div class="j-item-mastery"><span>Crafting</span>'
          + (b ? renderConfidencePips(art, b.confidence, isBeliefFading(b, sim.tick, T), 'dot')
              + '<span class="j-belief-lbl">' + esc(confidenceLabel(b.confidence)) + '</span>'
            : '<span class="j-belief-lbl">No attempts yet</span>')
          + '</div>';
        const skillId = T.crafting?.skillByRecipe?.[id];
        if (skillId) {
          const sk = selectedAgent(sim).skills?.[skillId] || { level: 0 };
          const skillLabel = SKILL_META.find(x => x.id === skillId)?.label || skillId;
          html += '<div class="j-item-mastery"><span>' + esc(skillLabel) + '</span>' + renderRankPips(art, sk.level) + '</div>';
        }
        html += '</div>';
      }
      html += '</div>';
    } else if (item.id === 'meat_dried') {
      html += '<div class="j-section"><div class="j-subhead">Recipe</div><div class="j-item-box">'
        + ingredientList({ meat_raw: 1 }) + '<div class="j-item-note">Dried on a Drying Rack.</div></div></div>';
    }

    const stats = itemStats(sim, item);
    html += '<div class="j-section"><div class="j-subhead">Stats</div>'
      + (stats.length ? '<dl class="j-item-stats">' + stats.map(([k, val]) =>
          '<div><dt>' + esc(k) + '</dt><dd>' + esc(val) + '</dd></div>').join('') + '</dl>'
        : '<div class="j-item-note">No special stats.</div>')
      + '</div>';

    const usedIn = Object.entries(T.recipes || {}).filter(([rid, r]) =>
      r.inputs?.[item.id] && getRecipeState(rid, selectedAgent(sim).memory, selectedAgent(sim).inventory, sim.world).state === 'known'
    ).map(([, r]) => r.label);
    if (usedIn.length) {
      html += '<div class="j-section"><div class="j-subhead">Used In</div><div class="j-item-note">' + esc(usedIn.join(', ')) + '</div></div>';
    }

    const beliefs = itemBeliefs(sim, item);
    html += '<div class="j-section"><div class="j-subhead">His Opinions &amp; Beliefs</div>'
      + (beliefs.length ? '<div class="j-list">' + beliefs.map(b => {
          let text = formatBelief(b);
          if (b.relation === 'suits') {
            const fit = b.avgOutcome >= 0.2 ? 'suits him' : (b.avgOutcome <= -0.2 ? 'does not suit him' : 'uncertain fit');
            text = labelOf(b.subject) + ': ' + fit + ' (seen ' + b.trials + (b.trials === 1 ? ' time)' : ' times)');
          }
          return '<div class="j-belief-row' + (b.mastered ? ' is-mastered' : '') + '"><div class="j-belief-text">' + esc(text) + '</div>'
            + '<div class="j-belief-meta">' + renderConfidencePips(art, b.confidence, isBeliefFading(b, sim.tick, T))
            + '<span class="j-belief-lbl">' + esc(confidenceLabel(b.confidence)) + '</span></div></div>';
        }).join('') + '</div>'
        : '<div class="j-muted">No opinion formed yet.</div>')
      + '</div></div>';
    return html;
  }

  function renderStatsTab(sim) {
    const h = selectedAgent(sim);
    const camp = sim.world.camp;
    const statRow = (label, val) => '<div class="j-stat-kv"><span>' + label + '</span><b>' + val + '</b></div>';
    const campLine = camp
      ? (imgTag(art, 'icon_camp', 'j-inline-ico') + ' Established (Day ' + camp.establishedDay + ', ' + camp.nightsSurvived + ' nights)')
      : 'No camp established yet';
    const structures = [];
    if (camp?.tent) structures.push('Hide Tent');
    if (camp?.bed) structures.push('Hide Bed');

    const invItems = Object.entries(h.inventory).filter(([, q]) => q > 0);
    const invHtml = invItems.length
      ? invItems.map(([k, q]) => '<span class="j-inv-pill">' + imgTag(art, itemArtKey(k, q), 'j-inline-ico') + ' ' + esc(tuning.items[k]?.label || k) + inventoryCount(k, q, tuning) + '</span>').join('')
      : '<span class="j-muted">Carrying nothing</span>';

    return '<div class="j-section"><div class="j-stat-grid">'
      + statRow('Day', 'Day ' + sim.day)
      + statRow('Climate', tuning.climates[sim.climateId]?.label || sim.climateId)
      + statRow('Intelligence', h.stats.intelligence.toFixed(1))
      + statRow('Strength', h.stats.strength)
      + statRow('Stamina', h.stats.stamina)
      + statRow('Speed', h.stats.speed)
      + statRow('Preferred weapon', esc(preferredWeaponLabel(sim)))
      + statRow('Hunts Won', h.huntsWon)
      + statRow('Cooked Meals', h.cookedMealsEaten)
      + statRow('Wetness', Math.round((h.wetness || 0) * 100) + '%')
      + '</div></div>'
      + '<div class="j-section"><div class="j-subhead">Home Camp</div><div class="j-camp-line">' + campLine + '</div>'
      + (structures.length ? '<div class="j-camp-sub">Built: ' + structures.join(' · ') + '</div>' : '')
      + '</div>'
      + '<div class="j-section"><div class="j-subhead">Carried Gear</div><div class="j-inv-wrap">' + invHtml + '</div></div>';
  }

  function renderSkillsTab(sim) {
    const tpd = sim.tuning.sim.dayLengthTicks;
    const rows = SKILL_META.map(s => {
      const sk = selectedAgent(sim).skills?.[s.id] || { uses: 0, level: 0, lastUsedTick: -1 };
      const fading = sk.level > 0 && sk.lastUsedTick >= 0 && (sim.tick - sk.lastUsedTick) > tpd * 2;
      const artKey = sk.uses > 0 ? s.art : resolveArtKey(art, s.art, 'unknown');
      return '<div class="j-skill-row ' + (sk.uses > 0 ? '' : 'is-unpracticed') + '">'
        + '<div class="j-skill-left">'
        +   imgTag(art, artKey, 'j-skill-ico', s.label)
        +   '<div><div class="j-skill-name">' + esc(s.label) + '</div>'
        +   '<div class="j-skill-sub">' + (sk.uses > 0 ? ((Number.isInteger(sk.uses) ? sk.uses : sk.uses.toFixed(1)) + ' ' + (sk.uses === 1 ? 'use' : 'uses')) : 'Unpracticed') + (s.crafts ? ' · ' + esc(s.crafts) : '') + '</div></div>'
        + '</div>'
        + renderRankPips(art, sk.level, fading)
        + '</div>';
    }).join('');
    return '<div class="j-list">' + rows + '</div>';
  }

  function renderPlacesTab(sim) {
    const rows = PLACE_META.map(p => {
      const seen = hasSeen(selectedAgent(sim).memory, 'places', p.id) || (p.id === 'camp' && Boolean(sim.world.camp));
      const artKey = resolveArtKey(art, p.icon, seen ? 'known' : 'unknown');
      return '<div class="j-place-row ' + (seen ? '' : 'is-unknown') + '">'
        + imgTag(art, artKey, 'j-place-ico', seen ? p.label : 'Unknown')
        + '<div class="j-place-info">'
        +   '<div class="j-place-name">' + (seen ? esc(p.label) : '???') + '</div>'
        +   '<div class="j-place-desc">' + (seen ? esc(p.desc) : 'Unexplored') + '</div>'
        + '</div></div>';
    }).join('');
    return '<div class="j-list">' + rows + '</div>';
  }

  function renderWeatherTab(sim) {
    const rows = WEATHER_META.map(w => {
      const seen = hasSeen(selectedAgent(sim).memory, 'weather', w.id);
      const artKey = resolveArtKey(art, w.icon, seen ? 'known' : 'unknown');
      const isNow = sim.weather === w.id || (w.id === 'cold_night' && sim.isNight && sim.ambientTempC < 4);
      return '<div class="j-place-row ' + (seen ? '' : 'is-unknown') + '">'
        + imgTag(art, artKey, 'j-place-ico', seen ? w.label : 'Unknown')
        + '<div class="j-place-info">'
        +   '<div class="j-place-name">' + (seen ? esc(w.label) : '???') + (seen && isNow ? ' <span class="j-now-tag">Now</span>' : '') + '</div>'
        +   '<div class="j-place-desc">' + (seen ? esc(w.desc) : 'Not yet experienced') + '</div>'
        + '</div></div>';
    }).join('');
    return '<div class="j-list">' + rows + '</div>';
  }

  // Campfire talk (Lab): how much the selected hunter trusts each companion, per domain.
  function renderTrustReadout(sim) {
    if (!sim.agents || sim.agents.length < 2) return '';
    const me = selectedAgent(sim);
    const labels = { food: 'Foraging', hunting: 'Hunting', crafting: 'Crafting', fire: 'Fire & camp', caves: 'Caves', other: 'Other' };
    const order = ['food', 'hunting', 'crafting', 'fire', 'caves', 'other'];
    const start = sim.tuning.social?.trustStart ?? 0.5;
    const rows = sim.agents.filter(a => a.id !== me.id).map(other => {
      const t = me.trust?.[other.id] || {};
      const chips = order.map(d => {
        const v = typeof t[d] === 'number' ? t[d] : start;
        const cls = v >= 0.6 ? ' hi' : (v <= 0.4 ? ' lo' : '');
        return '<span class="j-trust-chip' + cls + '"><i>' + labels[d] + '</i> ' + v.toFixed(2) + '</span>';
      }).join('');
      const dot = '<span class="agent-dot" style="background:' + esc(other.badgeColor || '#f4d35e') + '"></span>';
      return '<div class="j-trust-row"><div class="j-trust-name">' + dot + 'Trust in ' + esc(other.name) + '</div><div class="j-trust-chips">' + chips + '</div></div>';
    }).join('');
    return '<div class="j-subhead">Campfire Trust</div><div class="j-list j-trust-list">' + rows + '</div>';
  }

  function renderDiscoveriesTab(sim) {
    const tpd = sim.tuning.sim.dayLengthTicks;
    const discs = Object.entries(selectedAgent(sim).memory.discoveries || {})
      .map(([id, rec]) => ({ id, ...rec }))
      .sort((a, b) => a.day - b.day);

    const discHtml = discs.length
      ? discs.map(d => {
          const isNew = d.day === sim.day;
          const b = selectedAgent(sim).memory.beliefs?.[d.id + '|craft|-'];
          const conf = b ? b.confidence : 0.65;
          const fading = b ? isBeliefFading(b, sim.tick, sim.tuning) : false;
          return '<div class="j-disc-row">'
            + '<div class="j-disc-top">'
            +   '<span class="j-disc-name">' + esc(d.label) + (isNew ? imgTag(art, 'journal_stamp_new', 'j-new-badge', 'New') : '') + '</span>'
            +   '<span class="j-disc-day">Day ' + d.day + '</span>'
            + (d.heardFrom ? '<span class="j-heard-tag">Heard from ' + esc(d.heardFrom.name) + '</span>' : '')
            + '</div>'
            + renderConfidencePips(art, conf, fading, 'star')
            + '</div>';
        }).join('')
      : '<div class="j-muted">No major discoveries yet.</div>';

    // Mastered beliefs sort first (100%), and the list grows to fit them all.
    const allLearned = listLearnedBeliefs(selectedAgent(sim).memory);
    const learned = allLearned.slice(0, Math.max(12, allLearned.filter(b => b.mastered).length));
    const beliefsHtml = learned.length
      ? learned.map(b => {
          const fading = isBeliefFading(b, sim.tick, sim.tuning);
          const mastered = Boolean(b.mastered);
          const heard = b.secondhand && !(b.trials > 0) ? '<span class="j-heard-tag">Heard from ' + esc(b.secondhand.fromName) + '</span>' : '';
          return '<div class="j-belief-row' + (mastered ? ' is-mastered' : '') + (heard ? ' is-heard' : '') + '">'
            + '<div class="j-belief-text">' + esc(heard && b.trials === 0 ? formatBelief(b).replace(/ \(seen 0 times\)$/, '') : formatBelief(b)) + heard + '</div>'
            + '<div class="j-belief-meta">'
            +   renderConfidencePips(art, b.confidence, fading, 'star')
            +   '<span class="j-belief-lbl">' + (mastered
                  ? '<b class="j-conf-pct">100%</b> <span class="j-mastered-badge" title="Mastered on Day ' + esc(b.masteredDay ?? '?') + '">★ Mastered</span>'
                  : confidenceLabel(b.confidence) + ' · ' + Math.round(b.confidence * 100) + '%' + (fading ? ' · fading' : '')) + '</span>'
            + '</div></div>';
        }).join('')
      : '<div class="j-muted">Watching its first experiments...</div>';

    const notes = selectedAgent(sim).memory.planner?.journal || [];
    const notesHtml = notes.length
      ? '<div class="j-subhead">Plans &amp; Suggestions</div><div class="j-list">'
        + notes.slice(0, 10).map(n => '<div class="j-belief-row"><div class="j-belief-text">Day ' + n.day + ': ' + esc(n.text) + '</div></div>').join('')
        + '</div>'
      : '';
    const trustHtml = renderTrustReadout(sim);
    return trustHtml + notesHtml + '<div class="j-subhead"' + (notes.length ? ' style="margin-top:8px;"' : '') + '>Discoveries</div><div class="j-list">' + discHtml + '</div>'
      + '<div class="j-subhead j-subhead-row" style="margin-top:8px;"><span>Learned Beliefs</span>'
      +   '<button type="button" class="j-records-link" data-jact="records" aria-label="Open Need Records">★ Records</button></div>'
      + '<div class="j-list">' + beliefsHtml + '</div>';
  }

  function renderDetailView(sim, entry) {
    if (entry.tab === 'animals') {
      const a = ANIMAL_META.find(x => x.id === entry.id);
      if (!a) return '';
      const seen = hasSeen(selectedAgent(sim).memory, 'animals', a.id);
      const artKey = resolveArtKey(art, a.art, seen ? 'known' : 'unknown');
      const frameSrc = art.getIconSrc('journal_portrait_frame');
      const kills = selectedAgent(sim).animalKills?.[a.id] || 0;
      const attempts = selectedAgent(sim).animalAttempts?.[a.id] || 0;
      const rows = animalBeliefRows(sim, a.id);
      const trackSrc = art.getIconSrc('journal_bar_frame');
      const fillSrc = art.getIconSrc('journal_bar_fill_confidence');
      const unkBarSrc = art.getIconSrc('journal_bar_unknown');

      const rowsHtml = rows.map(r => {
        if (!seen || !r.known) {
          return '<div class="j-stat-row">'
            + imgTag(art, r.icon, 'j-row-ico', r.label)
            + '<span class="j-row-lbl">' + r.label + '</span>'
            + '<div class="j-bar-unk" style="background-image:url(\'' + unkBarSrc + '\')" aria-label="Unknown"></div>'
            + '<span class="j-row-note">?</span>'
            + '</div>';
        }
        const pct = Math.max(8, Math.min(100, Math.round(r.confidence * 100)));
        return '<div class="j-stat-row">'
          + imgTag(art, r.icon, 'j-row-ico', r.label)
          + '<span class="j-row-lbl">' + r.label + '</span>'
          + '<div class="j-bar-track" style="background-image:url(\'' + trackSrc + '\')">'
          +   '<div class="j-bar-fill ' + (r.fading ? 'is-fading' : '') + '" style="width:' + pct + '%;background-image:url(\'' + fillSrc + '\')"></div>'
          + '</div>'
          + '<span class="j-row-note">' + esc(r.note) + '</span>'
          + '</div>';
      }).join('');


      const def = sim.tuning.animals[a.id];
      let combatHtml = '';
      if (seen && def?.combat && sim.tuning.combat?.enabled && sim.tuning.combat.animalVariation?.enabled) {
        const h = selectedAgent(sim);
        const nearby = sim.world.animals
          .filter(x => x.alive && x.kind === a.id && x.combat)
          .map(x => ({ x, d: Math.hypot(x.x - h.x, x.y - h.y) }))
          .filter(o => o.d <= 10)
          .sort((p, q) => p.d - q.d)
          .slice(0, 3);
        const range = (k, suffix = '') => esc(def.combat[k][0] + '–' + def.combat[k][1] + suffix);
        const tps = sim.tuning.sim.ticksPerSecond || 10;
        combatHtml += '<div class="j-subhead" style="margin-top:10px">Combat Traits</div><div class="j-list">'
          + '<div class="j-place-row"><div class="j-place-info"><div class="j-place-desc">'
          + 'Health ' + range('health') + ' · Damage ' + range('damage') + ' · Reach ' + range('reach')
          + '<br>Attack every ' + esc((def.combat.attackIntervalTicks[0] / tps).toFixed(1) + '–' + (def.combat.attackIntervalTicks[1] / tps).toFixed(1)) + 's'
          + ' · Speed ' + range('moveSpeed')
          + '<br>Dodge ' + esc(Math.round(def.combat.dodgeChance[0] * 100) + '–' + Math.round(def.combat.dodgeChance[1] * 100) + '%')
          + (def.combat.charge ? '<br>Charges when provoked.' : '')
          + '</div></div></div></div>';
        if (nearby.length) {
          combatHtml += '<div class="j-subhead">Nearby</div><div class="j-list">'
            + nearby.map(({x}) => '<div class="j-place-row"><div class="j-place-info">'
              + '<div class="j-place-name">' + esc(animalName(x, def)) + '</div>'
              + '<div class="j-place-desc">Health ' + Math.max(0, Math.ceil(x.hp)) + '/' + x.maxHp
              + ' · Damage ' + Number(x.combat.damage.toFixed(1)) + ' · Reach ' + x.combat.reach + '</div>'
              + '</div></div>').join('')
            + '</div></div>';
        }
      }

      return '<div class="j-detail-hero">'
        + '<div class="j-portrait lg" style="background-image:url(\'' + frameSrc + '\')">'
        +   imgTag(art, artKey, 'j-portrait-img', seen ? a.label : 'Unknown')
        + '</div>'
        + '<div class="j-detail-meta">'
        +   '<div class="j-detail-name">' + (seen ? a.label : 'Unknown Creature') + '</div>'
        +   '<div class="j-detail-sub">' + (seen ? ('Attempts: ' + attempts + ' · Caught: ' + kills) : 'Not yet sighted in the wild.') + '</div>'
        + '</div></div>'
        + '<div class="j-subhead">Field Observations</div>'
        + '<div class="j-stat-rows">' + rowsHtml + '</div>'
        + combatHtml;
    }
    return '';
  }

  return { setOpen, isOpen, getState, render };
}
