// What the canvas shows. Three levels of detail for the same design:
//   all    every column (the design itself; positions are the tables' own x/y)
//   keys   primary keys, foreign keys and the columns they point at
//   names  table names only: the shape of a large schema at a glance
// The compact levels are lighter copies of the tables with their own layout, kept in
// project.views[level] so arranging the overview never moves the full diagram.

import { S, scheduleSave } from './state.js';
import { autoLayout, placeNew } from '../core/layout.js';

export const DETAILS = [
  ['all', 'Columns', 'Every column'],
  ['keys', 'Keys', 'Only primary keys, foreign keys and the columns they point at'],
  ['names', 'Tables', 'Table names only: see how a large schema hangs together'],
];

export function detailOf(p = S.project) {
  const d = p?.settings?.detail;
  return d === 'keys' || d === 'names' ? d : 'all';
}

/** Ids of the columns a relationship is drawn between: PKs, FKs and FK targets. */
export function keyColumnIds(schema) {
  const ids = new Set();
  for (const t of schema.tables) for (const c of t.columns) {
    if (c.pk) ids.add(c.id);
    if (c.fk) { ids.add(c.id); ids.add(c.fk.columnId); }
  }
  return ids;
}

/** The tables as drawn at the current level of detail. Same ids as the design. */
export function viewTables(p = S.project, detail = detailOf(p)) {
  const s = p.draft;
  if (detail === 'all') return s.tables;
  const keys = keyColumnIds(s);
  p.views ||= {};
  const pos = (p.views[detail] ||= {});
  const out = s.tables.map((t) => {
    const columns = detail === 'names' ? [] : t.columns.filter((c) => keys.has(c.id));
    const at = pos[t.id];
    return { ...t, columns, compact: detail, allColumns: t.columns.length, hiddenColumns: t.columns.length - columns.length, x: at ? at.x : t.x, y: at ? at.y : t.y };
  });
  const missing = out.filter((t) => !pos[t.id]);
  if (missing.length) {
    if (missing.length === out.length) autoLayout({ tables: out, enums: [] }, { linksFrom: s.tables });
    else {
      const placed = { tables: out.filter((t) => pos[t.id]) };
      // Beside a table it links to, else where it sits in the full view.
      const linked = (t) => out.find((o) => pos[o.id] && s.tables.some((x) => (x.id === t.id && x.columns.some((c) => c.fk?.tableId === o.id)) || (x.id === o.id && x.columns.some((c) => c.fk?.tableId === t.id))));
      for (const t of missing) { const n = linked(t); placeNew(placed, t, n ? { x: n.x + 240, y: n.y } : { x: t.x, y: t.y }); placed.tables.push(t); }
    }
    for (const t of missing) pos[t.id] = { x: t.x, y: t.y };
    scheduleSave();
  }
  return out;
}

/** Lay the current compact level out again (the "Tidy up" button). */
export function relayoutView(p = S.project, detail = detailOf(p)) {
  if (detail === 'all') return false;
  p.views ||= {};
  p.views[detail] = {};
  viewTables(p, detail);
  return true;
}

/** A card was dragged in a compact view: remember its place there. */
export function moveInView(p, id, x, y, detail = detailOf(p)) {
  p.views ||= {};
  (p.views[detail] ||= {})[id] = { x, y };
  scheduleSave();
}
