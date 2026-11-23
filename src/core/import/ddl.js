// Replays SQL DDL onto a schema. Used for pasted SQL, dump files and migrations folders.
// Nothing is executed: statements only change the in-memory design. Statements that don't
// describe table shape (functions, policies, grants…) are reported as skipped.

import { Cursor, statements } from './lexer.js';
import { readColumn, readTableConstraint, applyConstraint, readReference, cleanDefault, importType } from './columns.js';
import { clone, emptySchema, newTable, newColumn, newEnum, newIndex, removeTable, removeColumn, authUsersTable } from '../model.js';
import { alterTableAction } from './alter.js';

const IGNORE = /^(set|select|begin|commit|start|grant|revoke|analyze|vacuum|reset|pragma|use|lock|alter (table|sequence|type|function|schema|view)\s.*\sowner to)\b/i;

/**
 * Apply SQL text to a copy of `schema`.
 * Returns { schema, skipped: [{ kind, text }], notes: string[], applied: number }.
 */
export function applySql(schemaIn, sql) {
  const schema = clone(schemaIn || emptySchema());
  const ctx = { schema, notes: [], refs: [], skipped: [], applied: 0 };
  for (const st of statements(sql)) {
    const cur = new Cursor(st.toks, sql);
    try {
      if (handle(cur, ctx)) ctx.applied++;
      else if (!IGNORE.test(st.text)) ctx.skipped.push({ kind: kindOf(st.text), text: st.text.slice(0, 400) });
    } catch (err) {
      ctx.skipped.push({ kind: 'Could not read', text: st.text.slice(0, 400), error: err.message });
    }
  }
  resolveRefs(ctx);
  return { schema, skipped: ctx.skipped, notes: ctx.notes, applied: ctx.applied };
}

export const parseSql = (sql) => applySql(emptySchema(), sql);

const kindOf = (text) => text.trim().split(/\s+/).slice(0, 2).join(' ').toUpperCase().replace(/[^A-Z ]/g, '');

const findTable = (s, q) => s.tables.find((t) => t.name === q.name && (t.schema || 'public') === (q.schema || 'public'))
  || (q.schema === 'public' ? s.tables.find((t) => t.name === q.name) : null);

function needTable(ctx, q) {
  const t = findTable(ctx.schema, q);
  if (!t) throw new Error(`Table ${q.schema}.${q.name} doesn't exist yet`);
  return t;
}

function needColumn(t, name) {
  const c = t.columns.find((x) => x.name === name);
  if (!c) throw new Error(`Column ${t.name}.${name} doesn't exist`);
  return c;
}

function handle(cur, ctx) {
  if (cur.accept('create')) {
    cur.accept('or', 'replace');
    cur.accept('unlogged') || cur.accept('temporary') || cur.accept('temp');
    if (cur.accept('table')) return createTable(cur, ctx);
    if (cur.at('unique', 'index') || cur.at('index')) return createIndex(cur, ctx);
    if (cur.accept('type')) return createType(cur, ctx);
    return false;
  }
  if (cur.accept('alter', 'table')) return alterTable(cur, ctx);
  if (cur.accept('alter', 'type')) return alterType(cur, ctx);
  if (cur.accept('drop', 'table')) {
    cur.accept('if', 'exists');
    do { const t = findTable(ctx.schema, cur.qname()); if (t) removeTable(ctx.schema, t.id); } while (cur.acceptPunct(','));
    return true;
  }
  if (cur.accept('drop', 'index')) {
    cur.accept('concurrently'); cur.accept('if', 'exists');
    const q = cur.qname();
    for (const t of ctx.schema.tables) t.indexes = t.indexes.filter((i) => i.name !== q.name);
    return true;
  }
  if (cur.accept('drop', 'type')) {
    cur.accept('if', 'exists');
    const q = cur.qname();
    ctx.schema.enums = ctx.schema.enums.filter((e) => !(e.name === q.name && e.schema === q.schema));
    return true;
  }
  if (cur.accept('comment', 'on')) return commentOn(cur, ctx);
  if (cur.accept('rename', 'table')) {
    do { const t = needTable(ctx, cur.qname()); cur.expect('to'); t.name = cur.qname().name; } while (cur.acceptPunct(','));
    return true;
  }
  return false;
}

function createTable(cur, ctx) {
  cur.accept('if', 'not', 'exists');
  const q = cur.qname();
  if (!cur.acceptPunct('(')) return false; // CREATE TABLE … AS / PARTITION OF
  const existing = findTable(ctx.schema, q);
  if (existing) { if (existing.external) removeTable(ctx.schema, existing.id); else return true; }
  const t = newTable({ name: q.name, schema: q.schema, columns: [] });
  const local = { ...ctx, table: q.name };
  const constraints = [];
  while (!cur.acceptPunct(')')) {
    let name = null;
    if (cur.accept('constraint')) name = cur.ident();
    const k = readTableConstraint(cur, name);
    if (k) constraints.push(k);
    else if (cur.at('like')) { cur.captureUntil([]); ctx.notes.push(`${q.name}: LIKE clause not modelled.`); }
    else {
      const r = readColumn(cur, local);
      t.columns.push(r.column);
      if (r.enum) ctx.schema.enums.push(r.enum);
      if (r.pkName) t.pkName = r.pkName;
      t.checks.push(...r.checks);
      if (r.pendingRef) ctx.refs.push({ table: t, column: r.column, ref: r.pendingRef });
    }
    cur.acceptPunct(',');
  }
  ctx.schema.tables.push(t);
  for (const k of constraints) applyConstraint(t, k, ctx);
  // Trailing MySQL options: ENGINE=…, COMMENT='…'
  while (!cur.done()) {
    if (cur.accept('comment')) { if (cur.peek()?.v === '=') cur.next(); t.comment = cur.next().v; }
    else cur.next();
  }
  return true;
}

function createIndex(cur, ctx) {
  const unique = cur.accept('unique');
  cur.expect('index');
  cur.accept('concurrently');
  cur.accept('if', 'not', 'exists');
  let name = null;
  if (!cur.at('on')) name = cur.qname().name;
  cur.expect('on');
  cur.accept('only');
  const t = needTable(ctx, cur.qname());
  if (cur.accept('using')) cur.next();
  cur.expectPunct('(');
  const cols = [];
  while (!cur.acceptPunct(')')) {
    const tok = cur.peek();
    const expr = cur.captureUntil([]);
    const simple = tok.t === 'id' && /^"?[\w$]+"?(\s+(asc|desc|nulls\s+(first|last)|[\w.]+_ops))*$/i.test(expr);
    if (!simple) { ctx.notes.push(`Index ${name || 'on ' + t.name}: expression (${expr}) isn't modelled; index skipped.`); return true; }
    cols.push(tok.q ? tok.v : tok.v.toLowerCase());
    cur.acceptPunct(',');
  }
  if (cur.at('where')) ctx.notes.push(`Index ${name}: partial index condition dropped.`);
  const ids = cols.map((n) => needColumn(t, n).id);
  t.indexes = t.indexes.filter((i) => !name || i.name !== name);
  t.indexes.push(newIndex({ name, unique, columnIds: ids }));
  return true;
}

function createType(cur, ctx) {
  const q = cur.qname();
  if (!cur.accept('as', 'enum')) return false;
  cur.expectPunct('(');
  const values = [];
  while (!cur.acceptPunct(')')) { values.push(cur.next().v); cur.acceptPunct(','); }
  ctx.schema.enums = ctx.schema.enums.filter((e) => !(e.name === q.name && e.schema === q.schema));
  ctx.schema.enums.push(newEnum({ name: q.name, schema: q.schema, values }));
  return true;
}

function alterType(cur, ctx) {
  const q = cur.qname();
  const e = ctx.schema.enums.find((x) => x.name === q.name && x.schema === q.schema);
  if (!e) return false;
  const label = (x) => (x.schema === 'public' ? x.name : `${x.schema}.${x.name}`);
  if (cur.accept('add', 'value')) {
    cur.accept('if', 'not', 'exists');
    const v = cur.next().v;
    if (e.values.includes(v)) return true;
    if (cur.accept('before')) e.values.splice(Math.max(0, e.values.indexOf(cur.next().v)), 0, v);
    else if (cur.accept('after')) e.values.splice(e.values.indexOf(cur.next().v) + 1, 0, v);
    else e.values.push(v);
    return true;
  }
  if (cur.accept('rename', 'value')) { const a = cur.next().v; cur.expect('to'); const b = cur.next().v; e.values = e.values.map((x) => (x === a ? b : x)); return true; }
  if (cur.accept('rename', 'to') || cur.accept('set', 'schema')) {
    const isRename = cur.toks[cur.i - 2].v.toLowerCase() === 'rename';
    const before = label(e);
    if (isRename) e.name = cur.ident(); else e.schema = cur.ident();
    for (const t of ctx.schema.tables) for (const c of t.columns) {
      if (c.type === before) c.type = label(e);
      else if (c.type === `${before}[]`) c.type = `${label(e)}[]`;
    }
    return true;
  }
  return false;
}

function commentOn(cur, ctx) {
  if (cur.accept('table')) { const t = needTable(ctx, cur.qname()); cur.expect('is'); const v = cur.next(); t.comment = v.t === 'str' ? v.v : ''; return true; }
  if (cur.accept('column')) {
    const parts = [cur.ident()];
    while (cur.acceptPunct('.')) parts.push(cur.ident());
    const colName = parts.pop();
    const q = parts.length === 2 ? { schema: parts[0], name: parts[1] } : { schema: 'public', name: parts[0] };
    const c = needColumn(needTable(ctx, q), colName);
    cur.expect('is');
    const v = cur.next();
    c.comment = v.t === 'str' ? v.v : '';
    return true;
  }
  return false;
}

function alterTable(cur, ctx) {
  cur.accept('if', 'exists');
  cur.accept('only');
  const t = needTable(ctx, cur.qname());
  do { alterTableAction(cur, ctx, t, { readColumn, readTableConstraint, applyConstraint, readReference, cleanDefault, importType, needColumn, removeColumn, findTable }); }
  while (cur.acceptPunct(','));
  return true;
}

/** Link queued FKs to their tables, creating dashed external tables (e.g. auth.users) when needed. */
function resolveRefs(ctx) {
  for (const { table, column, ref } of ctx.refs) {
    if (!ctx.schema.tables.includes(table) || !table.columns.includes(column)) continue;
    let target = findTable(ctx.schema, ref.ref);
    if (!target) {
      target = ref.ref.schema === 'auth' && ref.ref.name === 'users'
        ? authUsersTable()
        : newTable({ name: ref.ref.name, schema: ref.ref.schema, external: true, columns: [{ name: ref.column || 'id', type: column.type.replace(/^(big|small)?serial$/, (m) => ({ serial: 'integer', bigserial: 'bigint', smallserial: 'smallint' })[m]), pk: true, nullable: false }] });
      ctx.schema.tables.push(target);
      ctx.notes.push(`${target.schema}.${target.name} isn't defined here; added as an external table.`);
    }
    let rc = ref.column ? target.columns.find((c) => c.name === ref.column) : target.columns.find((c) => c.pk);
    if (!rc && target.external && ref.column) {
      rc = newColumn({ name: ref.column, type: column.type });
      target.columns.push(rc);
    }
    if (!rc) { ctx.notes.push(`${table.name}.${column.name}: referenced column ${ref.column} not found.`); continue; }
    column.fk = { tableId: target.id, columnId: rc.id, onDelete: ref.onDelete, onUpdate: ref.onUpdate, name: ref.name || null };
  }
  ctx.refs = [];
}
