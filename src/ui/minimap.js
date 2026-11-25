// Minimap: every table as a block, the visible area as a frame. Click or drag to move there.
// Also shows a "Back to your tables" pill when nothing is on screen.

import { S, on } from './state.js';
import { cardSize, bounds } from '../core/geometry.js';
import { TABLE_COLORS } from './render-svg.js';
import { h } from './dom.js';

const W = 200;
const H = 128;

export function createMinimap(canvas) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'minimap');
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('aria-label', 'Minimap: click to move the view');
  const lost = h('button', { class: 'btn lost', onClick: () => canvas.fit() }, 'Back to your tables');
  let map = null; // world → minimap transform

  function draw() {
    const tables = canvas.tables().length ? canvas.tables() : S.project.draft.tables;
    const b = bounds(tables);
    const v = canvas.view;
    const { w: cw, h: ch } = canvas.size();
    const vis = { x: -v.x / v.k, y: -v.y / v.k, w: cw / v.k, h: ch / v.k };
    if (!b) { svg.innerHTML = ''; lost.hidden = true; return; }
    // Fit tables plus the visible frame, so the frame never falls off the map.
    const x0 = Math.min(b.x, vis.x), y0 = Math.min(b.y, vis.y);
    const x1 = Math.max(b.x + b.w, vis.x + vis.w), y1 = Math.max(b.y + b.h, vis.y + vis.h);
    const pad = 8;
    const k = Math.min((W - pad * 2) / (x1 - x0), (H - pad * 2) / (y1 - y0));
    const ox = pad + ((W - pad * 2) - (x1 - x0) * k) / 2 - x0 * k;
    const oy = pad + ((H - pad * 2) - (y1 - y0) * k) / 2 - y0 * k;
    map = { k, ox, oy };
    const sel = S.selection.tableId;
    svg.innerHTML = tables.map((t) => {
      const { w, h: hh } = cardSize(t);
      const fill = t.id === sel ? 'var(--accent)' : TABLE_COLORS[t.color] || 'var(--text-3)';
      return `<rect x="${ox + t.x * k}" y="${oy + t.y * k}" width="${Math.max(2, w * k)}" height="${Math.max(2, hh * k)}" rx="1.5" fill="${fill}" opacity="${t.id === sel ? 0.9 : 0.55}"/>`;
    }).join('') + `<rect class="mm-frame" x="${ox + vis.x * k}" y="${oy + vis.y * k}" width="${Math.max(0, vis.w * k)}" height="${Math.max(0, vis.h * k)}" rx="3"/>`;
    // Nothing in view? Offer the way back.
    const anyVisible = tables.some((t) => {
      const { w, h: hh } = cardSize(t);
      return t.x < vis.x + vis.w && t.x + w > vis.x && t.y < vis.y + vis.h && t.y + hh > vis.y;
    });
    lost.hidden = anyVisible;
  }

  const moveTo = (e) => {
    if (!map) return;
    const r = svg.getBoundingClientRect();
    canvas.centerOnPoint((e.clientX - r.left - map.ox) / map.k, (e.clientY - r.top - map.oy) / map.k, false);
  };
  let dragging = false;
  svg.addEventListener('pointerdown', (e) => { dragging = true; svg.setPointerCapture(e.pointerId); moveTo(e); });
  svg.addEventListener('pointermove', (e) => { if (dragging) moveTo(e); });
  svg.addEventListener('pointerup', () => { dragging = false; });

  let queued = false;
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; draw(); }); } };
  const offs = [on('view', schedule), on('rendered', schedule), on('select', schedule)];
  return { el: h('div', { class: 'minimap-box' }, svg), lost, draw, destroy: () => offs.forEach((f) => f()) };
}
