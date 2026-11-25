// PostgreSQL rules (also used for Supabase). Lower-case keywords, as in Supabase's style guide.

import { makeQuoter, sqlString, enumOfType, columnsUsingEnum, block } from './common.js';
import { enumLabel } from '../model.js';
import { normalizeType } from '../types.js';
import { extensionFor } from '../pgtypes.js';

const q = makeQuoter('"');
const qt = (t) => `${q(t.schema || 'public')}.${q(t.name)}`;
const qe = (e) => `${q(e.schema || 'public')}.${q(e.name)}`;

function typeSql(schema, type) {
  const { enum: e, isArray } = enumOfType(schema, type);
  if (e) return qe(e) + (isArray ? '[]' : '');
  return normalizeType(type);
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

/** Rebuild an enum without some values: Postgres can't drop a value in place. */
function recreateEnum(ctx, e) {
  const label = qe(e);
  const old = `${q(e.schema || 'public')}.${q(`${e.name}__old`)}`;
  const users = columnsUsingEnum(ctx.prev, ctx.prev.enums.find((x) => x.id === e.id) || e);
  const sql = [`alter type ${label} rename to ${q(`${e.name}__old`)};`,
    `create type ${label} as enum (${e.values.map(sqlString).join(', ')});`];
  for (const { table, column } of users) {
    const arr = /\[\]$/.test(normalizeType(column.type)) ? '[]' : '';
    if (column.default) sql.push(`alter table ${qt(table)} alter column ${q(column.name)} drop default;`);
    sql.push(`alter table ${qt(table)} alter column ${q(column.name)} type ${label}${arr} using ${q(column.name)}::text${arr}::${label}${arr};`);
    if (column.default) sql.push(`alter table ${qt(table)} alter column ${q(column.name)} set default ${column.default};`);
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
  if (changes.identity && p.identity && !c.identity) sql.push(`${a} drop identity;`);
  if (changes.type) {
    if (hadDefault) sql.push(`${a} drop default;`);
    const ty = typeSql(ctx.next, c.type);
    sql.push(`${a} type ${ty} using ${q(c.name)}::${ty};`);
    if (wantDefault && !c.identity) sql.push(`${a} set default ${wantDefault};`);
  } else if (changes.default) {
    sql.push(wantDefault ? `${a} set default ${wantDefault};` : `${a} drop default;`);
  }
  if (changes.nullable) sql.push(`${a} ${c.nullable ? 'drop' : 'set'} not null;`);
  if (changes.identity && c.identity) {
    sql.push(p.identity ? `${a} set generated ${c.identity};` : `${a} add generated ${c.identity} as identity;`);
  }
  return sql;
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
    case 'enum.removeValue':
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
  for (const op of ops) {
    const sql = renderOp(op, ctx, seen);
    const notes = [];
    if (op.op === 'enum.removeValue' && sql.length) notes.push(`Rows that still use '${op.value}' make this fail. Update them first.`);
    if (sql.length || notes.length) blocks.push(block(op, sql, notes));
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
