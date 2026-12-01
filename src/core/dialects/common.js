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

// Postgres keywords that can't be a table or column name without quotes.
export const PG_RESERVED = new Set([...RESERVED, 'collation', 'current_catalog', 'current_schema', 'system_user']);

// MySQL 8 and MariaDB reserved words (both lists merged).
export const MYSQL_RESERVED = new Set([...RESERVED, ...`accessible add all alter analyze and as asc asensitive before between bigint binary blob
both by call cascade case change char character check collate column condition constraint continue convert create
cross cube cume_dist current_date current_role current_time current_timestamp current_user cursor database databases
day_hour day_microsecond day_minute day_second dec decimal declare default delayed delete delete_domain_id dense_rank
desc describe deterministic distinct distinctrow div do_domain_ids double drop dual each else elseif empty enclosed
escaped except exists exit explain false fetch first_value float float4 float8 for force foreign from fulltext function
general generated get grant group grouping groups having high_priority hour_microsecond hour_minute hour_second if
ignore ignore_domain_ids ignore_server_ids in index infile inner inout insensitive insert int int1 int2 int3 int4 int8
integer intersect interval into io_after_gtids io_before_gtids is iterate join json_table key keys kill lag last_value
lateral lead leading leave left like limit linear lines load localtime localtimestamp lock long longblob longtext loop
low_priority master_bind master_heartbeat_period master_ssl_verify_server_cert match maxvalue mediumblob mediumint
mediumtext middleint minute_microsecond minute_second mod modifies natural not no_write_to_binlog nth_value ntile null
numeric of offset on optimize optimizer_costs option optionally or order out outer outfile over page_checksum
parse_vcol_expr partition percent_rank position precision primary procedure purge range rank read read_write reads
real recursive ref_system_id references regexp release rename repeat replace require resignal restrict return
returning revoke right rlike row row_number rows schema schemas second_microsecond select sensitive separator set show
signal slow smallint spatial specific sql sql_big_result sql_calc_found_rows sql_small_result sqlexception sqlstate
sqlwarning ssl starting stats_auto_recalc stats_persistent stats_sample_pages stored straight_join system table
terminated then tinyblob tinyint tinytext to trailing trigger true undo union unique unlock unsigned update usage use
using utc_date utc_time utc_timestamp values varbinary varchar varcharacter varying virtual when where while window with
write xor year_month zerofill`.split(/\s+/)]);

// Every SQLite keyword (sqlite.org/lang_keywords.html): quoting them all is always safe.
export const SQLITE_RESERVED = new Set([...RESERVED, ...`abort action add after all alter always analyze and as asc
attach autoincrement before begin between by cascade case cast check collate column commit conflict constraint create
cross current current_date current_time current_timestamp database default deferrable deferred delete desc detach
distinct do drop each else end escape except exclude exclusive exists explain fail filter first following for foreign
from full generated glob group groups having if ignore immediate in index indexed initially inner insert instead
intersect into is isnull join key last left like limit match materialized natural no not nothing notnull null nulls of
offset on or order others outer over partition plan pragma preceding primary query raise range recursive references
regexp reindex release rename replace restrict returning right rollback row rows savepoint select set table temp
temporary then ties to transaction trigger unbounded union unique update using vacuum values view virtual when where
window with without`.split(/\s+/)]);

export function makeQuoter(open, close = open, reserved = RESERVED) {
  return (name) => {
    const n = String(name);
    if (/^[a-z_][a-z0-9_]*$/.test(n) && !reserved.has(n)) return n;
    return open + n.split(close).join(close + close) + close;
  };
}

export const sqlString = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** MySQL reads backslashes in strings as escapes, so they are doubled too. */
export const mysqlString = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;

/** A comment's text on one line: a line break would end the comment and start SQL. */
// Every line break JavaScript or a database might honour: CR, LF, VT, FF, NEL, LS, PS.
const BREAKS = new RegExp(`[${[0x0d, 0x0a, 0x0b, 0x0c, 0x85, 0x2028, 0x2029].map((n) => String.fromCharCode(n)).join('')}]+`, 'g');
export const oneLine = (s) => String(s ?? '').replace(BREAKS, ' ');

/** The enum a type names, if any: exact spelling first, then ignoring case. */
function findEnum(schema, type) {
  const raw = String(type || '').trim().replace(/^public\./, '').replace(/(\s*\[\])+$/, '').trim();
  const base = normalizeType(type).replace(/(\[\])+$/, '');
  return schema.enums.find((x) => enumLabel(x) === raw)
    || schema.enums.find((x) => enumLabel(x) === base)
    || schema.enums.find((x) => enumLabel(x).toLowerCase() === base.toLowerCase())
    || null;
}

/** The enum a column type refers to (or null), and whether it is an array of it. */
export function enumOfType(schema, type) {
  const isArray = /\[\]\s*$/.test(String(type || ''));
  return { enum: findEnum(schema, type), isArray };
}

/** Columns (with their table) whose type is the given enum. */
export function columnsUsingEnum(schema, e) {
  const out = [];
  for (const t of schema.tables) {
    if (t.external) continue;
    for (const c of t.columns) {
      const f = findEnum(schema, c.type);
      if (f && f.id === e.id) out.push({ table: t, column: c });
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
