// Pan and zoom for the canvas: the view transform, fitting, centring and revealing tables.
// `tables()` gives the tables as drawn (which may be a compact view, see view.js).

import { S, emit } from './state.js';
import { cardSize, bounds, HEADER, ROW } from '../core/geometry.js';

export const MIN_K = 0.15;
export const MAX_K = 2.5;

export function createViewport({ svg, vp, pattern, tables, table }) {
  const key = () => `dv-view-${S.project.id}`;
  const st = { view: null };
  try { const v = JSON.parse(localStorage.getItem(key())); if (v && isFinite(v.k)) st.view = v; } catch { /* none */ }

  const save = () => { try { localStorage.setItem(key(), JSON.stringify(st.view)); } catch { /* optional */ } };
  function apply() {
    const tr = `translate(${st.view.x} ${st.view.y}) scale(${st.view.k})`;
    vp.setAttribute('transform', tr);
    pattern.setAttribute('patternTransform', tr);
    emit('view', { ...st.view });
  }
  const set = (v) => { st.view = v; apply(); };

  const rect = () => svg.getBoundingClientRect();
  const toWorld = (cx, cy) => { const r = rect(); const v = st.view; return { x: (cx - r.left - v.x) / v.k, y: (cy - r.top - v.y) / v.k }; };
  /** World → position inside the canvas element (for HTML overlays). */
  const toLocal = (wx, wy) => ({ x: st.view.x + wx * st.view.k, y: st.view.y + wy * st.view.k });

  function zoomAt(cx, cy, factor) {
    const r = rect();
    const v = st.view;
    const k = Math.min(MAX_K, Math.max(MIN_K, v.k * factor));
    const px = cx - r.left, py = cy - r.top;
    set({ k, x: px - ((px - v.x) / v.k) * k, y: py - ((py - v.y) / v.k) * k });
    save();
  }

  function animateTo(target, animate) {
    if (!st.view || !animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { set(target); save(); return; }
    const from = { ...st.view };
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / 260);
      const e = 1 - (1 - p) ** 3;
      set({ k: from.k + (target.k - from.k) * e, x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e });
      if (p < 1) requestAnimationFrame(step); else save();
    };
    requestAnimationFrame(step);
  }

  /** Fit everything, or only the tables in `ids` (e.g. a table and its neighbours). */
  function fit(animate = true, ids = null) {
    const all = tables();
    const b = bounds(ids ? all.filter((t) => ids.has(t.id)) : all);
    const r = rect();
    if (!r.width) { set(st.view || { x: 0, y: 0, k: 1 }); return; }
    if (!b) { set({ x: r.width / 2 - 200, y: 120, k: 1 }); return; }
    const pad = r.width < 600 ? 20 : 72;
    const k = Math.min(1.1, Math.max(MIN_K, Math.min((r.width - pad * 2) / b.w, (r.height - pad * 2) / b.h)));
    animateTo({ k, x: (r.width - b.w * k) / 2 - b.x * k, y: (r.height - b.h * k) / 2 - b.y * k }, animate);
  }

  function centerOnPoint(wx, wy, animate = true) {
    const r = rect();
    animateTo({ k: st.view.k, x: r.width / 2 - wx * st.view.k, y: r.height / 2 - wy * st.view.k }, animate);
  }

  function centerOn(tableId) {
    const t = table(tableId);
    if (!t) return;
    const r = rect();
    const { w, h: hh } = cardSize(t);
    const k = Math.max(st.view.k, 0.8);
    animateTo({ k, x: r.width / 2 - (t.x + w / 2) * k, y: r.height / 2 - (t.y + hh / 2) * k }, true);
  }

  /** Pan just enough that a table's row (or header) is on screen. */
  function reveal(tableId, columnId = null) {
    const t = table(tableId);
    const v = st.view;
    if (!t || !v) return;
    const r = rect();
    const { w } = cardSize(t);
    const i = columnId ? t.columns.findIndex((c) => c.id === columnId) : -1;
    const top = t.y + (i >= 0 ? HEADER + i * ROW : 0), bottom = top + (i >= 0 ? ROW : HEADER);
    const m = 72;
    let dx = 0, dy = 0;
    const sx0 = v.x + t.x * v.k, sx1 = v.x + (t.x + w) * v.k;
    const sy0 = v.y + top * v.k, sy1 = v.y + bottom * v.k;
    if (sy1 > r.height - m) dy = r.height - m - sy1; else if (sy0 < m) dy = m - sy0;
    if (sx1 > r.width - m) dx = Math.max(r.width - m - sx1, m - sx0); else if (sx0 < m) dx = m - sx0;
    if (dx || dy) animateTo({ ...v, x: v.x + dx, y: v.y + dy }, true);
  }

  const viewCenter = () => { const r = rect(); return toWorld(r.left + r.width / 2 - 120, r.top + r.height / 2 - 80); };

  return { st, set, save, apply, rect, toWorld, toLocal, zoomAt, fit, centerOn, centerOnPoint, reveal, viewCenter };
}
