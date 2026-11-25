// Database-neutral diff: compares two schemas by stable id and returns semantic operations
// in a safe execution order, plus marks for the canvas. Dialects turn ops into SQL.

import { normalizeType } from './types.js';
import { tableLabel, enumLabel } from './model.js';
import { withNames } from './names.js';

// Execution order. FKs are dropped first and added last so cycles and drops always work.
const ORDER = [
  'enum.create', 'enum.rename', 'enum.addValue', 'enum.removeValue',
  'fk.drop', 'check.drop', 'index.drop',
  'table.rename', 'column.rename',
  'table.create', 'key.drop', 'column.add', 'column.alter', 'key.add',
  'column.drop', 'table.drop', 'enum.drop',
  'fk.add', 'index.create', 'check.add', 'comment.table', 'comment.column', 'rls',
];

const byId = (arr) => new Map(arr.map((x) => [x.id, x]));
const normDefault = (d) => String(d ?? '').trim().replace(/\s+/g, ' ');
const fkSig = (fk) => (fk ? `${fk.tableId}|${fk.columnId}|${fk.onDelete}|${fk.onUpdate}` : '');
const col = (t, c) => `${tableLabel(t)}.${c.name}`;

/** Type identity that survives an enum rename: enum names resolve to enum ids. */
function typeKeyer(schema) {
  const enums = new Map(schema.enums.map((e) => [enumLabel(e), e.id]));
  return (type) => {
    const t = normalizeType(type);
    const arr = (t.match(/(\[\])+$/) || [''])[0];
    const base = t.slice(0, t.length - arr.length);
    return enums.has(base) ? `enum#${enums.get(base)}${arr}` : t;
  };
}

export function diffSchemas(prevIn, nextIn) {
  const prev = withNames(prevIn);
  const next = withNames(nextIn);
  const ops = [];
  const marks = { tables: {}, columns: {}, removedTables: [], removedColumns: {} };
  const add = (op) => ops.push(op);
  const markT = (id, m) => { if (!marks.tables[id]) marks.tables[id] = m; };

  diffEnums(prev, next, add);

  const P = byId(prev.tables.filter((t) => !t.external));
  const N = byId(next.tables.filter((t) => !t.external));
  const prevKey = typeKeyer(prev);
  const nextKey = typeKeyer(next);

  // Columns whose PK/UNIQUE is being dropped: FKs pointing at them must be re-created.
  const rekeyed = new Set();
  for (const [id, pt] of P) {
    const nt = N.get(id);
    const pkSig = (t) => t.columns.filter((c) => c.pk).map((c) => c.id).sort().join(',');
    if (!nt || pkSig(pt) !== pkSig(nt)) pt.columns.filter((c) => c.pk).forEach((c) => rekeyed.add(c.id));
    for (const pc of pt.columns) {
      const nc = nt?.columns.find((c) => c.id === pc.id);
      if (pc.unique && (!nc || !nc.unique)) rekeyed.add(pc.id);
    }
  }

  // Dropped tables.
  for (const [id, pt] of P) {
    if (N.has(id)) continue;
    for (const c of pt.columns) if (c.fk) add({ op: 'fk.drop', table: pt, column: c, name: c.fk.name, text: `Drop foreign key ${col(pt, c)}` });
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
      if (c.fk) add(fkAddOp(next, nt, c, false));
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
    diffTable(pt, nt, { add, marks, prevKey, nextKey, rekeyed, next });
    if (ops.length > before) markT(id, 'changed');
  }

  ops.sort((a, b) => ORDER.indexOf(a.op) - ORDER.indexOf(b.op));
  return { ops, marks, prev, next };
}

function diffEnums(prev, next, add) {
  const P = byId(prev.enums);
  const N = byId(next.enums);
  for (const [id, ne] of N) {
    const pe = P.get(id);
    if (!pe) { add({ op: 'enum.create', enum: ne, text: `Create enum ${enumLabel(ne)} (${ne.values.join(', ')})` }); continue; }
    if (enumLabel(pe) !== enumLabel(ne)) add({ op: 'enum.rename', from: pe, to: ne, text: `Rename enum ${enumLabel(pe)} → ${enumLabel(ne)}` });
    ne.values.forEach((v, i) => {
      if (pe.values.includes(v)) return;
      add({ op: 'enum.addValue', enum: ne, value: v, after: ne.values[i - 1] ?? null, before: i === 0 ? ne.values[1] ?? null : null, text: `Add value '${v}' to enum ${enumLabel(ne)}` });
    });
    for (const v of pe.values) {
      if (!ne.values.includes(v)) add({ op: 'enum.removeValue', enum: ne, value: v, severity: 'danger', text: `Remove value '${v}' from enum ${enumLabel(ne)} (rows using it must be changed first)` });
    }
  }
  for (const [id, pe] of P) {
    if (!N.has(id)) add({ op: 'enum.drop', enum: pe, severity: 'danger', text: `Drop enum ${enumLabel(pe)}` });
  }
}

function diffTable(pt, nt, ctx) {
  const { add, marks, prevKey, nextKey, rekeyed, next } = ctx;
  const T = tableLabel(nt);
  if (tableLabel(pt) !== T) add({ op: 'table.rename', from: pt, to: nt, text: `Rename table ${tableLabel(pt)} → ${T}` });

  const PC = byId(pt.columns);
  const NC = byId(nt.columns);
  const mark = (id, m) => { if (!marks.columns[id]) marks.columns[id] = m; };

  // Primary key.
  const pkIds = (t) => t.columns.filter((c) => c.pk).map((c) => c.id).sort().join(',');
  if (pkIds(pt) !== pkIds(nt)) {
    if (pt.pkName && pt.columns.some((c) => c.pk)) add({ op: 'key.drop', kind: 'pk', table: nt, prevTable: pt, name: pt.pkName, text: `Drop primary key of ${T}` });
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
      if (nc.fk) add(fkAddOp(next, nt, nc, false));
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

    if (pc.unique && !nc.unique) { mark(cid, 'changed'); add({ op: 'key.drop', kind: 'unique', table: nt, column: pc, name: pc.uniqueName, text: `Drop unique on ${col(nt, nc)}` }); }
    if (!pc.unique && nc.unique) { mark(cid, 'changed'); add({ op: 'key.add', kind: 'unique', table: nt, column: nc, name: nc.uniqueName, severity: 'caution', text: `Make ${col(nt, nc)} unique (fails if duplicates exist)` }); }

    const fkChanged = fkSig(pc.fk) !== fkSig(nc.fk) || (pc.fk && nc.fk && rekeyed.has(nc.fk.columnId));
    if (fkChanged) {
      mark(cid, 'changed');
      if (pc.fk) add({ op: 'fk.drop', table: pt, column: pc, name: pc.fk.name, text: `Drop foreign key ${col(pt, pc)}` });
      if (nc.fk) add(fkAddOp(next, nt, nc, true));
    }
    if ((pc.comment || '') !== (nc.comment || '')) add({ op: 'comment.column', table: nt, column: nc, comment: nc.comment, text: `Comment on ${col(nt, nc)}` });
  }

  for (const [cid, pc] of PC) {
    if (NC.has(cid)) continue;
    (marks.removedColumns[nt.id] ||= []).push(pc);
    if (pc.fk) add({ op: 'fk.drop', table: pt, column: pc, name: pc.fk.name, text: `Drop foreign key ${col(pt, pc)}` });
    add({ op: 'column.drop', table: nt, column: pc, severity: 'danger', text: `Drop column ${T}.${pc.name} and its data` });
  }

  diffIndexes(pt, nt, add);
  diffChecks(pt, nt, add);

  if ((pt.comment || '') !== (nt.comment || '')) add({ op: 'comment.table', table: nt, comment: nt.comment, text: `Comment on table ${T}` });
  if (!!pt.rls !== !!nt.rls) add({ op: 'rls', table: nt, enabled: !!nt.rls, text: `${nt.rls ? 'Enable' : 'Disable'} row level security on ${T}` });
}

function diffIndexes(pt, nt, add) {
  const sig = (t, i) => `${i.unique}|${i.columnIds.join(',')}|${i.name}|${i.using || ''}|${normDefault(i.where)}`;
  const PI = byId(pt.indexes);
  const NI = byId(nt.indexes);
  for (const [id, pi] of PI) {
    const ni = NI.get(id);
    if (!ni || sig(pt, pi) !== sig(nt, ni)) add({ op: 'index.drop', table: pt, index: pi, text: `Drop index ${pi.name}` });
  }
  for (const [id, ni] of NI) {
    const pi = PI.get(id);
    if (!pi || sig(pt, pi) !== sig(nt, ni)) add(indexCreateOp(nt, ni));
  }
}

function diffChecks(pt, nt, add) {
  const PK = byId(pt.checks || []);
  const NK = byId(nt.checks || []);
  for (const [id, pk] of PK) {
    const nk = NK.get(id);
    if (!nk || normDefault(nk.expr) !== normDefault(pk.expr) || nk.name !== pk.name) add({ op: 'check.drop', table: pt, check: pk, text: `Drop check ${pk.name}` });
  }
  for (const [id, nk] of NK) {
    const pk = PK.get(id);
    if (!pk || normDefault(nk.expr) !== normDefault(pk.expr) || nk.name !== pk.name) add({ op: 'check.add', table: nt, check: nk, severity: pk ? undefined : 'caution', text: `Add check ${nk.name}: ${nk.expr}` });
  }
}

function fkAddOp(schema, t, c, existingTable) {
  const ref = schema.tables.find((x) => x.id === c.fk.tableId);
  const refColumn = ref?.columns.find((x) => x.id === c.fk.columnId);
  return {
    op: 'fk.add', table: t, column: c, ref, refColumn, fk: c.fk,
    severity: existingTable ? 'caution' : undefined,
    text: `Link ${col(t, c)} → ${ref ? tableLabel(ref) : '?'}.${refColumn?.name ?? '?'}`,
  };
}

function indexCreateOp(t, i) {
  const columns = i.columnIds.map((id) => t.columns.find((c) => c.id === id)).filter(Boolean);
  const how = `${i.using ? ` using ${i.using}` : ''}${i.where ? ` where ${i.where}` : ''}`;
  return { op: 'index.create', table: t, index: i, columns, text: `Create ${i.unique ? 'unique ' : ''}index ${i.name} on ${tableLabel(t)} (${columns.map((c) => c.name).join(', ')})${how}` };
}
