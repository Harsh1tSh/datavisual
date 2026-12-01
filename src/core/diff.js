// Database-neutral diff: compares two schemas by stable id and returns semantic operations
// in a safe execution order, plus marks for the canvas. Dialects turn ops into SQL.

import { tableLabel, exprUses } from './model.js';
import { withNames } from './names.js';
import { typeKeyer, diffEnums } from './diff-enums.js';
import { sortOps, childrenFirst, tempRenames } from './diff-order.js';

const byId = (arr) => new Map(arr.map((x) => [x.id, x]));
const normDefault = (d) => String(d ?? '').trim().replace(/\s+/g, ' ');
const fkSig = (fk) => (fk ? `${fk.tableId}|${fk.columnId}|${fk.onDelete}|${fk.onUpdate}` : '');
const col = (t, c) => `${tableLabel(t)}.${c.name}`;

export function diffSchemas(prevIn, nextIn) {
  const prev = withNames(prevIn);
  const next = withNames(nextIn);
  const ops = [];
  const marks = { tables: {}, columns: {}, removedTables: [], removedColumns: {} };
  const add = (op) => { ops.push(op); };
  const markT = (id, m) => { if (!marks.tables[id]) marks.tables[id] = m; };

  // A table whose External switch flipped is neither created nor dropped: ticking External
  // means "stop managing this table", never "drop it".
  const prevT = byId(prev.tables);
  const nextT = byId(next.tables);
  const flipped = new Set();
  for (const [id, pt] of prevT) {
    const nt = nextT.get(id);
    if (nt && !!pt.external !== !!nt.external) {
      flipped.add(id);
      add({ op: 'table.unmanage', table: nt, noteOnly: true,
        text: nt.external
          ? `${tableLabel(nt)} is now external: DataVisual stops managing it and does not drop it`
          : `${tableLabel(nt)} is now managed here: it is assumed to exist already, so nothing is created` });
    }
  }

  diffEnums(prev, next, add);

  const P = byId(prev.tables.filter((t) => !t.external && !flipped.has(t.id)));
  const N = byId(next.tables.filter((t) => !t.external && !flipped.has(t.id)));
  const prevKey = typeKeyer(prev);
  const nextKey = typeKeyer(next);

  // Columns whose PK/UNIQUE is being dropped: FKs pointing at them must be re-created.
  const rekeyed = new Set();
  // Columns whose type changes: FKs on or to them, and checks naming them, are re-created.
  const retyped = new Set();
  for (const [id, pt] of P) {
    const nt = N.get(id);
    const pkSig = (t) => t.columns.filter((c) => c.pk).map((c) => c.id).sort().join(',');
    if (!nt || pkSig(pt) !== pkSig(nt)) pt.columns.filter((c) => c.pk).forEach((c) => rekeyed.add(c.id));
    for (const pc of pt.columns) {
      const nc = nt?.columns.find((c) => c.id === pc.id);
      if (pc.unique && (!nc || !nc.unique)) rekeyed.add(pc.id);
      if (nc && prevKey(pc.type) !== nextKey(nc.type)) retyped.add(pc.id);
    }
  }
  // Enum values being removed or renamed: checks and partial indexes on columns of that
  // enum hold the old type, so Postgres can't drop it until they are re-created.
  const enumTouched = new Set(ops.filter((o) => o.op === 'enum.removeValue' || o.op === 'enum.renameValue' || o.op === 'enum.reorder').map((o) => o.enum.id));
  const enumCols = new Set();
  if (enumTouched.size) {
    for (const t of prev.tables) for (const c of t.columns) {
      const k = prevKey(c.type);
      const m = k.match(/^enum#([^[]+)/);
      if (m && enumTouched.has(m[1])) enumCols.add(c.id);
    }
  }
  const ctx = { add, marks, prevKey, nextKey, rekeyed, retyped, enumCols, next, prev, P, N };

  // Dropped tables, children before the tables they point at.
  const droppedTables = [...P.values()].filter((t) => !N.has(t.id));
  for (const pt of childrenFirst(droppedTables)) {
    for (const c of pt.columns) {
      if (!c.fk) continue;
      const ref = prev.tables.find((x) => x.id === c.fk.tableId);
      add({ op: 'fk.drop', table: pt, column: c, name: c.fk.name, refDropped: !N.has(c.fk.tableId), refExternal: !!ref?.external, text: `Drop foreign key ${col(pt, c)}` });
    }
    add({ op: 'table.drop', table: pt, severity: 'danger', text: `Drop table ${tableLabel(pt)} and all its rows` });
    marks.removedTables.push(pt);
  }

  // Created tables.
  for (const [id, nt] of N) {
    if (P.has(id)) continue;
    markT(id, 'added');
    add({ op: 'table.create', table: nt, text: `Create table ${tableLabel(nt)}` });
    for (const c of nt.columns) {
      marks.columns[c.id] = 'added';
      if (c.fk) addFk(ctx, nt, c, false);
      if (c.comment) add({ op: 'comment.column', table: nt, column: c, comment: c.comment, text: `Comment on ${col(nt, c)}` });
    }
    for (const i of nt.indexes) add(indexCreateOp(nt, i));
    if (nt.comment) add({ op: 'comment.table', table: nt, comment: nt.comment, text: `Comment on table ${tableLabel(nt)}` });
    if (nt.rls) add({ op: 'rls', table: nt, enabled: true, text: `Enable row level security on ${tableLabel(nt)}` });
  }

  // Changed tables.
  for (const [id, pt] of P) {
    const nt = N.get(id);
    if (!nt) continue;
    const before = ops.length;
    diffTable(pt, nt, ctx);
    if (ops.length > before) markT(id, 'changed');
  }

  tempRenames(ops, add, P, N);

  sortOps(ops);
  return { ops, marks, prev, next };
}

function diffTable(pt, nt, ctx) {
  const { add, marks, prevKey, nextKey, rekeyed, retyped, enumCols } = ctx;
  const T = tableLabel(nt);
  if (tableLabel(pt) !== T) add({ op: 'table.rename', from: pt, to: nt, text: `Rename table ${tableLabel(pt)} → ${T}` });

  const PC = byId(pt.columns);
  const NC = byId(nt.columns);
  const mark = (id, m) => { if (!marks.columns[id]) marks.columns[id] = m; };

  // Primary key. It is dropped before renames run, so it is addressed by its old table name.
  const pkIds = (t) => t.columns.filter((c) => c.pk).map((c) => c.id).sort().join(',');
  if (pkIds(pt) !== pkIds(nt)) {
    if (pt.pkName && pt.columns.some((c) => c.pk)) add({ op: 'key.drop', kind: 'pk', table: pt, nextTable: nt, name: pt.pkName, text: `Drop primary key of ${T}` });
    const cols = nt.columns.filter((c) => c.pk);
    if (cols.length) add({ op: 'key.add', kind: 'pk', table: nt, columns: cols, name: nt.pkName, severity: 'caution', text: `Set primary key of ${T} to (${cols.map((c) => c.name).join(', ')})` });
    cols.forEach((c) => mark(c.id, 'changed'));
  }

  for (const [cid, nc] of NC) {
    const pc = PC.get(cid);
    if (!pc) {
      mark(cid, 'added');
      const risky = !nc.nullable && !normDefault(nc.default) && !nc.identity;
      add({ op: 'column.add', table: nt, column: nc, severity: risky ? 'caution' : undefined,
        text: `Add column ${col(nt, nc)} ${nc.type}${risky ? ' (NOT NULL with no default fails if the table has rows)' : ''}` });
      if (nc.unique) add({ op: 'key.add', kind: 'unique', table: nt, column: nc, name: nc.uniqueName, text: `Make ${col(nt, nc)} unique` });
      if (nc.fk) addFk(ctx, nt, nc, false);
      if (nc.comment) add({ op: 'comment.column', table: nt, column: nc, comment: nc.comment, text: `Comment on ${col(nt, nc)}` });
      continue;
    }
    if (pc.name !== nc.name) { mark(cid, 'changed'); add({ op: 'column.rename', table: nt, from: pc, to: nc, text: `Rename column ${T}.${pc.name} → ${nc.name}` }); }

    const changes = {};
    if (prevKey(pc.type) !== nextKey(nc.type)) changes.type = true;
    if (pc.nullable !== nc.nullable) changes.nullable = true;
    if (normDefault(pc.default) !== normDefault(nc.default)) changes.default = true;
    if ((pc.identity || '') !== (nc.identity || '')) changes.identity = true;
    if (Object.keys(changes).length) {
      mark(cid, 'changed');
      const bits = [];
      if (changes.type) bits.push(`type ${pc.type} → ${nc.type}`);
      if (changes.nullable) bits.push(nc.nullable ? 'allow NULL' : 'NOT NULL');
      if (changes.default) bits.push(normDefault(nc.default) ? `default ${nc.default}` : 'no default');
      if (changes.identity) bits.push(nc.identity ? `identity (${nc.identity})` : 'no identity');
      const severity = changes.type || (changes.nullable && !nc.nullable) ? 'caution' : undefined;
      add({ op: 'column.alter', table: nt, from: pc, to: nc, changes, severity, text: `Change ${col(nt, nc)}: ${bits.join(', ')}` });
    }

    if (pc.unique && !nc.unique) { mark(cid, 'changed'); add({ op: 'key.drop', kind: 'unique', table: pt, nextTable: nt, column: pc, name: pc.uniqueName, text: `Drop unique on ${col(nt, nc)}` }); }
    if (!pc.unique && nc.unique) { mark(cid, 'changed'); add({ op: 'key.add', kind: 'unique', table: nt, column: nc, name: nc.uniqueName, severity: 'caution', text: `Make ${col(nt, nc)} unique (fails if duplicates exist)` }); }

    const refRetyped = pc.fk && nc.fk && (retyped.has(nc.fk.columnId) || retyped.has(cid));
    const fkChanged = fkSig(pc.fk) !== fkSig(nc.fk) || (pc.fk && nc.fk && (rekeyed.has(nc.fk.columnId) || refRetyped));
    if (fkChanged) {
      mark(cid, 'changed');
      if (pc.fk) {
        const ref = ctx.prev.tables.find((x) => x.id === pc.fk.tableId);
        add({ op: 'fk.drop', table: pt, column: pc, name: pc.fk.name, refExternal: !!ref?.external, text: `Drop foreign key ${col(pt, pc)}${refRetyped && fkSig(pc.fk) === fkSig(nc.fk) ? ' (re-added after the type change)' : ''}` });
      }
      if (nc.fk) addFk(ctx, nt, nc, true);
    }
    if ((pc.comment || '') !== (nc.comment || '')) add({ op: 'comment.column', table: nt, column: nc, comment: nc.comment, text: `Comment on ${col(nt, nc)}` });
  }

  for (const [cid, pc] of PC) {
    if (NC.has(cid)) continue;
    (marks.removedColumns[nt.id] ||= []).push(pc);
    if (pc.fk) {
      const ref = ctx.prev.tables.find((x) => x.id === pc.fk.tableId);
      add({ op: 'fk.drop', table: pt, column: pc, name: pc.fk.name, refExternal: !!ref?.external, text: `Drop foreign key ${col(pt, pc)}` });
    }
    add({ op: 'column.drop', table: pt, nextTable: nt, column: pc, severity: 'danger', text: `Drop column ${T}.${pc.name} and its data` });
  }

  // Columns whose type changes (or whose enum loses a value) take their checks and partial
  // indexes with them: drop those first and add them back afterwards.
  const touchedNames = pt.columns.filter((c) => retyped.has(c.id) || enumCols.has(c.id)).map((c) => c.name);
  const touchedIds = new Set(pt.columns.filter((c) => retyped.has(c.id) || enumCols.has(c.id)).map((c) => c.id));
  diffIndexes(pt, nt, add, (i) => enumCols.size && i.where && (i.columnIds.some((id) => touchedIds.has(id)) || touchedNames.some((n) => exprUses(i.where, n))));
  diffChecks(pt, nt, add, (k) => touchedNames.some((n) => exprUses(k.expr, n)));

  // MySQL needs an index on every foreign key column: dropping the index it uses fails
  // unless the key is dropped first and added back (MySQL then makes its own index).
  for (const ix of pt.indexes) {
    const ni = nt.indexes.find((x) => x.id === ix.id);
    if (ni && ni.columnIds.join(',') === ix.columnIds.join(',') && ni.name === ix.name) continue;
    const lead = pt.columns.find((c) => c.id === ix.columnIds[0]);
    const nc = lead && nt.columns.find((c) => c.id === lead.id);
    if (!lead?.fk || !nc?.fk || fkSig(lead.fk) !== fkSig(nc.fk)) continue;
    if (rekeyed.has(nc.fk.columnId) || retyped.has(nc.fk.columnId) || retyped.has(nc.id)) continue; // already re-created
    add({ op: 'fk.drop', only: 'mysql', table: pt, column: lead, name: lead.fk.name, text: `Drop foreign key ${col(pt, lead)} (MySQL needs it gone to drop its index)` });
    addFk(ctx, nt, nc, true, 'mysql');
  }

  if ((pt.comment || '') !== (nt.comment || '')) add({ op: 'comment.table', table: nt, comment: nt.comment, text: `Comment on table ${T}` });
  if (!!pt.rls !== !!nt.rls) add({ op: 'rls', table: nt, enabled: !!nt.rls, text: `${nt.rls ? 'Enable' : 'Disable'} row level security on ${T}` });
}

function diffIndexes(pt, nt, add, forceRecreate = () => false) {
  const sig = (i) => `${i.unique}|${i.columnIds.join(',')}|${i.name}|${i.using || ''}|${normDefault(i.where)}`;
  const PI = byId(pt.indexes);
  const NI = byId(nt.indexes);
  const redo = new Set();
  for (const [id, pi] of PI) {
    const ni = NI.get(id);
    if (ni && sig(pi) === sig(ni) && forceRecreate(pi)) redo.add(id);
    if (!ni || sig(pi) !== sig(ni) || redo.has(id)) add({ op: 'index.drop', table: pt, index: pi, text: `Drop index ${pi.name}` });
  }
  for (const [id, ni] of NI) {
    const pi = PI.get(id);
    if (!pi || sig(pi) !== sig(ni) || redo.has(id)) add(indexCreateOp(nt, ni));
  }
}

function diffChecks(pt, nt, add, forceRecreate = () => false) {
  const PK = byId(pt.checks || []);
  const NK = byId(nt.checks || []);
  const same = (a, b) => normDefault(a.expr) === normDefault(b.expr) && a.name === b.name;
  const redo = new Set();
  for (const [id, pk] of PK) {
    const nk = NK.get(id);
    if (nk && same(pk, nk) && forceRecreate(pk)) redo.add(id);
    if (!nk || !same(pk, nk) || redo.has(id)) add({ op: 'check.drop', table: pt, check: pk, text: `Drop check ${pk.name}${redo.has(id) ? ' (re-added after the type change)' : ''}` });
  }
  for (const [id, nk] of NK) {
    const pk = PK.get(id);
    if (!pk || !same(pk, nk) || redo.has(id)) add({ op: 'check.add', table: nt, check: nk, severity: pk ? undefined : 'caution', text: `Add check ${nk.name}: ${nk.expr}` });
  }
}

/** Add an FK op, unless its target no longer exists (the Doctor reports that instead). */
function addFk(ctx, t, c, existingTable, only) {
  const ref = ctx.next.tables.find((x) => x.id === c.fk.tableId);
  const refColumn = ref?.columns.find((x) => x.id === c.fk.columnId);
  if (!ref || !refColumn) return;
  ctx.add({
    op: 'fk.add', table: t, column: c, ref, refColumn, fk: c.fk, ...(only ? { only } : {}),
    severity: existingTable && !only ? 'caution' : undefined,
    text: `Link ${col(t, c)} → ${tableLabel(ref)}.${refColumn.name}`,
  });
}

function indexCreateOp(t, i) {
  const columns = i.columnIds.map((id) => t.columns.find((c) => c.id === id)).filter(Boolean);
  const how = `${i.using ? ` using ${i.using}` : ''}${i.where ? ` where ${i.where}` : ''}`;
  return { op: 'index.create', table: t, index: i, columns, text: `Create ${i.unique ? 'unique ' : ''}index ${i.name} on ${tableLabel(t)} (${columns.map((c) => c.name).join(', ')})${how}` };
}
