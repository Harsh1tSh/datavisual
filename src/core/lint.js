// Schema doctor: live checks with plain-words explanations and optional one-click fixes.
// Levels: 'error' = the generated SQL can't run, so saving is blocked; 'warn' = should fix;
// 'info' = worth a look.

import { normalizeType } from './types.js';
import { tableLabel, enumLabel } from './model.js';
import { PG_TYPES } from './pgtypes.js';
import { withNames } from './names.js';

const SNAKE = /^[a-z_][a-z0-9_]*$/;
const RESERVED_HINT = new Set(['user', 'order', 'group', 'table', 'select', 'where', 'from', 'check', 'default', 'limit', 'offset', 'references', 'key', 'index', 'column', 'desc', 'asc']);
const pgLike = (d) => d === 'postgres' || d === 'supabase';

const baseType = (t) => normalizeType(t).replace(/^serial$/, 'integer').replace(/^bigserial$/, 'bigint').replace(/^smallserial$/, 'smallint');

// Every type the generator understands: Postgres's, plus MySQL / SQLite spellings that
// imports keep.
const KNOWN = new Set([...PG_TYPES.map((t) => t.name), 'decimal', 'character', 'character varying', 'name', 'oid',
  'tinyint', 'mediumint', 'int', 'datetime', 'year', 'tinytext', 'mediumtext', 'longtext', 'blob', 'tinyblob', 'mediumblob',
  'longblob', 'double', 'float', 'binary', 'varbinary', 'set', 'enum', 'regclass', 'regtype', 'txid_snapshot', 'pg_lsn']);
const typeBase = (t) => normalizeType(t).replace(/(\[\])+$/, '').replace(/\s*\(.*\)$/, '').replace(/ unsigned$/, '').trim();

const FAMILY = (t) => {
  const b = baseType(t).replace(/\(.*$/, '');
  if (/^(smallint|integer|bigint|tinyint|mediumint|int)$/.test(b)) return 'int';
  if (/^(text|varchar|char|citext)$/.test(b)) return 'text';
  return b;
};

// Words that are SQL values or functions, not text someone forgot to quote.
const BARE_OK = /^(null|true|false|current_date|current_time|current_timestamp|current_user|session_user|user|localtime|localtimestamp|current_role|current_schema|default)$/i;

/** Returns [{ id, level: 'error'|'warn'|'info', tableId, columnId?, text, why, fix? }]. */
export function lintSchema(schema, dialect = 'supabase') {
  const out = [];
  const add = (x) => out.push(x);
  const names = new Map();
  const cut63 = new Map();
  const enums = new Set(schema.enums.map(enumLabel));
  const pg = pgLike(dialect);

  for (const t of schema.tables) {
    if (t.external) continue;
    const T = tableLabel(t) || '(unnamed)';
    const key = `${t.schema}.${t.name}`;
    if (!String(t.name || '').trim()) add({ id: 'empty-name', level: 'error', tableId: t.id, text: 'A table has no name', why: 'CREATE TABLE needs a name.' });
    else if (names.has(key)) add({ id: 'dup-table', level: 'error', tableId: t.id, text: `Two tables are called ${T}`, why: 'The second CREATE TABLE would fail.' });
    else if (pg && t.name.length > 63 && cut63.has(`${t.schema}.${t.name.slice(0, 63)}`)) add({ id: 'name-cut', level: 'error', tableId: t.id, text: `${T} and another table share their first 63 characters`, why: 'Postgres cuts names at 63 characters, so both become the same table.' });
    names.set(key, t);
    cut63.set(`${t.schema}.${t.name.slice(0, 63)}`, t);
    if (pg && t.name.length > 63) add({ id: 'name-long', level: 'warn', tableId: t.id, text: `${T} is longer than 63 characters`, why: 'Postgres silently cuts it to 63, so the name in the database differs from the design.' });
    if (pg && enums.has(tableLabel(t))) add({ id: 'enum-table-name', level: 'error', tableId: t.id, text: `${T} has the same name as an enum`, why: 'Postgres makes a type for every table, so the table and the enum would clash.' });

    if (!t.columns.length) add({ id: 'no-columns', level: 'error', tableId: t.id, text: `${T} has no columns`, why: 'MySQL and SQLite refuse a table without columns.' });
    else if (!t.columns.some((c) => c.pk)) {
      add({ id: 'no-pk', level: 'warn', tableId: t.id, text: `${T} has no primary key`, why: 'Rows can’t be updated or referenced reliably, and Supabase’s table editor needs one to edit rows.', fix: 'add-pk' });
    }
    if (pg && t.columns.length > 1600) add({ id: 'too-many-columns', level: 'error', tableId: t.id, text: `${T} has ${t.columns.length} columns`, why: 'Postgres allows at most 1,600 columns in a table.' });
    if (dialect === 'supabase' && t.schema === 'public' && !t.rls) {
      add({ id: 'rls-off', level: 'warn', tableId: t.id, text: `${T} has row level security off`, why: 'Supabase exposes public tables through its API; without RLS anyone with the anon key can read and write them.', fix: 'enable-rls' });
    }
    if (t.name && !SNAKE.test(t.name)) add({ id: 'naming', level: 'info', tableId: t.id, text: `${T} isn't snake_case`, why: 'Mixed case or spaces force quotes in every query.' });
    if (RESERVED_HINT.has(t.name)) add({ id: 'reserved', level: 'info', tableId: t.id, text: `${T} is an SQL keyword`, why: 'It must be quoted everywhere it is used. Plural names (users, orders) avoid this.' });

    const seen = new Set();
    const autos = t.columns.filter((c) => c.identity || /serial$/.test(normalizeType(c.type)));
    if (autos.length > 1) add({ id: 'two-autos', level: dialect === 'mysql' ? 'error' : 'warn', tableId: t.id, text: `${T} has ${autos.length} auto-numbered columns`, why: 'MySQL allows only one auto-increment column per table.' });
    for (const c of t.columns) {
      const C = `${T}.${c.name}`;
      if (!String(c.name || '').trim()) { add({ id: 'empty-name', level: 'error', tableId: t.id, columnId: c.id, text: `A column of ${T} has no name`, why: 'Every column needs a name.' }); continue; }
      if (seen.has(c.name)) add({ id: 'dup-column', level: 'error', tableId: t.id, columnId: c.id, text: `${T} has two columns called ${c.name}`, why: 'CREATE TABLE would fail.' });
      seen.add(c.name);
      if (!SNAKE.test(c.name)) add({ id: 'naming', level: 'info', tableId: t.id, columnId: c.id, text: `${C} isn't snake_case`, why: 'Mixed case or spaces force quotes in every query.' });
      const ty = normalizeType(c.type);
      const tb = typeBase(c.type);
      const isEnum = enums.has(tb) || [...enums].some((e) => e.toLowerCase() === tb.toLowerCase());
      if (!ty) add({ id: 'no-type', level: 'error', tableId: t.id, columnId: c.id, text: `${C} has no type`, why: 'Every column needs a type.' });
      else if (!isEnum && !KNOWN.has(tb)) add({ id: 'unknown-type', level: 'error', tableId: t.id, columnId: c.id, text: `${C} has an unknown type: ${c.type}`, why: 'No database knows this type, so CREATE TABLE fails. Check the spelling, or define it as an enum.' });
      const size = ty.match(/^(varchar|char|bit|bit varying)\((\d+)\)/);
      if (size && Number(size[2]) < 1) add({ id: 'bad-size', level: 'error', tableId: t.id, columnId: c.id, text: `${C} is ${ty}`, why: 'A length must be at least 1.' });
      const num = ty.match(/^numeric\((\d+)(?:,(-?\d+))?\)/);
      if (num && (Number(num[1]) < 1 || Number(num[1]) > 1000)) add({ id: 'bad-size', level: 'error', tableId: t.id, columnId: c.id, text: `${C} is ${ty}`, why: 'numeric allows 1 to 1,000 digits (MySQL decimal: 65).' });
      else if (num && dialect === 'mysql' && Number(num[1]) > 65) add({ id: 'bad-size', level: 'error', tableId: t.id, columnId: c.id, text: `${C} is ${ty}`, why: 'MySQL decimal allows at most 65 digits.' });
      if (c.identity && !/^(smallint|integer|bigint)$/.test(baseType(c.type))) add({ id: 'identity-type', level: 'error', tableId: t.id, columnId: c.id, text: `${C} is an identity column of type ${c.type}`, why: 'Only smallint, integer and bigint columns can number themselves.', fix: 'no-identity' });
      if (c.identity && c.default) add({ id: 'identity-default', level: 'warn', tableId: t.id, columnId: c.id, text: `${C} has both identity and a default`, why: 'An identity column makes its own values; the default is ignored.' });
      // A bare word as a text default is almost always a value someone forgot to quote.
      const d = String(c.default ?? '').trim();
      if (d && (FAMILY(c.type) === 'text' || isEnum) && /^[A-Za-z_][\w]*$/.test(d) && !BARE_OK.test(d)) {
        add({ id: 'unquoted-default', level: 'error', tableId: t.id, columnId: c.id, text: `${C} defaults to ${d} without quotes`, why: `Unquoted, ${d} is read as a column or function name, so the table can’t be created. As text it is '${d}'.`, fix: 'quote-default' });
      }
      if (isEnum && /^'.*'(::.*)?$/.test(d)) {
        const e = schema.enums.find((x) => enumLabel(x) === tb || enumLabel(x).toLowerCase() === tb.toLowerCase());
        const v = d.replace(/^'|'(::.*)?$/g, '').replace(/''/g, "'");
        if (e && !e.values.includes(v)) add({ id: 'enum-default', level: 'error', tableId: t.id, columnId: c.id, text: `${C} defaults to '${v}', which isn’t a value of ${enumLabel(e)}`, why: 'The default must be one of the enum’s values.' });
      }
      if (/^(varchar|char)$/.test(ty) && dialect === 'mysql') add({ id: 'len', level: 'info', tableId: t.id, columnId: c.id, text: `${C} has no length`, why: 'MySQL requires a length for varchar; 255 will be used.' });
      if (dialect === 'mysql' && (c.pk || c.unique) && (/\[\]$/.test(ty) || /^jsonb?$/.test(ty))) add({ id: 'mysql-key-json', level: 'error', tableId: t.id, columnId: c.id, text: `${C} is a key, but becomes JSON in MySQL`, why: 'MySQL can’t index a JSON column.' });

      if (c.fk) lintFk(schema, t, c, C, dialect, add);
      else if (pg && ty === 'json') add({ id: 'json', level: 'info', tableId: t.id, columnId: c.id, text: `${C} is json, not jsonb`, why: 'jsonb is faster to query and can be indexed; json only keeps key order and whitespace.', fix: 'use-jsonb' });
      if (c.fk && pg && ty === 'json') add({ id: 'json', level: 'info', tableId: t.id, columnId: c.id, text: `${C} is json, not jsonb`, why: 'jsonb is faster to query and can be indexed.', fix: 'use-jsonb' });
      if (pg && /^timestamp(\(\d\))?$/.test(ty)) add({ id: 'tz', level: 'info', tableId: t.id, columnId: c.id, text: `${C} has no time zone`, why: 'timestamp without time zone silently depends on the server clock; timestamptz stores an exact instant.', fix: 'use-timestamptz' });
    }
  }

  lintRequiredCycles(schema, add);
  if (pg) lintRelationNames(schema, add);

  for (const e of schema.enums) {
    if (!e.values.length) add({ id: 'enum-empty', level: 'error', text: `Enum ${e.name} has no values`, why: 'No row could ever be stored in it, and MySQL refuses an empty ENUM.' });
    if (new Set(e.values).size !== e.values.length) add({ id: 'enum-dup', level: 'error', text: `Enum ${e.name} repeats a value`, why: 'CREATE TYPE would fail.' });
    if (e.values.some((v) => v === '')) add({ id: 'enum-blank', level: 'warn', text: `Enum ${e.name} has an empty value`, why: 'An empty string is easy to store by mistake and hard to tell apart from no value.' });
  }
  return out;
}

function lintFk(schema, t, c, C, dialect, add) {
  const rt = schema.tables.find((x) => x.id === c.fk.tableId);
  const rc = rt?.columns.find((x) => x.id === c.fk.columnId);
  if (!rt || !rc) { add({ id: 'fk-broken', level: 'warn', tableId: t.id, columnId: c.id, text: `${C} points at a column that no longer exists`, why: 'The link is left out of the migration until it points somewhere.' }); return; }
  const R = `${tableLabel(rt)}.${rc.name}`;
  if (baseType(c.type) !== baseType(rc.type)) {
    const hard = FAMILY(c.type) !== FAMILY(rc.type) || dialect === 'mysql';
    add({ id: 'fk-type', level: hard ? 'error' : 'warn', tableId: t.id, columnId: c.id, text: `${C} is ${c.type} but ${R} is ${rc.type}`, why: hard ? 'The database refuses a foreign key between these types.' : 'Mismatched types make joins slow, and MySQL refuses them.', fix: 'match-fk-type' });
  }
  const pkCols = rt.columns.filter((x) => x.pk);
  const uniqueIx = rt.indexes.some((i) => i.unique && !i.where && i.columnIds.length === 1 && i.columnIds[0] === rc.id);
  if (rc.pk && pkCols.length > 1 && !rc.unique && !uniqueIx) {
    add({ id: 'fk-half-key', level: 'error', tableId: t.id, columnId: c.id, text: `${C} points at ${R}, only one column of ${tableLabel(rt)}’s two-column key`, why: 'A foreign key must point at a whole primary key or a unique column. Make the target unique, or point at a different column.' });
  } else if (!rc.pk && !rc.unique && !uniqueIx) {
    add({ id: 'fk-target', level: 'error', tableId: t.id, columnId: c.id, text: `${C} references ${R}, which isn't unique`, why: 'A foreign key must point at a primary key or unique column. If you just moved or removed a key, point this link at the new key.' });
  }
  const setNull = [c.fk.onDelete, c.fk.onUpdate].includes('set null');
  if (setNull && (c.pk || !c.nullable)) {
    add({ id: 'set-null-required', level: 'error', tableId: t.id, columnId: c.id, text: `${C} is set to NULL when ${tableLabel(rt)} rows go, but it can’t be empty`, why: c.pk ? 'A primary key column can never be NULL, so the delete would fail.' : 'The column is required, so deleting the row it points at fails. Use cascade, or let the column be empty.', fix: c.pk ? 'no-set-null' : 'no-set-null' });
  }
  const indexed = c.pk && t.columns.filter((x) => x.pk)[0]?.id === c.id || c.unique || t.indexes.some((i) => i.columnIds[0] === c.id);
  if (!indexed && dialect !== 'mysql') add({ id: 'fk-index', level: 'info', tableId: t.id, columnId: c.id, text: `${C} has no index`, why: 'Postgres and SQLite don’t index foreign keys for you. Joins and cascading deletes scan the whole table.', fix: 'add-fk-index' });
}

/**
 * Postgres keeps tables and the indexes behind keys in one namespace per schema: a table
 * called a_pkey can't sit next to table a's primary key a_pkey.
 */
function lintRelationNames(schema, add) {
  // Cheap first pass: only a table whose name ends like a key or index name can clash.
  const suspicious = schema.tables.some((t) => !t.external && /_(pkey|key|idx|fkey)\d*$/.test(t.name))
    || schema.tables.some((t) => [t.pkName, ...t.indexes.map((i) => i.name), ...t.columns.map((c) => c.uniqueName)].some((n) => n && schema.tables.some((o) => o.name === n)));
  if (!suspicious) return;
  const named = withNames(schema);
  const owners = new Map();
  for (const t of named.tables) {
    if (t.external) continue;
    const at = (n, what) => owners.set(`${t.schema || 'public'}.${n}`, what);
    if (t.pkName && t.columns.some((c) => c.pk)) at(t.pkName, `the primary key of ${tableLabel(t)}`);
    for (const c of t.columns) if (c.unique && c.uniqueName) at(c.uniqueName, `the unique key on ${tableLabel(t)}.${c.name}`);
    for (const i of t.indexes) if (i.name) at(i.name, `index ${i.name}`);
  }
  for (const t of named.tables) {
    if (t.external) continue;
    const owner = owners.get(`${t.schema || 'public'}.${t.name}`);
    if (owner) add({ id: 'name-taken', level: 'error', tableId: t.id, text: `${tableLabel(t)} has the name of ${owner}`, why: 'Postgres keeps tables and indexes in one namespace, so CREATE TABLE fails. Pick another name.' });
  }
}

/** Tables that require each other (NOT NULL links both ways): neither can get a first row. */
function lintRequiredCycles(schema, add) {
  const edges = new Map();
  for (const t of schema.tables) {
    if (t.external) continue;
    for (const c of t.columns) if (c.fk && !c.nullable && c.fk.tableId !== t.id) (edges.get(t.id) || edges.set(t.id, new Set()).get(t.id)).add(c.fk.tableId);
  }
  const reported = new Set();
  for (const [a, outs] of edges) {
    for (const b of outs) {
      if (!edges.get(b)?.has(a) || reported.has([a, b].sort().join())) continue;
      reported.add([a, b].sort().join());
      const A = schema.tables.find((x) => x.id === a), B = schema.tables.find((x) => x.id === b);
      add({ id: 'required-cycle', level: 'warn', tableId: a, text: `${tableLabel(A)} and ${tableLabel(B)} each require a row of the other`, why: 'Neither table can get its first row. Let one of the two links be empty.' });
    }
  }
}
