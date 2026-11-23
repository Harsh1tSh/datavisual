// The SVG canvas: pan, zoom, drag cards, focus mode, drag-to-relate, clickable lines.
// Inline editing, menus and toolbar actions live in canvas-edit.js; the minimap in minimap.js.

import { S, edit, select, currentPlan, on, emit } from './state.js';
import { cardSvg, ghostSvg, edgesSvg, neighbours, enumNamesOf } from './render-svg.js';
import { cardSize, bounds, HEADER, ROW } from '../core/geometry.js';
import { planLink } from '../core/relate.js';
import { createLinkHint } from './link-hint.js';

const MIN_K = 0.15;
const MAX_K = 2.5;
const SNAP = 8;

export function createCanvas() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'canvas');
  svg.setAttribute('role', 'application');
  svg.setAttribute('aria-label', 'Schema diagram. Drag to pan, scroll to move, Ctrl+scroll to zoom, double-click a name to edit, right-click for actions.');
  svg.innerHTML = `<defs><pattern id="dv-dots" width="24" height="24" patternUnits="userSpaceOnUse"><circle class="grid-dot" cx="1" cy="1" r="1"/></pattern></defs>
    <rect class="bg" width="100%" height="100%" fill="url(#dv-dots)"/>
    <g class="vp"><g class="ghosts"></g><g class="edges"></g><g class="cards"></g><g class="temp"></g></g>`;
  const vp = svg.querySelector('.vp');
  const pattern = svg.querySelector('#dv-dots');
  const G = { ghosts: svg.querySelector('.ghosts'), edges: svg.querySelector('.edges'), cards: svg.querySelector('.cards'), temp: svg.querySelector('.temp') };

  const viewKey = () => `dv-view-${S.project.id}`;
  let view = loadView();
  let hoverId = null;

  function loadView() {
    try { const v = JSON.parse(localStorage.getItem(`dv-view-${S.project.id}`)); if (v && isFinite(v.k)) return v; } catch { /* none */ }
    return null;
  }
  function saveView() { try { localStorage.setItem(viewKey(), JSON.stringify(view)); } catch { /* optional */ } }

  function applyView() {
    const tr = `translate(${view.x} ${view.y}) scale(${view.k})`;
    vp.setAttribute('transform', tr);
    pattern.setAttribute('patternTransform', tr);
    emit('view', { ...view });
  }

  // ---- rendering ---------------------------------------------------------------------
  function focusSet() {
    const id = hoverId || S.selection.tableId;
    return id ? neighbours(S.project.draft, id) : null;
  }

  const cardOpts = (t, marks, focus, enums) => ({
    selected: S.selection.tableId === t.id,
    columnId: S.selection.tableId === t.id ? S.selection.columnId : null,
    dim: focus && !focus.has(t.id),
    mark: marks?.tables[t.id],
    colMarks: marks && marks.tables[t.id] !== 'added' ? marks.columns : null,
    removedCols: marks?.removedColumns[t.id],
    enums, interactive: true,
  });

  /** Tables outside the schema chosen in the schema picker. */
  function hiddenIds() {
    const f = S.schemaFilter;
    return new Set(f ? S.project.draft.tables.filter((t) => (t.schema || 'public') !== f).map((t) => t.id) : []);
  }

  function render() {
    const s = S.project.draft;
    const marks = S.showDiff ? currentPlan(S.project.settings.dialect).marks : null;
    const focus = focusSet();
    const enums = enumNamesOf(s);
    G.ghosts.innerHTML = marks ? marks.removedTables.map(ghostSvg).join('') : '';
    const hidden = hiddenIds();
    G.edges.innerHTML = edgesSvg(s, focus, S.selection.edgeId, hidden);
    // Selected card last, so it is never under another card.
    const order = s.tables.filter((t) => !hidden.has(t.id)).sort((a, b) => (a.id === S.selection.tableId) - (b.id === S.selection.tableId));
    G.cards.innerHTML = order.map((t) => cardSvg(t, cardOpts(t, marks, focus, enums))).join('');
    if (!view) fit(false);
    emit('rendered');
  }

  /** Typing in the inspector: redraw only that card and the lines. */
  function renderOne(id) {
    const t = S.project.draft.tables.find((x) => x.id === id);
    const old = G.cards.querySelector(`.card[data-t="${id}"]`);
    if (!t || !old) return render();
    const marks = S.showDiff ? currentPlan(S.project.settings.dialect).marks : null;
    const tmp = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    tmp.innerHTML = cardSvg(t, cardOpts(t, marks, focusSet(), enumNamesOf(S.project.draft)));
    old.replaceWith(tmp.firstChild);
    G.edges.innerHTML = edgesSvg(S.project.draft, focusSet(), S.selection.edgeId, hiddenIds());
    emit('rendered');
  }

  function refocus() {
    const focus = focusSet();
    for (const el of G.cards.children) el.classList.toggle('dim', !!focus && !focus.has(el.dataset.t));
    for (const el of G.edges.children) {
      const touches = focus && focus.has(el.dataset.from) && focus.has(el.dataset.to);
      el.classList.toggle('hot', !!touches || el.classList.contains('sel'));
      el.classList.toggle('dim', !!focus && !touches && !el.classList.contains('sel'));
    }
  }

  // ---- view helpers ------------------------------------------------------------------
  const rect = () => svg.getBoundingClientRect();
  const toWorld = (cx, cy) => { const r = rect(); return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k }; };
  /** World → position inside the canvas element (for HTML overlays). */
  const toLocal = (wx, wy) => ({ x: view.x + wx * view.k, y: view.y + wy * view.k });

  function zoomAt(cx, cy, factor) {
    const r = rect();
    const k = Math.min(MAX_K, Math.max(MIN_K, view.k * factor));
    const px = cx - r.left, py = cy - r.top;
    view = { k, x: px - ((px - view.x) / view.k) * k, y: py - ((py - view.y) / view.k) * k };
    applyView(); saveView();
  }

  function fit(animate = true) {
    const b = bounds(S.project.draft.tables);
    const r = rect();
    if (!r.width) { view = view || { x: 0, y: 0, k: 1 }; applyView(); return; }
    if (!b) { view = { x: r.width / 2 - 200, y: 120, k: 1 }; applyView(); return; }
    const pad = r.width < 600 ? 20 : 72;
    const k = Math.min(1.1, Math.max(MIN_K, Math.min((r.width - pad * 2) / b.w, (r.height - pad * 2) / b.h)));
    animateTo({ k, x: (r.width - b.w * k) / 2 - b.x * k, y: (r.height - b.h * k) / 2 - b.y * k }, animate);
  }

  function centerOnPoint(wx, wy, animate = true) {
    const r = rect();
    animateTo({ k: view.k, x: r.width / 2 - wx * view.k, y: r.height / 2 - wy * view.k }, animate);
  }

  function centerOn(tableId) {
    const t = S.project.draft.tables.find((x) => x.id === tableId);
    if (!t) return;
    const r = rect();
    const { w, h: hh } = cardSize(t);
    const k = Math.max(view.k, 0.8);
    animateTo({ k, x: r.width / 2 - (t.x + w / 2) * k, y: r.height / 2 - (t.y + hh / 2) * k }, true);
  }

  function animateTo(target, animate) {
    if (!view || !animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { view = target; applyView(); saveView(); return; }
    const from = { ...view };
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / 260);
      const e = 1 - (1 - p) ** 3;
      view = { k: from.k + (target.k - from.k) * e, x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e };
      applyView();
      if (p < 1) requestAnimationFrame(step); else saveView();
    };
    requestAnimationFrame(step);
  }

  /** Pan just enough that a table's row (or header) is on screen. */
  function reveal(tableId, columnId = null) {
    const t = S.project.draft.tables.find((x) => x.id === tableId);
    if (!t || !view) return;
    const r = rect();
    const { w } = cardSize(t);
    const i = columnId ? t.columns.findIndex((c) => c.id === columnId) : -1;
    const top = t.y + (i >= 0 ? HEADER + i * ROW : 0), bottom = top + (i >= 0 ? ROW : HEADER);
    const m = 72;
    let dx = 0, dy = 0;
    const sx0 = view.x + t.x * view.k, sx1 = view.x + (t.x + w) * view.k;
    const sy0 = view.y + top * view.k, sy1 = view.y + bottom * view.k;
    if (sy1 > r.height - m) dy = r.height - m - sy1; else if (sy0 < m) dy = m - sy0;
    if (sx1 > r.width - m) dx = Math.max(r.width - m - sx1, m - sx0); else if (sx0 < m) dx = m - sx0;
    if (dx || dy) animateTo({ ...view, x: view.x + dx, y: view.y + dy }, true);
  }

  const viewCenter = () => { const r = rect(); return toWorld(r.left + r.width / 2 - 120, r.top + r.height / 2 - 80); };

  // ---- pointer interaction -------------------------------------------------------------
  const pointers = new Map();
  let drag = null;
  const hit = (e) => ({
    act: e.target.closest('[data-act]'), handle: e.target.closest('[data-handle]'), card: e.target.closest('.card'),
    row: e.target.closest('[data-c]'), edge: e.target.closest('[data-edge]'), part: e.target.closest('[data-part]')?.dataset.part,
  });

  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    svg.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) { drag = pinchStart(); return; }
    const h = hit(e);
    if (h.act && h.card) { drag = { kind: 'act', act: h.act.dataset.act, tableId: h.card.dataset.t, columnId: h.act.dataset.col || null }; return; }
    if (h.handle && h.card) { drag = { kind: 'link', tableId: h.card.dataset.t, columnId: h.handle.dataset.handle }; return; }
    if (h.card) {
      const t = S.project.draft.tables.find((x) => x.id === h.card.dataset.t);
      drag = { kind: 'card', el: h.card, t, ox: t.x, oy: t.y, sx: e.clientX, sy: e.clientY, moved: false, columnId: h.row?.dataset.c || null };
      return;
    }
    if (h.edge) { drag = { kind: 'edge', edgeId: h.edge.dataset.edge, sx: e.clientX, sy: e.clientY }; return; }
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
  });

  svg.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!drag) {
      const id = e.target.closest('.card')?.dataset.t || null;
      if (id !== hoverId) { hoverId = id; refocus(); }
      return;
    }
    if (drag.kind === 'pinch') return pinchMove();
    if (drag.kind === 'pan') {
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) { drag.moved = true; svg.classList.add('panning'); }
      view = { ...view, x: drag.vx + dx, y: drag.vy + dy };
      applyView();
    } else if (drag.kind === 'card') {
      const dx = (e.clientX - drag.sx) / view.k, dy = (e.clientY - drag.sy) / view.k;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3 / view.k) return;
      drag.moved = true;
      drag.el.classList.add('dragging');
      drag.t.x = Math.round((drag.ox + dx) / SNAP) * SNAP;
      drag.t.y = Math.round((drag.oy + dy) / SNAP) * SNAP;
      drag.el.setAttribute('transform', `translate(${drag.t.x},${drag.t.y})`);
      G.edges.innerHTML = edgesSvg(S.project.draft, focusSet(), S.selection.edgeId, hiddenIds());
    } else if (drag.kind === 'link') {
      const p = toWorld(e.clientX, e.clientY);
      const t = S.project.draft.tables.find((x) => x.id === drag.tableId);
      const ci = t.columns.findIndex((c) => c.id === drag.columnId);
      const sx = t.x + cardSize(t).w, sy = t.y + HEADER + ci * ROW + ROW / 2;
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const over = under?.closest?.('.card');
      const toCol = under?.closest?.('[data-c]')?.dataset.c || null;
      const plan = planLink(S.project.draft, { fromTableId: drag.tableId, fromColumnId: drag.columnId, toTableId: over?.dataset.t || null, toColumnId: toCol });
      G.temp.innerHTML = `<g class="edge temp ${over ? (plan.ok ? 'ok' : 'bad') : ''}"><path class="line" d="M${sx},${sy} C${sx + 60},${sy} ${p.x - 60},${p.y} ${p.x},${p.y}"/></g>`;
      for (const c of G.cards.children) {
        c.classList.toggle('drop', c === over && plan.ok);
        c.classList.toggle('drop-bad', c === over && !plan.ok);
      }
      showHint(e, over ? plan : { ok: null, reason: 'Drop on a table, or on one of its columns' });
    }
  });

  const end = (e) => {
    pointers.delete(e.pointerId);
    if (!drag) return;
    const d = drag;
    if (d.kind === 'pinch') { if (pointers.size < 2) { drag = null; saveView(); } return; }
    drag = null;
    svg.classList.remove('panning');
    if (d.kind === 'act') emit('canvas-act', { act: d.act, tableId: d.tableId, columnId: d.columnId });
    else if (d.kind === 'edge') emit('select-edge', { edgeId: d.edgeId });
    else if (d.kind === 'pan') { saveView(); if (!d.moved) select(null); }
    else if (d.kind === 'card') {
      d.el.classList.remove('dragging');
      if (d.moved) {
        const { x, y } = d.t;
        d.t.x = d.ox; d.t.y = d.oy;
        edit((s) => { const t = s.tables.find((q) => q.id === d.t.id); t.x = x; t.y = y; }, { key: `move-${d.t.id}`, structural: false });
      } else select(d.t.id, d.columnId);
    } else if (d.kind === 'link') {
      G.temp.innerHTML = '';
      hideHint();
      for (const c of G.cards.children) c.classList.remove('drop', 'drop-bad');
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const card = under?.closest?.('.card');
      const toCol = under?.closest?.('[data-c]')?.dataset.c || null;
      // Same table is allowed when dropped on another column of it: a self link (parent_id → id).
      if (card && (card.dataset.t !== d.tableId || (toCol && toCol !== d.columnId))) emit('link', { fromTableId: d.tableId, fromColumnId: d.columnId, toTableId: card.dataset.t, toColumnId: toCol });
      else if (!card) emit('link-nowhere', { fromTableId: d.tableId, fromColumnId: d.columnId });
    }
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('pointerleave', () => { if (!drag && hoverId) { hoverId = null; refocus(); } });

  const hint = createLinkHint(svg);
  const showHint = hint.show, hideHint = hint.hide;

  function pinchStart() {
    const [a, b] = [...pointers.values()];
    return { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), v0: { ...view } };
  }
  function pinchMove() {
    const [a, b] = [...pointers.values()];
    const dd = Math.hypot(a.x - b.x, a.y - b.y);
    view = { ...drag.v0 };
    zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, dd / drag.d0);
  }

  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0022));
    else { view = { ...view, x: view.x - e.deltaX, y: view.y - e.deltaY }; applyView(); saveView(); }
  }, { passive: false });

  // The first click of a double-click selects the card, which redraws it, so the event's
  // own target can be a detached node. Look up what is under the pointer *now* instead.
  const hitAt = (e) => hit({ target: document.elementFromPoint(e.clientX, e.clientY) || e.target });

  svg.addEventListener('dblclick', (e) => {
    const h = hitAt(e);
    if (h.card && h.part) { emit('edit-inline', { tableId: h.card.dataset.t, columnId: h.row?.dataset.c || null, part: h.part }); return; }
    if (h.card || h.edge) return;
    emit('add-table', { at: toWorld(e.clientX, e.clientY) });
  });

  svg.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const h = hitAt(e);
    emit('context', { x: e.clientX, y: e.clientY, tableId: h.card?.dataset.t || null, columnId: h.row?.dataset.c || null, edgeId: !h.card && h.edge ? h.edge.dataset.edge : null, at: toWorld(e.clientX, e.clientY) });
  });

  let queued = false;
  const scheduleRender = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; render(); }); } };
  const offs = [
    on('change', (d) => (d.source === 'inspect' && S.selection.tableId ? renderOne(S.selection.tableId) : scheduleRender())),
    on('select', scheduleRender),
    on('reveal', ({ tableId, columnId }) => requestAnimationFrame(() => reveal(tableId, columnId))),
  ];
  const ro = new ResizeObserver(() => { if (!view) fit(false); else applyView(); });
  ro.observe(svg);

  return {
    el: svg,
    render, fit, centerOn, centerOnPoint, viewCenter, toLocal,
    zoomBy: (f) => { const r = rect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, f); },
    get view() { return view ? { ...view } : { x: 0, y: 0, k: 1 }; },
    size: () => { const r = rect(); return { w: r.width, h: r.height }; },
    destroy() { offs.forEach((f) => f()); ro.disconnect(); },
  };
}
