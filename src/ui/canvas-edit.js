// Editing directly on the canvas: ＋ / 🗑 icons, inline rename, quick columns, right-click
// menus, relationship selection. Relationship kinds are never asked for: they follow from
// the columns you connect (see core/relate.js linkByDrag).

import { S, edit, select, on, emit } from './state.js';
import { h, toast, openMenuAt } from './dom.js';
import { newColumn, newIndex, newTable, removeTable, removeColumn, uniqueTableName, enumLabel, tableLabel, alsoRemoved } from '../core/model.js';
import { ALL_TYPES } from '../core/types.js';
import { cardSize, keyColumnWidth, HEADER, ROW } from '../core/geometry.js';
import { parseQuickColumn, isQuick } from '../core/quick.js';
import { linkByDrag, keyOf, refType, cardinality, singular } from '../core/relate.js';
import { placeNew, makeRoom } from '../core/layout.js';
import { openRelate } from './relate-dialog.js';
import { duplicateTable } from './actions.js';
import { openTypePicker } from './type-picker.js';

const ACTIONS = ['cascade', 'set null', 'restrict', 'no action'];
const undoToast = (msg) => toast(msg, { actions: [{ label: 'Undo', run: () => emit('undo') }] });

export function attachCanvasEditing(canvas, wrap) {
  let editor = null;
  const T = (id) => S.project.draft.tables.find((t) => t.id === id);
  const C = (t, id) => t?.columns.find((c) => c.id === id);

  // ---- inline editor -------------------------------------------------------------
  // Removing a focused input fires its blur, which commits and calls close() again: take the
  // editor out first so that nested call finds nothing left to do.
  function close() { const e = editor; editor = null; if (e) { e.input.remove(); e.list.remove(); } }

  /** Types are chosen from the searchable picker, opened right under the type cell. */
  function pickType(tableId, columnId) {
    const t = canvas.viewTable(tableId); // as drawn: compact views show fewer rows
    const col = C(T(tableId), columnId);
    const { w } = cardSize(t);
    const i = t.columns.findIndex((c) => c.id === columnId);
    const k = canvas.view.k;
    const p = canvas.toLocal(t.x + w * 0.45, t.y + HEADER + i * ROW);
    const r = wrap.getBoundingClientRect();
    const anchor = { left: r.left + p.x, top: r.top + p.y, bottom: r.top + p.y + ROW * k };
    openTypePicker({
      anchor, value: col.type, enums: S.project.draft.enums.map(enumLabel),
      onPick: (type, how) => {
        if (type !== col.type) edit((s) => { C(s.tables.find((x) => x.id === tableId), columnId).type = type; });
        if (how === 'tab') nextColumn(tableId, columnId);
      },
    });
  }

  function inline({ tableId, columnId, part, typed = null }) {
    close();
    const t = T(tableId);
    const col = C(t, columnId);
    if (!t || (part !== 'title' && !col)) return;
    if (part === 'type') { pickType(tableId, columnId); return; }
    const list = h('datalist', { id: 'dv-inline-types' }, ...[...S.project.draft.enums.map(enumLabel), ...ALL_TYPES].map((v) => h('option', { value: v })));
    const input = h('input', { class: `inline-in${part === 'type' ? ' type' : ''}`, spellcheck: 'false', autocomplete: 'off',
      value: part === 'title' ? t.name : part === 'type' ? col.type : col.name,
      list: part === 'type' ? 'dv-inline-types' : null,
      title: part === 'name' ? 'Tip: "email text unique !" sets the type and rules in one go' : '',
      'aria-label': part === 'title' ? 'Table name' : part === 'type' ? 'Column type' : 'Column name' });
    wrap.append(list, input);
    const place = () => {
      const tt = canvas.viewTable(tableId); // as drawn: compact views show fewer rows
      if (!tt) return close();
      const { w } = cardSize(tt);
      const kw = keyColumnWidth(tt);
      const i = tt.columns.findIndex((c) => c.id === columnId);
      let x, y, width;
      if (part === 'title') { x = tt.x + 8; y = tt.y + 7; width = w - 72; }
      else if (part === 'name') { x = tt.x + kw - 6; y = tt.y + HEADER + i * ROW + 1; width = Math.max(150, w - kw - 8); }
      else { x = tt.x + w * 0.45; y = tt.y + HEADER + i * ROW + 1; width = w * 0.55 - 6; }
      const k = canvas.view.k;
      const p = canvas.toLocal(x, y);
      Object.assign(input.style, { left: `${p.x}px`, top: `${p.y}px`, width: `${width * k}px`, height: `${(part === 'title' ? 26 : ROW - 2) * k}px`, fontSize: `${Math.max(11, 12.5 * k)}px` });
    };
    place();
    let done = false;
    const commit = (how) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      close();
      if (how === 'cancel' || !v) return;
      if (part === 'title') { if (v !== t.name) edit((s) => { s.tables.find((x) => x.id === tableId).name = v; }); return; }
      if (part === 'type') {
        if (v !== col.type) edit((s) => { C(s.tables.find((x) => x.id === tableId), columnId).type = v; });
        if (how === 'tab') nextColumn(tableId, columnId);
        return;
      }
      if (v !== col.name) applyName(tableId, columnId, v);
      if (how === 'tab') inline({ tableId, columnId, part: 'type' });
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit('enter'); }
      else if (e.key === 'Escape') { e.preventDefault(); commit('cancel'); }
      else if (e.key === 'Tab') { e.preventDefault(); commit('tab'); }
      e.stopPropagation();
    });
    input.addEventListener('blur', () => commit('blur'));
    editor = { input, list, place };
    requestAnimationFrame(() => {
      input.focus(); input.select();
      // Keys typed before the box appeared (see addColumn) belong to it.
      if (typed?.text) input.value = typed.text;
      if (typed?.end) commit(typed.end);
    });
  }

  /** Until the name box opens, keystrokes are kept for it instead of firing shortcuts. */
  function holdKeys() {
    const buf = { text: '', end: null };
    const grab = (e) => {
      // Only while nothing else is being typed into (another name box, a panel field…).
      if (document.querySelector('.scrim') || e.ctrlKey || e.metaKey || e.altKey || buf.end || editor || e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key.length === 1) buf.text += e.key;
      else if (e.key === 'Backspace') buf.text = buf.text.slice(0, -1);
      else if (e.key === 'Enter') buf.end = 'enter';
      else if (e.key === 'Tab') buf.end = 'tab';
      else if (e.key === 'Escape') buf.end = 'cancel';
      else return;
      e.preventDefault(); e.stopImmediatePropagation();
    };
    addEventListener('keydown', grab, true);
    return { buf, release: () => removeEventListener('keydown', grab, true) };
  }

  function applyName(tableId, columnId, text) {
    if (!isQuick(text)) { edit((s) => { C(s.tables.find((x) => x.id === tableId), columnId).name = text; }); return; }
    const q = parseQuickColumn(text, { enums: S.project.draft.enums.map(enumLabel) });
    let warn = q.unknown.length ? `Didn't understand: ${q.unknown.join(' ')}` : '';
    edit((s) => {
      const t = s.tables.find((x) => x.id === tableId);
      const c = C(t, columnId);
      c.name = q.name || c.name;
      if (q.type) c.type = q.type;
      if (q.pk) { c.pk = true; c.nullable = false; if (q.type === 'bigint' && !c.default) c.identity = 'by default'; }
      if (q.unique) c.unique = true;
      if (q.nullable !== undefined) c.nullable = q.nullable;
      if (q.default !== undefined) c.default = q.default;
      if (q.ref) {
        const target = s.tables.find((x) => x.name === q.ref || tableLabel(x) === q.ref);
        const key = target && keyOf(target);
        if (!key) { warn = `No table "${q.ref}" with a key to point at.`; return; }
        c.fk = { tableId: target.id, columnId: key.id, onDelete: 'no action', onUpdate: 'no action', name: null };
        c.type = refType(key);
      }
    });
    if (warn) toast(warn);
  }

  function nextColumn(tableId, columnId) {
    const t = T(tableId);
    const i = t.columns.findIndex((c) => c.id === columnId);
    if (i < t.columns.length - 1) inline({ tableId, columnId: t.columns[i + 1].id, part: 'name' });
  }

  // ---- add / delete --------------------------------------------------------------
  /** ＋ adds a ready-named column at once (column_1, column_2…). Click again for another. */
  function addColumn(tableId, afterId = null) {
    const t = T(tableId);
    if (!t) return;
    let n = 1;
    while (t.columns.some((c) => c.name === `column_${n}`)) n++;
    const c = newColumn({ name: `column_${n}`, type: 'text' });
    edit((s) => {
      const tt = s.tables.find((x) => x.id === tableId);
      const i = afterId ? tt.columns.findIndex((x) => x.id === afterId) + 1 : tt.columns.length;
      tt.columns.splice(i, 0, c);
      makeRoom(s, tableId);
    });
    select(tableId, c.id);
    emit('reveal', { tableId, columnId: c.id });
    // The box opens once the view has scrolled to the new row; typing can start right away.
    const held = holdKeys();
    setTimeout(() => { held.release(); if (!editor) inline({ tableId, columnId: c.id, part: 'name', typed: held.buf }); }, 280);
    return c.id;
  }

  function deleteColumn(tableId, columnId) {
    const t = T(tableId);
    const c = C(t, columnId);
    if (!c) return;
    let gone = { indexes: [], checks: [] };
    edit((s) => { gone = removeColumn(s, tableId, columnId); });
    select(tableId);
    undoToast(`Deleted ${t.name}.${c.name}.${alsoRemoved(gone)}`);
  }

  function deleteTable(tableId) {
    const t = T(tableId);
    if (!t) return;
    select(null);
    edit((s) => removeTable(s, tableId));
    undoToast(`Deleted ${t.name}`);
  }

  function newTableAt(at) {
    let t;
    edit((s) => { t = newTable({ name: uniqueTableName(s, 'new_table') }); placeNew(s, t, at); s.tables.push(t); });
    select(t.id);
    requestAnimationFrame(() => inline({ tableId: t.id, part: 'title' }));
  }

  /** Connect a column to a table without dragging: same automatic rule as the drag. */
  function connect(fromTableId, fromColumnId, toTableId) {
    let res;
    try { edit((s) => { res = linkByDrag(s, { fromTableId, fromColumnId, toTableId }); }); } catch (err) { toast(err.message); return; }
    if (res) { select(res.tableId, res.columnIds[0]); toast(res.text); }
  }

  // ---- context menus ---------------------------------------------------------------
  function columnMenu(t, c) {
    const set = (fn) => edit((s) => { const tt = s.tables.find((x) => x.id === t.id); fn(C(tt, c.id), tt); });
    const indexed = t.indexes.some((i) => i.columnIds.length === 1 && i.columnIds[0] === c.id);
    const i = t.columns.indexOf(c);
    const others = S.project.draft.tables.filter((x) => x.id !== t.id);
    return [
      { heading: `${t.name}.${c.name}` },
      { label: 'Rename', hint: 'double-click', run: () => inline({ tableId: t.id, columnId: c.id, part: 'name' }) },
      { label: 'Change type', run: () => inline({ tableId: t.id, columnId: c.id, part: 'type' }) },
      '-',
      { label: 'Primary key', checked: c.pk, run: () => set((x) => { x.pk = !x.pk; if (x.pk) x.nullable = false; }) },
      { label: 'Unique', checked: c.unique, run: () => set((x) => { x.unique = !x.unique; }) },
      { label: 'Required (NOT NULL)', checked: !c.nullable, run: () => set((x) => { x.nullable = !x.nullable; }) },
      { label: 'Indexed', checked: indexed || c.pk || c.unique, disabled: c.pk || c.unique, run: () => set((x, tt) => {
        if (indexed) tt.indexes = tt.indexes.filter((ix) => !(ix.columnIds.length === 1 && ix.columnIds[0] === x.id));
        else tt.indexes.push(newIndex({ columnIds: [x.id] }));
      }) },
      '-',
      c.fk ? { label: 'Disconnect', run: () => set((x) => { x.fk = null; }) } : { heading: 'Connect to (or drag the ● onto a table)' },
      ...(c.fk ? [] : others.slice(0, 10).map((o) => ({ label: `  ${tableLabel(o)}`, run: () => connect(t.id, c.id, o.id) }))),
      '-',
      { label: 'Insert column below', run: () => addColumn(t.id, c.id) },
      { label: 'Move up', disabled: i === 0, run: () => set((x, tt) => { tt.columns.splice(i - 1, 0, tt.columns.splice(i, 1)[0]); }) },
      { label: 'Move down', disabled: i === t.columns.length - 1, run: () => set((x, tt) => { tt.columns.splice(i + 1, 0, tt.columns.splice(i, 1)[0]); }) },
      { label: 'Delete column', danger: true, hint: 'Del', run: () => deleteColumn(t.id, c.id) },
    ];
  }

  function tableMenu(t) {
    return [
      { heading: tableLabel(t) },
      { label: 'Rename', hint: 'double-click', run: () => inline({ tableId: t.id, part: 'title' }) },
      { label: 'Add column', hint: '＋', run: () => addColumn(t.id) },
      { label: 'Many-to-many with…', run: () => openRelate({ oneId: t.id, kind: 'many-to-many' }) },
      { label: 'Row level security', checked: !!t.rls, run: () => edit((s) => { const x = s.tables.find((q) => q.id === t.id); x.rls = !x.rls; }) },
      { label: 'Duplicate', run: () => duplicateTable(t.id) },
      '-',
      { label: 'Delete table', danger: true, hint: 'Del', run: () => deleteTable(t.id) },
    ];
  }

  function edgeMenu(colId) {
    const t = S.project.draft.tables.find((x) => x.columns.some((c) => c.id === colId));
    const c = C(t, colId);
    const parent = T(c.fk.tableId);
    const one = cardinality(t, c) === 'one-to-one';
    const set = (fn) => edit((s) => fn(C(s.tables.find((x) => x.id === t.id), colId)));
    const P1 = singular(parent.name), C1 = singular(t.name);
    return [
      { heading: one ? `Each ${P1} has at most one ${C1}` : `Each ${P1} has many ${t.name}` },
      { label: `Only one ${C1} per ${P1} (makes ${c.name} unique)`, checked: one, disabled: c.pk, run: () => set((x) => { x.unique = !x.unique; }) },
      { label: `Every ${C1} needs a ${P1} (required)`, checked: !c.nullable, run: () => set((x) => { x.nullable = !x.nullable; if (!x.nullable && x.fk.onDelete === 'set null') x.fk.onDelete = 'cascade'; }) },
      '-',
      { heading: `When a ${P1} is deleted` },
      ...ACTIONS.map((a) => ({ label: { cascade: `delete its ${t.name} too`, 'set null': `keep ${t.name}, clear ${c.name}`, restrict: 'block the delete', 'no action': 'block the delete (checked at commit)' }[a], hint: a, checked: c.fk.onDelete === a, disabled: a === 'set null' && !c.nullable, run: () => set((x) => { x.fk.onDelete = a; }) })),
      '-',
      { label: 'Disconnect (keep the column)', run: () => { set((x) => { x.fk = null; }); select(t.id, colId); } },
      { label: `Disconnect and delete ${c.name}`, danger: true, run: () => deleteColumn(t.id, colId) },
    ];
  }

  const offs = [
    on('edit-inline', (d) => inline(d)),
    on('rename-selection', () => {
      const { tableId, columnId } = S.selection;
      if (tableId) inline({ tableId, columnId, part: columnId ? 'name' : 'title' });
    }),
    on('canvas-act', ({ act, tableId, columnId }) => {
      if (act === 'add-column') addColumn(tableId);
      else if (act === 'delete-table') deleteTable(tableId);
      else if (act === 'new-table') {
        const t = T(tableId);
        newTableAt({ x: t.x + cardSize(t).w + 100, y: t.y });
      }
      else if (act === 'delete-column') deleteColumn(tableId, columnId);
    }),
    on('context', ({ x, y, tableId, columnId, edgeId, at }) => {
      close();
      const t = tableId && T(tableId);
      if (t && columnId && !t.external) { select(tableId, columnId); openMenuAt(x, y, columnMenu(t, C(t, columnId))); }
      else if (t) { select(tableId); openMenuAt(x, y, tableMenu(t)); }
      else if (edgeId) { emit('select-edge', { edgeId }); openMenuAt(x, y, edgeMenu(edgeId)); }
      else openMenuAt(x, y, [
        { label: 'New table here', hint: 'N', run: () => newTableAt(at) },
        { label: 'Fit to screen', hint: 'F', run: () => canvas.fit() },
      ]);
    }),
    on('select-edge', ({ edgeId }) => {
      const t = S.project.draft.tables.find((x) => x.columns.some((c) => c.id === edgeId));
      if (t) select(t.id, edgeId, edgeId);
    }),
    on('link', (d) => {
      let res;
      try { edit((s) => { res = linkByDrag(s, d); }); } catch (err) { toast(`Not connected: ${err.message}`, { timeout: 9000 }); return; }
      if (res) { select(res.tableId, res.columnIds[0]); toast(res.text); }
    }),
    on('link-nowhere', () => toast('Not connected: drop the dot on a table, or on one of its columns.', { timeout: 6000 })),
    on('add-table', ({ at }) => newTableAt(at)),
    on('add-column', ({ tableId }) => addColumn(tableId)),
    on('delete-selection', () => {
      const { tableId, columnId, edgeId } = S.selection;
      if (edgeId) { const t = T(tableId); edit((s) => { C(s.tables.find((x) => x.id === t.id), edgeId).fk = null; }); select(tableId, edgeId); undoToast('Disconnected (the column stays)'); }
      else if (columnId) deleteColumn(tableId, columnId);
      else if (tableId) deleteTable(tableId);
    }),
    on('view', () => editor?.place()),
    on('rendered', () => editor?.place()),
  ];
  return () => { close(); offs.forEach((f) => f()); };
}
