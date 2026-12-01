// Editor shell: top bar, canvas, floating controls, rail with four panels, shortcuts.

import { S, on, emit, edit, undo, redo, canUndo, canRedo, select, currentPlan, currentLint, changed } from './state.js';
import { createCanvas } from './canvas.js';
import { h, icon, LOGO, openMenu } from './dom.js';
import { autoLayout } from '../core/layout.js';
import { DIALECTS } from '../core/sqlgen.js';
import { toggleTheme } from './app.js';
import { renderInspector } from './panels/inspector.js';
import { renderChanges } from './panels/changes.js';
import { renderVersions } from './panels/versions.js';
import { renderDoctor } from './panels/doctor.js';
import { openImport, exportMenu, dialogOpen } from './dialogs.js';
import { attachCanvasEditing } from './canvas-edit.js';
import { createMinimap } from './minimap.js';
import { ICONS } from './render-svg.js';
import { DETAILS, detailOf, relayoutView } from './view.js';
import { createFocusBar } from './focus-bar.js';
import { arrowNav } from './keynav.js';

const PANELS = { inspect: renderInspector, changes: renderChanges, versions: renderVersions, doctor: renderDoctor };

export function renderEditor(root) {
  const p = S.project;
  const canvas = createCanvas();
  const minimap = createMinimap(canvas);
  const railBody = h('div', { class: 'rail-body' });
  const tabs = h('div', { class: 'rail-tabs', role: 'tablist' });
  const saveState = h('span', { class: 'save-state' }, h('i'), 'Saved');
  const zoomVal = h('button', { class: 'btn ghost sm zoom-val', title: 'Reset zoom to fit', onClick: () => canvas.fit() }, '100%');
  const undoBtn = h('button', { class: 'btn ghost icon', 'aria-label': 'Undo', title: 'Undo (Ctrl+Z)', html: icon('undo'), onClick: undo });
  const redoBtn = h('button', { class: 'btn ghost icon', 'aria-label': 'Redo', title: 'Redo (Ctrl+Shift+Z)', html: icon('redo'), onClick: redo });
  const saveBtn = h('button', { class: 'btn primary', onClick: () => showPanel('changes', true) });
  const dbBtn = h('button', { class: 'btn ghost db-pill', title: 'Main database for this project', onClick: (e) => openMenu(e.currentTarget, Object.values(DIALECTS).map((d) => ({
    label: d.label, hint: d.id === p.settings.dialect ? '✓' : '', run: () => { p.settings.dialect = d.id; if ((d.id === 'mysql' || d.id === 'sqlite') && p.settings.fileNaming === 'supabase') p.settings.fileNaming = 'numbered'; S.viewDialect = null; changed({ structural: true }); },
  }))) });
  const diffBtn = h('button', { class: 'btn ghost icon', title: 'Show changes since the last version', 'aria-pressed': 'true', html: icon('diff'), onClick: () => { S.showDiff = !S.showDiff; diffBtn.setAttribute('aria-pressed', String(S.showDiff)); diffBtn.style.color = S.showDiff ? 'var(--accent)' : ''; canvas.render(); } });
  diffBtn.style.color = 'var(--accent)';
  const nameIn = h('input', { class: 'pname', value: p.name, 'aria-label': 'Project name', onChange: (e) => { p.name = e.target.value.trim() || 'Untitled project'; document.title = `${p.name} · DataVisual`; changed({ source: 'name' }); } });

  // Small screens: the actions the top bar has no room for live in one menu.
  const moreBtn = h('button', { class: 'btn ghost icon show-sm more-btn', 'aria-label': 'More actions', title: 'More actions', html: icon('more'), onClick: (e) => {
    const at = e.currentTarget;
    openMenu(at, [
      { label: 'Undo', icon: 'undo', disabled: !canUndo(), run: undo },
      { label: 'Redo', icon: 'redo', disabled: !canRedo(), run: redo },
      '-',
      { label: 'Find a table', icon: 'search', run: () => openPalette() },
      { label: 'Import SQL', icon: 'upload', run: () => openImport('sql', { into: true }) },
      { label: 'Export…', icon: 'download', run: () => exportMenu(at, canvas) },
      '-',
      { label: 'Light or dark theme', icon: 'sun', run: toggleTheme },
    ]);
  } });
  const top = h('header', { class: 'topbar' },
    h('div', { class: 'crumb' },
      h('a', { href: '#/', title: 'All projects', html: `${LOGO}<span class="hide-sm">Projects</span>` }),
      h('span', { class: 'sep hide-sm' }, '/'), nameIn),
    h('span', { class: 'hide-sm' }, saveState),
    h('div', { class: 'spacer' }),
    h('div', { class: 'tb-group' }, dbBtn, h('span', { class: 'hide-sm', style: { display: 'contents' } }, undoBtn, redoBtn)),
    h('div', { class: 'tb-group hide-sm' },
      h('button', { class: 'btn ghost icon', 'aria-label': 'Find a table', title: 'Find a table (Ctrl+K)', html: icon('search'), onClick: () => openPalette() }),
      h('button', { class: 'btn ghost', title: 'Import SQL into this design', html: `${icon('upload')}<span>Import</span>`, onClick: () => openImport('sql', { into: true }) }),
      h('button', { class: 'btn ghost', html: `${icon('download')}<span>Export</span>`, onClick: (e) => exportMenu(e.currentTarget, canvas) }),
      h('button', { class: 'btn ghost icon', 'aria-label': 'Toggle theme', html: icon('sun'), onClick: toggleTheme })),
    h('button', { class: 'btn', html: `${icon('plus')}<span class="hide-sm">Table</span>`, title: 'Add a table (N)', 'aria-label': 'Add a table', onClick: () => addTable() }),
    moreBtn,
    saveBtn);

  // Spoken status for keyboard and screen-reader users (only what the user just did).
  const srStatus = h('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
  const empty = h('div', { class: 'empty' }, h('div', { class: 'empty-card' },
    h('h2', {}, 'An empty drafting table'),
    h('p', {}, 'Nothing here touches a database. Sketch freely; save a version when you want a migration.'),
    h('div', { class: 'empty-actions' },
      h('button', { class: 'btn primary', onClick: () => addTable(), html: `${icon('plus')}Add a table<small>N or double-click</small>` }),
      h('button', { class: 'btn', onClick: () => openImport('sql', { into: true }), html: `${icon('upload')}Paste SQL or a dump<small>CREATE TABLE…</small>` }),
      h('button', { class: 'btn', onClick: () => openImport('supabase', { into: true }), html: `${icon('db')}Read from Supabase<small>read-only query</small>` }))));

  const ico = (k) => `<svg class="lg-ico lg-${k}" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">${ICONS[k]}</svg>`;
  const legend = h('div', { class: 'legend', 'aria-label': 'Legend' },
    ...[['pk', 'Primary key'], ['fk', 'Foreign key'], ['uq', 'Unique'], ['ix', 'Indexed'], ['nn', 'Required'], ['null', 'Nullable']]
      .map(([k, l]) => h('span', { html: `${ico(k)}${l}` })),
    h('span', {}, h('b', { class: 'lg-u' }, 'U1'), 'Unique together'),
    h('span', {}, h('b', { class: 'lg-pill' }, '1'), h('i', { class: 'lg-line' }), h('b', { class: 'lg-pill' }, 'N'), 'One to many'),
    h('span', {}, h('i', { class: 'lg-line dashed' }), 'Optional'),
    h('span', {}, h('b', { class: 'lg-tag added' }, 'NEW'), h('b', { class: 'lg-tag changed' }, 'EDITED'), 'Since last version'));
  const schemaPick = h('select', { class: 'select schema-pick', 'aria-label': 'Schema', title: 'Show one schema', onChange: (e) => { S.schemaFilter = e.target.value || null; canvas.render(); } });
  const refreshSchemas = () => {
    const names = [...new Set(p.draft.tables.map((t) => t.schema || 'public'))].sort();
    schemaPick.hidden = names.length < 2;
    if (S.schemaFilter && !names.includes(S.schemaFilter)) S.schemaFilter = null;
    schemaPick.replaceChildren(h('option', { value: '' }, 'All schemas'), ...names.map((n) => h('option', { value: n, selected: S.schemaFilter === n ? 'selected' : null }, `schema: ${n}`)));
  };
  // Level of detail: every column, keys only, or table names only (see view.js).
  const detailSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Detail' });
  const drawDetail = () => detailSeg.replaceChildren(...DETAILS.map(([id, label, title]) => h('button', {
    class: detailOf() === id ? 'on' : '', 'aria-pressed': String(detailOf() === id), title,
    onClick: () => { if (detailOf() === id) return; p.settings.detail = id; drawDetail(); changed({ source: 'detail', structural: false }); requestAnimationFrame(() => canvas.fit()); },
  }, label)));
  drawDetail();
  const focusBar = createFocusBar(canvas);
  // One row across the top: detail switch, then the focus bar, then (panel closed) Details.
  // It wraps instead of overlapping when the canvas is narrow.
  const topRow = h('div', { class: 'top-row' }, h('div', { class: 'float view-ctl' }, detailSeg, schemaPick), focusBar.el);
  const wrap = h('div', { class: 'canvas-wrap' }, canvas.el, srStatus, empty, topRow,
    h('div', { class: 'float bl' },
      h('button', { class: 'btn ghost sm icon', 'aria-label': 'Zoom out', html: icon('zoomOut'), onClick: () => canvas.zoomBy(1 / 1.2) }),
      zoomVal,
      h('button', { class: 'btn ghost sm icon', 'aria-label': 'Zoom in', html: icon('zoomIn'), onClick: () => canvas.zoomBy(1.2) }),
      h('span', { class: 'sep' }),
      h('button', { class: 'btn ghost sm icon', title: 'Fit to screen (F)', 'aria-label': 'Fit to screen', html: icon('fit'), onClick: () => canvas.fit() }),
      h('button', { class: 'btn ghost sm icon', title: 'Tidy up: auto-layout', 'aria-label': 'Auto-layout', html: icon('layout'), onClick: () => { if (relayoutView()) canvas.render(); else edit((s) => autoLayout(s), { structural: false }); canvas.fit(); } }),
      diffBtn,
      h('button', { class: 'btn ghost sm legend-btn', title: 'What the icons mean', onClick: () => wrap.classList.toggle('legend-open') }, 'Legend')),
    legend,
    h('div', { class: 'mm-corner' }, minimap.el),
    minimap.lost);

  // The legend sits centred between the controls (left) and the minimap (right). It wraps
  // to the room it has, and becomes a button only when there is too little room to read it.
  const fitLegend = () => {
    const W = wrap.getBoundingClientRect().width;
    const left = wrap.querySelector('.float.bl').getBoundingClientRect().width + 16;
    const mm = wrap.querySelector('.mm-corner');
    const right = mm && getComputedStyle(mm).display !== 'none' ? mm.getBoundingClientRect().width + 16 : 0;
    const avail = W - 2 * Math.max(left, right) - 24;
    const fits = avail >= 300;
    legend.style.maxWidth = fits ? `${Math.floor(avail)}px` : '';
    wrap.classList.toggle('legend-collapsed', !fits);
  };
  const legendRO = new ResizeObserver(fitLegend);
  legendRO.observe(wrap);
  const rail = h('aside', { class: 'rail', 'aria-label': 'Details' }, tabs, railBody);
  const shell = h('div', { class: 'editor' }, top, h('div', { class: 'editor-main' }, wrap, rail));
  root.replaceChildren(shell);
  // The panel stays closed once the user closes it: picking a table no longer pops it open.
  let railHidden = false;
  try { railHidden = localStorage.getItem('dv-rail-hidden') === '1'; } catch { /* optional */ }
  function setRail(open) {
    shell.classList.toggle('rail-closed', !open);
    railHidden = !open;
    try { localStorage.setItem('dv-rail-hidden', open ? '0' : '1'); } catch { /* optional */ }
  }
  if (railHidden || matchMedia('(max-width: 860px)').matches) shell.classList.add('rail-closed');
  topRow.append(h('button', { class: 'btn rail-open', title: 'Show the details panel (])', html: `${icon('panel')}<span>Details</span>`, onClick: () => setRail(true) }));

  // ---- panels ----------------------------------------------------------------------
  function showPanel(name, open = false) {
    S.panel = name;
    if (open) setRail(true);
    renderTabs();
    PANELS[name](railBody, { canvas, showPanel });
  }
  function renderTabs() {
    const plan = currentPlan(p.settings.dialect);
    const lint = currentLint();
    const warns = lint.filter((i) => i.level !== 'info').length;
    const def = [
      ['inspect', 'inspect', 'Inspect', null],
      ['changes', 'diff', 'Changes', plan.ops.length ? { n: plan.ops.length, warn: plan.warnings.length } : null],
      ['versions', 'versions', 'Versions', { n: p.versions.length }],
      ['doctor', 'doctor', 'Doctor', lint.length ? { n: lint.length, warn: warns } : null],
    ];
    tabs.replaceChildren(...def.map(([id, ic, label, c]) => h('button', {
      class: `rail-tab${S.panel === id ? ' on' : ''}`, role: 'tab', 'aria-selected': String(S.panel === id),
      onClick: () => { if (S.panel === id) setRail(shell.classList.contains('rail-closed')); else showPanel(id, true); },
      html: `<span>${label}</span>${c ? `<span class="count${c.warn ? ' warn' : ''}">${c.n}</span>` : ''}`,
    })), h('button', { class: 'btn ghost sm icon rail-close', 'aria-label': 'Hide panel', title: 'Hide panel (])', html: icon('x'), onClick: () => setRail(false) }));
  }
  function refreshChrome() {
    const plan = currentPlan(p.settings.dialect);
    const n = plan.ops.length;
    saveBtn.innerHTML = `<span class="hide-sm">Save version</span><span class="show-sm">Save</span><span class="changes-chip${n ? ' has' : ''}">${n}</span>`;
    saveBtn.title = n ? `${n} change${n > 1 ? 's' : ''} since version ${p.versions.length}` : 'No changes since the last version';
    dbBtn.innerHTML = `<span class="db-dot"></span><span class="hide-sm">${DIALECTS[p.settings.dialect].label}</span>${icon('chevronDown')}`;
    undoBtn.disabled = !canUndo();
    redoBtn.disabled = !canRedo();
    empty.style.display = p.draft.tables.length ? 'none' : '';
    refreshSchemas();
    renderTabs();
  }

  // ---- actions ---------------------------------------------------------------------
  function addTable(at) {
    emit('add-table', { at: at || canvas.viewCenter() });
  }

  // ---- search palette ----------------------------------------------------------------
  function openPalette() {
    wrap.querySelector('.palette')?.remove();
    const input = h('input', { class: 'input', placeholder: 'Jump to a table or column…', 'aria-label': 'Search' });
    const list = h('ul', { role: 'listbox' });
    const box = h('div', { class: 'palette' }, input, list);
    let items = [];
    let at = 0;
    const draw = () => {
      const q = input.value.toLowerCase().trim();
      items = [];
      for (const t of p.draft.tables) {
        if (!q || t.name.includes(q)) items.push({ t, label: t.name, hint: `${t.columns.length} columns` });
        for (const c of t.columns) if (q && c.name.includes(q)) items.push({ t, c, label: `${t.name}.${c.name}`, hint: c.type });
      }
      items = items.slice(0, 40);
      at = Math.min(at, Math.max(0, items.length - 1));
      list.replaceChildren(...items.map((it, i) => h('li', { class: i === at ? 'on' : '', onClick: () => go(it) }, it.label, h('span', { class: 'faint' }, it.hint))));
    };
    const go = (it) => { box.remove(); select(it.t.id, it.c?.id || null); canvas.centerOn(it.t.id); showPanel('inspect', !railHidden); };
    input.addEventListener('input', () => { at = 0; draw(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { at = Math.min(items.length - 1, at + 1); draw(); e.preventDefault(); }
      if (e.key === 'ArrowUp') { at = Math.max(0, at - 1); draw(); e.preventDefault(); }
      if (e.key === 'Enter' && items[at]) go(items[at]);
      if (e.key === 'Escape') box.remove();
    });
    input.addEventListener('blur', () => setTimeout(() => box.remove(), 150));
    wrap.append(box);
    draw();
    input.focus();
  }

  // ---- events ----------------------------------------------------------------------
  const phone = () => matchMedia('(max-width: 860px)').matches;
  const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  const onKey = (e) => {
    // A dialog owns the keyboard: Delete, N and the rest must never act on the canvas behind it.
    if (dialogOpen()) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && !typing(e)) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && e.key.toLowerCase() === 'y' && !typing(e)) { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); showPanel('changes', true); return; }
    if (typing(e) || mod || e.altKey) return;
    if (e.key === 'n' || e.key === 'N') { e.preventDefault(); addTable(); }
    else if (e.key === 'f' || e.key === 'F') canvas.fit();
    else if (e.key === '/') { e.preventDefault(); openPalette(); }
    else if (e.key === 'Escape') select(null);
    else if (/^Arrow/.test(e.key) && (document.activeElement === canvas.el || document.activeElement === document.body)) {
      e.preventDefault();
      arrowNav(e, p.draft.tables.filter((t) => !S.schemaFilter || (t.schema || 'public') === S.schemaFilter), (msg) => { srStatus.textContent = msg; });
    }
    else if (e.key === ']') setRail(shell.classList.contains('rail-closed'));
    else if ((e.key === 'Enter' || e.key === 'F2') && S.selection.tableId) { e.preventDefault(); emit('rename-selection'); }
    else if (e.key === 'c' && S.selection.tableId) { e.preventDefault(); emit('add-column', { tableId: S.selection.tableId }); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && S.selection.tableId) emit('delete-selection');
  };
  addEventListener('keydown', onKey);

  const offs = [
    on('change', (d) => { refreshChrome(); if (!(d.source && d.source === S.panel)) PANELS[S.panel](railBody, { canvas, showPanel, passive: true }); }),
    on('select', () => {
      if (S.panel !== 'inspect' && S.selection.tableId) S.panel = 'inspect';
      if (S.selection.tableId && !railHidden) shell.classList.remove('rail-closed');
      showPanel(S.panel);
      // On a phone the sheet slides up over the canvas: move the table above it.
      const tid = S.selection.tableId;
      if (tid && phone()) setTimeout(() => emit('reveal', { tableId: tid, columnId: S.selection.columnId }), 220);
    }),
    on('saving', () => { saveState.classList.toggle('busy', S.saving); saveState.lastChild.textContent = S.saving ? 'Saving…' : 'Saved'; }),
    on('view', ({ k }) => { zoomVal.textContent = `${Math.round(k * 100)}%`; }),
    on('undo', undo),
    on('show-panel', ({ name }) => showPanel(name, true)),
    on('center', ({ tableId }) => canvas.centerOn(tableId)),
  ];

  const detachEditing = attachCanvasEditing(canvas, wrap);
  canvas.render();
  refreshChrome();
  showPanel(S.panel || 'inspect');
  requestAnimationFrame(() => canvas.render());

  return () => { offs.forEach((f) => f()); removeEventListener('keydown', onKey); detachEditing(); legendRO.disconnect(); minimap.destroy(); focusBar.destroy(); canvas.destroy(); emit('closed'); };
}
