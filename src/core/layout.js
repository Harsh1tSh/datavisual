// Auto-layout: referenced (parent) tables on the left, tables that point at them to the
// right, in columns; rows ordered to keep related tables level. Cycle-safe.

import { cardSize } from './geometry.js';

const GAP_X = 120;
const GAP_Y = 48;

/**
 * linksFrom: tables whose foreign keys define the links, when `schema` holds lighter copies
 * that don't draw every column (the compact views).
 */
export function autoLayout(schema, { onlyIds = null, origin = { x: 80, y: 80 }, linksFrom = null } = {}) {
  const tables = schema.tables.filter((t) => !onlyIds || onlyIds.has(t.id));
  if (!tables.length) return;
  const ids = new Set(tables.map((t) => t.id));
  const parents = new Map(tables.map((t) => [t.id, new Set()]));
  for (const t of linksFrom || tables) for (const c of t.columns) {
    if (c.fk && ids.has(t.id) && ids.has(c.fk.tableId) && c.fk.tableId !== t.id) parents.get(t.id).add(c.fk.tableId);
  }

  // Rank = longest chain of parents (bounded, so cycles terminate).
  const rank = new Map(tables.map((t) => [t.id, 0]));
  for (let pass = 0; pass < tables.length; pass++) {
    let changed = false;
    for (const t of tables) for (const p of parents.get(t.id)) {
      const r = Math.min(rank.get(p) + 1, tables.length);
      if (r > rank.get(t.id)) { rank.set(t.id, r); changed = true; }
    }
    if (!changed) break;
  }
  // Pull tables with no parents next to their nearest child, instead of all into column 0
  // (a lookup table like `tags` belongs beside the junction that uses it).
  const children = new Map(tables.map((t) => [t.id, []]));
  for (const [id, ps] of parents) for (const p of ps) children.get(p).push(id);
  for (let pass = 0; pass < 3; pass++) {
    for (const t of tables) {
      if (parents.get(t.id).size || !children.get(t.id).length) continue;
      rank.set(t.id, Math.max(0, Math.min(...children.get(t.id).map((c) => rank.get(c))) - 1));
    }
  }
  // Unrelated tables go in their own column at the end, not cluttering column 0.
  const linked = new Set();
  for (const [id, ps] of parents) if (ps.size) { linked.add(id); ps.forEach((p) => linked.add(p)); }
  const maxRank = Math.max(0, ...[...rank.entries()].filter(([id]) => linked.has(id)).map(([, r]) => r));
  for (const t of tables) if (!linked.has(t.id)) rank.set(t.id, linked.size ? maxRank + 1 : 0);

  const columns = [];
  for (const t of tables) (columns[rank.get(t.id)] ||= []).push(t);

  // Order each column by the average row of its parents (barycentre), then by name.
  const order = new Map();
  columns.forEach((col, ci) => {
    col.sort((a, b) => {
      const bc = (t) => {
        const ps = [...parents.get(t.id)].filter((p) => order.has(p));
        return ps.length ? ps.reduce((s, p) => s + order.get(p), 0) / ps.length : Infinity;
      };
      return bc(a) - bc(b) || a.name.localeCompare(b.name);
    });
    col.forEach((t, i) => order.set(t.id, i + ci * 0.001));
  });

  // A rank with many tables (everything that points at `users`, say) would make one very tall
  // column. Past a height that keeps the whole diagram roughly 16:10, it wraps into a
  // neighbouring column, keeping its order.
  let area = 0;
  for (const t of tables) { const { w, h } = cardSize(t); area += (w + GAP_X) * (h + GAP_Y); }
  const maxH = Math.max(900, Math.sqrt(area / 1.6) * 1.1);
  let x = origin.x;
  for (const col of columns) {
    if (!col) continue;
    let y = origin.y;
    let widest = 0;
    for (const t of col) {
      const { w, h } = cardSize(t);
      if (y > origin.y && y + h - origin.y > maxH) { x += widest + GAP_X / 2; y = origin.y; widest = 0; }
      t.x = x; t.y = y;
      y += h + GAP_Y;
      widest = Math.max(widest, w);
    }
    x += widest + GAP_X;
  }
}

/**
 * A table grew (new columns): push the tables below it down, cascading, so cards never
 * end up on top of each other. Only tables sharing some horizontal space are moved.
 */
export function makeRoom(schema, tableId, gap = 24) {
  const t = schema.tables.find((x) => x.id === tableId);
  if (!t) return;
  const placed = [t];
  const below = schema.tables.filter((o) => o !== t && o.y >= t.y).sort((a, b) => a.y - b.y);
  for (const o of below) {
    const O = cardSize(o);
    let need = o.y;
    for (const p of placed) {
      const P = cardSize(p);
      const sideBySide = o.x < p.x + P.w + gap && p.x < o.x + O.w + gap;
      if (sideBySide) need = Math.max(need, p.y + P.h + gap);
    }
    if (need > o.y) { o.y = Math.ceil(need / 8) * 8; placed.push(o); }
  }
}

const overlaps = (schema, t, x, y) => {
  const A = cardSize(t);
  return schema.tables.some((o) => {
    if (o === t) return false;
    const B = cardSize(o);
    return x < o.x + B.w + 24 && o.x < x + A.w + 24 && y < o.y + B.h + 24 && o.y < y + A.h + 24;
  });
};

/** Place a new table at the nearest free spot to `near` (spiral search), else right of all. */
export function placeNew(schema, t, near) {
  if (near) {
    const snap = (v) => Math.round(v / 8) * 8;
    for (let r = 0; r < 40; r++) {
      const steps = Math.max(1, r * 8);
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const x = snap(near.x + Math.cos(a) * r * 60), y = snap(near.y + Math.sin(a) * r * 60);
        if (!overlaps(schema, t, x, y)) { t.x = x; t.y = y; return; }
      }
    }
  }
  let maxX = 40;
  for (const o of schema.tables) if (o !== t) maxX = Math.max(maxX, o.x + cardSize(o).w);
  t.x = maxX + GAP_X;
  t.y = 80;
}
