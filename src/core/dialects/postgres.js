// PostgreSQL rules (also used for Supabase). Lower-case keywords, as in Supabase's style guide.

import { makeQuoter, sqlString, enumOfType, columnsUsingEnum, block, PG_RESERVED } from './common.js';
import { enumLabel } from '../model.js';
import { normalizeType } from '../types.js';
import { extensionFor } from '../pgtypes.js';

const q = makeQuoter('"', '"', PG_RESERVED);
const qt = (t) => `${q(t.schema || 'public')}.${q(t.name)}`;
const qe = (e) => `${q(e.schema || 'public')}.${q(e.name)}`;

function typeSql(schema, type) {
  const { enum: e, isArray } = enumOfType(schema, type);
  if (e) return qe(e) + (isArray ? '[]' : '');
  return normalizeType(type);
}

const SERIAL = { serial: 'integer', bigserial: 'bigint', smallserial: 'smallint' };
const isSerial = (type) => !!SERIAL[normalizeType(type)];
/** serial is shorthand that only CREATE and ADD COLUMN understand; ALTER needs the real type. */
const storageType = (schema, type) => SERIAL[normalizeType(type)] || typeSql(schema, type);

const INTS = /^(smallint|integer|bigint)$/;
const NUMS = /^(smallint|integer|bigint|numeric|real|double precision|money)(\(|$)/;
const TEXTS = /^(text|varchar|char|citext|name)(\(|$)/;
const TIMES = /^(timestamptz|timestamp|date)(\(|$)/;

/**
 * The USING expression for a type change. Postgres only has direct casts between related
 * types (numbers, text, dates, json); anything else (bigint → uuid, enum → enum) goes
 * through text, which works whenever the values themselves fit the new type.
 */
function castUsing(ctx, column, from, to, toSql) {
  const a = normalizeType(from);
  const b = normalizeType(to);
  const arr = (t) => /\[\]$/.test(t);
  const viaText = enumOfType(ctx.prev, from).enum || enumOfType(ctx.next, to).enum || arr(a) !== arr(b)
    || !((NUMS.test(a) && NUMS.test(b)) || TEXTS.test(a) || TEXTS.test(b) || (TIMES.test(a) && TIMES.test(b))
      || (/^jsonb?$/.test(a) && /^jsonb?$/.test(b)) || a.replace(/\(.*$/, '') === b.replace(/\(.*$/, ''));
  if (!viaText) return `${q(column)}::${toSql}`;
  return arr(b) && arr(a) ? `${q(column)}::text[]::${toSql}` : `${q(column)}::text::${toSql}`;
}

function columnDef(schema, c) {
  let s = `${q(c.name)} ${typeSql(schema, c.type)}`;
  if (c.identity) s += ` generated ${c.identity} as identity`;
  if (!c.nullable) s += ' not null';
  if (String(c.default ?? '').trim() && !c.identity) s += ` default ${c.default.trim()}`;
  return s;
}

const fkActions = (fk) => {
  let s = '';
  if (fk.onDelete && fk.onDelete !== 'no action') s += ` on delete ${fk.onDelete}`;
  if (fk.onUpdate && fk.onUpdate !== 'no action') s += ` on update ${fk.onUpdate}`;
  return s;
};

export function createTableSql(schema, t) {
  const lines = t.columns.map((c) => '  ' + columnDef(schema, c));
  const pk = t.columns.filter((c) => c.pk);
  if (pk.length) lines.push(`  constraint ${q(t.pkName)} primary key (${pk.map((c) => q(c.name)).join(', ')})`);
  for (const c of t.columns) if (c.unique) lines.push(`  constraint ${q(c.uniqueName)} unique (${q(c.name)})`);
  for (const k of t.checks || []) lines.push(`  constraint ${q(k.name)} check (${k.expr})`);
  return `create table ${qt(t)} (\n${lines.join(',\n')}\n);`;
}

/**
 * Rebuild an enum without some values: Postgres can't drop a value in place. It runs before
 * renames, so tables and columns are addressed by their previous names. Columns keep the
 * default they have now; a default that changes in this version is set later by its own
 * statement, never the old one re-applied.
 */
function recreateEnum(ctx, e) {
  const label = qe(e);
  const oldName = `${e.name}__old`.slice(0, 63);
  const old = `${q(e.schema || 'public')}.${q(oldName)}`;
  const prevEnum = ctx.prev.enums.find((x) => x.id === e.id) || e;
  const nextUsers = new Set(columnsUsingEnum(ctx.next, e).map((u) => u.column.id));
  // enum.rename has already run, so the type has its new name here.
  const sql = [`alter type ${qe(e)} rename to ${q(oldName)};`,
    `create type ${label} as enum (${e.values.map(sqlString).join(', ')});`];
  for (const { table, column } of columnsUsingEnum(ctx.prev, prevEnum)) {
    const nt = ctx.next.tables.find((x) => x.id === table.id);
    const nc = nt?.columns.find((x) => x.id === column.id);
    if (!nc) continue; // dropped earlier in this file
    const arr = /\[\]\s*$/.test(column.type) ? '[]' : '';
    const a = `alter table ${qt(table)} alter column ${q(column.name)}`;
    const had = String(column.default ?? '').trim();
    if (had) sql.push(`${a} drop default;`);
    if (nextUsers.has(column.id)) {
      sql.push(`${a} type ${label}${arr} using ${q(column.name)}::text${arr}::${label}${arr};`);
      if (had && had === String(nc.default ?? '').trim()) sql.push(`${a} set default ${had};`);
    } else {
      // Moving off this enum later in the file: hold the values as text until then.
      sql.push(`${a} type text${arr} using ${q(column.name)}::text${arr};`);
    }
  }
  sql.push(`drop type ${old};`);
  return sql;
}

function alterColumn(ctx, op) {
  const { table: t, from: p, to: c, changes } = op;
  const a = `alter table ${qt(t)} alter column ${q(c.name)}`;
  const sql = [];
  const hadDefault = String(p.default ?? '').trim();
  const wantDefault = String(c.default ?? '').trim();
  const toSerial = isSerial(c.type) && !isSerial(p.type);
  const fromSerial = isSerial(p.type) && !isSerial(c.type);
  const intType = INTS.test(storageType(ctx.next, c.type));
  // Identity only lives on integer columns: drop it before the type moves away.
  if (p.identity && (!c.identity || (changes.type && !intType))) sql.push(`${a} drop identity if exists;`);
  if (changes.type) {
    if (hadDefault || fromSerial) sql.push(`${a} drop default;`);
    const ty = storageType(ctx.next, c.type);
    // integer → serial keeps the storage type; everything else (also an enum replaced by a
    // new enum of the same name) needs the ALTER.
    const sameStorage = ty === storageType(ctx.prev, p.type) && !enumOfType(ctx.prev, p.type).enum && !enumOfType(ctx.next, c.type).enum;
    if (!sameStorage) sql.push(`${a} type ${ty} using ${castUsing(ctx, c.name, p.type, c.type, ty)};`);
    if (toSerial) {
      const seq = `${t.name}_${c.name}_seq`.slice(0, 63);
      const qs = `${q(t.schema || 'public')}.${q(seq)}`;
      sql.push(`create sequence if not exists ${qs} as ${ty} owned by ${qt(t)}.${q(c.name)};`,
        `${a} set default nextval(${sqlString(qs)});`,
        `select setval(${sqlString(qs)}, coalesce((select max(${q(c.name)}) from ${qt(t)}), 0) + 1, false);`);
      if (!changes.nullable && c.nullable) sql.push(`${a} set not null;`);
    } else if (wantDefault && !c.identity) sql.push(`${a} set default ${wantDefault};`);
  } else if (changes.default) {
    sql.push(wantDefault ? `${a} set default ${wantDefault};` : `${a} drop default;`);
  }
  if (changes.nullable) sql.push(`${a} ${c.nullable ? 'drop' : 'set'} not null;`);
  if (c.identity && intType && (changes.identity || (changes.type && p.identity))) {
    if (p.identity && !changes.type) sql.push(`${a} set generated ${c.identity};`);
    else if (!(p.identity && intType && changes.type && !changes.identity)) {
      // An identity column must be NOT NULL first, and can't keep another default.
      sql.push(`${a} set not null;`);
      if (wantDefault || hadDefault) sql.push(`${a} drop default;`);
      sql.push(`${a} add generated ${c.identity} as identity;`);
    }
  }
  return [...new Set(sql)];
}

function renderOp(op, ctx, seen) {
  switch (op.op) {
    case 'enum.create': return [`create type ${qe(op.enum)} as enum (${op.enum.values.map(sqlString).join(', ')});`];
    case 'enum.rename': {
      const out = [];
      if (op.from.name !== op.to.name) out.push(`alter type ${qe(op.from)} rename to ${q(op.to.name)};`);
      if ((op.from.schema || 'public') !== (op.to.schema || 'public')) out.push(`alter type ${q(op.from.schema)}.${q(op.to.name)} set schema ${q(op.to.schema)};`);
      return out;
    }
    case 'enum.addValue': {
      const pos = op.after ? ` after ${sqlString(op.after)}` : op.before ? ` before ${sqlString(op.before)}` : '';
      return [`alter type ${qe(op.enum)} add value if not exists ${sqlString(op.value)}${pos};`];
    }
    case 'enum.renameValue': return [`alter type ${qe(op.enum)} rename value ${sqlString(op.from)} to ${sqlString(op.to)};`];
    case 'enum.removeValue': case 'enum.reorder':
      if (seen.has(op.enum.id)) return [];
      seen.add(op.enum.id);
      return recreateEnum(ctx, op.enum);
    case 'enum.drop': return [`drop type ${qe(op.enum)};`];
    case 'fk.drop':
    case 'check.drop':
      return [`alter table ${qt(op.table)} drop constraint ${q(op.name || op.check.name)};`];
    case 'index.drop':
      return op.index.constraint
        ? [`alter table ${qt(op.table)} drop constraint ${q(op.index.name)};`]
        : [`drop index ${q(op.table.schema || 'public')}.${q(op.index.name)};`];
    case 'table.rename': {
      const out = [];
      if (op.from.name !== op.to.name) out.push(`alter table ${qt(op.from)} rename to ${q(op.to.name)};`);
      if ((op.from.schema || 'public') !== (op.to.schema || 'public')) out.push(`alter table ${q(op.from.schema || 'public')}.${q(op.to.name)} set schema ${q(op.to.schema)};`);
      return out;
    }
    case 'column.rename': return [`alter table ${qt(op.table)} rename column ${q(op.from.name)} to ${q(op.to.name)};`];
    case 'table.create': return [createTableSql(ctx.next, op.table)];
    case 'key.drop': return [`alter table ${qt(op.table)} drop constraint ${q(op.name)};`];
    case 'key.add':
      return op.kind === 'pk'
        ? [`alter table ${qt(op.table)} add constraint ${q(op.name)} primary key (${op.columns.map((c) => q(c.name)).join(', ')});`]
        : [`alter table ${qt(op.table)} add constraint ${q(op.name)} unique (${q(op.column.name)});`];
    case 'column.add': return [`alter table ${qt(op.table)} add column ${columnDef(ctx.next, op.column)};`];
    case 'column.alter': return alterColumn(ctx, op);
    case 'column.drop': return [`alter table ${qt(op.table)} drop column ${q(op.column.name)};`];
    case 'table.drop': return [`drop table ${qt(op.table)};`];
    case 'fk.add':
      return [`alter table ${qt(op.table)} add constraint ${q(op.fk.name)} foreign key (${q(op.column.name)}) references ${qt(op.ref)} (${q(op.refColumn.name)})${fkActions(op.fk)};`];
    case 'index.create':
      // Declared as a UNIQUE constraint: write it as one, so a later DROP CONSTRAINT works.
      if (op.index.constraint && op.index.unique && !op.index.where && !op.index.using) {
        return [`alter table ${qt(op.table)} add constraint ${q(op.index.name)} unique (${op.columns.map((c) => q(c.name)).join(', ')});`];
      }
      return [`create ${op.index.unique ? 'unique ' : ''}index ${q(op.index.name)} on ${qt(op.table)}${op.index.using ? ` using ${op.index.using}` : ''} (${op.columns.map((c) => q(c.name)).join(', ')})${op.index.where ? ` where ${op.index.where}` : ''};`];
    case 'check.add': return [`alter table ${qt(op.table)} add constraint ${q(op.check.name)} check (${op.check.expr});`];
    case 'comment.table': return [`comment on table ${qt(op.table)} is ${op.comment ? sqlString(op.comment) : 'null'};`];
    case 'comment.column': return [`comment on column ${qt(op.table)}.${q(op.column.name)} is ${op.comment ? sqlString(op.comment) : 'null'};`];
    case 'rls': return [`alter table ${qt(op.table)} ${op.enabled ? 'enable' : 'disable'} row level security;`];
    default: throw new Error(`postgres: unknown op ${op.op}`);
  }
}

function render(ops, ctx) {
  const seen = new Set();
  const blocks = [];
  // Text of everything this file sets as a default or check, to spot a new enum value that
  // is used in the same file.
  const used = ops.flatMap((o) => (o.op === 'table.create' ? o.table.columns.map((c) => c.default).concat((o.table.checks || []).map((k) => k.expr))
    : o.op === 'column.add' ? [o.column.default] : o.op === 'column.alter' ? [o.to.default] : o.op === 'check.add' ? [o.check.expr] : [])).join('\n');
  for (const op0 of ops) {
    let op = op0;
    const sql = renderOp(op, ctx, seen);
    const notes = [];
    if (op.op === 'enum.removeValue' && sql.length) notes.push(`Rows that still use '${op.value}' make this fail. Update them first.`);
    if (op.op === 'enum.addValue' && used.includes(sqlString(op.value))) {
      op = { ...op, severity: 'caution' };
      notes.push(`This file also uses '${op.value}'. Postgres can't use a new enum value in the transaction that adds it, and Supabase runs each file in one transaction: save this value in a version of its own first.`);
    }
    // A new enum value can't be used in the transaction that adds it.
    if (sql.length || notes.length) blocks.push({ ...block(op, sql, notes), outside: op.op === 'enum.addValue' });
  }
  // Extension types (vector, citext, PostGIS…) and default functions (uuid_generate_v4…)
  // need their extension before first use.
  const exts = new Map();
  for (const op of ops) {
    const cols = op.op === 'table.create' ? op.table.columns : op.op === 'column.add' ? [op.column]
      : op.op === 'column.alter' && (op.changes.type || op.changes.default) ? [op.to] : [];
    for (const c of cols) {
      const e = extensionFor(c.type);
      if (e) exts.set(e, 'a column type');
      const f = String(c.default || '').match(DEFAULT_FN);
      if (f) exts.set(FN_EXT[f[1].toLowerCase()], `${f[1].toLowerCase()}()`);
    }
  }
  const preamble = [...exts].sort(([a], [b]) => a.localeCompare(b)).map(([e, why]) => `-- ${e} provides ${why} used below
create extension if not exists ${/^[a-z_]+$/.test(e) ? e : `"${e}"`};`);
  // Tables and enums in a schema other than public need that schema to exist.
  const had = new Set([...ctx.prev.tables.filter((t) => !t.external), ...ctx.prev.enums].map((x) => x.schema || 'public'));
  const need = new Set();
  for (const op of ops) {
    const x = op.op === 'table.create' ? op.table : op.op === 'enum.create' ? op.enum : (op.op === 'table.rename' || op.op === 'enum.rename') ? op.to : null;
    const sch = x?.schema || 'public';
    if (x && sch !== 'public' && !had.has(sch)) need.add(sch);
  }
  for (const sch of [...need].sort()) preamble.push(`create schema if not exists ${q(sch)};`);
  return { blocks, preamble, postamble: [] };
}

// Functions used in column defaults that live in an extension, not in core Postgres.
const FN_EXT = {
  uuid_generate_v1: 'uuid-ossp', uuid_generate_v1mc: 'uuid-ossp', uuid_generate_v3: 'uuid-ossp',
  uuid_generate_v4: 'uuid-ossp', uuid_generate_v5: 'uuid-ossp', uuid_nil: 'uuid-ossp',
  gen_salt: 'pgcrypto', crypt: 'pgcrypto', digest: 'pgcrypto', hmac: 'pgcrypto', gen_random_bytes: 'pgcrypto',
};
const DEFAULT_FN = new RegExp(String.raw`\b(${Object.keys(FN_EXT).join('|')})\s*\(`, 'i');

export const postgres = {
  id: 'postgres', label: 'PostgreSQL', transactional: true,
  headerNotes: [], render, quote: q, enumLabel,
};

export const supabase = {
  ...postgres, id: 'supabase', label: 'Supabase',
  headerNotes: ['Put this file in supabase/migrations/ and run `supabase db push` (or `supabase migration up` locally).'],
};
