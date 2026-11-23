// Schema doctor: live checks with plain-words explanations and optional one-click fixes.

import { normalizeType } from './types.js';
import { tableLabel } from './model.js';

const SNAKE = /^[a-z_][a-z0-9_]*$/;
const RESERVED_HINT = new Set(['user', 'order', 'group', 'table', 'select', 'where', 'from', 'check', 'default', 'limit', 'offset', 'references', 'key', 'index', 'column', 'desc', 'asc']);
const pgLike = (d) => d === 'postgres' || d === 'supabase';

const baseType = (t) => normalizeType(t).replace(/^serial$/, 'integer').replace(/^bigserial$/, 'bigint').replace(/^smallserial$/, 'smallint');

/** Returns [{ id, level: 'warn'|'info', tableId, columnId?, text, why, fix? }]. */
export function lintSchema(schema, dialect = 'supabase') {
  const out = [];
  const add = (x) => out.push(x);
  const names = new Map();

  for (const t of schema.tables) {
    if (t.external) continue;
    const T = tableLabel(t);
    const key = `${t.schema}.${t.name}`;
    if (names.has(key)) add({ id: 'dup-table', level: 'warn', tableId: t.id, text: `Two tables are called ${T}`, why: 'The second CREATE TABLE would fail.' });
    names.set(key, t);

    if (!t.columns.some((c) => c.pk)) {
      add({ id: 'no-pk', level: 'warn', tableId: t.id, text: `${T} has no primary key`, why: 'Rows can’t be updated or referenced reliably, and Supabase’s table editor needs one to edit rows.', fix: 'add-pk' });
    }
    if (dialect === 'supabase' && t.schema === 'public' && !t.rls) {
      add({ id: 'rls-off', level: 'warn', tableId: t.id, text: `${T} has row level security off`, why: 'Supabase exposes public tables through its API; without RLS anyone with the anon key can read and write them.', fix: 'enable-rls' });
    }
    if (!SNAKE.test(t.name)) add({ id: 'naming', level: 'info', tableId: t.id, text: `${T} isn't snake_case`, why: 'Mixed case or spaces force quotes in every query.' });
    if (RESERVED_HINT.has(t.name)) add({ id: 'reserved', level: 'info', tableId: t.id, text: `${T} is an SQL keyword`, why: 'It must be quoted everywhere it is used. Plural names (users, orders) avoid this.' });

    const seen = new Set();
    for (const c of t.columns) {
      const C = `${T}.${c.name}`;
      if (seen.has(c.name)) add({ id: 'dup-column', level: 'warn', tableId: t.id, columnId: c.id, text: `${T} has two columns called ${c.name}`, why: 'CREATE TABLE would fail.' });
      seen.add(c.name);
      if (!SNAKE.test(c.name)) add({ id: 'naming', level: 'info', tableId: t.id, columnId: c.id, text: `${C} isn't snake_case`, why: 'Mixed case or spaces force quotes in every query.' });
      const ty = normalizeType(c.type);
      if (pgLike(dialect) && ty === 'json') add({ id: 'json', level: 'info', tableId: t.id, columnId: c.id, text: `${C} is json, not jsonb`, why: 'jsonb is faster to query and can be indexed; json only keeps key order and whitespace.', fix: 'use-jsonb' });
      if (pgLike(dialect) && /^timestamp(\(\d\))?$/.test(ty)) add({ id: 'tz', level: 'info', tableId: t.id, columnId: c.id, text: `${C} has no time zone`, why: 'timestamp without time zone silently depends on the server clock; timestamptz stores an exact instant.', fix: 'use-timestamptz' });
      if (/^(varchar|char)$/.test(ty) && dialect === 'mysql') add({ id: 'len', level: 'info', tableId: t.id, columnId: c.id, text: `${C} has no length`, why: 'MySQL requires a length for varchar; 255 will be used.' });

      if (c.fk) {
        const rt = schema.tables.find((x) => x.id === c.fk.tableId);
        const rc = rt?.columns.find((x) => x.id === c.fk.columnId);
        if (!rt || !rc) { add({ id: 'fk-broken', level: 'warn', tableId: t.id, columnId: c.id, text: `${C} points at a column that no longer exists`, why: 'The foreign key will be dropped.' }); continue; }
        if (baseType(c.type) !== baseType(rc.type)) add({ id: 'fk-type', level: 'warn', tableId: t.id, columnId: c.id, text: `${C} is ${c.type} but ${tableLabel(rt)}.${rc.name} is ${rc.type}`, why: 'Postgres refuses foreign keys between incompatible types, and mismatched types make joins slow.', fix: 'match-fk-type' });
        if (!rc.pk && !rc.unique) add({ id: 'fk-target', level: 'warn', tableId: t.id, columnId: c.id, text: `${C} references ${tableLabel(rt)}.${rc.name}, which isn't unique`, why: 'A foreign key must point at a primary key or unique column.' });
        const indexed = c.pk && t.columns.filter((x) => x.pk)[0]?.id === c.id
          || c.unique
          || t.indexes.some((i) => i.columnIds[0] === c.id);
        if (!indexed && dialect !== 'mysql') add({ id: 'fk-index', level: 'info', tableId: t.id, columnId: c.id, text: `${C} has no index`, why: 'Postgres and SQLite don’t index foreign keys for you. Joins and cascading deletes scan the whole table.', fix: 'add-fk-index' });
      }
    }
  }

  for (const e of schema.enums) {
    if (!e.values.length) add({ id: 'enum-empty', level: 'warn', text: `Enum ${e.name} has no values`, why: 'No row could ever be stored in a column of this type.' });
    if (new Set(e.values).size !== e.values.length) add({ id: 'enum-dup', level: 'warn', text: `Enum ${e.name} repeats a value`, why: 'CREATE TYPE would fail.' });
  }
  return out;
}
