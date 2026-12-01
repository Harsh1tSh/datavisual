// The SVG canvas: pan, zoom, drag cards, focus mode, drag-to-relate, clickable lines.
// Inline editing, menus and toolbar actions live in canvas-edit.js; the minimap in minimap.js.

import { S, edit, select, currentPlan, on, emit } from './state.js';
import { cardSvg, ghostSvg, edgesSvg, neighbours, enumNamesOf } from './render-svg.js';
import { cardSize, HEADER, ROW } from '../core/geometry.js';
import { planLink } from '../core/relate.js';
import { createLinkHint } from './link-hint.js';
import { viewTables, detailOf, moveInView } from './view.js';
import { createViewport } from './viewport.js';

const SNAP = 8;

export function createCanvas() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'canvas');
  svg.setAttribute('role', 'application');
  svg.setAttribute('aria-label', 'Schema diagram. Arrow keys move between tables, Up and Down between columns, Enter renames, Delete removes. Drag to pan, Ctrl+scroll to zoom, right-click for actions.');
  svg.setAttribute('tabindex', '0'); // reachable with Tab, so the diagram works from the keyboard
  svg.innerHTML = `<defs><pattern id="dv-dots" width="24" height="24" patternUnits="userSpaceOnUse"><circle class="grid-dot" cx="1" cy="1" r="1"/></pattern></defs>
    <rect class="bg" width="100%" height="100%" fill="url(#dv-dots)"/>
    <g class="vp"><g class="ghosts"></g><g class="edges"></g><g class="cards"></g><g class="temp"></g></g>`;
  const vp = svg.querySelector('.vp');
  const pattern = svg.querySelector('#dv-dots');
  const G = { ghosts: svg.querySelector('.ghosts'), edges: svg.querySelector('.edges'), cards: svg.querySelector('.cards'), temp: svg.querySelector('.temp') };

  let hoverId = null;

  // ---- rendering ---------------------------------------------------------------------
  // V: the tables as drawn at the current level of detail (ui/view.js), VM: by id.
  let V = [];
  let VM = new Map();
  const vt = (id) => VM.get(id) || S.project.draft.tables.find((x) => x.id === id);
  const W = createViewport({ svg, vp, pattern, tables: () => (V.length ? V : S.project.draft.tables), table: vt });
  const { st, rect, toWorld, toLocal, zoomAt, fit, centerOn, centerOnPoint, reveal, viewCenter } = W;

  /** A selected table isolates its neighbourhood (S.isolate); hovering only hints at it. */
  function focusSet() {
    const sel = S.selection.tableId;
    if (sel) return S.isolate ? neighbours(S.project.draft, sel) : null;
    return hoverId ? neighbours(S.project.draft, hoverId) : null;
  }
  const edgeOpts = (hidden) => ({ focus: focusSet(), focusId: S.isolate ? S.selection.tableId : null, selectedEdge: S.selection.edgeId, hidden, tables: V });

  const cardOpts = (t, marks, focus, enums) => ({
    selected: S.selection.tableId === t.id,
    columnId: S.selection.tableId === t.id ? S.selection.columnId : null,
    dim: focus && !focus.has(t.id),
    mark: marks?.tables[t.id],
    markCount: marks ? S.project.draft.tables.find((x) => x.id === t.id)?.columns.filter((c) => marks.columns[c.id]).length + (marks.removedColumns[t.id]?.length || 0) : 0,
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
    V = viewTables();
    VM = new Map(V.map((t) => [t.id, t]));
    svg.classList.toggle('isolating', !!(S.isolate && S.selection.tableId));
    svg.dataset.detail = detailOf();
    setHtml(G.ghosts, marks && detailOf() === 'all' ? marks.removedTables.map(ghostSvg).join('') : '');
    const hidden = hiddenIds();
    setHtml(G.edges, edgesSvg(s, edgeOpts(hidden)));
    // Selected card last, so it is never under another card.
    const order = V.filter((t) => !hidden.has(t.id)).sort((a, b) => (a.id === S.selection.tableId) - (b.id === S.selection.tableId));
    renderCards(order, (t) => cardSvg(t, cardOpts(t, marks, focus, enums)));
    if (!st.view) fit(false);
    emit('rendered');
  }

  // ---- incremental drawing ------------------------------------------------------------
  // Big designs: an edit changes one or two cards, so only cards whose markup changed are
  // rebuilt. The rest keep their DOM nodes (no re-parse, no re-layout).
  const lastHtml = new WeakMap();
  function setHtml(el, html) { if (lastHtml.get(el) !== html) { el.innerHTML = html; lastHtml.set(el, html); } }
  const cardCache = new Map(); // table id → { html, el, cls, tr }
  function renderCards(order, markup) {
    const want = [];
    for (const t of order) {
      const html = markup(t);
      let c = cardCache.get(t.id);
      if (!c || c.html !== html) {
        const tmp = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        tmp.innerHTML = html;
        const el = tmp.firstElementChild;
        if (c?.el.isConnected) c.el.replaceWith(el);
        c = { html, el, cls: el.getAttribute('class'), tr: el.getAttribute('transform') };
        cardCache.set(t.id, c);
      } else {
        // Hover, drag and drop hints change a card's class or position in place: undo that.
        if (c.el.getAttribute('class') !== c.cls) c.el.setAttribute('class', c.cls);
        if (c.el.getAttribute('transform') !== c.tr) c.el.setAttribute('transform', c.tr);
      }
      want.push(c.el);
    }
    const keep = new Set(want);
    for (const el of [...G.cards.children]) if (!keep.has(el)) el.remove();
    let at = G.cards.firstElementChild;
    for (const el of want) {
      if (el !== at) G.cards.insertBefore(el, at); else at = at.nextElementSibling;
    }
    for (const [id, c] of cardCache) if (!keep.has(c.el)) cardCache.delete(id);
  }

  /** Typing in the inspector: redraw only that card and the lines. */
  function renderOne(id) {
    const t = S.project.draft.tables.find((x) => x.id === id);
    const old = G.cards.querySelector(`.card[data-t="${id}"]`);
    if (!t || !old || detailOf() !== 'all') return render();
    const marks = S.showDiff ? currentPlan(S.project.settings.dialect).marks : null;
    const tmp = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    const html = cardSvg(t, cardOpts(t, marks, focusSet(), enumNamesOf(S.project.draft)));
    tmp.innerHTML = html;
    const el = tmp.firstElementChild;
    old.replaceWith(el);
    cardCache.set(id, { html, el, cls: el.getAttribute('class'), tr: el.getAttribute('transform') });
    setHtml(G.edges, edgesSvg(S.project.draft, edgeOpts(hiddenIds())));
    emit('rendered');
  }

  // Hover only changes emphasis, so it doesn't redraw (keeps hovering cheap on big schemas).
  function refocus() {
    if (S.selection.tableId) return; // a selection's focus doesn't follow the pointer
    const focus = focusSet();
    for (const el of G.cards.children) el.classList.toggle('dim', !!focus && !focus.has(el.dataset.t));
    for (const el of G.edges.children) {
      const touches = focus && focus.has(el.dataset.from) && focus.has(el.dataset.to);
      el.classList.toggle('hot', !!touches || el.classList.contains('sel'));
      el.classList.toggle('dim', !!focus && !touches && !el.classList.contains('sel'));
    }
    lastHtml.delete(G.edges); // the lines now differ from their markup: redraw them next time
  }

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
      const t = vt(h.card.dataset.t);
      drag = { kind: 'card', el: h.card, t, ox: t.x, oy: t.y, sx: e.clientX, sy: e.clientY, moved: false, columnId: h.row?.dataset.c || null };
      return;
    }
    if (h.edge) { drag = { kind: 'edge', edgeId: h.edge.dataset.edge, sx: e.clientX, sy: e.clientY }; return; }
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: st.view.x, vy: st.view.y, moved: false };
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
      W.set({ ...st.view, x: drag.vx + dx, y: drag.vy + dy });
    } else if (drag.kind === 'card') {
      const dx = (e.clientX - drag.sx) / st.view.k, dy = (e.clientY - drag.sy) / st.view.k;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3 / st.view.k) return;
      drag.moved = true;
      drag.el.classList.add('dragging');
      drag.t.x = Math.round((drag.ox + dx) / SNAP) * SNAP;
      drag.t.y = Math.round((drag.oy + dy) / SNAP) * SNAP;
      drag.el.setAttribute('transform', `translate(${drag.t.x},${drag.t.y})`);
      setHtml(G.edges, edgesSvg(S.project.draft, edgeOpts(hiddenIds())));
    } else if (drag.kind === 'link') {
      const p = toWorld(e.clientX, e.clientY);
      const t = vt(drag.tableId);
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
    if (d.kind === 'pinch') { if (pointers.size < 2) { drag = null; W.save(); } return; }
    drag = null;
    svg.classList.remove('panning');
    if (d.kind === 'act') emit('canvas-act', { act: d.act, tableId: d.tableId, columnId: d.columnId });
    else if (d.kind === 'edge') emit('select-edge', { edgeId: d.edgeId });
    else if (d.kind === 'pan') { W.save(); if (!d.moved) select(null); }
    else if (d.kind === 'card') {
      d.el.classList.remove('dragging');
      if (d.moved) {
        const { x, y } = d.t;
        d.t.x = d.ox; d.t.y = d.oy;
        if (detailOf() !== 'all') { moveInView(S.project, d.t.id, x, y); render(); } // compact layout is its own
        else edit((s) => { const t = s.tables.find((q) => q.id === d.t.id); t.x = x; t.y = y; }, { key: `move-${d.t.id}`, structural: false });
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
    return { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), v0: { ...st.view } };
  }
  function pinchMove() {
    const [a, b] = [...pointers.values()];
    const dd = Math.hypot(a.x - b.x, a.y - b.y);
    st.view = { ...drag.v0 };
    zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, dd / drag.d0);
  }

  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0022));
    else { W.set({ ...st.view, x: st.view.x - e.deltaX, y: st.view.y - e.deltaY }); W.save(); }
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
  const ro = new ResizeObserver(() => { if (!st.view) fit(false); else W.apply(); });
  ro.observe(svg);

  return {
    el: svg,
    render, fit, centerOn, centerOnPoint, viewCenter, toLocal,
    zoomBy: (f) => { const r = rect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, f); },
    get view() { return st.view ? { ...st.view } : { x: 0, y: 0, k: 1 }; },
    viewTable: vt, tables: () => V,
    size: () => { const r = rect(); return { w: r.width, h: r.height }; },
    destroy() { offs.forEach((f) => f()); ro.disconnect(); },
  };
}
