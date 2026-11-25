// Column definitions and constraints, as they appear inside CREATE TABLE and ALTER TABLE.

import { newColumn, newEnum, newIndex, newCheck, uid } from '../model.js';
import { normalizeType } from '../types.js';

const COLUMN_STOP = ['not', 'null', 'default', 'primary', 'unique', 'references', 'check', 'constraint',
  'generated', 'auto_increment', 'autoincrement', 'comment', 'collate', 'on update', 'on delete', 'using', 'unsigned', 'zerofill',
  'character set', 'charset', 'first', 'after'];
const ACTIONS = ['cascade', 'restrict', 'no action', 'set null', 'set default'];

/** Map MySQL / SQLite spellings onto the editor's Postgres vocabulary. */
export function importType(raw) {
  let t = normalizeType(raw);
  t = t.replace(/^(int|integer|bigint|smallint|mediumint)\(\d+\)/, '$1');
  const map = {
    'tinyint(1)': 'boolean', bool: 'boolean', tinyint: 'smallint', mediumint: 'integer', int: 'integer',
    datetime: 'timestamp', double: 'double precision', float: 'real',
    longtext: 'text', mediumtext: 'text', tinytext: 'text', clob: 'text',
    blob: 'bytea', longblob: 'bytea', mediumblob: 'bytea', varbinary: 'bytea',
  };
  if (map[t]) return map[t];
  const dt = t.match(/^datetime\((\d)\)$/);
  if (dt) return dt[1] === '6' ? 'timestamp' : `timestamp(${dt[1]})`;
  return normalizeType(t);
}

/** Strip a redundant cast from a string literal default: 'x'::text → 'x'. */
export function cleanDefault(d) {
  const s = String(d || '').trim();
  const m = s.match(/^\(?('(?:[^']|'')*')::[\w\s."[\]()]+?\)?$/);
  if (m) return m[1];
  const n = s.match(/^\((-?\d+(?:\.\d+)?)\)::[\w\s.]+$/);
  if (n) return n[1];
  return s;
}

/**
 * MySQL dumps quote every default ('0', '0.00', '1'). Give them their real type, so the
 * design says `false` and `0.00`, and so do the generated Postgres and SQLite files.
 */
export function typedDefault(type, d) {
  const m = String(d || '').match(/^'(-?\d+(?:\.\d+)?)'$/);
  if (!m) return d;
  if (type === 'boolean' && (m[1] === '0' || m[1] === '1')) return m[1] === '1' ? 'true' : 'false';
  if (/^(integer|bigint|smallint|numeric|real|double precision|serial|bigserial)/.test(type)) return m[1];
  return d;
}

function readAction(cur) {
  for (const a of ACTIONS) if (cur.accept(...a.split(' '))) return a;
  return 'no action';
}

/** REFERENCES t [(c)] [ON DELETE x] [ON UPDATE y] [MATCH ..] [DEFERRABLE ..] */
export function readReference(cur) {
  const ref = cur.qname();
  let column = null;
  if (cur.peek()?.t === '(') column = cur.identList()[0];
  const fk = { ref, column, onDelete: 'no action', onUpdate: 'no action' };
  for (;;) {
    if (cur.accept('on', 'delete')) fk.onDelete = readAction(cur);
    else if (cur.accept('on', 'update')) fk.onUpdate = readAction(cur);
    else if (cur.accept('match')) cur.next();
    else if (cur.accept('not', 'deferrable') || cur.accept('deferrable')) { /* timing is not modelled */ }
    else if (cur.accept('initially')) cur.next();
    else break;
  }
  return fk;
}

/**
 * One column definition. Returns { column, enum?, check? , pendingRef? }.
 * `ctx` gives the table name (for MySQL inline enums) and collects notes.
 */
export function readColumn(cur, ctx) {
  const name = cur.ident();
  const typeText = cur.captureUntil(COLUMN_STOP);
  const col = newColumn({ name, type: 'text', nullable: true });
  const out = { column: col, checks: [] };
  const inlineEnum = typeText.match(/^enum\s*\((.*)\)$/is);
  if (inlineEnum) {
    const values = [...inlineEnum[1].matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"));
    out.enum = newEnum({ name: `${ctx.table}_${name}`, values });
    col.type = out.enum.name;
  } else {
    col.type = importType(typeText || 'text');
  }
  let constraintName = null;
  while (!cur.done() && cur.peek().t !== ',' && cur.peek().t !== ')') {
    if (cur.accept('constraint')) { constraintName = cur.ident(); continue; }
    if (cur.accept('not', 'null')) col.nullable = false;
    else if (cur.accept('null')) col.nullable = true;
    else if (cur.accept('default')) col.default = cleanDefault(cur.captureUntil(COLUMN_STOP));
    else if (cur.accept('primary', 'key')) { col.pk = true; col.nullable = false; out.pkName = constraintName; cur.accept('asc') || cur.accept('desc'); if (cur.accept('autoincrement')) col.identity = 'by default'; }
    else if (cur.accept('unique')) { col.unique = true; col.uniqueName = constraintName; cur.accept('key'); }
    else if (cur.accept('references')) { out.pendingRef = readReference(cur); out.pendingRef.name = constraintName; }
    else if (cur.accept('check')) { cur.expectPunct('('); const expr = cur.captureUntil([], { stopComma: false }); cur.expectPunct(')'); out.checks.push(newCheck({ name: constraintName || `${ctx.table}_${name}_check`, expr: expr.trim() })); }
    else if (cur.accept('generated')) {
      const always = cur.accept('always');
      if (!always) cur.accept('by', 'default');
      cur.expect('as');
      if (cur.accept('identity')) { col.identity = always ? 'always' : 'by default'; if (cur.peek()?.t === '(') cur.skipBalanced(); }
      else { cur.skipBalanced(); cur.accept('stored') || cur.accept('virtual'); ctx.notes.push(`${ctx.table}.${name} is a generated column; its expression isn't modelled.`); }
    }
    else if (cur.accept('auto_increment') || cur.accept('autoincrement')) col.identity = 'by default';
    else if (cur.accept('comment')) col.comment = cur.next().v;
    else if (cur.accept('collate')) cur.next();
    else if (cur.accept('character', 'set') || cur.accept('charset')) cur.next();
    else if (cur.accept('on', 'update')) { cur.captureUntil(COLUMN_STOP); ctx.notes.push(`${ctx.table}.${name}: MySQL ON UPDATE is not modelled.`); }
    else if (cur.accept('unsigned') || cur.accept('zerofill')) { /* dropped: Postgres has no unsigned */ }
    else cur.skipBalanced();
    if (!cur.at('unique') && !cur.at('references') && !cur.at('check')) constraintName = null;
  }
  col.default = typedDefault(col.type, col.default);
  // nextval('x_seq') on an integer is how serial columns look after a dump.
  if (/^nextval\('[^']+'(::regclass)?\)$/i.test(col.default)) {
    const serial = { integer: 'serial', bigint: 'bigserial', smallint: 'smallserial' }[col.type];
    if (serial) { col.type = serial; col.default = ''; }
  }
  return out;
}

/**
 * A table-level constraint after the optional CONSTRAINT name.
 * Returns { kind: 'pk'|'unique'|'fk'|'check'|'index', name, columns, ref?, expr? } or null.
 */
export function readTableConstraint(cur, name = null) {
  if (cur.accept('primary', 'key')) return { kind: 'pk', name, columns: cur.identList() };
  if (cur.accept('unique')) {
    const isMyKey = cur.accept('key') || cur.accept('index');
    let n = name;
    if (isMyKey && cur.peek()?.t !== '(') n = cur.ident();
    else if (!isMyKey && cur.peek()?.t === 'id' && cur.peek(1)?.t === '(' && !cur.at('using')) n = cur.ident();
    return { kind: 'unique', name: n, columns: cur.identList() };
  }
  if (cur.accept('foreign', 'key')) {
    const columns = cur.identList();
    cur.expect('references');
    return { kind: 'fk', name, columns, ref: readReference(cur) };
  }
  if (cur.accept('check')) {
    cur.expectPunct('(');
    const expr = cur.captureUntil([], { stopComma: false });
    cur.expectPunct(')');
    cur.accept('not', 'valid');
    return { kind: 'check', name, expr: expr.trim() };
  }
  if (cur.at('key') || cur.at('index') || cur.at('fulltext') || cur.at('spatial')) {
    cur.next();
    cur.accept('key') || cur.accept('index');
    const n = cur.peek()?.t === '(' ? null : cur.ident();
    return { kind: 'index', name: n, columns: cur.identList() };
  }
  return null;
}

export const normExpr = (e) => String(e || '').trim().replace(/\s+/g, ' ');

/** Apply a table-level constraint to a table. Unresolved FKs are queued on ctx.refs. */
export function applyConstraint(t, k, ctx) {
  const byName = (n) => t.columns.find((c) => c.name === n);
  const missing = (k.columns || []).filter((n) => !byName(n));
  if (missing.length) { ctx.notes.push(`${t.name}: constraint on unknown column ${missing.join(', ')} ignored.`); return; }
  if (k.kind === 'pk') {
    for (const c of t.columns) c.pk = false;
    for (const n of k.columns) { const c = byName(n); c.pk = true; c.nullable = false; }
    t.pkName = k.name || null;
  } else if (k.kind === 'unique' && k.columns.length === 1) {
    const c = byName(k.columns[0]);
    c.unique = true;
    c.uniqueName = k.name || null;
  } else if (k.kind === 'unique' || k.kind === 'index') {
    t.indexes.push(newIndex({ name: k.name, unique: k.kind === 'unique', constraint: k.kind === 'unique', columnIds: k.columns.map((n) => byName(n).id) }));
  } else if (k.kind === 'fk') {
    if (k.columns.length !== 1) { t.notes = `${t.notes ? `${t.notes}\n` : ''}Composite FK (${k.columns.join(', ')}) → ${k.ref.ref.name} is not modelled.`; ctx.notes.push(`${t.name}: composite foreign key kept as a note.`); return; }
    ctx.refs.push({ table: t, column: byName(k.columns[0]), ref: { ...k.ref, name: k.name } });
  } else if (k.kind === 'check') {
    const was = k.name && ctx.dropped?.get(`check:${t.id}:${k.name}`);
    const same = was && normExpr(was.expr) === normExpr(k.expr);
    t.checks.push(newCheck({ id: same ? was.id : uid('k'), name: k.name, expr: k.expr }));
  }
}
