import { buildLedger, ledgerEnabled } from './ledger.js';
import { stagesEnabled, stageProgress, stageDef, stageLevel } from './stages.js';
import { perimeterProgress } from './camp2.js';

const esc = v => String(v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

export function stageBadge(sim) {
  if (!stagesEnabled(sim.tuning)) return '';
  const level = stageLevel(sim);
  const def = stageDef(sim.tuning, level);
  return '<span class="chip stage-badge" title="' + esc(def?.description || '') + '">Stage ' + level + ' · ' + esc(def?.name || '') + '</span>';
}

export function createLedgerUI(root) {
  const open = { ledger: true, stages: false, tools: false };

  function render(id, html) {
    const el = root.querySelector('#' + id);
    if (!el || el.dataset.sig === html) return;
    el.dataset.sig = html;
    el.innerHTML = html;
    el.querySelectorAll('details[data-ledger-ui]').forEach(d => {
      d.addEventListener('toggle', () => { open[d.dataset.ledgerUi] = d.open; });
    });
  }

  return function renderLedgerUI(sim) {
    const T = sim.tuning;
    let stageHtml = '';
    if (stagesEnabled(T)) {
      const p = stageProgress(sim);
      const list = T.stages.list.map(s => {
        const state = s.locked ? 'locked' : s.level < p.level ? 'done' : s.level === p.level ? 'current' : 'future';
        const mark = state === 'done' ? '✓' : state === 'current' ? '▸' : state === 'locked' ? '🔒' : String(s.level);
        return '<li class="stage-' + state + '"><span class="plan-mark" aria-hidden="true">' + mark + '</span><span><b>' + s.level + '. ' + esc(s.name) + '</b> — ' + esc(s.description) + '</span></li>';
      }).join('');
      let progress = '';
      if (p.next && !p.next.locked) {
        progress = '<div class="stage-progress">Next: ' + esc(p.next.name) + ' · ' + Math.min(p.greenDays, p.need).toFixed(1) + '/' + p.need + ' good days</div>'
          + '<div class="stage-reqs">' + p.requirements.map(r => '<span class="' + (r.done ? 'req-done' : '') + '">' + (r.done ? '✓ ' : '○ ') + esc(r.label) + '</span>').join('') + '</div>';
      } else if (p.next?.locked) {
        progress = '<div class="stage-progress">Next: ' + esc(stageDef(T, p.next.level).description) + '</div>';
      }
      stageHtml = '<details data-ledger-ui="stages"' + (open.stages ? ' open' : '') + '><summary class="hud-header"><span class="hud-icon hud-icon-stage" aria-hidden="true"></span><strong>Stage ' + p.level + ' · ' + esc(p.name) + '</strong><span>'
        + (p.level === 3 ? perimeterProgress(sim).filled + '/' + perimeterProgress(sim).total + ' perimeter · ' : '')
        + (p.next && !p.next.locked ? Math.min(p.greenDays, p.need).toFixed(1) + '/' + p.need + ' good days' : p.next ? 'Locked' : 'Final stage')
        + '</span></summary><ul class="plan-list stage-list">' + list + '</ul>' + progress + '</details>';
    }
    render('stage-panel', stageHtml);

    let html = '';
    if (ledgerEnabled(T)) {
      const l = sim.ledger || buildLedger(sim);
      const due = l.lines.filter(x => x.due).length;
      const rows = l.lines.map(x => {
        let row = '<li class="ledger-line ledger-' + x.status + '"><span class="ledger-dot" role="img" aria-label="' + (x.status === 'none' ? 'not applicable' : x.status) + '"></span>'
          + '<span class="ledger-name">' + esc(x.label) + '</span><span class="ledger-text">' + esc(x.text) + '</span>'
          + (x.due ? '<span class="ledger-due">Due</span>' : '<span></span>') + '</li>';
        if (x.id === 'tools' && x.tools?.length) {
          row += '<li class="ledger-detail"><details data-ledger-ui="tools"' + (open.tools ? ' open' : '') + '><summary><span>All tools</span></summary><div class="ledger-tools">'
            + x.tools.map(t => '<span class="ledger-' + t.status + '"><span class="ledger-dot"></span>' + esc(t.label) + ' ' + (t.broken ? 'broken' : t.durability + '%') + '</span>').join('')
            + '</div></details></li>';
        }
        if (x.id === 'food' && x.food) {
          row += '<li class="ledger-detail">Fresh for &lt;1 day: ' + x.food.soon.toFixed(1) + 'd · 1–3 days: ' + x.food.medium.toFixed(1) + 'd · 3+ days: ' + x.food.lasting.toFixed(1) + 'd</li>';
        }
        return row;
      }).join('');
      html = '<details data-ledger-ui="ledger"' + (open.ledger ? ' open' : '') + '><summary class="hud-header"><span class="hud-icon hud-icon-ledger" aria-hidden="true"></span><strong>Camp ledger</strong><span>'
        + l.green + '/' + l.counted + ' good' + (due ? ' · ' + due + ' due' : '') + '</span></summary><ul class="ledger-list">' + rows + '</ul></details>';
    }
    render('ledger-panel', html);
  };
}
