// Helpers shared by every dialect.

import { normalizeType } from '../types.js';
import { enumLabel } from '../model.js';

// Words that must be quoted as identifiers in at least one supported database.
const RESERVED = new Set(`all alter analyse analyze and any array as asc asymmetric authorization between
binary both by case cast check collate column concurrently constraint create cross current_date
current_role current_time current_timestamp current_user database default deferrable delete desc
distinct do drop else end except exists false fetch for foreign freeze from full grant group having
ilike in index initially inner insert intersect interval into is isnull join key keys lateral leading
left like limit localtime localtimestamp natural not notnull null offset on only or order outer
overlaps placing primary range rank read references returning right row rows select session_user
set similar some symmetric table tablesample then to trailing true union unique update user using
values variadic verbose when where window with`.split(/\s+/));

export function makeQuoter(open, close = open) {
  return (name) => {
    const n = String(name);
    if (/^[a-z_][a-z0-9_]*$/.test(n) && !RESERVED.has(n)) return n;
    return open + n.split(close).join(close + close) + close;
  };
}

export const sqlString = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** The enum a column type refers to (or null), and whether it is an array of it. */
export function enumOfType(schema, type) {
  const t = normalizeType(type);
  const isArray = /\[\]$/.test(t);
  const base = t.replace(/(\[\])+$/, '');
  const e = schema.enums.find((x) => enumLabel(x) === base) || null;
  return { enum: e, isArray };
}

/** Columns (with their table) whose type is the given enum. */
export function columnsUsingEnum(schema, e) {
  const out = [];
  const label = enumLabel(e);
  for (const t of schema.tables) {
    if (t.external) continue;
    for (const c of t.columns) {
      const base = normalizeType(c.type).replace(/(\[\])+$/, '');
      if (base === label) out.push({ table: t, column: c });
    }
  }
  return out;
}

/** Split a default like `'pending'::order_status` into its literal, or null. */
export function literalOf(def) {
  const d = String(def ?? '').trim();
  const m = d.match(/^('(?:[^']|'')*')(?:::[\w\s."[\]()]+)?$/);
  if (m) return { kind: 'string', sql: m[1] };
  if (/^-?\d+(\.\d+)?$/.test(d)) return { kind: 'number', sql: d };
  if (/^(true|false)$/i.test(d)) return { kind: 'bool', sql: d.toLowerCase() };
  if (/^null$/i.test(d)) return { kind: 'null', sql: 'null' };
  return null;
}

/** Default expressions every dialect recognises, keyed by a normalised form. */
export function knownDefault(def) {
  const d = String(def ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (['now()', 'current_timestamp', 'current_timestamp()', "timezone('utc'::text,now())", 'localtimestamp', 'clock_timestamp()'].includes(d)) return 'now';
  if (['current_date', 'current_date()'].includes(d)) return 'today';
  if (['gen_random_uuid()', 'uuid_generate_v4()', 'extensions.uuid_generate_v4()', 'uuid()'].includes(d)) return 'uuid';
  return null;
}

/** One block of output: a human description, its SQL and any notes. */
export const block = (op, sql, notes = []) => ({ text: op.text, severity: op.severity, sql, notes });

/** Bare table name for dialects without schemas, plus a note when a schema is dropped. */
export function flatName(t, notes) {
  if (t.schema && t.schema !== 'public') notes.push(`Schema "${t.schema}" dropped: this database has no schemas, so ${t.schema}.${t.name} becomes ${t.name}.`);
  return t.name;
}
