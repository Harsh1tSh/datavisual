// Project operations: pending changes, save version, discard, imports, backup, downloads.

import { clone, emptySchema, newProject, uid } from './model.js';
import { withNames } from './names.js';
import { plan, versionFiles, fileName, schemaFile, DIALECTS, DIALECT_IDS } from './sqlgen.js';
import { replayMigrations } from './import/replay.js';
import { autoLayout } from './layout.js';
import { schemaMarkdown } from './context.js';
import { makeZip } from './zip.js';

export const lastSnapshot = (p) => (p.versions.length ? p.versions[p.versions.length - 1].snapshot : emptySchema());

/** Live diff of the draft against the last saved version, for one database. */
export function pending(p, dialect = p.settings.dialect) {
  return plan(lastSnapshot(p), p.draft, dialect, { wrapInTransaction: p.settings.wrapInTransaction });
}

/** Freeze the draft as a new version. Its files (every database) never change afterwards. */
export function saveVersion(p, name, now = new Date()) {
  const prev = lastSnapshot(p);
  const next = withNames(p.draft);
  const n = p.versions.length + 1;
  const createdAt = now.toISOString();
  const title = `Version ${n}: ${name}`;
  const v = {
    id: uid('v'), n, name, createdAt, baseline: false,
    snapshot: next,
    files: versionFiles(prev, next, { title, project: p.name, createdAt, wrapInTransaction: p.settings.wrapInTransaction }),
  };
  p.versions.push(v);
  p.draft = clone(next);
  p.updatedAt = createdAt;
  return v;
}

export function discardDraft(p) {
  p.draft = clone(lastSnapshot(p));
  p.updatedAt = new Date().toISOString();
}

/** A project whose first version is an existing schema, marked as already applied. */
export function projectFromSchema(name, schema, dialect = 'supabase', now = new Date()) {
  const p = newProject(name);
  p.settings.dialect = dialect;
  if (dialect === 'mysql' || dialect === 'sqlite') p.settings.fileNaming = 'numbered';
  const s = clone(schema);
  autoLayout(s);
  p.draft = s;
  if (s.tables.length || s.enums.length) {
    const v = saveVersion(p, 'baseline', now);
    v.baseline = true;
  }
  return p;
}

/** Each migration file becomes a version, keeping its file name and original SQL. */
export function projectFromMigrations(name, files, dialect = 'supabase', now = new Date()) {
  const r = replayMigrations(files);
  const p = newProject(name);
  p.settings.dialect = dialect;
  const layoutSchema = clone(r.schema);
  autoLayout(layoutSchema);
  const pos = new Map(layoutSchema.tables.map((t) => [t.id, { x: t.x, y: t.y }]));
  let prev = emptySchema();
  r.steps.forEach((step, i) => {
    const snap = withNames(step.schema);
    for (const t of snap.tables) Object.assign(t, pos.get(t.id) || {});
    const createdAt = new Date(now.getTime() + i).toISOString();
    const files2 = versionFiles(prev, snap, { title: `Version ${i + 1}: ${step.name}`, project: name, createdAt });
    files2[dialect] = { ...files2[dialect], up: step.text, original: true };
    p.versions.push({
      id: uid('v'), n: i + 1, name: step.name.replace(/\.sql$/i, '').replace(/^\d+_/, ''),
      originalName: step.name.split('/').pop() === 'migration.sql' ? step.name.replace('/', '_') : step.name.split('/').pop(),
      createdAt, baseline: true, snapshot: snap, files: files2,
      report: { skipped: step.skipped, notes: step.notes, applied: step.applied },
    });
    prev = snap;
  });
  p.draft = clone(prev);
  return { project: p, steps: r.steps };
}

export const versionFileName = (p, v) => {
  const i = p.versions.indexOf(v);
  return safeFileName(fileName(v, p.settings.fileNaming, i < 0 ? p.versions : p.versions.slice(0, i)));
};

/**
 * A single file name with no folders in it. An imported or restored name such as
 * "../../.bashrc" must never place a file outside the zip's own folders.
 */
export function safeFileName(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '').trim();
  return base || 'migration.sql';
}

/** Switch the project's main database. MySQL and SQLite don't use Supabase file names. */
export function setDialect(p, id) {
  if (!DIALECTS[id]) return;
  p.settings.dialect = id;
  if ((id === 'mysql' || id === 'sqlite') && p.settings.fileNaming === 'supabase') p.settings.fileNaming = 'numbered';
}

/** Zip: migrations in the folder the target tool expects, downs kept apart, plus schema + context. */
export function migrationsZip(p, dialect = p.settings.dialect) {
  const dir = dialect === 'supabase' ? 'supabase/migrations' : 'migrations';
  const files = [];
  const used = new Set();
  for (const v of p.versions) {
    const f = v.files[dialect];
    let name = versionFileName(p, v);
    for (let i = 2; used.has(name); i++) name = name.replace(/(_\d+)?\.sql$/, `_${i}.sql`);
    used.add(name);
    files.push({ path: `${dir}/${name}`, text: f.up });
    if (!v.baseline || !f.original) files.push({ path: `down/${name.replace(/\.sql$/, '.down.sql')}`, text: f.down });
  }
  files.push({ path: 'schema.sql', text: schemaFile(lastSnapshot(p), dialect, { project: p.name }) });
  files.push({ path: 'SCHEMA.md', text: schemaMarkdown(lastSnapshot(p), { project: p.name, dialect: DIALECTS[dialect].label }) });
  return makeZip(files);
}

// ---- backup -------------------------------------------------------------------

export function backupJson(p) {
  return JSON.stringify({ format: 'datavisual', formatVersion: 1, exportedAt: new Date().toISOString(), project: p }, null, 2);
}

// A backup may come from anyone, so before it is stored: every id must look like one we make
// (it ends up in markup attributes) and every position or size must be a plain number.
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const NUM_KEYS = new Set(['x', 'y', 'w', 'h', 'n', 'formatVersion']);
function checkShape(v, path = 'project') {
  if (Array.isArray(v)) { v.forEach((x, i) => checkShape(x, `${path}[${i}]`)); return; }
  if (!v || typeof v !== 'object') return;
  for (const [k, x] of Object.entries(v)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw new Error(`Damaged backup: unexpected key at ${path}.`);
    const isId = k === 'id' || /Id$/.test(k);
    const isIds = /Ids$/.test(k);
    if (isId && x != null && !(typeof x === 'string' && ID.test(x))) throw new Error(`Damaged backup: bad id at ${path}.${k}.`);
    if (isIds && !(Array.isArray(x) && x.every((y) => typeof y === 'string' && ID.test(y)))) throw new Error(`Damaged backup: bad ids at ${path}.${k}.`);
    if (NUM_KEYS.has(k) && x != null && !(typeof x === 'number' && Number.isFinite(x))) throw new Error(`Damaged backup: ${path}.${k} must be a number.`);
    if (k === 'color' && x != null && typeof x !== 'string') throw new Error(`Damaged backup: bad colour at ${path}.`);
    checkShape(x, `${path}.${k}`);
  }
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, fallback = '') => (typeof v === 'string' ? v : fallback);
const ON_ACTIONS = new Set(['no action', 'restrict', 'cascade', 'set null', 'set default']);

/**
 * Check one schema (a draft or a version's snapshot) is whole enough to draw and diff, and
 * fill in parts that older or hand-edited files leave out. Throws on anything else.
 */
export function checkSchema(s, where) {
  const bad = (what) => { throw new Error(`Damaged backup: ${where} ${what}.`); };
  if (!isObj(s)) bad('is missing');
  if (!Array.isArray(s.tables)) bad('has no list of tables');
  if (s.enums == null) s.enums = [];
  if (!Array.isArray(s.enums)) bad('has a broken list of enums');
  const tableIds = new Set();
  for (const [ti, t] of s.tables.entries()) {
    const at = `table ${ti + 1}${typeof t?.name === 'string' ? ` (${t.name})` : ''}`;
    if (!isObj(t)) bad(`${at} is not a table`);
    if (typeof t.id !== 'string' || tableIds.has(t.id)) bad(`${at} has a missing or repeated id`);
    tableIds.add(t.id);
    if (typeof t.name !== 'string' || !t.name.trim()) bad(`${at} has no name`);
    if (!Array.isArray(t.columns)) bad(`${at} has no list of columns`);
    t.schema = str(t.schema, 'public') || 'public';
    t.indexes = t.indexes == null ? [] : t.indexes;
    t.checks = t.checks == null ? [] : t.checks;
    if (!Array.isArray(t.indexes) || !Array.isArray(t.checks)) bad(`${at} has broken indexes or checks`);
    for (const k of ['x', 'y']) if (typeof t[k] !== 'number') t[k] = 0;
    for (const k of ['comment', 'color', 'notes']) t[k] = str(t[k]);
    t.rls = !!t.rls; t.external = !!t.external;
    if (t.pkName != null && typeof t.pkName !== 'string') bad(`${at} has a broken key name`);
    const colIds = new Set();
    for (const c of t.columns) {
      if (!isObj(c) || typeof c.id !== 'string' || colIds.has(c.id)) bad(`${at} has a broken column`);
      colIds.add(c.id);
      if (typeof c.name !== 'string' || typeof c.type !== 'string') bad(`${at} has a column without a name or type`);
      c.nullable = c.nullable !== false; c.pk = !!c.pk; c.unique = !!c.unique;
      c.identity = ['by default', 'always'].includes(c.identity) ? c.identity : '';
      c.default = str(c.default); c.comment = str(c.comment);
      if (c.uniqueName != null && typeof c.uniqueName !== 'string') bad(`${at} has a broken unique name`);
      if (c.fk != null) {
        if (!isObj(c.fk) || typeof c.fk.tableId !== 'string' || typeof c.fk.columnId !== 'string') bad(`${at} has a broken link on ${c.name}`);
        c.fk.onDelete = ON_ACTIONS.has(c.fk.onDelete) ? c.fk.onDelete : 'no action';
        c.fk.onUpdate = ON_ACTIONS.has(c.fk.onUpdate) ? c.fk.onUpdate : 'no action';
        if (c.fk.name != null && typeof c.fk.name !== 'string') bad(`${at} has a broken link name`);
      }
    }
    for (const i of t.indexes) {
      if (!isObj(i) || typeof i.id !== 'string' || !Array.isArray(i.columnIds)) bad(`${at} has a broken index`);
      i.columnIds = i.columnIds.filter((id) => colIds.has(id));
      i.where = str(i.where); i.using = str(i.using); i.unique = !!i.unique;
    }
    t.indexes = t.indexes.filter((i) => i.columnIds.length);
    for (const k of t.checks) if (!isObj(k) || typeof k.id !== 'string' || typeof k.expr !== 'string') bad(`${at} has a broken check`);
  }
  for (const e of s.enums) {
    if (!isObj(e) || typeof e.id !== 'string' || typeof e.name !== 'string' || !Array.isArray(e.values) || !e.values.every((v) => typeof v === 'string')) bad('has a broken enum');
    e.schema = str(e.schema, 'public') || 'public';
  }
  return s;
}

export function restoreBackup(text) {
  if (text.length > 50_000_000) throw new Error('This backup is too large (over 50 MB).');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This file is not a DataVisual backup (it isn’t valid JSON).'); }
  if (data?.format !== 'datavisual' || !isObj(data.project) || !Array.isArray(data.project.versions)) throw new Error('This file is not a DataVisual backup.');
  const p = data.project;
  checkShape(p);
  p.id = uid('p'); // never overwrite an existing project silently
  p.name = str(p.name).trim() || 'Restored project';
  p.settings = { dialect: 'supabase', fileNaming: 'supabase', wrapInTransaction: false, ...(isObj(p.settings) ? p.settings : {}) };
  if (!DIALECTS[p.settings.dialect]) p.settings.dialect = 'supabase';
  if (!['supabase', 'numbered', 'plain'].includes(p.settings.fileNaming)) p.settings.fileNaming = 'supabase';
  const now = new Date().toISOString();
  const okDate = (d) => typeof d === 'string' && !Number.isNaN(Date.parse(d));
  p.createdAt = okDate(p.createdAt) ? p.createdAt : now;
  p.updatedAt = okDate(p.updatedAt) ? p.updatedAt : now;
  checkSchema(p.draft, 'the current design');
  p.versions.forEach((v, i) => {
    if (!isObj(v)) throw new Error(`Damaged backup: version ${i + 1} is broken.`);
    v.n = i + 1;
    v.name = str(v.name).trim() || `version_${i + 1}`;
    if (!okDate(v.createdAt)) throw new Error(`Damaged backup: version ${v.n} has no valid date.`);
    checkSchema(v.snapshot, `version ${v.n}`);
    if (v.originalName != null) v.originalName = safeFileName(str(v.originalName));
    for (const id of DIALECT_IDS) {
      const f = v.files?.[id];
      if (!isObj(f) || typeof f.up !== 'string' || (f.down != null && typeof f.down !== 'string')) throw new Error(`Damaged backup: version ${v.n} is missing its ${id} file.`);
      f.down = str(f.down);
    }
  });
  return p;
}
