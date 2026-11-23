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

export function singular(name) {
  if (/ies$/.test(name)) return name.replace(/ies$/, 'y');
  if (/(ss|us|is)$/.test(name)) return name;
  if (/(us|ss)es$/.test(name)) return name.replace(/es$/, '');
  if (/(x|ch|sh|ss)es$/.test(name)) return name.replace(/es$/, '');
  if (/s$/.test(name)) return name.slice(0, -1);
  return name;
}

/** The column other tables should reference: the single-column PK, else the first unique column. */
export function keyOf(t) {
  const pk = t.columns.filter((c) => c.pk);
  if (pk.length === 1) return pk[0];
  return t.columns.find((c) => c.unique && !c.nullable) || t.columns.find((c) => c.unique) || null;
}

const isKey = (t, c) => (c.pk && t.columns.filter((x) => x.pk).length === 1) || c.unique;

function freeName(t, base) {
  let n = base, i = 2;
  while (t.columns.some((c) => c.name === n)) n = `${base}_${i++}`;
  return n;
}

function needKey(t) {
  const k = keyOf(t);
  if (!k) throw new Error(`${tableLabel(t)} has no primary key or unique column to point at. Add one first.`);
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
  let name = junctionName || (self ? `${singular(a.name)}_links` : `${singular(a.name)}_${b.name}`);
  let i = 2;
  while (s.tables.some((t) => t.name === name && t.schema === a.schema)) name = `${junctionName || `${singular(a.name)}_${b.name}`}_${i++}`;
  const ca = newColumn({ name: `${singular(a.name)}_${ka.name}`, type: refType(ka), pk: true, nullable: false });
  const cb = newColumn({ name: self ? `related_${singular(b.name)}_${kb.name}` : `${singular(b.name)}_${kb.name}`, type: refType(kb), pk: true, nullable: false });
  ca.fk = { tableId: a.id, columnId: ka.id, onDelete: 'cascade', onUpdate: 'no action', name: null };
  cb.fk = { tableId: b.id, columnId: kb.id, onDelete: 'cascade', onUpdate: 'no action', name: null };
  const created = newColumn({ name: 'created_at', type: 'timestamptz', nullable: false, default: 'now()' });
  const j = newTable({ name, schema: a.external ? 'public' : a.schema, columns: [] });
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

  if (childCol?.fk && childCol.fk.tableId === parent.id && childCol.fk.columnId === parentCol.id) {
    return no(`Already connected: ${child.name}.${childCol.name} → ${parent.name}.${parentCol.name}.`);
  }
  const name = childCol ? childCol.name : columnName;
  const one = action === 'point' && cardinality(child, childCol) === 'one-to-one';
  const typeNote = childCol && normalizeType(childCol.type) !== refType(parentCol) ? ` (type ${childCol.type} → ${refType(parentCol)})` : '';
  const replaces = childCol?.fk ? ` Replaces its link to ${s.tables.find((t) => t.id === childCol.fk.tableId)?.name}.` : '';
  const P1 = singular(parent.name);
  const text = action === 'add'
    ? `Adds ${child.name}.${name} → ${parent.name}.${parentCol.name}: one ${P1} has many ${child.name}`
    : `${child.name}.${name} → ${parent.name}.${parentCol.name}${typeNote}: ${child === parent ? `a ${P1} can have a parent ${P1}` : one ? `one ${P1} has one ${singular(child.name)}` : `one ${P1} has many ${child.name}`}.${replaces}`;
  return { ok: true, action, child, childCol, parent, parentCol, columnName, kind: one ? 'one-to-one' : 'one-to-many', text };
}

function point(childT, childC, parentT, parentC) {
  childC.fk = { tableId: parentT.id, columnId: parentC.id, onDelete: childC.fk?.onDelete || 'no action', onUpdate: 'no action', name: childC.fk?.name ?? null };
  childC.type = refType(parentC);
  const card = cardinality(childT, childC);
  const text = card === 'one-to-one'
    ? `${parentT.name} has one ${childT.name} (${childT.name}.${childC.name} → ${parentT.name}.${parentC.name})`
    : `${parentT.name} has many ${childT.name} (${childT.name}.${childC.name} → ${parentT.name}.${parentC.name})`;
  return { tableId: childT.id, columnIds: [childC.id], text };
}
