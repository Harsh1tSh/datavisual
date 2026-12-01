// App state, change events, undo/redo and debounced saving.

import { putProject, putProjectIfCurrent } from './store.js';
import { pending } from '../core/project.js';
import { lintSchema } from '../core/lint.js';
import { columnNames, followRenames } from '../core/model.js';

export const S = {
  project: null,
  selection: { tableId: null, columnId: null, edgeId: null },
  panel: 'inspect',
  showDiff: true,
  schemaFilter: null, // show one schema only, or null for all
  isolate: true, // a selected table fades out every table it is not linked to
  viewDialect: null, // database shown in the Changes panel (defaults to the project's)
  saving: false,
};

const listeners = new Map();
export function on(evt, fn) { (listeners.get(evt) || listeners.set(evt, new Set()).get(evt)).add(fn); return () => listeners.get(evt).delete(fn); }
export function emit(evt, detail = {}) { for (const fn of listeners.get(evt) || []) fn(detail); }

// ---- history ---------------------------------------------------------------------
const MAX = 120;
let undoStack = [];
let redoStack = [];
let lastKey = null;
let lastAt = 0;

export function resetHistory() { undoStack = []; redoStack = []; lastKey = null; }
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

/**
 * Change the draft. `key` coalesces rapid edits to one field (typing) into one undo step.
 * `source` lets the panel that made the edit skip re-rendering itself.
 */
export function edit(fn, { key = null, source = null, structural = true } = {}) {
  const before = JSON.stringify(S.project.draft);
  const names = columnNames(S.project.draft);
  fn(S.project.draft);
  // A renamed column is renamed in its table's checks and index conditions too.
  followRenames(S.project.draft, names);
  const after = JSON.stringify(S.project.draft);
  if (before === after) return;
  const now = Date.now();
  if (!(key && key === lastKey && now - lastAt < 1200)) {
    undoStack.push(before);
    if (undoStack.length > MAX) undoStack.shift();
  }
  lastKey = key; lastAt = now;
  redoStack = [];
  changed({ source, structural });
}

export function undo() {
  if (!undoStack.length) return;
  redoStack.push(JSON.stringify(S.project.draft));
  S.project.draft = JSON.parse(undoStack.pop());
  lastKey = null;
  fixSelection();
  changed({ structural: true });
}

export function redo() {
  if (!redoStack.length) return;
  undoStack.push(JSON.stringify(S.project.draft));
  S.project.draft = JSON.parse(redoStack.pop());
  lastKey = null;
  fixSelection();
  changed({ structural: true });
}

function fixSelection() {
  const t = S.project.draft.tables.find((x) => x.id === S.selection.tableId);
  if (!t) S.selection = { tableId: null, columnId: null, edgeId: null };
  else if (S.selection.columnId && !t.columns.some((c) => c.id === S.selection.columnId)) S.selection.columnId = null;
}

// ---- derived data (memoised per draft) -----------------------------------------------
let memo = { key: null, dialect: null, plan: null, lint: null };
// Every change goes through changed() (edits, undo, redo, settings), which bumps this count,
// so the memo key needs no full copy of the design.
let changeCount = 0;
function draftKey() { return `${S.project.id}|${changeCount}|${S.project.versions.length}`; }

export function currentPlan(dialect = S.viewDialect || S.project.settings.dialect) {
  const key = draftKey();
  if (memo.key !== key || memo.dialect !== dialect) {
    let plan;
    try { plan = pending(S.project, dialect); } catch (error) {
      // A design the generator can't handle must still open: show no changes, say why,
      // and offer a backup rather than a blank editor.
      plan = { ops: [], blocks: [], sql: '', warnings: [], error: error.message,
        marks: { tables: {}, columns: {}, removedTables: [], removedColumns: {} } };
      queueMicrotask(() => emit('crash', { error }));
    }
    memo = { key, dialect, plan, lint: memo.key === key ? memo.lint : null };
  }
  return memo.plan;
}

export function currentLint() {
  currentPlan();
  if (!memo.lint) memo.lint = lintSchema(S.project.draft, S.project.settings.dialect);
  return memo.lint;
}

// ---- saving ----------------------------------------------------------------------
let timer = null;
// Only a tab with edits of its own ever saves, and only over the revision it loaded: an
// untouched tab left open must never write its old copy over newer work from another tab.
let dirty = false;
let baseRev = 0;

/** Make p the open project (after loading it, or after another tab's newer copy is adopted). */
export function adopt(p) {
  changeCount++;
  S.project = p;
  baseRev = p?.rev || 0;
  dirty = false;
  blocked = false;
}

export function changed(detail = {}) {
  changeCount++;
  S.project.updatedAt = new Date().toISOString();
  dirty = true;
  scheduleSave();
  emit('change', detail);
}

export function scheduleSave() {
  S.saving = true;
  emit('saving');
  clearTimeout(timer);
  timer = setTimeout(flush, 350);
}

// Two tabs on one project would silently overwrite each other's saves. Each save tells the
// other tabs; a tab editing the same project warns its user (see app.js).
const TAB = Math.random().toString(36).slice(2);
const channel = (() => { try { return new BroadcastChannel('datavisual'); } catch { return null; } })();
if (channel) channel.onmessage = (e) => { if (S.project && e.data?.id === S.project.id && e.data.tab !== TAB) emit('conflict', { rev: e.data.rev, dirty }); };

/** Reload without saving this tab's copy over the newer one from another tab. */
export function reloadDiscarding() { discard = true; clearTimeout(timer); location.reload(); }
let discard = false;
let blocked = false; // another tab saved a newer copy; this tab's edits wait for the user

/** Keep this tab's edits as a separate project instead of losing them. */
export async function saveAsCopy() {
  const c = JSON.parse(JSON.stringify(S.project));
  c.id = `p_${Math.random().toString(36).slice(2, 14)}`;
  c.name = `${S.project.name} (from another tab)`;
  c.rev = 0;
  c.updatedAt = new Date().toISOString();
  await putProject(c);
  discard = true;
  location.hash = `#/p/${c.id}`;
  location.reload();
}

export async function flush() {
  clearTimeout(timer);
  if (!S.project || discard) return;
  if (!dirty || blocked) { S.saving = false; emit('saving'); return; }
  try {
    const p = S.project;
    const r = await putProjectIfCurrent(p, baseRev);
    if (r?.stale) {
      blocked = true;
      S.saving = false;
      emit('saving');
      emit('stale', { project: p });
      return;
    }
    baseRev = r;
    dirty = false;
    channel?.postMessage({ id: p.id, tab: TAB, rev: r });
    S.saving = false;
    emit('saving');
  } catch (err) {
    emit('error', { message: `Couldn't save: ${err.message}` });
  }
}

export const hasUnsavedEdits = () => dirty;

export function select(tableId, columnId = null, edgeId = null) {
  S.selection = { tableId, columnId, edgeId };
  emit('select');
}
