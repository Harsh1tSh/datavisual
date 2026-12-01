// Quick column syntax for fast typing on the canvas:
//   email text unique !          → text, unique, NOT NULL
//   price money = 0              → numeric(12,2) default 0
//   author_id -> users           → FK to users' key (type follows the key)
//   id pk                        → bigint identity primary key
//   name?                        → nullable;  name!  → required
// Anything not understood is reported, never dropped silently.

import { normalizeType, ALL_TYPES } from './types.js';

const ALIASES = {
  str: 'text', string: 'text', txt: 'text', int: 'integer', integer: 'integer', int4: 'integer', long: 'bigint', bigint: 'bigint', int8: 'bigint',
  small: 'smallint', bool: 'boolean', boolean: 'boolean', ts: 'timestamptz', timestamp: 'timestamptz', datetime: 'timestamptz', time: 'time',
  date: 'date', json: 'jsonb', jsonb: 'jsonb', money: 'numeric(12,2)', decimal: 'numeric(12,2)', float: 'double precision', double: 'double precision',
  uuid: 'uuid', id: 'uuid', email: 'text', url: 'text', bytes: 'bytea', blob: 'bytea', serial: 'serial',
};

// Type names made of several words, read as one token: character varying(20),
// timestamp with time zone, double precision…
const MULTI = String.raw`(?:character\s+varying|double\s+precision|bit\s+varying|(?:timestamp|time)(?:\(\d+\))?\s+with(?:out)?\s+time\s+zone)(?:\s*\([^)]*\))?(?:\[\])?`;

function tokens(text) {
  const out = [];
  const re = new RegExp(`${MULTI}|'(?:[^']|'')*'|"[^"]*"|[^\\s()]+(?:\\([^)]*\\))?(?:\\[\\])?|\\S`, 'gi');
  let m;
  while ((m = re.exec(text))) out.push(m[0]);
  return out;
}

const looksLikeType = (tok, enums) => {
  const t = tok.toLowerCase();
  if (ALIASES[t]) return true;
  const base = normalizeType(t).replace(/\(.*\)$/, '').replace(/(\[\])+$/, '');
  return ALL_TYPES.some((x) => x.replace(/\(.*\)$/, '') === base) || enums.includes(base)
    || /^(varchar|char|numeric|decimal|timestamp|timestamptz|time|vector|bit)\(/.test(t)
    || /^(text|integer|bigint|smallint|real|date|interval|inet|cidr|citext|bytea|double precision)(\[\])?$/.test(t);
};

/**
 * Returns { name, type?, pk?, unique?, nullable?, default?, ref?, unknown: [] }.
 * `ref` is a table name to resolve against the schema.
 */
// SQL words and values that are right without quotes.
const BARE_OK = /^(null|true|false|now|current_date|current_time|current_timestamp|current_user|session_user|localtime|localtimestamp)$/i;

export function parseQuickColumn(text, { enums = [] } = {}) {
  const toks = tokens(String(text || '').trim());
  const out = { name: '', unknown: [] };
  if (!toks.length) return out;
  let name = toks.shift();
  if (name.endsWith('!')) { out.nullable = false; name = name.slice(0, -1); }
  else if (name.endsWith('?')) { out.nullable = true; name = name.slice(0, -1); }
  out.name = name.replace(/^"|"$/g, '');

  for (let i = 0; i < toks.length; i++) {
    const raw = toks[i];
    const t = raw.toLowerCase();
    const next = toks[i + 1];
    if (t === 'pk' || t === 'primary' || (t === 'primary' && next?.toLowerCase() === 'key')) {
      out.pk = true; out.nullable = false;
      if (toks[i + 1]?.toLowerCase() === 'key') i++;
    } else if (t === 'uq' || t === 'unique') out.unique = true;
    else if (t === '!' || t === 'nn' || t === 'required' || t === 'req') out.nullable = false;
    else if (t === 'not' && next?.toLowerCase() === 'null') { out.nullable = false; i++; }
    else if (t === '?' || t === 'null' || t === 'optional' || t === 'opt') out.nullable = true;
    else if (t === '=' || t === 'default') { out.default = toks[i + 1] ?? ''; i++; }
    else if (raw.startsWith('=')) out.default = raw.slice(1);
    else if (t === '->' || t === 'ref' || t === 'references' || t === 'fk') { out.ref = toks[i + 1]; i++; }
    else if (raw.startsWith('->')) out.ref = raw.slice(2);
    else if (!out.type && looksLikeType(raw, enums)) out.type = ALIASES[t] || normalizeType(raw);
    else out.unknown.push(raw);
  }
  // Keep a schema: -> auth.users is auth.users, not a table called auth. Drop a (column).
  if (out.ref) out.ref = out.ref.replace(/\(.*$/, '');
  if (out.pk && !out.type) out.type = 'bigint';
  // A bare word as a text default is a value: = active means 'active'.
  const textual = !out.type || /^(text|varchar|char|citext)(\(|\[|$)/.test(out.type) || enums.includes(out.type);
  if (out.default && textual && /^[A-Za-z_]\w*$/.test(out.default) && !BARE_OK.test(out.default)) out.default = `'${out.default}'`;
  return out;
}

/** A plain name with no syntax: skip parsing so names like "first name" are not split by surprise. */
export const isQuick = (text) => /\s|[!?]$|->/.test(String(text).trim());
