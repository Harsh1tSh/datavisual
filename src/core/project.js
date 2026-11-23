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

export const versionFileName = (p, v) => fileName(v, p.settings.fileNaming);

/** Zip: migrations in the folder the target tool expects, downs kept apart, plus schema + context. */
export function migrationsZip(p, dialect = p.settings.dialect) {
  const dir = dialect === 'supabase' ? 'supabase/migrations' : 'migrations';
  const files = [];
  for (const v of p.versions) {
    const f = v.files[dialect];
    const name = versionFileName(p, v);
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

export function restoreBackup(text) {
  if (text.length > 50_000_000) throw new Error('This backup is too large (over 50 MB).');
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This file is not a DataVisual backup (it isn’t valid JSON).'); }
  if (data?.format !== 'datavisual' || !data.project?.draft || !Array.isArray(data.project.versions)) throw new Error('This file is not a DataVisual backup.');
  const p = data.project;
  checkShape(p);
  p.id = uid('p'); // never overwrite an existing project silently
  p.settings = { dialect: 'supabase', fileNaming: 'supabase', wrapInTransaction: false, ...p.settings };
  for (const v of p.versions) for (const id of DIALECT_IDS) if (!v.files?.[id]) throw new Error(`Version ${v.n} is missing its ${id} file.`);
  return p;
}
