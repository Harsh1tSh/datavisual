// Replays SQL DDL onto a schema. Used for pasted SQL, dump files and migrations folders.
// Nothing is executed: statements only change the in-memory design. Statements that don't
// describe table shape (functions, policies, grants…) are reported as skipped.

import { Cursor, statements } from './lexer.js';
import { readColumn, readTableConstraint, applyConstraint, readReference, cleanDefault, importType } from './columns.js';
import { clone, emptySchema, newTable, newColumn, newEnum, newIndex, removeTable, removeColumn, authUsersTable } from '../model.js';
import { alterTableAction } from './alter.js';
import { doBlock } from './plpgsql.js';
import { lostFeatures } from './report.js';
import { withNames, freezeNames } from '../names.js';

/** Give every key and index the name the database gave it, before a rename changes the defaults. */
const settleNames = (schema) => freezeNames(schema, withNames(schema));

const IGNORE = /^(set|select|begin|commit|start|analyze|vacuum|reset|pragma|use|lock|alter (table|sequence|type|function|schema|view)\s.*\sowner to)\b/i;

/**
 * Why a statement isn't drawn. Only 'error' and 'other' can mean the design is incomplete;
 * the rest never change a table's shape.
 *   data       INSERT / UPDATE / DELETE …   rows, not structure
 *   code       functions, triggers, procedures, DO blocks without DDL
 *   extension  CREATE EXTENSION (comes back by itself for the types that need it)
 *   security   policies, grants, roles
 *   dynamic    EXECUTE inside a DO block: built at run time, can't be read
 *   other      anything else the designer doesn't model (views, sequences…)
 *   error      a statement that couldn't be read
 */
export function categoryOf(text) {
  const s = text.trim().replace(/\s+/g, ' ').toLowerCase();
  if (/^(insert|update|delete|copy|merge|truncate|with)\b/.test(s)) return 'data';
  if (/^(create (or replace )?(constraint )?(function|procedure|trigger|event trigger|rule|aggregate|operator)|drop (function|procedure|trigger|event trigger|rule|aggregate)|alter (function|procedure|trigger)|comment on (function|procedure|trigger)|do|call)\b/.test(s)) return 'code';
  if (/^(create|drop|alter) extension\b/.test(s)) return 'extension';
  if (/^(create|alter|drop) (policy|role|user|group)\b|^(grant|revoke)\b|^alter default privileges\b/.test(s)) return 'security';
  return 'other';
}

/**
 * Apply SQL text to a copy of `schema`.
 * Returns { schema, skipped: [{ kind, text }], notes: string[], applied: number }.
 */
export function applySql(schemaIn, sql) {
  const schema = clone(schemaIn || emptySchema());
  // dropped: constraints and indexes dropped earlier in this file, by name, so dropping and
  // re-adding the same definition (a common "safe to re-run" idiom) keeps its identity.
  const ctx = { schema, notes: [], refs: [], skipped: [], applied: 0, dropped: new Map(), guarded: false };
  const skip = (text, extra = {}) => ctx.skipped.push({ kind: kindOf(text), category: categoryOf(text), text: text.slice(0, 400), ...extra });
  for (const st of statements(sql)) {
    const cur = new Cursor(st.toks, sql);
    try {
      if (cur.accept('do')) {
        const r = doBlock(cur, ctx, (c) => { ctx.guarded = true; try { return handle(c, ctx); } finally { ctx.guarded = false; } });
        if (r.applied) ctx.applied++;
        if (r.dynamic.length) skip(st.text, { category: 'dynamic', dynamic: r.dynamic.map((d) => d.slice(0, 200)) });
        else if (!r.applied && !r.conditional) skip(st.text);
      } else if (handle(cur, ctx)) { ctx.applied++; ctx.notes.push(...lostFeatures(st.text)); }
      else if (!IGNORE.test(st.text)) skip(st.text);
    } catch (err) {
      ctx.skipped.push({ kind: 'Could not read', category: 'error', text: st.text.slice(0, 400), error: err.message });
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
    for (const t of ctx.schema.tables) {
      for (const i of t.indexes) if (i.name === q.name) ctx.dropped.set(`index:${q.name}`, { ...i, columnNames: i.columnIds.map((id) => t.columns.find((c) => c.id === id)?.name) });
      t.indexes = t.indexes.filter((i) => i.name !== q.name);
    }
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
    settleNames(ctx.schema);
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
    else if (cur.at('exclude')) { cur.captureUntil([]); ctx.notes.push(`${q.name}: EXCLUDE constraint not modelled; it is left out of the design and its migrations.`); }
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
  const ifNotExists = cur.accept('if', 'not', 'exists');
  let name = null;
  if (!cur.at('on')) name = cur.qname().name;
  cur.expect('on');
  cur.accept('only');
  const t = needTable(ctx, cur.qname());
  let using = '';
  if (cur.accept('using')) using = cur.ident().toLowerCase();
  if (using === 'btree') using = '';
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
  let where = '';
  while (!cur.done()) {
    if (cur.accept('where')) { where = normWhere(cur.src.slice(cur.peek().s, cur.toks[cur.toks.length - 1].e)); break; }
    if (cur.accept('include')) { cur.skipBalanced(); ctx.notes.push(`Index ${name}: INCLUDE columns aren't modelled.`); continue; }
    if (cur.accept('with') || cur.accept('tablespace')) { cur.skipBalanced(); continue; }
    cur.next();
  }
  const ids = cols.map((n) => needColumn(t, n).id);
  const existing = name ? t.indexes.find((i) => i.name === name) : null;
  if (existing && ifNotExists) return true;
  // Re-created with the same definition after a DROP in this file: the same index.
  const was = existing || ctx.dropped.get(`index:${name}`);
  const same = was && was.unique === unique && (was.where || '') === where && (was.using || '') === using
    && (was.columnNames || was.columnIds.map((id) => t.columns.find((c) => c.id === id)?.name)).join() === cols.join();
  t.indexes = t.indexes.filter((i) => !name || i.name !== name);
  t.indexes.push(newIndex({ id: same ? was.id : undefined, name, unique, columnIds: ids, where, using }));
  return true;
}

/** `(a = 1)` and `a = 1` are the same condition; Postgres prints the first. */
export function normWhere(s) {
  let w = String(s || '').trim().replace(/\s+/g, ' ');
  const wrapped = (x) => {
    if (!x.startsWith('(') || !x.endsWith(')')) return false;
    let d = 0;
    for (let i = 0; i < x.length; i++) {
      if (x[i] === '(') d++; else if (x[i] === ')') d--;
      if (d === 0 && i < x.length - 1) return false;
    }
    return true;
  };
  while (wrapped(w)) w = w.slice(1, -1).trim();
  return w;
}

function createType(cur, ctx) {
  const q = cur.qname();
  if (!cur.accept('as', 'enum')) return false;
  if (ctx.guarded && ctx.schema.enums.some((e) => e.name === q.name && e.schema === q.schema)) return true;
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
  do { alterTableAction(cur, ctx, t, { readColumn, readTableConstraint, applyConstraint, readReference, cleanDefault, importType, needColumn, removeColumn, findTable, settleNames }); }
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
