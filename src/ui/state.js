// App state, change events, undo/redo and debounced saving.

import { putProject } from './store.js';
import { pending } from '../core/project.js';
import { lintSchema } from '../core/lint.js';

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
  fn(S.project.draft);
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
function draftKey() { return JSON.stringify(S.project.draft) + S.project.versions.length; }

export function currentPlan(dialect = S.viewDialect || S.project.settings.dialect) {
  const key = draftKey();
  if (memo.key !== key || memo.dialect !== dialect) {
    memo = { key, dialect, plan: pending(S.project, dialect), lint: memo.key === key ? memo.lint : null };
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
export function changed(detail = {}) {
  S.project.updatedAt = new Date().toISOString();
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
if (channel) channel.onmessage = (e) => { if (S.project && e.data?.id === S.project.id && e.data.tab !== TAB) emit('conflict'); };

/** Reload without saving this tab's copy over the newer one from another tab. */
export function reloadDiscarding() { discard = true; clearTimeout(timer); location.reload(); }
let discard = false;

export async function flush() {
  clearTimeout(timer);
  if (!S.project || discard) return;
  try {
    await putProject(S.project);
    channel?.postMessage({ id: S.project.id, tab: TAB });
    S.saving = false;
    emit('saving');
  } catch (err) {
    emit('error', { message: `Couldn't save: ${err.message}` });
  }
}

export function select(tableId, columnId = null, edgeId = null) {
  S.selection = { tableId, columnId, edgeId };
  emit('select');
}
