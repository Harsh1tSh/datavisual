// Pure SVG string rendering for cards, relationship lines and change marks.
// Visual language follows Supabase's schema visualizer (key / link / fingerprint icons,
// hollow vs filled diamond for nullable vs required, right-angled lines) with DataVisual's
// own additions: type colours, 1/N labels, dashed lines for optional links, diff marks,
// and edit icons on every table and column.

import { cardSize, cardLabels, columnBadges, keyColumnWidth, HEADER, ROW, ICON_W, ADD_ROW, DEL_GUTTER, FOOT } from '../core/geometry.js';
import { typeFamily } from '../core/types.js';
import { enumLabel, relations } from '../core/model.js';
import { esc } from './dom.js';
import { cardinality } from '../core/relate.js';

export const TABLE_COLORS = {
  blue: 'var(--t-text)', violet: 'var(--t-number)', teal: 'var(--t-time)', amber: 'var(--t-id)',
  rose: 'var(--t-bool)', lime: 'var(--t-enum)', orange: 'var(--t-json)',
};

// 12×12 icons.
export const ICONS = {
  pk: '<circle cx="4" cy="6" r="2.4"/><path d="M6.4 6H11M9 6v2M11 6v2"/>',
  fk: '<path d="M5.2 7.6 4 8.8a2 2 0 0 1-2.8-2.8l1.6-1.6a2 2 0 0 1 2.8 0M6.8 4.4 8 3.2A2 2 0 0 1 10.8 6L9.2 7.6a2 2 0 0 1-2.8 0M4.6 7.4l2.8-2.8"/>',
  uq: '<path d="M2 6.5C2.4 3.7 4 2.2 6 2.2s3.6 1.5 4 4.3M3.6 9.6C3.6 6.4 4.6 4.6 6 4.6s2.4 1.8 2.4 5M6 10.2V7"/>',
  ix: '<path class="fill" d="M7 1 3 7h2.8L5 11l4-6H6.2z"/>',
  nn: '<path class="fill" d="M6 2.2 9.8 6 6 9.8 2.2 6z"/>',
  null: '<path d="M6 2.6 9.4 6 6 9.4 2.6 6z"/>',
  plus: '<path d="M6 2.5v7M2.5 6h7"/>',
  trash: '<path d="M2.5 3.5h7M4.6 3.5V2.4h2.8v1.1M3.5 3.5l.5 6.2h4l.5-6.2"/>',
};

const icon = (name, x, y, cls = '') => `<g class="ico ico-${name} ${cls}" transform="translate(${x},${y})">${ICONS[name]}</g>`;

function head(w) {
  const r = 8;
  return `M0,${HEADER} V${r} a${r},${r} 0 0 1 ${r},-${r} H${w - r} a${r},${r} 0 0 1 ${r},${r} V${HEADER} Z`;
}

/** One table card. opts: { selected, columnId, dim, mark, colMarks, removedCols, enums, interactive } */
export function cardSvg(t, opts = {}) {
  const { w, h } = cardSize(t);
  const kw = keyColumnWidth(t);
  const enumNames = opts.enums || [];
  const cls = ['card', opts.selected && 'selected', t.external && 'external', opts.dim && 'dim', opts.mark && `mark-${opts.mark}`].filter(Boolean).join(' ');
  const parts = [`<g class="${cls}" data-t="${t.id}" transform="translate(${t.x},${t.y})">`,
    `<rect class="shadow" x="0" y="2" width="${w}" height="${h}" rx="8"/>`,
    `<rect class="body" width="${w}" height="${h}" rx="8"/>`,
    `<path class="head" data-part="title" d="${head(w)}"/>`,
    `<line class="head-line" x1="0" y1="${HEADER}" x2="${w}" y2="${HEADER}"/>`];
  const colored = t.color && TABLE_COLORS[t.color];
  if (colored) parts.push(`<rect x="12" y="12" width="4" height="14" rx="2" fill="${TABLE_COLORS[t.color]}"/>`);
  if (opts.mark) {
    // A tag on the top edge, readable at any zoom: NEW, or EDITED with how many columns.
    const label = opts.mark === 'added' ? 'NEW' : `EDITED${opts.markCount ? ` · ${opts.markCount}` : ''}`;
    const tw = label.length * 6.4 + 12;
    parts.push(`<rect class="rule" x="-1.5" y="10" width="3" height="${h - 20}" rx="1.5"/>`,
      `<g class="mark-tag" transform="translate(12,-9)"><rect width="${tw}" height="16" rx="5"/><text x="${tw / 2}" y="11.5" text-anchor="middle">${label}</text><title>${opts.mark === 'added' ? 'New since the last saved version' : 'Changed since the last saved version (see Changes)'}</title></g>`);
  }
  const L = cardLabels(t, w);
  const schema = L.schema ? `<tspan class="schema">${esc(L.schema)}.</tspan>` : '';
  const full = `${t.schema && t.schema !== 'public' ? `${t.schema}.` : ''}${t.name}`;
  parts.push(`<text class="title" data-part="title" x="${colored ? 24 : 14}" y="24">${schema}${esc(L.name)}<title>${L.clipped ? `${esc(full)}: double-click to rename` : 'Double-click to rename'}</title></text>`);
  const meta = [];
  if (t.rls) meta.push(`<rect class="rls" x="-30" y="12" width="30" height="15" rx="4"/><text class="rls-t" x="-15" y="22.5" text-anchor="middle">RLS<title>Row level security is on</title></text>`);
  if (t.external) meta.push('<text class="ext-t" x="0" y="23.5" text-anchor="end">external</text>');
  parts.push(`<g class="head-meta" transform="translate(${w - 12},0)">${meta.join('')}</g>`);
  t.columns.forEach((c, i) => {
    const y = HEADER + i * ROW;
    const cm = opts.colMarks?.[c.id];
    const rowCls = ['row', opts.columnId === c.id && 'sel', cm && `mark-${cm}`].filter(Boolean).join(' ');
    const fam = typeFamily(c.type, enumNames);
    const badges = columnBadges(t, c);
    const icons = badges.map((b, k) => (/^U\d/.test(b.label)
      ? `<g class="ico ico-ug" data-b="${b.label}" transform="translate(${10 + k * ICON_W - 1},${ROW / 2 - 7})"><rect width="15" height="13" rx="3"/><text x="7.5" y="9.5" text-anchor="middle">${b.label}</text><title>${esc(b.title)}</title></g>`
      : `<g class="ico ico-${b.k}" data-b="${b.label}" transform="translate(${10 + k * ICON_W},${ROW / 2 - 6})">${ICONS[b.k]}<title>${esc(b.title)}</title></g>`)).join('');
    const nullable = c.nullable && !c.pk;
    const diamond = `<g class="ico ico-${nullable ? 'null' : 'nn'}" transform="translate(${kw - ICON_W - 4},${ROW / 2 - 6})">${ICONS[nullable ? 'null' : 'nn']}<title>${nullable ? 'Nullable: can be empty' : 'Required: NOT NULL'}</title></g>`;
    parts.push(`<g class="${rowCls}" data-c="${c.id}" transform="translate(0,${y})">`,
      `<rect class="row-hit" x="1" y="0" width="${w - 2}" height="${ROW}"/>`,
      cm ? `<rect class="rule" x="2" y="5" width="3" height="${ROW - 10}" rx="1.5"/><circle class="mark-dot" cx="${w - 18}" cy="${ROW / 2}" r="3.5"><title>${cm === 'added' ? 'New column' : 'Changed column'} since the last saved version</title></circle>` : '',
      icons, diamond,
      `<text class="cname${c.pk ? ' pk' : ''}" data-part="name" x="${kw}" y="${ROW / 2 + 4}">${esc(L.cols[c.id].name)}${L.cols[c.id].name !== c.name ? `<title>${esc(c.name)}</title>` : ''}</text>`,
      `<text class="ctype ty-${fam}" data-part="type" x="${w - 12 - (t.external ? 0 : DEL_GUTTER)}" y="${ROW / 2 + 4}" text-anchor="end">${esc(L.cols[c.id].type)}<title>${esc(c.type)}${nullable ? ', can be empty (NULL)' : ', required (NOT NULL)'}${c.default ? `, default ${esc(c.default)}` : ''}${c.identity ? ', auto-numbered' : ''}${c.comment ? ` · ${esc(c.comment)}` : ''}</title></text>`,
      opts.interactive && !t.external ? `<g class="row-del" data-act="delete-column" data-col="${c.id}" transform="translate(${w - 28},${ROW / 2 - 10})"><rect width="20" height="20" rx="5"/>${icon('trash', 4, 4)}<title>Delete column</title></g>` : '',
      t.external ? '' : `<circle class="handle" data-handle="${c.id}" cx="${w}" cy="${ROW / 2}" r="5"><title>Drag onto another table to connect</title></circle>`,
      '</g>');
  });
  if (t.compact) {
    // Compact views: say what isn't shown instead of offering "Add column".
    const fy = HEADER + t.columns.length * ROW + FOOT / 2 + 4;
    const text = t.compact === 'names' ? `${t.allColumns} column${t.allColumns === 1 ? '' : 's'}` : t.hiddenColumns ? `+ ${t.hiddenColumns} more column${t.hiddenColumns === 1 ? '' : 's'}` : 'no other columns';
    parts.push(`<text class="more" x="${t.compact === 'names' ? (colored ? 24 : 14) : kw}" y="${fy}">${text}<title>Switch to Columns (bottom left) to see and edit every column</title></text>`);
  } else if (!t.external) {
    const ay = HEADER + t.columns.length * ROW;
    parts.push(opts.interactive
      ? `<g class="add-col" data-act="add-column" transform="translate(0,${ay})"><rect class="add-hit" x="4" y="3" width="${w - 8}" height="${ADD_ROW - 6}" rx="6"/>${icon('plus', kw - ICON_W - 4, ADD_ROW / 2 - 6)}<text x="${kw}" y="${ADD_ROW / 2 + 4}">Add column</text><title>Add a column (named column_1, column_2…; double-click to rename)</title></g>`
      : '');
  }
  if (opts.interactive && !t.external) {
    // Corner buttons, half outside the card: delete (top right), new table beside it (bottom right).
    parts.push(`<g class="corner del" data-act="delete-table" transform="translate(${w},0)"><circle r="11"/>${icon('trash', -6, -6)}<title>Delete ${esc(t.name)} (Ctrl+Z undoes)</title></g>`,
      `<g class="corner add" data-act="new-table" transform="translate(${w},${h})"><circle r="11"/>${icon('plus', -6, -6)}<title>New table next to ${esc(t.name)}</title></g>`);
  }
  if (opts.removedCols?.length) {
    parts.push(`<text class="removed-cols" x="12" y="${h + 17}">− ${opts.removedCols.map((c) => esc(c.name)).join(', ')}</text>`);
  }
  parts.push('</g>');
  return parts.join('');
}

export function ghostSvg(t) {
  const { w, h } = cardSize(t);
  return `<g class="ghost" transform="translate(${t.x},${t.y})"><rect class="body" width="${w}" height="${h}" rx="8"/><text class="title" x="16" y="24">− ${esc(t.name)}</text></g>`;
}

/** Middle of a column's row; a column not drawn (compact views) attaches to the header. */
const rowCenter = (t, c) => {
  const i = t.columns.findIndex((x) => x.id === c.id);
  return i < 0 ? t.y + HEADER / 2 : t.y + HEADER + i * ROW + ROW / 2;
};

/** Right-angled path with rounded corners: out along sy, along `mid`, in along ty. */
function stepPath(sx, sy, tx, ty, mid) {
  if (Math.abs(ty - sy) < 1) return `M${sx},${sy} H${tx}`;
  const d1 = Math.sign(mid - sx) || 1, dy = Math.sign(ty - sy), d2 = Math.sign(tx - mid) || -1;
  const r = Math.min(8, Math.abs(ty - sy) / 2, Math.abs(mid - sx) || 8, Math.abs(tx - mid) || 8);
  return `M${sx},${sy} H${mid - d1 * r} Q${mid},${sy} ${mid},${sy + dy * r} V${ty - dy * r} Q${mid},${ty} ${mid + d2 * r},${ty} H${tx}`;
}

const LANE = 7; // spacing between parallel vertical segments that would otherwise overlap
const clampMid = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));

/** Geometry of one relationship line, from the FK row to the referenced row. `lane` shifts
 * its vertical segment sideways so lines sharing a corridor stay apart. */
export function edgeGeometry(r, lane = 0) {
  const a = r.from, b = r.to;
  const A = cardSize(a), B = cardSize(b);
  const sy = rowCenter(a, r.column);
  const ty = rowCenter(b, r.toColumn);
  let sx, tx, s, d, mid;
  if (a.id === b.id) { sx = a.x + A.w; tx = sx; s = 1; d = 1; mid = sx + 30 + Math.abs(lane); }
  else if (b.x > a.x + A.w + 30) { sx = a.x + A.w; tx = b.x; s = 1; d = -1; mid = clampMid((sx + tx) / 2 + lane, sx + 22, tx - 22); }
  else if (b.x + B.w < a.x - 30) { sx = a.x; tx = b.x + B.w; s = -1; d = 1; mid = clampMid((sx + tx) / 2 + lane, tx + 22, sx - 22); }
  else { sx = a.x + A.w; tx = b.x + B.w; s = 1; d = 1; mid = Math.max(sx, tx) + 30 + Math.max(-12, lane); }
  return { path: stepPath(sx, sy, tx, ty, mid), sx, sy, tx, ty, s, d, mid };
}

export const isOneToOne = (r) => cardinality(r.from, r.column) === 'one-to-one';

const pill = (x, y, label, cls = '') => `<g class="lbl ${cls}" transform="translate(${x - 7},${y - 7})"><rect width="${label.length > 1 ? 22 : 14}" height="14" rx="4"/><text class="card-lbl" x="${label.length > 1 ? 11 : 7}" y="10.5" text-anchor="middle">${label}</text></g>`;

/**
 * Relationship lines. opts:
 *   tables      the tables as drawn (compact views pass lighter copies; default: schema's)
 *   focusId     the table in focus: its lines are highlighted, lines not touching it dimmed
 *   focus       a set of table ids (hover): lines between them highlighted
 *   selectedEdge, hidden (table ids not drawn)
 */
export function edgesSvg(schema, { focus = null, focusId = null, selectedEdge = null, hidden = null, tables = schema.tables } = {}) {
  const byId = new Map(tables.map((t) => [t.id, t]));
  const merge = tables[0]?.compact === 'names'; // names only: one line per pair of tables
  const list = [];
  const pairs = new Map();
  for (const r of relations(schema)) {
    if (hidden && (hidden.has(r.from.id) || hidden.has(r.to.id))) continue;
    const from = byId.get(r.from.id), to = byId.get(r.to.id);
    if (!from || !to) continue;
    const key = `${from.id}>${to.id}`;
    if (merge && pairs.has(key)) { pairs.get(key).more.push(r); continue; }
    const e = { r, v: { ...r, from, to }, one: isOneToOne(r), more: [] };
    list.push(e);
    if (merge) pairs.set(key, e);
  }
  // Lines whose vertical segments fall in the same corridor get their own lane.
  const geos = list.map((e) => edgeGeometry(e.v));
  const corridors = new Map();
  geos.forEach((g, i) => { if (Math.abs(g.ty - g.sy) > 1) { const k = Math.round(g.mid / 28); (corridors.get(k) || corridors.set(k, []).get(k)).push(i); } });
  for (const ids of corridors.values()) {
    if (ids.length < 2) continue;
    ids.sort((i, j) => geos[i].sy - geos[j].sy);
    ids.forEach((i, k) => { geos[i] = edgeGeometry(list[i].v, (k - (ids.length - 1) / 2) * LANE); });
  }
  const drawn = list.map((e, i) => {
    const { r, v, one, more } = e;
    const g = geos[i];
    const touches = focusId ? (v.from.id === focusId || v.to.id === focusId) : focus && focus.has(v.from.id) && focus.has(v.to.id);
    const sel = selectedEdge === r.column.id;
    const lit = focusId || focus;
    const cls = ['edge', r.column.nullable && 'optional', (sel || (lit && touches)) && 'hot', sel && 'sel', lit && !touches && !sel && 'dim'].filter(Boolean).join(' ');
    const all = [r, ...more];
    const what = all.map((x) => `${esc(x.from.name)}.${esc(x.column.name)} → ${esc(x.to.name)}.${esc(x.toColumn.name)}`).join('; ');
    const svg = `<g class="${cls}" data-edge="${r.column.id}" data-from="${v.from.id}" data-to="${v.to.id}"><path class="hit" d="${g.path}"/><path class="line" d="${g.path}"/>${
      pill(g.sx + g.s * 12, g.sy, one ? '1' : 'N')}${pill(g.tx + g.d * 12, g.ty, '1')}${
      more.length ? pill(g.mid, (g.sy + g.ty) / 2, `×${all.length}`, 'many') : ''}<title>${esc(r.to.name)} 1 — ${one ? '1' : 'N'} ${esc(r.from.name)} (${one ? 'one-to-one' : 'one-to-many'}${r.column.nullable ? ', optional' : ''}) · ${what}. Click to edit.</title></g>`;
    return { svg, rank: cls.includes(' dim') ? 0 : cls.includes(' hot') ? 2 : 1 };
  });
  // Dimmed lines underneath, highlighted ones on top.
  return drawn.sort((a, b) => a.rank - b.rank).map((x) => x.svg).join('');
}

/** The set of table ids related to one table (itself plus FK neighbours both ways). */
export function neighbours(schema, id) {
  const set = new Set([id]);
  for (const r of relations(schema)) {
    if (r.from.id === id) set.add(r.to.id);
    if (r.to.id === id) set.add(r.from.id);
  }
  return set;
}

export const enumNamesOf = (schema) => schema.enums.map(enumLabel);
