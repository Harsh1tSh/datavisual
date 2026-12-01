// Postgres type catalogue, aliases and colour families.

import { PG_TYPES } from './pgtypes.js';

export const TYPE_GROUPS = [...new Set(PG_TYPES.map((t) => t.group))]
  .map((label) => ({ label, types: PG_TYPES.filter((t) => t.group === label).map((t) => t.example || t.name) }));

export const ALL_TYPES = [...new Set(PG_TYPES.map((t) => t.example || t.name)), 'text[]', 'uuid[]'];

// Long catalog spellings → the short form the editor and generator use.
const ALIASES = [
  [/^timestamp(\(\d+\))? with time zone$/, (m) => `timestamptz${m[1] || ''}`],
  [/^timestamp(\(\d+\))? without time zone$/, (m) => `timestamp${m[1] || ''}`],
  [/^time(\(\d+\))? with time zone$/, (m) => `timetz${m[1] || ''}`],
  [/^time(\(\d+\))? without time zone$/, (m) => `time${m[1] || ''}`],
  [/^character varying(\(\d+\))?$/, (m) => `varchar${m[1] || ''}`],
  [/^character(\(\d+\))?$/, (m) => `char${m[1] || ''}`],
  [/^(int4|int)$/, () => 'integer'],
  [/^int8$/, () => 'bigint'],
  [/^int2$/, () => 'smallint'],
  [/^bool$/, () => 'boolean'],
  [/^float8$/, () => 'double precision'],
  [/^float4$/, () => 'real'],
  [/^decimal(\(.*\))?$/, (m) => `numeric${m[1] || ''}`],
  [/^serial4$/, () => 'serial'],
  [/^serial8$/, () => 'bigserial'],
  [/^serial2$/, () => 'smallserial'],
  [/^varbit(\(\d+\))?$/, (m) => `bit varying${m[1] || ''}`],
  [/^bpchar(\(\d+\))?$/, (m) => `char${m[1] || ''}`],
];

/** Canonical spelling of a type: lower case, single spaces, short aliases. */
const known = new Map(); // the same few type names are normalised thousands of times per diff
export function normalizeType(raw) {
  const key = String(raw ?? '');
  let hit = known.get(key);
  if (hit === undefined) {
    hit = normalizeTypeUncached(key);
    if (known.size > 5000) known.clear();
    known.set(key, hit);
  }
  return hit;
}

function normalizeTypeUncached(raw) {
  let t = String(raw || '').trim().replace(/\s+/g, ' ');
  let arr = '';
  while (t.endsWith('[]')) { arr += '[]'; t = t.slice(0, -2).trim(); }
  t = t.replace(/\s*\(\s*/g, '(').replace(/\s*,\s*/g, ',').replace(/\s*\)/g, ')');
  // Keep quoted / mixed-case user type names as written; lower-case the rest.
  if (!/"/.test(t)) t = t.toLowerCase();
  t = t.replace(/^public\./, '');
  for (const [re, fn] of ALIASES) {
    const m = t.match(re);
    if (m) { t = fn(m); break; }
  }
  return t + arr;
}

const FAMILY_RULES = [
  ['id', /^(uuid|serial|bigserial|smallserial)$/],
  ['text', /^(text|varchar|char|citext|name|tsvector|tsquery|ltree)/],
  ['number', /^(integer|smallint|bigint|numeric|real|double precision|money|int4range|int8range|numrange)/],
  ['time', /^(timestamptz|timestamp|date|time|timetz|interval|daterange|tsrange|tstzrange)/],
  ['bool', /^(boolean|bit)/],
  ['json', /^(jsonb?|xml|hstore|vector)/],
];

/** Colour family for a type: id | text | number | time | bool | json | enum | other. */
export function typeFamily(type, enumNames = []) {
  const base = normalizeType(type).replace(/(\[\])+$/, '');
  if (enumNames.includes(base)) return 'enum';
  for (const [fam, re] of FAMILY_RULES) if (re.test(base)) return fam;
  return 'other';
}

export const isArrayType = (t) => /\[\]$/.test(String(t).trim());
