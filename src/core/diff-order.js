// Statement order for a diff: which kinds of change run first, the order dropped tables go
// in, and temporary names for renames that swap or chain names.

import { tableLabel } from './model.js';

// Execution order. Everything that frees a name (drops, FK and key drops) runs before
// anything that takes one (renames, creates), so a name can be reused in the same version.
// Unique keys and indexes are created before the foreign keys that may rely on them.
const ORDER = [
  'table.unmanage',
  'enum.rename.tmp', 'enum.create', 'enum.rename', 'enum.addValue',
  'fk.drop', 'check.drop', 'index.drop', 'key.drop',
  'column.drop', 'table.drop',
  'enum.renameValue', 'enum.removeValue', 'enum.reorder',
  'table.rename.tmp', 'table.rename', 'column.rename.tmp', 'column.rename',
  'table.create', 'column.add', 'column.alter', 'key.add',
  'enum.drop',
  'index.create', 'fk.add', 'check.add', 'comment.table', 'comment.column', 'rls',
];
export const RANK = new Map(ORDER.map((k, i) => [k, i]));

/** Sort ops into execution order; ties keep the order they were found in. */
export function sortOps(ops) {
  ops.forEach((o, i) => { o.seq = i; });
  ops.sort((a, b) => (RANK.get(a.stage || a.op) - RANK.get(b.stage || b.op)) || (a.seq - b.seq));
  for (const o of ops) delete o.seq;
  return ops;
}

export /** Order dropped tables so a table is dropped before any table it points at. */
function childrenFirst(tables) {
  const ids = new Set(tables.map((t) => t.id));
  const out = [];
  const done = new Set();
  const visiting = new Set();
  const byIdMap = new Map(tables.map((t) => [t.id, t]));
  const visit = (t) => {
    if (done.has(t.id) || visiting.has(t.id)) return;
    visiting.add(t.id);
    // Tables that point at t go first.
    for (const o of tables) if (o !== t && o.columns.some((c) => c.fk?.tableId === t.id)) visit(o);
    visiting.delete(t.id);
    done.add(t.id);
    out.push(t);
  };
  for (const t of tables) visit(byIdMap.get(t.id));
  return out.filter((t) => ids.has(t.id));
}

export /**
 * When renames swap or chain names (a → b while b → c), a direct rename would hit a name
 * that is still taken. Those renames go through a temporary name first.
 */
function tempRenames(ops, add, P, N) {
  const tableRenames = ops.filter((o) => o.op === 'table.rename');
  const label = (t) => `${t.schema || 'public'}.${t.name}`;
  const fromLabels = new Set(tableRenames.map((o) => label(o.from)));
  let k = 0;
  if (tableRenames.some((o) => fromLabels.has(label(o.to)))) {
    for (const o of tableRenames) {
      const tmp = { ...o.from, name: `_dv_tmp_${++k}_${o.from.name}`.slice(0, 63) };
      add({ op: 'table.rename', stage: 'table.rename.tmp', from: o.from, to: tmp, text: `Rename table ${tableLabel(o.from)} → ${tmp.name} (temporary, names are swapped)` });
      o.from = tmp;
    }
  }
  const byTable = new Map();
  for (const o of ops.filter((x) => x.op === 'column.rename')) (byTable.get(o.table.id) || byTable.set(o.table.id, []).get(o.table.id)).push(o);
  for (const list of byTable.values()) {
    const froms = new Set(list.map((o) => o.from.name));
    if (!list.some((o) => froms.has(o.to.name))) continue;
    for (const o of list) {
      const tmp = { ...o.from, name: `_dv_tmp_${++k}_${o.from.name}`.slice(0, 63) };
      add({ op: 'column.rename', stage: 'column.rename.tmp', table: o.table, from: o.from, to: tmp, text: `Rename column ${tableLabel(o.table)}.${o.from.name} → ${tmp.name} (temporary, names are swapped)` });
      o.from = tmp;
    }
  }
}
