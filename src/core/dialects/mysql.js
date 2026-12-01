// MySQL 8 / MariaDB 10.5+ rules. No schemas, inline ENUM types, MODIFY COLUMN with the full
// definition, and DDL that is NOT transactional (a failed file can stop halfway).

import { makeQuoter, mysqlString as sqlString, enumOfType, columnsUsingEnum, literalOf, knownDefault, block, MYSQL_RESERVED } from './common.js';
import { normalizeType } from '../types.js';

const q = makeQuoter('`', '`', MYSQL_RESERVED);

/** Columns that MySQL must index, so TEXT can't be used for them. */
function keyedColumnIds(schema) {
  const ids = new Set();
  for (const t of schema.tables) {
    for (const c of t.columns) {
      if (c.pk || c.unique || c.fk) ids.add(c.id);
      if (c.fk) ids.add(c.fk.columnId);
    }
    for (const i of t.indexes) i.columnIds.forEach((id) => ids.add(id));
  }
  return ids;
}

export function mapType(ctx, c, notes) {
  const { enum: e, isArray } = enumOfType(ctx.next, c.type);
  const t = normalizeType(c.type);
  if (isArray) { notes.push(`${c.name}: arrays become JSON in MySQL.`); return 'json'; }
  if (e) return `enum(${e.values.map(sqlString).join(', ')})`;
  const keyed = ctx.keyed.has(c.id);
  let m;
  if (t === 'uuid') return 'char(36)';
  if (t === 'text' || t === 'citext') {
    if (keyed) { notes.push(`${c.name}: text is keyed, so it becomes varchar(255) (MySQL can't index TEXT fully).`); return 'varchar(255)'; }
    return 'text';
  }
  if (/^(varchar|char)(\(\d+\))?$/.test(t)) return t.includes('(') ? t : `${t}(255)`;
  if (t === 'integer' || t === 'serial') return 'int';
  if (t === 'bigint' || t === 'bigserial') return 'bigint';
  if (t === 'smallint' || t === 'smallserial') return 'smallint';
  if (t === 'serial' || t === 'bigserial' || t === 'smallserial') return 'int';
  if ((m = t.match(/^numeric(\(.+\))?$/))) {
    if (!m[1]) notes.push(`${c.name}: numeric without precision becomes decimal(38,10).`);
    return `decimal${m[1] || '(38,10)'}`;
  }
  if (t === 'real') return 'float';
  if (t === 'double precision') return 'double';
  if (t === 'boolean') return 'boolean';
  if ((m = t.match(/^timestamptz(\((\d)\))?$|^timestamp(\((\d)\))?$/))) return `datetime(${m[2] || m[4] || 6})`;
  if (t === 'date') return 'date';
  if (/^timetz|^time/.test(t)) return 'time';
  if (t === 'json' || t === 'jsonb') return 'json';
  if (t === 'bytea') return 'longblob';
  if (t === 'inet' || t === 'cidr') return 'varchar(45)';
  if (t === 'interval') { notes.push(`${c.name}: interval has no MySQL type; stored as varchar(64).`); return 'varchar(64)'; }
  if (t === 'money') return 'decimal(19,4)';
  if (t === 'macaddr' || t === 'macaddr8') return 'varchar(23)';
  if (t === 'xml' || t === 'tsvector' || t === 'tsquery' || t === 'ltree') { notes.push(`${c.name}: ${t} stored as text in MySQL.`); return 'text'; }
  if (['point', 'polygon', 'geometry'].includes(t)) return t;
  if (t === 'geography') { notes.push(`${c.name}: geography becomes MySQL geometry (SRID not set).`); return 'geometry'; }
  if ((m = t.match(/^bit(\(\d+\))?$/))) return `bit${m[1] || '(1)'}`;
  if ((m = t.match(/^bit varying\((\d+)\)$/))) return `varbinary(${Math.ceil(Number(m[1]) / 8)})`;
  if (/range$/.test(t)) { notes.push(`${c.name}: MySQL has no range types; stored as json [lower, upper].`); return 'json'; }
  notes.push(`${c.name}: type ${t} has no MySQL mapping; stored as json.`);
  return 'json';
}

function mapDefault(c, type, notes) {
  const d = String(c.default ?? '').trim();
  if (!d || c.identity) return '';
  const k = knownDefault(d);
  const prec = (type.match(/^datetime\((\d)\)/) || [])[1];
  if (k === 'now') return prec ? `current_timestamp(${prec})` : 'current_timestamp';
  if (k === 'today') return '(curdate())';
  if (k === 'uuid') return '(uuid())';
  const lit = literalOf(d);
  const needsParens = /^(text|json|longblob)/.test(type);
  // Postgres keeps backslashes in strings as they are; MySQL reads them as escapes.
  if (lit?.kind === 'string') lit.sql = lit.sql.replace(/\\/g, '\\\\');
  if (lit) return needsParens && lit.kind !== 'null' ? `(${lit.sql})` : lit.sql;
  notes.push(`${c.name}: default \`${d}\` copied as written; check MySQL supports it.`);
  return `(${d})`;
}

const isAuto = (c) => !!c.identity || /serial$/.test(normalizeType(c.type));

function columnDef(ctx, c, notes, t = null) {
  const type = mapType(ctx, c, notes);
  let s = `${q(c.name)} ${type}`;
  if (!c.nullable) s += ' not null';
  const def = mapDefault(c, type, notes);
  if (def) s += ` default ${def}`;
  // MySQL allows one auto_increment column per table, and only on an integer.
  const first = t ? t.columns.find(isAuto) : c;
  if (isAuto(c) && first?.id === c.id && /int$/.test(type)) s += ' auto_increment';
  else if (isAuto(c)) notes.push(`${c.name}: MySQL allows one auto-increment integer column per table, so this one is a plain ${type}.`);
  if (c.comment) s += ` comment ${sqlString(c.comment)}`;
  return s;
}

const prefixed = (ctx, t, c) => (/^(text|longblob)/.test(mapType(ctx, c, [])) ? `${q(c.name)}(191)` : q(c.name));

function createTableSql(ctx, t, notes) {
  if (t.schema && t.schema !== 'public') notes.push(`MySQL has no schemas: ${t.schema}.${t.name} is created as ${t.name}.`);
  const lines = t.columns.map((c) => '  ' + columnDef(ctx, c, notes, t));
  const pk = t.columns.filter((c) => c.pk);
  if (pk.length) lines.push(`  primary key (${pk.map((c) => q(c.name)).join(', ')})`);
  // The auto-increment column must lead an index; add one when the key doesn't start with it.
  const auto = t.columns.find(isAuto);
  if (auto && /int$/.test(mapType(ctx, auto, [])) && pk[0]?.id !== auto.id && !t.indexes.some((i) => i.columnIds[0] === auto.id)) {
    lines.push(`  key ${q(`${t.name}_${auto.name}_ai`.slice(0, 64))} (${q(auto.name)})`);
  }
  for (const c of t.columns) if (c.unique) lines.push(`  unique key ${q(c.uniqueName)} (${q(c.name)})`);
  for (const k of t.checks || []) lines.push(`  constraint ${q(k.name)} check (${k.expr})`);
  return `create table ${q(t.name)} (\n${lines.join(',\n')}\n)${t.comment ? ` comment = ${sqlString(t.comment)}` : ''};`;
}

function render(ops, ctx0) {
  const ctx = { ...ctx0, keyed: keyedColumnIds(ctx0.next) };
  const created = new Set(ops.filter((o) => o.op === 'table.create').map((o) => o.table.id));
  const dropped = new Set(ops.filter((o) => o.op === 'table.drop').map((o) => o.table.id));
  const fullDef = new Set(); // columns already written with their full definition
  const enumDone = new Set();
  const blocks = [];
  // A TEXT column that gains a key must become varchar first, or MySQL refuses the key.
  const prevCtx = { next: ctx0.prev, keyed: keyedColumnIds(ctx0.prev) };
  const ensureKeyable = (t, c) => {
    if (fullDef.has(c.id) || created.has(t.id)) return [];
    const pt = ctx0.prev.tables.find((x) => x.id === t.id);
    const pc = pt?.columns.find((x) => x.id === c.id);
    if (!pc || mapType(prevCtx, pc, []) === mapType(ctx, c, [])) return [];
    fullDef.add(c.id);
    return [`alter table ${q(t.name)} modify column ${columnDef(ctx, c, [])};`];
  };
  for (const op of ops) {
    const t = op.table;
    const tn = t ? q(t.name) : '';
    const notes = [];
    let sql = [];
    if (t && created.has(t.id) && !['table.create', 'fk.add', 'index.create'].includes(op.op)) continue;
    switch (op.op) {
      case 'enum.create': case 'enum.rename': case 'enum.drop': continue; // enums live inline on columns
      case 'enum.addValue': case 'enum.removeValue': case 'enum.renameValue': case 'enum.reorder': {
        if (enumDone.has(op.enum.id)) continue;
        enumDone.add(op.enum.id);
        // Renamed values: widen the column to hold old and new, move the rows, then narrow.
        const renames = ops.filter((o) => o.op === 'enum.renameValue' && o.enum.id === op.enum.id);
        const prevEnum = ctx.prev.enums.find((x) => x.id === op.enum.id);
        // Runs before renames, so address tables and columns by their previous names.
        for (const { table, column } of columnsUsingEnum(ctx.next, op.enum)) {
          const pt = ctx.prev.tables.find((x) => x.id === table.id);
          const pc = pt?.columns.find((x) => x.id === column.id);
          if (!pc) continue;
          if (renames.length && prevEnum && !enumOfType(ctx.next, column.type).isArray) {
            const both = [...new Set([...prevEnum.values, ...op.enum.values])];
            sql.push(`alter table ${q(pt.name)} modify column ${q(pc.name)} enum(${both.map(sqlString).join(', ')})${column.nullable ? '' : ' not null'};`);
            for (const r of renames) sql.push(`update ${q(pt.name)} set ${q(pc.name)} = ${sqlString(r.to)} where ${q(pc.name)} = ${sqlString(r.from)};`);
          }
          sql.push(`alter table ${q(pt.name)} modify column ${columnDef(ctx, { ...column, name: pc.name }, notes, table)};`);
        }
        break;
      }
      case 'fk.drop':
        // A key to an external table (auth.users) was never created here.
        if (op.refExternal) continue;
        // A dropped table takes its keys along, unless the table it points at is also being
        // dropped (in a cycle, each table's key would block the other's drop).
        if (dropped.has(t.id) && !op.refDropped) continue;
        sql = [`alter table ${tn} drop foreign key ${q(op.name)};`];
        break;
      // DROP CONSTRAINT works on MySQL 8.0.19+ and on MariaDB (which has no DROP CHECK).
      case 'check.drop': sql = [`alter table ${tn} drop constraint ${q(op.check.name)};`]; break;
      case 'index.drop': sql = [`drop index ${q(op.index.name)} on ${tn};`]; break;
      case 'table.rename':
        if (op.from.name !== op.to.name) sql = [`rename table ${q(op.from.name)} to ${q(op.to.name)};`];
        if ((op.from.schema || 'public') !== (op.to.schema || 'public')) notes.push('MySQL has no schemas; the schema change is ignored.');
        break;
      case 'column.rename': sql = [`alter table ${tn} rename column ${q(op.from.name)} to ${q(op.to.name)};`]; break;
      case 'table.create': sql = [createTableSql(ctx, t, notes)]; break;
      case 'key.drop': sql = [op.kind === 'pk' ? `alter table ${tn} drop primary key;` : `alter table ${tn} drop index ${q(op.name)};`]; break;
      case 'key.add': {
        const cols = op.kind === 'pk' ? op.columns : [op.column];
        sql = cols.flatMap((c) => ensureKeyable(t, c));
        sql.push(op.kind === 'pk'
          ? `alter table ${tn} add primary key (${op.columns.map((c) => q(c.name)).join(', ')});`
          : `alter table ${tn} add constraint ${q(op.name)} unique (${prefixed(ctx, t, op.column)});`);
        break;
      }
      case 'column.add': {
        fullDef.add(op.column.id);
        const def = columnDef(ctx, op.column, notes, t);
        // A new auto-increment column must be keyed in the same statement.
        const keyed = / auto_increment/.test(def) && !op.column.pk ? `, add key ${q(`${t.name}_${op.column.name}_ai`.slice(0, 64))} (${q(op.column.name)})` : '';
        sql = [`alter table ${tn} add column ${def}${keyed};`];
        break;
      }
      case 'column.alter': fullDef.add(op.to.id); sql = [`alter table ${tn} modify column ${columnDef(ctx, op.to, notes, t)};`]; break;
      case 'column.drop': sql = [`alter table ${tn} drop column ${q(op.column.name)};`]; break;
      case 'table.drop': sql = [`drop table ${tn};`]; break;
      case 'fk.add': {
        if (op.ref?.external || !op.refColumn) { blocks.push(block(op, [], [`Reference to ${op.ref?.schema}.${op.ref?.name} skipped: it isn't part of this database.`])); continue; }
        let s = `alter table ${tn} add constraint ${q(op.fk.name)} foreign key (${q(op.column.name)}) references ${q(op.ref.name)} (${q(op.refColumn.name)})`;
        if (op.fk.onDelete && op.fk.onDelete !== 'no action') s += ` on delete ${op.fk.onDelete}`;
        if (op.fk.onUpdate && op.fk.onUpdate !== 'no action') s += ` on update ${op.fk.onUpdate}`;
        if ([op.fk.onDelete, op.fk.onUpdate].includes('set default')) notes.push('InnoDB rejects SET DEFAULT actions.');
        sql = [...ensureKeyable(t, op.column), ...ensureKeyable(op.ref, op.refColumn), `${s};`];
        break;
      }
      case 'index.create': {
        if (op.index.using && op.index.using !== 'hash') { blocks.push(block(op, [], [`MySQL has no ${op.index.using} index, so ${op.index.name} is left out.`])); continue; }
        // MySQL has no partial indexes: the index covers every row, and a partial UNIQUE can't
        // be kept as unique (rows outside the condition could then collide).
        const unique = op.index.unique && !op.index.where;
        if (op.index.where) notes.push(`MySQL has no partial indexes: this one covers all rows, not only where ${op.index.where}.${op.index.unique ? ' Uniqueness for those rows must be checked by the application.' : ''}`);
        sql = op.columns.flatMap((c) => ensureKeyable(t, c));
        sql.push(`create ${unique ? 'unique ' : ''}index ${q(op.index.name)} on ${tn} (${op.columns.map((c) => prefixed(ctx, t, c)).join(', ')});`);
        break;
      }
      case 'check.add':
        if (/::/.test(op.check.expr)) notes.push('This check uses a Postgres cast (::); edit it for MySQL.');
        sql = [`alter table ${tn} add constraint ${q(op.check.name)} check (${op.check.expr});`];
        break;
      case 'comment.table': sql = [`alter table ${tn} comment = ${sqlString(op.comment || '')};`]; break;
      case 'comment.column':
        if (fullDef.has(op.column.id)) continue;
        sql = [`alter table ${tn} modify column ${columnDef(ctx, op.column, notes)};`];
        break;
      case 'rls': blocks.push(block(op, [], ['MySQL has no row level security; skipped.'])); continue;
      default: throw new Error(`mysql: unhandled op ${op.op}`);
    }
    if (sql.length || notes.length) blocks.push(block(op, sql, notes));
  }
  return { blocks, preamble: [], postamble: [] };
}

export const mysql = {
  id: 'mysql', label: 'MySQL / MariaDB', transactional: false,
  headerNotes: ['MySQL runs DDL outside transactions: if a statement fails, the ones before it stay applied.'],
  render, quote: q,
};
