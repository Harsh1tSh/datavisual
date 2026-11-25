// Card geometry shared by the canvas renderer, auto-layout, minimap and image export.

export const HEADER = 40;
export const ROW = 26;
export const PAD_BOTTOM = 6;
export const ADD_ROW = 28;     // the "+ Add column" row at the bottom of every own table
export const DEL_GUTTER = 24;  // fixed space for the row delete icon, so the type never moves
export const MIN_W = 220;
export const MAX_W = 420;
const CHAR = 7.4; // Geist Mono at 12px, measured average advance
export const CHIP_W = 20;

/**
 * Unique indexes over several columns, numbered for display (U1, U2…) in a stable order:
 * by the position of their first column, then by name. A one-column unique index counts as
 * plain UQ.
 */
export function uniqueGroups(t) {
  const pos = (id) => t.columns.findIndex((c) => c.id === id);
  return t.indexes.filter((i) => i.unique && i.columnIds.length > 1)
    .sort((a, b) => Math.min(...a.columnIds.map(pos)) - Math.min(...b.columnIds.map(pos)) || String(a.name).localeCompare(String(b.name)));
}

/** Badges for a column: PK, FK, UQ (unique alone or together), IX (in an index). */
export function columnBadges(t, c) {
  const out = [];
  const pkCount = t.columns.filter((x) => x.pk).length;
  if (c.pk) out.push({ k: 'pk', label: 'PK', title: pkCount > 1 ? `Part of the primary key (${t.columns.filter((x) => x.pk).map((x) => x.name).join(', ')})` : 'Primary key' });
  if (c.fk) out.push({ k: 'fk', label: 'FK', title: 'Foreign key: points at another table' });
  const groups = uniqueGroups(t);
  const g = groups.findIndex((ix) => ix.columnIds.includes(c.id));
  const single = t.indexes.some((i) => i.unique && i.columnIds.length === 1 && i.columnIds[0] === c.id);
  if (c.unique || single) out.push({ k: 'uq', label: 'UQ', title: 'Unique: no two rows share this value' });
  else if (g >= 0) {
    const names = groups[g].columnIds.map((id) => t.columns.find((x) => x.id === id)?.name).join(', ');
    out.push({ k: 'uq', label: `U${g + 1}`, title: `Unique together with the other U${g + 1} columns: (${names}). Each column alone may repeat.` });
  } else if (!c.pk && t.indexes.some((i) => i.columnIds.includes(c.id))) out.push({ k: 'ix', label: 'IX', title: 'Indexed for fast lookups' });
  return out;
}

export const ICON_W = 16;

/** Left gutter: room for the widest set of key icons in this table, plus the null diamond. */
export function keyColumnWidth(t) {
  const most = Math.max(0, ...t.columns.map((c) => columnBadges(t, c).length));
  return 10 + most * ICON_W + ICON_W + 4;
}

export function cardSize(t) {
  const kw = keyColumnWidth(t);
  let longest = t.name.length + (t.schema && t.schema !== 'public' ? t.schema.length + 1 : 0);
  let px = longest * CHAR + 40 + 64 + 40; // header icons (+, delete) and the RLS chip need room
  for (const c of t.columns) px = Math.max(px, kw + (c.name.length + c.type.length + 3) * CHAR + 34 + (t.external ? 0 : DEL_GUTTER));
  // Compact views (see ui/view.js): names only = header + one summary line; keys = key rows +
  // a "+N more" line.
  if (t.compact === 'names') return { w: Math.min(MAX_W, Math.max(180, Math.round(longest * CHAR + 92))), h: HEADER + FOOT };
  const w = Math.min(MAX_W, Math.max(MIN_W, Math.round(px)));
  if (t.compact === 'keys') return { w, h: HEADER + t.columns.length * ROW + FOOT + PAD_BOTTOM };
  const h = HEADER + Math.max(1, t.columns.length) * ROW + (t.external ? 0 : ADD_ROW) + PAD_BOTTOM;
  return { w, h };
}

export const FOOT = 24; // the summary line under a compact card

/** Shorten to `max` characters with an ellipsis. */
export const clip = (s, max) => (String(s).length <= max ? String(s) : `${String(s).slice(0, Math.max(1, max - 1))}…`);

/**
 * What fits on a card that hit MAX_W: the title (schema prefix included) and each row's
 * name and type, shortened with "…" so nothing spills over the card or onto its neighbour.
 * The type keeps priority (it's the information); long names give way first.
 */
export function cardLabels(t, w = cardSize(t).w) {
  const kw = keyColumnWidth(t);
  const x0 = t.color ? 24 : 14;
  const reserve = 14 + (t.rls ? 40 : 0) + (t.external ? 62 : 0);
  const room = Math.floor((w - x0 - reserve) / 7.8);
  const sch = t.schema && t.schema !== 'public' ? t.schema : '';
  let schema = sch, name = t.name;
  if ((sch ? sch.length + 1 : 0) + t.name.length > room) {
    schema = sch ? clip(sch, Math.max(3, Math.min(sch.length, Math.floor(room * 0.4)))) : '';
    name = clip(t.name, room - (schema ? schema.length + 1 : 0));
  }
  const total = Math.floor((w - 12 - (t.external ? 0 : DEL_GUTTER) - kw - 12) / CHAR);
  const cols = {};
  for (const c of t.columns) {
    if (c.name.length + c.type.length <= total) { cols[c.id] = { name: c.name, type: c.type }; continue; }
    const typeMax = Math.min(c.type.length, Math.max(total - c.name.length, Math.floor(total * 0.45)));
    cols[c.id] = { name: clip(c.name, total - typeMax), type: clip(c.type, typeMax) };
  }
  return { schema, name, clipped: schema !== sch || name !== t.name, cols };
}

export const rowY = (t, columnIndex) => t.y + HEADER + columnIndex * ROW + ROW / 2;

/** Bounding box of all tables, or null. */
export function bounds(tables) {
  if (!tables.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const t of tables) {
    const { w, h } = cardSize(t);
    x0 = Math.min(x0, t.x); y0 = Math.min(y0, t.y);
    x1 = Math.max(x1, t.x + w); y1 = Math.max(y1, t.y + h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
