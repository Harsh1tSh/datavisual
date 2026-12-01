// SQLite rules (3.35+). SQLite can rename tables and columns, add simple columns, drop
// simple columns and manage indexes in place. Anything else is done with the documented
// table rebuild: create new → copy → drop old → rename (sqlite.org/lang_altertable.html §7).

import { makeQuoter, sqlString, enumOfType, columnsUsingEnum, literalOf, knownDefault, block, SQLITE_RESERVED } from './common.js';
import { normalizeType } from '../types.js';

const q = makeQuoter('"', '"', SQLITE_RESERVED);
// Ops that run before any table is rebuilt: drops, renames and new tables. A rebuild copies
// rows by the columns' new names, so it must come after the renames.
const EARLY = new Set(['enum.create', 'enum.rename', 'enum.addValue', 'fk.drop', 'check.drop', 'index.drop', 'key.drop',
  'column.drop', 'table.drop', 'enum.renameValue', 'enum.removeValue', 'table.rename', 'column.rename', 'table.create']);

function mapType(schema, c, notes) {
  const { enum: e, isArray } = enumOfType(schema, c.type);
  const t = normalizeType(c.type);
  if (isArray) { notes.push(`${c.name}: arrays become JSON text in SQLite.`); return { sql: 'text' }; }
  if (e) return { sql: 'text', check: `${q(c.name)} in (${e.values.map(sqlString).join(', ')})` };
  if (/^(integer|smallint|bigint|serial|bigserial|smallserial)$/.test(t)) return { sql: 'integer' };
  if (/^(numeric|decimal)/.test(t)) return { sql: 'numeric' };
  if (/^(real|double precision)/.test(t)) return { sql: 'real' };
  if (t === 'boolean') return { sql: 'integer' };
  if (t === 'bytea') return { sql: 'blob' };
  if (/^(text|varchar|char|citext|uuid|json|jsonb|date|time|timetz|timestamp|timestamptz|interval|inet|cidr)/.test(t)) return { sql: 'text' };
  notes.push(`${c.name}: type ${t} stored as text in SQLite.`);
  return { sql: 'text' };
}

function mapDefault(c, notes) {
  const d = String(c.default ?? '').trim();
  if (!d) return '';
  const k = knownDefault(d);
  if (k === 'now') return 'current_timestamp';
  if (k === 'today') return 'current_date';
  if (k === 'uuid') { notes.push(`${c.name}: random 32-hex id instead of a formatted UUID.`); return '(lower(hex(randomblob(16))))'; }
  const lit = literalOf(d);
  if (lit?.kind === 'bool') return lit.sql === 'true' ? '1' : '0';
  if (lit) return lit.sql;
  notes.push(`${c.name}: default \`${d}\` copied as written; check SQLite supports it.`);
  return `(${d})`;
}

/**
 * A CHECK expression SQLite can run: common Postgres functions are translated, and anything
 * still Postgres-only (casts, regex operators, ILIKE, ANY/ALL) returns null so the caller
 * leaves the check out with a note instead of writing a file that fails.
 */
export function sqliteExpr(expr) {
  const e = String(expr)
    .replace(/\bchar_length\s*\(/gi, 'length(')
    .replace(/\bcharacter_length\s*\(/gi, 'length(')
    .replace(/\bbtrim\s*\(/gi, 'trim(')
    .replace(/\bnow\(\)/gi, 'current_timestamp');
  if (/::|~|\bilike\b|\bany\s*\(|\ball\s*\(|\bsimilar\s+to\b|\barray\[/i.test(e)) return null;
  return e;
}

const isAutoPk = (t, c) => c.pk && t.columns.filter((x) => x.pk).length === 1
  && (c.identity || /^(big|small)?serial$/.test(normalizeType(c.type)))
  && /^(integer|bigint|smallint|serial|bigserial|smallserial)$/.test(normalizeType(c.type));

export function createTableSql(schema, t, name, notes) {
  const defs = [];
  for (const c of t.columns) {
    const ty = mapType(schema, c, notes);
    let s = `${q(c.name)} ${ty.sql}`;
    if (isAutoPk(t, c)) s += ' primary key autoincrement';
    if (!c.nullable && !isAutoPk(t, c)) s += ' not null';
    const def = mapDefault(c, notes);
    if (def && !isAutoPk(t, c)) s += ` default ${def}`;
    if (ty.check) s += ` check (${ty.check})`;
    defs.push({ s, comment: c.comment });
  }
  const pk = t.columns.filter((c) => c.pk);
  if (pk.length && !pk.some((c) => isAutoPk(t, c))) defs.push({ s: `constraint ${q(t.pkName)} primary key (${pk.map((c) => q(c.name)).join(', ')})` });
  for (const c of t.columns) if (c.unique) defs.push({ s: `constraint ${q(c.uniqueName)} unique (${q(c.name)})` });
  for (const c of t.columns) {
    if (!c.fk) continue;
    const ref = schema.tables.find((x) => x.id === c.fk.tableId);
    const rc = ref?.columns.find((x) => x.id === c.fk.columnId);
    if (!ref || !rc || ref.external) { notes.push(`${t.name}.${c.name}: reference to ${ref ? `${ref.schema}.${ref.name}` : 'a missing table'} skipped (not in this database).`); continue; }
    let s = `constraint ${q(c.fk.name)} foreign key (${q(c.name)}) references ${q(ref.name)} (${q(rc.name)})`;
    if (c.fk.onDelete && c.fk.onDelete !== 'no action') s += ` on delete ${c.fk.onDelete}`;
    if (c.fk.onUpdate && c.fk.onUpdate !== 'no action') s += ` on update ${c.fk.onUpdate}`;
    defs.push({ s });
  }
  for (const k of t.checks || []) {
    const expr = sqliteExpr(k.expr);
    if (!expr) { notes.push(`check ${k.name} (${k.expr}) uses Postgres-only syntax, so it is left out here. Add a SQLite version by hand if you need it.`); continue; }
    defs.push({ s: `constraint ${q(k.name)} check (${expr})` });
  }
  const lines = defs.map((d, i) => `  ${d.s}${i < defs.length - 1 ? ',' : ''}${d.comment ? ` -- ${d.comment.replace(/\s+/g, ' ')}` : ''}`);
  return `create table ${q(name)} (\n${lines.join('\n')}\n);`;
}

/** SQLite has partial indexes but no index methods (gin, gist…). '' when it can't be written. */
/** Was this index ever created in SQLite? Postgres-only partial indexes are left out. */
const writable = (i) => !i.where || !!sqliteExpr(i.where);

const indexSql = (t, i, notes = []) => {
  const cols = i.columnIds.map((id) => t.columns.find((c) => c.id === id)).filter(Boolean);
  if (i.using) notes.push(`index ${i.name}: SQLite has no ${i.using} indexes, so it is a plain index here.`);
  const where = i.where ? sqliteExpr(i.where) : '';
  if (i.where && !where) { notes.push(`index ${i.name} is partial (where ${i.where}) with Postgres-only syntax, so it is left out here.`); return ''; }
  return `create ${i.unique ? 'unique ' : ''}index ${q(i.name)} on ${q(t.name)} (${cols.map((c) => q(c.name)).join(', ')})${where ? ` where ${where}` : ''};`;
};

/** Which existing tables can't be changed in place and need a rebuild. */
function tablesToRebuild(ops, ctx, created, dropped) {
  const ids = new Set();
  const live = (t) => t && !created.has(t.id) && !dropped.has(t.id);
  for (const op of ops) {
    const t = op.table;
    switch (op.op) {
      case 'column.alter': case 'key.drop': case 'key.add': case 'check.add': case 'check.drop':
        if (live(t)) ids.add(t.id); break;
      // Keys to external tables (auth.users) are never written in SQLite.
      case 'fk.add': if (live(t) && !op.ref?.external) ids.add(t.id); break;
      case 'fk.drop': if (live(t) && !op.refExternal) ids.add(t.id); break;
      case 'index.drop': if (op.index.constraint && live(t)) ids.add(t.id); break;
      case 'column.add': {
        const c = op.column;
        const d = String(c.default ?? '').trim();
        const simpleDefault = !d || !!literalOf(d);
        if (c.pk || c.unique || c.fk || (!c.nullable && !d) || !simpleDefault || enumOfType(ctx.next, c.type).enum) ids.add(t.id);
        break;
      }
      case 'column.drop': {
        const pt = ctx.prev.tables.find((x) => x.id === t.id);
        const c = op.column;
        const inCheck = enumOfType(ctx.prev, c.type).enum || (pt?.checks || []).some((k) => k.expr.includes(c.name));
        if (c.pk || c.unique || c.fk || inCheck || pt?.indexes.some((i) => i.columnIds.includes(c.id))) ids.add(t.id);
        break;
      }
      case 'enum.addValue': case 'enum.removeValue': case 'enum.renameValue':
        for (const u of columnsUsingEnum(ctx.next, op.enum)) if (live(u.table)) ids.add(u.table.id);
        break;
      default:
    }
  }
  return ids;
}

function rebuildBlock(ctx, id) {
  const nt = ctx.next.tables.find((t) => t.id === id);
  const pt = ctx.prev.tables.find((t) => t.id === id);
  const notes = [];
  const tmp = `_dv_new_${nt.name}`;
  const kept = nt.columns.filter((c) => pt.columns.some((p) => p.id === c.id));
  const cols = kept.map((c) => q(c.name)).join(', ');
  // Renamed enum values: rows are moved to the new spelling as they are copied.
  const picks = kept.map((c) => {
    const e = enumOfType(ctx.next, c.type).enum;
    const renames = e && (ctx.renames.get(e.id) || []);
    if (!renames?.length) return q(c.name);
    return `case ${q(c.name)} ${renames.map((r) => `when ${sqlString(r.from)} then ${sqlString(r.to)}`).join(' ')} else ${q(c.name)} end`;
  }).join(', ');
  const sql = [
    createTableSql(ctx.next, nt, tmp, notes),
    `insert into ${q(tmp)} (${cols}) select ${picks} from ${q(nt.name)};`,
    `drop table ${q(nt.name)};`,
    `alter table ${q(tmp)} rename to ${q(nt.name)};`,
    ...nt.indexes.map((i) => indexSql(nt, i, notes)).filter(Boolean),
  ];
  return { text: `Rebuild table ${nt.name} (SQLite can't make these changes in place)`, severity: 'caution', sql, notes };
}

const NOTE_ONLY = {
  'comment.table': 'SQLite has no comments; this comment stays in the design only.',
  'comment.column': 'SQLite has no comments; this comment stays in the design only.',
  rls: 'SQLite has no row level security; skipped.',
};

function render(ops, ctx0) {
  const renames = new Map();
  for (const o of ops) if (o.op === 'enum.renameValue') (renames.get(o.enum.id) || renames.set(o.enum.id, []).get(o.enum.id)).push(o);
  const ctx = { ...ctx0, renames };
  const created = new Set(ops.filter((o) => o.op === 'table.create').map((o) => o.table.id));
  const dropped = new Set(ops.filter((o) => o.op === 'table.drop').map((o) => o.table.id));
  const rebuild = tablesToRebuild(ops, ctx, created, dropped);
  const blocks = [];
  let flushed = false;
  const flush = () => { if (!flushed) { flushed = true; for (const id of rebuild) blocks.push(rebuildBlock(ctx, id)); } };

  for (const op of ops) {
    if (!EARLY.has(op.op)) flush();
    const tid = op.table?.id;
    if (tid && rebuild.has(tid) && !['table.rename', 'column.rename'].includes(op.op)) continue;
    // FKs, checks and keys are written inside CREATE TABLE; indexes are separate statements.
    if (tid && created.has(tid) && op.op !== 'table.create' && op.op !== 'index.create') continue;
    if (op.op === 'fk.drop' && dropped.has(tid)) continue; // goes with the table
    if (op.op.startsWith('enum.')) continue; // no enum types: values live in CHECKs
    if (NOTE_ONLY[op.op]) { blocks.push(block(op, [], [NOTE_ONLY[op.op]])); continue; }
    const notes = [];
    let sql;
    switch (op.op) {
      case 'index.drop':
        if (!writable(op.index)) continue; // never created here
        sql = [`drop index ${q(op.index.name)};`];
        break;
      case 'table.rename':
        sql = op.from.name !== op.to.name ? [`alter table ${q(op.from.name)} rename to ${q(op.to.name)};`] : [];
        if ((op.from.schema || 'public') !== (op.to.schema || 'public')) notes.push('SQLite has no schemas; the schema change is ignored.');
        break;
      case 'column.rename': sql = [`alter table ${q(op.table.name)} rename column ${q(op.from.name)} to ${q(op.to.name)};`]; break;
      case 'table.create': sql = [createTableSql(ctx.next, op.table, op.table.name, notes)]; break;
      case 'column.add': {
        const ty = mapType(ctx.next, op.column, notes);
        let s = `${q(op.column.name)} ${ty.sql}`;
        if (!op.column.nullable) s += ' not null';
        const d = mapDefault(op.column, notes);
        if (d) s += ` default ${d}`;
        sql = [`alter table ${q(op.table.name)} add column ${s};`];
        break;
      }
      case 'column.drop': sql = [`alter table ${q(op.table.name)} drop column ${q(op.column.name)};`]; break;
      case 'table.drop': sql = [`drop table ${q(op.table.name)};`]; break;
      case 'index.create': sql = [indexSql(op.table, op.index, notes)].filter(Boolean); break;
      default: throw new Error(`sqlite: unhandled op ${op.op}`);
    }
    blocks.push(block(op, sql, notes));
  }
  flush();
  const pre = rebuild.size ? ['pragma foreign_keys = off;'] : [];
  const post = rebuild.size ? ['pragma foreign_keys = on;'] : [];
  return { blocks, preamble: pre, postamble: post };
}

export const sqlite = {
  id: 'sqlite', label: 'SQLite', transactional: true,
  headerNotes: ['Needs SQLite 3.35 or newer (DROP COLUMN, RENAME COLUMN).'],
  render, quote: q,
};
