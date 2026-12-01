// Relationship building: one-to-many, one-to-one, many-to-many (junction), self-reference,
// and the drag-to-link rule. Pure functions over a schema (mutating it), used by the canvas,
// the relationship dialog and tests.

import { newColumn, newTable, newIndex, tableLabel } from './model.js';
import { normalizeType } from './types.js';
import { cardSize } from './geometry.js';

/** Type a column needs to reference `c`: serial → integer, bigserial → bigint. */
export function refType(c) {
  return normalizeType(c.type).replace(/^serial$/, 'integer').replace(/^bigserial$/, 'bigint').replace(/^smallserial$/, 'smallint');
}

// Words that are the same in the singular, plurals that aren't made with -s, and the -ie
// and -che words that the usual -ies / -ches rules would cut wrongly.
const SAME = new Set(['news', 'series', 'species', 'gas', 'atlas', 'canvas', 'bias', 'alias', 'status', 'data', 'metadata', 'media', 'information', 'equipment', 'feedback', 'sheep', 'fish', 'analytics', 'settings_data']);
const IRREGULAR = { people: 'person', children: 'child', men: 'man', women: 'woman', mice: 'mouse', geese: 'goose', feet: 'foot', teeth: 'tooth', criteria: 'criterion', indices: 'index', matrices: 'matrix', vertices: 'vertex', analyses: 'analysis', theses: 'thesis', crises: 'crisis' };
const IE = new Set(['movie', 'cookie', 'zombie', 'rookie', 'calorie', 'brownie', 'selfie', 'pie', 'tie', 'lie', 'hippie', 'genie', 'smoothie', 'freebie', 'newbie', 'auntie', 'sortie', 'prairie', 'goalie', 'veggie', 'hoodie', 'indie', 'pixie', 'birdie', 'eerie', 'die']);
const CHE = new Set(['cache', 'niche', 'avalanche', 'quiche', 'moustache', 'mustache', 'psyche', 'creche', 'cliche', 'microfiche']);

/** One of something: users → user, movies → movie, categories → category. Only the last word changes. */
export function singular(name) {
  const m = String(name).match(/^(.*?)([^_\s]*)$/);
  const [pre, w] = [m[1], m[2]];
  const lw = w.toLowerCase();
  const out = (x) => pre + x;
  if (!lw || SAME.has(lw)) return name;
  if (IRREGULAR[lw]) return out(IRREGULAR[lw]);
  if (/zzes$/.test(lw) && /quizzes$/.test(lw)) return out(w.slice(0, -3));
  if (/ies$/.test(lw)) return IE.has(lw.slice(0, -1)) ? out(w.slice(0, -1)) : out(`${w.slice(0, -3)}y`);
  if (/^uses$/.test(lw)) return out(w.slice(0, -1));
  if (/[aeiou]uses$/.test(lw)) return out(w.slice(0, -1)); // houses → house, causes → cause
  if (/uses$/.test(lw)) return out(w.slice(0, -2)); // statuses → status, buses → bus
  if (/(ss|us|is)$/.test(lw)) return name; // class, status, analysis
  if (/(alias|bias|atlas|canvas)es$/.test(lw)) return out(w.slice(0, -2));
  if (/ches$/.test(lw)) return CHE.has(lw.slice(0, -1)) ? out(w.slice(0, -1)) : out(w.slice(0, -2));
  if (/(ss|sh|x|zz)es$/.test(lw)) return out(w.slice(0, -2));
  if (/s$/.test(lw)) return out(w.slice(0, -1));
  return name;
}

const MAX_NAME = 63; // Postgres's limit (MySQL's is 64)
/** A name cut to the database limit, kept apart from other cut names by a short hash. */
export function fitName(name) {
  if (name.length <= MAX_NAME) return name;
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return `${name.slice(0, MAX_NAME - 7)}_${h.toString(36).slice(0, 6)}`;
}

/** The column other tables should reference: the single-column PK, else the first unique column. */
export function keyOf(t) {
  const pk = t.columns.filter((c) => c.pk);
  if (pk.length === 1) return pk[0];
  return t.columns.find((c) => c.unique && !c.nullable) || t.columns.find((c) => c.unique)
    || t.columns.find((c) => uniqueByIndex(t, c)) || null;
}

// A column is a key when it alone is the primary key, or it is unique by itself (also through
// a unique index on just that column).
const uniqueByIndex = (t, c) => (t.indexes || []).some((i) => i.unique && !i.where && i.columnIds.length === 1 && i.columnIds[0] === c.id);
const isKey = (t, c) => (c.pk && t.columns.filter((x) => x.pk).length === 1) || c.unique || uniqueByIndex(t, c);

function freeName(t, base) {
  let n = base, i = 2;
  while (t.columns.some((c) => c.name === n)) n = `${base}_${i++}`;
  return n;
}

function needKey(t) {
  const k = keyOf(t);
  if (!k) throw new Error(keyless(t));
  return k;
}

/** Cardinality of an FK column: 'one-to-one' when it is unique (or the sole PK), else 'many-to-one'. */
export function cardinality(table, column) {
  const uniqueIndex = (table.indexes || []).some((i) => i.unique && i.columnIds.length === 1 && i.columnIds[0] === column.id);
  return column.unique || uniqueIndex || (column.pk && table.columns.filter((c) => c.pk).length === 1) ? 'one-to-one' : 'many-to-one';
}

/**
 * Add a relationship.
 *   kind 'one-to-many': `one` has many `many`. Adds `<one>_id` to `many`.
 *   kind 'one-to-one':  `one` has at most one `many`. Same column, marked unique.
 *   kind 'many-to-many': adds a junction table with a composite primary key.
 * Returns { tableId, columnIds, text }.
 */
export function addRelationship(s, { kind, oneId, manyId, columnName, required = false, onDelete, junctionName } = {}) {
  const one = s.tables.find((t) => t.id === oneId);
  const many = s.tables.find((t) => t.id === manyId);
  if (!one || !many) throw new Error('Pick both tables.');

  if (kind === 'many-to-many') return addJunction(s, one, many, junctionName);

  const key = needKey(one);
  const self = one === many;
  const base = columnName || (self ? `parent_${key.name}` : `${singular(one.name)}_${key.name}`);
  const c = newColumn({
    name: freeName(many, base), type: refType(key), nullable: self ? true : !required,
    unique: kind === 'one-to-one',
  });
  c.fk = { tableId: one.id, columnId: key.id, onDelete: onDelete || (self ? 'set null' : required ? 'cascade' : 'set null'), onUpdate: 'no action', name: null };
  if (c.fk.onDelete === 'set null' && !c.nullable) c.fk.onDelete = 'cascade';
  many.columns.push(c);
  if (kind !== 'one-to-one') many.indexes.push(newIndex({ columnIds: [c.id] }));
  const text = kind === 'one-to-one'
    ? `${one.name} has one ${many.name} (${many.name}.${c.name} → ${one.name}.${key.name}, unique)`
    : `${one.name} has many ${many.name} (${many.name}.${c.name} → ${one.name}.${key.name})`;
  return { tableId: many.id, columnIds: [c.id], text };
}

function addJunction(s, a, b, junctionName) {
  const ka = needKey(a);
  const kb = needKey(b);
  const self = a === b;
  // The junction lives in the first table's schema, or public when that table is external.
  const schema = a.external ? 'public' : a.schema;
  const base = fitName(junctionName || (self ? `${singular(a.name)}_links` : `${singular(a.name)}_${b.name}`));
  let name = base;
  let i = 2;
  while (s.tables.some((t) => t.name === name && (t.schema || 'public') === (schema || 'public'))) name = fitName(`${base}_${i++}`);
  // The two key columns must differ: user ⇄ users, or auth.users ⇄ public.users, would both
  // give user_id.
  const aName = fitName(`${singular(a.name)}_${ka.name}`);
  let bName = fitName(self ? `related_${singular(b.name)}_${kb.name}` : `${singular(b.name)}_${kb.name}`);
  if (bName === aName) {
    bName = (a.schema || 'public') !== (b.schema || 'public')
      ? fitName(`${b.schema || 'public'}_${singular(b.name)}_${kb.name}`)
      : fitName(`related_${singular(b.name)}_${kb.name}`);
  }
  const ca = newColumn({ name: aName, type: refType(ka), pk: true, nullable: false });
  const cb = newColumn({ name: bName, type: refType(kb), pk: true, nullable: false });
  ca.fk = { tableId: a.id, columnId: ka.id, onDelete: 'cascade', onUpdate: 'no action', name: null };
  cb.fk = { tableId: b.id, columnId: kb.id, onDelete: 'cascade', onUpdate: 'no action', name: null };
  const created = newColumn({ name: 'created_at', type: 'timestamptz', nullable: false, default: 'now()' });
  const j = newTable({ name, schema, columns: [] });
  j.columns.push(ca, cb, created);
  // The PK leads with the first column, so index the second for reverse lookups.
  j.indexes.push(newIndex({ columnIds: [cb.id] }));
  const A = cardSize(a);
  j.x = Math.round(((a.x + A.w + b.x) / 2 - 110) / 8) * 8;
  j.y = Math.round((Math.max(a.y, b.y) + 220) / 8) * 8;
  s.tables.push(j);
  return { tableId: j.id, columnIds: [ca.id, cb.id], text: `${a.name} ⇄ ${b.name} through ${name}` };
}

/**
 * Drag from a column (handle) and drop on a table or one of its columns.
 * The rule: the key side is always the side being pointed at.
 *  - Drop on a table, dragging from a key column (PK / unique) → that table gets a new
 *    `<from>_id` column pointing back: from has many to (one-to-many).
 *  - Drop on a table, dragging from a plain column → that column points at the table's key.
 *  - Drop on a column: if only the dragged column is a key, the target column points at it;
 *    otherwise the dragged column points at the target column.
 */
export function linkByDrag(s, args) {
  const p = planLink(s, args);
  if (!p.ok) throw new Error(p.reason);
  if (p.action === 'add') return addRelationship(s, { kind: 'one-to-many', oneId: p.parent.id, manyId: p.child.id, columnName: p.columnName });
  return point(p.child, p.childCol, p.parent, p.parentCol);
}

function keyless(t) {
  const pk = t.columns.filter((c) => c.pk);
  if (pk.length > 1) return `${t.name} has a primary key made of ${pk.length} columns (${pk.map((c) => c.name).join(', ')}), so there is no single column to point at. Drop on one of its key columns, or give it its own id.`;
  return `${t.name} has no primary key or unique column to point at. Give it an id (primary key) first.`;
}

/**
 * What connecting would do, without doing it: { ok, text, kind, … } or { ok: false, reason }.
 * Shown live while dragging, and as the error when a drop can't be made.
 * The rule: the key side (primary key / unique) is always the side being pointed at.
 */
export function planLink(s, { fromTableId, fromColumnId, toTableId = null, toColumnId = null }) {
  const no = (reason) => ({ ok: false, reason });
  const ft = s.tables.find((t) => t.id === fromTableId);
  const fc = ft?.columns.find((c) => c.id === fromColumnId);
  const tt = toTableId ? s.tables.find((t) => t.id === toTableId) : null;
  if (!fc) return no('Start the drag from a column’s dot.');
  if (!tt) return no('Drop on a table (or one of its columns) to connect.');
  const tc = toColumnId ? tt.columns.find((c) => c.id === toColumnId) : null;
  const isList = (c) => /\[\]\s*$/.test(c?.type || '');

  let child, childCol, parent, parentCol, action = 'point', columnName = null;
  if (!tc) {
    if (tt === ft) return no(`To link ${ft.name} to itself (a tree), drop on one of its own columns, usually ${keyOf(ft)?.name || 'id'}.`);
    if (isKey(ft, fc)) {
      if (tt.external) return no(`${tt.name} is external (managed elsewhere, e.g. by Supabase Auth), so DataVisual won't add columns to it. Drag from a ${tt.name} column onto ${ft.name} instead.`);
      action = 'add'; child = tt; parent = ft; parentCol = fc;
      columnName = `${singular(ft.name)}_${fc.name}`;
      let n = columnName, i = 2;
      while (tt.columns.some((c) => c.name === n)) n = `${columnName}_${i++}`;
      columnName = n;
    } else {
      const key = keyOf(tt);
      if (!key) return no(keyless(tt));
      child = ft; childCol = fc; parent = tt; parentCol = key;
    }
  } else {
    if (tc === fc) return no('That’s the same column. Drop on a column of another table, or another column of this one.');
    const srcKey = isKey(ft, fc), dstKey = isKey(tt, tc);
    if (dstKey) { child = ft; childCol = fc; parent = tt; parentCol = tc; }
    else if (srcKey) { child = tt; childCol = tc; parent = ft; parentCol = fc; }
    else {
      const k = keyOf(tt);
      return no(`Neither ${ft.name}.${fc.name} nor ${tt.name}.${tc.name} is unique, so neither can be pointed at. A link must point at a primary key or unique column${k ? `: drop on ${tt.name}.${k.name} instead` : ''}, or mark ${tc.name} unique first.`);
    }
    if (child.external) return no(`${child.name} is external (managed elsewhere), so DataVisual won't change its columns. Drag the other way: from ${parent.name}.${parentCol.name}… onto your own table.`);
  }

  if (isList(childCol)) return no(`${child.name}.${childCol.name} is a list (${childCol.type}). A foreign key holds one value, so it can't point anywhere. Use a junction table (right-click → Many-to-many) instead.`);
  if (isList(parentCol)) return no(`${parent.name}.${parentCol.name} is a list (${parentCol.type}), so nothing can point at it.`);
  if (childCol?.fk && childCol.fk.tableId === parent.id && childCol.fk.columnId === parentCol.id) {
    return no(`Already connected: ${child.name}.${childCol.name} → ${parent.name}.${parentCol.name}.`);
  }
  const name = childCol ? childCol.name : columnName;
  const one = action === 'point' && cardinality(child, childCol) === 'one-to-one';
  const retype = childCol && normalizeType(childCol.type) !== refType(parentCol);
  const cleared = retype && [childCol.identity && 'identity', String(childCol.default || '').trim() && `default ${childCol.default}`].filter(Boolean);
  const typeNote = retype ? ` (type ${childCol.type} → ${refType(parentCol)}${cleared.length ? `, drops its ${cleared.join(' and ')}` : ''})` : '';
  const replaces = childCol?.fk ? ` Replaces its link to ${s.tables.find((t) => t.id === childCol.fk.tableId)?.name}.` : '';
  const P1 = singular(parent.name);
  const text = action === 'add'
    ? `Adds ${child.name}.${name} → ${parent.name}.${parentCol.name}: one ${P1} has many ${child.name}`
    : `${child.name}.${name} → ${parent.name}.${parentCol.name}${typeNote}: ${child === parent ? `a ${P1} can have a parent ${P1}` : one ? `one ${P1} has one ${singular(child.name)}` : `one ${P1} has many ${child.name}`}.${replaces}`;
  return { ok: true, action, child, childCol, parent, parentCol, columnName, kind: one ? 'one-to-one' : 'one-to-many', text };
}

function point(childT, childC, parentT, parentC) {
  childC.fk = { tableId: parentT.id, columnId: parentC.id, onDelete: childC.fk?.onDelete || 'no action', onUpdate: 'no action', name: childC.fk?.name ?? null };
  // A linking column takes the key's type. Its old identity or default belonged to the old
  // type (an identity on a uuid, 'nobody' on a bigint), so they go.
  if (normalizeType(childC.type) !== refType(parentC)) childC.default = '';
  childC.identity = '';
  childC.type = refType(parentC);
  const card = cardinality(childT, childC);
  const text = card === 'one-to-one'
    ? `${parentT.name} has one ${childT.name} (${childT.name}.${childC.name} → ${parentT.name}.${parentC.name})`
    : `${parentT.name} has many ${childT.name} (${childT.name}.${childC.name} → ${parentT.name}.${parentC.name})`;
  return { tableId: childT.id, columnIds: [childC.id], text };
}
