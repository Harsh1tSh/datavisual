// Shared fixtures: a shop schema taken through three versions, and a comparable "shape".

import { newTable, newColumn, newEnum, newIndex, newCheck, authUsersTable, clone, removeColumn, removeTable, renameEnum, enumLabel, tableLabel } from '../src/core/model.js';
import { normalizeType } from '../src/core/types.js';

const col = (t, name) => t.columns.find((c) => c.name === name);
const tbl = (s, name) => s.tables.find((t) => t.name === name);
const fk = (s, tname, cname) => {
  const t = tbl(s, tname);
  return { tableId: t.id, columnId: col(t, cname).id, onDelete: 'no action', onUpdate: 'no action' };
};

export function shopV1() {
  const s = { tables: [], enums: [] };
  const status = newEnum({ name: 'order_status', values: ['pending', 'paid', 'shipped'] });
  s.enums.push(status);
  s.tables.push(authUsersTable());
  s.tables.push(newTable({ name: 'profiles', rls: true, comment: 'One row per signed-up user', columns: [
    { name: 'id', type: 'uuid', pk: true, nullable: false },
    { name: 'email', type: 'text', nullable: false, unique: true },
    { name: 'display_name', type: 'varchar(80)' },
    { name: 'created_at', type: 'timestamptz', nullable: false, default: 'now()' },
  ] }));
  tbl(s, 'profiles').columns[0].fk = { ...fk(s, 'users', 'id'), onDelete: 'cascade' };
  s.tables.push(newTable({ name: 'products', columns: [
    { name: 'id', type: 'bigint', pk: true, nullable: false, identity: 'by default' },
    { name: 'name', type: 'text', nullable: false },
    { name: 'price', type: 'numeric(10,2)', nullable: false, default: '0' },
    { name: 'tags', type: 'text[]' },
    { name: 'active', type: 'boolean', nullable: false, default: 'true' },
  ], checks: [newCheck({ expr: 'price >= 0' })] }));
  s.tables.push(newTable({ name: 'orders', columns: [
    { name: 'id', type: 'uuid', pk: true, nullable: false, default: 'gen_random_uuid()' },
    { name: 'profile_id', type: 'uuid', nullable: false, comment: 'Who placed it' },
    { name: 'status', type: 'order_status', nullable: false, default: "'pending'" },
    { name: 'note', type: 'text' },
    { name: 'created_at', type: 'timestamptz', nullable: false, default: 'now()' },
  ] }));
  tbl(s, 'orders').columns[1].fk = { ...fk(s, 'profiles', 'id'), onDelete: 'cascade' };
  const o = tbl(s, 'orders');
  o.indexes.push(newIndex({ columnIds: [col(o, 'profile_id').id] }));
  s.tables.push(newTable({ name: 'order_items', columns: [
    { name: 'order_id', type: 'uuid', pk: true, nullable: false },
    { name: 'product_id', type: 'bigint', pk: true, nullable: false },
    { name: 'quantity', type: 'integer', nullable: false, default: '1' },
  ] }));
  tbl(s, 'order_items').columns[0].fk = { ...fk(s, 'orders', 'id'), onDelete: 'cascade' };
  tbl(s, 'order_items').columns[1].fk = fk(s, 'products', 'id');
  return s;
}

/** v2: renames, a type change, a new enum value, a new table, a dropped column. */
export function shopV2(v1) {
  const s = clone(v1);
  const p = tbl(s, 'profiles');
  col(p, 'display_name').name = 'full_name';
  col(p, 'full_name').type = 'text';
  p.columns.push(newColumn({ name: 'avatar_url', type: 'text' }));
  const o = tbl(s, 'orders');
  removeColumn(s, o.id, col(o, 'note').id);
  o.columns.push(newColumn({ name: 'total', type: 'numeric(12,2)', nullable: false, default: '0' }));
  s.enums[0].values.push('cancelled');
  const pr = tbl(s, 'products');
  pr.name = 'catalog_items';
  col(pr, 'name').unique = true;
  s.tables.push(newTable({ name: 'reviews', columns: [
    { name: 'id', type: 'bigint', pk: true, nullable: false, identity: 'by default' },
    { name: 'product_id', type: 'bigint', nullable: false },
    { name: 'rating', type: 'smallint', nullable: false },
    { name: 'body', type: 'text' },
  ] }));
  const r = tbl(s, 'reviews');
  r.columns[1].fk = { tableId: pr.id, columnId: col(pr, 'id').id, onDelete: 'cascade', onUpdate: 'no action' };
  r.indexes.push(newIndex({ columnIds: [r.columns[1].id] }));
  return s;
}

/** v3: drop a table, remove an enum value, rename the enum, add NOT NULL, change a PK. */
export function shopV3(v2) {
  const s = clone(v2);
  removeTable(s, tbl(s, 'reviews').id);
  s.enums[0].values = s.enums[0].values.filter((v) => v !== 'shipped');
  renameEnum(s, s.enums[0].id, 'order_state');
  const p = tbl(s, 'profiles');
  col(p, 'full_name').nullable = false;
  col(p, 'full_name').default = "''";
  const oi = tbl(s, 'order_items');
  oi.columns.unshift(newColumn({ name: 'id', type: 'bigint', nullable: false, identity: 'by default' }));
  for (const c of oi.columns) c.pk = c.name === 'id';
  p.rls = false;
  return s;
}

/** Name-based, order-independent description for comparing two schemas. */
export function shape(s, { checks = true, comments = true } = {}) {
  const enumByLabel = new Map(s.enums.map((e) => [enumLabel(e), e]));
  const typeName = (t) => {
    const n = normalizeType(t);
    const base = n.replace(/(\[\])+$/, '');
    return enumByLabel.has(base) ? `enum:${base}${n.slice(base.length)}` : n.replace(/^(big|small)?serial$/, (m) => m);
  };
  const out = { enums: {}, tables: {} };
  for (const e of s.enums) out.enums[enumLabel(e)] = [...e.values];
  for (const t of s.tables.filter((x) => !x.external)) {
    const ref = (c) => {
      if (!c.fk) return null;
      const rt = s.tables.find((x) => x.id === c.fk.tableId);
      const rc = rt?.columns.find((x) => x.id === c.fk.columnId);
      return `${tableLabel(rt)}.${rc?.name} del:${c.fk.onDelete}`;
    };
    out.tables[tableLabel(t)] = {
      columns: Object.fromEntries(t.columns.map((c) => [c.name, {
        type: typeName(c.type), nullable: c.nullable, pk: c.pk, unique: c.unique,
        default: String(c.default || '').trim(), identity: c.identity || '', fk: ref(c),
        ...(comments ? { comment: c.comment || '' } : {}),
      }])),
      indexes: t.indexes.map((i) => `${i.unique ? 'u:' : ''}${i.columnIds.map((id) => t.columns.find((c) => c.id === id)?.name).join(',')}${i.using ? ` using ${i.using}` : ''}${i.where ? ' partial' : ''}`).sort(),
      ...(checks ? { checks: (t.checks || []).length } : {}),
      rls: !!t.rls,
      ...(comments ? { comment: t.comment || '' } : {}),
    };
  }
  return out;
}
