// Inspector: edit the selected table. With nothing selected, shows the project overview.

import { S, edit, select, emit } from '../state.js';
import { h, fill, icon, openMenu, toast } from '../dom.js';
import { newColumn, newIndex, newCheck, removeTable, removeColumn, tableLabel, enumLabel, alsoRemoved } from '../../core/model.js';
import { ALL_TYPES } from '../../core/types.js';
import { TABLE_COLORS } from '../render-svg.js';
import { PRESETS, addPreset, refType, duplicateTable } from '../actions.js';
import { renderOverview } from './overview.js';
import { makeRoom } from '../../core/layout.js';
import { openRelate } from '../relate-dialog.js';
import { openTypePicker } from '../type-picker.js';
import { relations } from '../../core/model.js';

const openCols = new Set();
const ACTIONS = ['no action', 'cascade', 'set null', 'restrict', 'set default'];
const DEFAULTS = ['now()', 'gen_random_uuid()', "''", '0', 'true', 'false', "'{}'", 'current_date'];

export function renderInspector(body, ctx) {
  const t = S.project.draft.tables.find((x) => x.id === S.selection.tableId);
  if (!t) { renderOverview(body, ctx); return; }
  if (S.selection.edgeId) openCols.add(S.selection.edgeId);
  const scroll = body.scrollTop;
  const pg = ['postgres', 'supabase'].includes(S.project.settings.dialect);
  const upd = (fn, key) => edit((d) => fn(d.tables.find((x) => x.id === t.id)), { key: key && `${t.id}:${key}`, source: 'inspect' });
  const struct = (fn) => edit((d) => fn(d.tables.find((x) => x.id === t.id), d));

  const typeList = h('datalist', { id: 'dv-types' }, ...[...S.project.draft.enums.map(enumLabel), ...ALL_TYPES].map((v) => h('option', { value: v })));
  const defList = h('datalist', { id: 'dv-defaults' }, ...DEFAULTS.map((v) => h('option', { value: v })));

  const head = h('div', { class: 'insp-head' },
    h('input', { class: 'input mono', value: t.name, 'aria-label': 'Table name', spellcheck: 'false', onInput: (e) => upd((x) => { x.name = e.target.value.trim(); }, 'name') }),
    h('button', { class: 'btn ghost icon', title: 'Table actions', 'aria-label': 'Table actions', html: icon('more'), onClick: (e) => openMenu(e.currentTarget, [
      { label: 'Centre on canvas', icon: 'fit', run: () => emit('center', { tableId: t.id }) },
      { label: 'Duplicate table', icon: 'copy', run: () => duplicateTable(t.id) },
      '-',
      { label: 'Delete table', icon: 'trash', danger: true, run: () => { select(null); edit((d) => removeTable(d, t.id)); } },
    ]) }));

  const swatches = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Table colour' },
    h('button', { class: `swatch none${!t.color ? ' on' : ''}`, 'aria-label': 'No colour', onClick: () => struct((x) => { x.color = ''; }) }),
    ...Object.entries(TABLE_COLORS).map(([k, v]) => h('button', { class: `swatch${t.color === k ? ' on' : ''}`, style: { background: v }, 'aria-label': k, onClick: () => struct((x) => { x.color = k; }) })));

  const toggles = h('div', { class: 'toggles' },
    pg ? h('label', { class: 'check', title: 'Row level security' }, h('input', { type: 'checkbox', checked: t.rls, onChange: (e) => struct((x) => { x.rls = e.target.checked; }) }), 'Row level security') : null,
    h('label', { class: 'check', title: 'Owned elsewhere (e.g. auth.users). Never created by migrations.' }, h('input', { type: 'checkbox', checked: t.external, onChange: (e) => struct((x) => { x.external = e.target.checked; }) }), 'External'));

  const meta = h('div', { class: 'grid2', style: { display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '8px', marginBottom: '14px' } },
    h('div', {}, h('label', { class: 'label' }, 'Schema'), h('input', { class: 'input mono', value: t.schema, onInput: (e) => upd((x) => { x.schema = e.target.value.trim() || 'public'; }, 'schema') })),
    h('div', {}, h('label', { class: 'label' }, 'Comment'), h('input', { class: 'input', value: t.comment, placeholder: 'What one row means', onInput: (e) => upd((x) => { x.comment = e.target.value; }, 'comment') })));

  // ---- columns -------------------------------------------------------------------
  const cols = h('div', { class: 'cols' }, ...t.columns.map((c, i) => columnEditor(t, c, i, { upd, struct, pg })));
  const addRow = h('div', { class: 'add-row' },
    h('button', { class: 'btn sm', html: `${icon('plus')}Column`, onClick: () => {
      const c = newColumn({ name: nextName(t, 'column') });
      edit((d) => { d.tables.find((x) => x.id === t.id).columns.push(c); makeRoom(d, t.id); });
      openCols.add(c.id);
      setTimeout(() => body.querySelector(`[data-col="${c.id}"] input`)?.select(), 20);
    } }),
    h('button', { class: 'btn sm', html: `${icon('sparkle')}Presets`, onClick: (e) => openMenu(e.currentTarget, PRESETS.map((p) => ({ label: p.label, run: () => addPreset(t.id, p.id) }))) }));

  fill(body, typeList, defList, head, swatches, toggles, meta,
    h('h3', {}, `Columns · ${t.columns.length}`), cols, addRow,
    relationsSection(t), indexesSection(t, struct), checksSection(t, upd, struct),
    t.notes ? h('div', {}, h('h3', {}, 'Notes from import'), h('pre', { class: 'code', style: { whiteSpace: 'pre-wrap' } }, t.notes)) : null);

  if (S.selection.columnId) {
    const el = body.querySelector(`[data-col="${S.selection.columnId}"]`);
    el?.classList.add('focus');
    if (!ctx.passive) el?.scrollIntoView({ block: 'nearest' });
  } else body.scrollTop = scroll;
}

function nextName(t, base) {
  let n = base, i = 2;
  while (t.columns.some((c) => c.name === n)) n = `${base}_${i++}`;
  return n;
}

function columnEditor(t, c, i, { upd, struct, pg }) {
  const open = openCols.has(c.id);
  const cu = (fn, key) => upd((x) => fn(x.columns.find((q) => q.id === c.id), x), `${c.id}:${key}`);
  const cs = (fn) => struct((x, d) => fn(x.columns.find((q) => q.id === c.id), x, d));
  const row = h('div', { class: 'col-row' },
    h('button', { class: `keybtn${c.pk ? ' on' : ''}`, title: c.pk ? 'Primary key (click to remove)' : 'Make primary key', 'aria-pressed': String(c.pk), onClick: () => cs((col) => { col.pk = !col.pk; if (col.pk) col.nullable = false; }) }, c.pk ? 'PK' : c.fk ? 'FK' : '·'),
    h('input', { class: 'input', value: c.name, 'aria-label': 'Column name', spellcheck: 'false', onInput: (e) => cu((col) => { col.name = e.target.value.trim(); }, 'name') }),
    h('button', { class: 'input type-in type-btn', title: 'Choose a type', 'aria-label': `Type: ${c.type}`, onClick: (e) => openTypePicker({ anchor: e.currentTarget.getBoundingClientRect(), value: c.type, enums: S.project.draft.enums.map(enumLabel), onPick: (type) => cs((col) => { col.type = type; }) }) }, c.type),
    h('button', { class: `null-chip${c.nullable ? '' : ' req'}`, title: c.nullable ? 'Nullable: click to require a value' : 'Required (NOT NULL): click to allow NULL', onClick: () => cs((col) => { col.nullable = !col.nullable; }) }, c.nullable ? 'NULL' : 'REQ'),
    h('button', { class: 'keybtn', 'aria-expanded': String(open), 'aria-label': 'More column options', html: icon(open ? 'chevronDown' : 'chevron'), onClick: () => { open ? openCols.delete(c.id) : openCols.add(c.id); emit('select'); } }));

  const box = h('div', { class: `col${open ? ' open' : ''}`, 'data-col': c.id }, row);
  if (!open) return box;

  const targets = [];
  // Only whole keys can be pointed at: a column that is the entire primary key, or unique on
  // its own. Half of a two-column key is not offered (the database would refuse it).
  for (const o of S.project.draft.tables) {
    const pkCount = o.columns.filter((x) => x.pk).length;
    for (const oc of o.columns) {
      const uniqueIx = o.indexes.some((i) => i.unique && !i.where && i.columnIds.length === 1 && i.columnIds[0] === oc.id);
      if ((oc.pk && pkCount === 1) || oc.unique || uniqueIx || (c.fk?.tableId === o.id && c.fk?.columnId === oc.id)) targets.push({ t: o, c: oc });
    }
  }
  const fkVal = c.fk ? `${c.fk.tableId}|${c.fk.columnId}` : '';

  box.append(h('div', { class: 'col-detail' },
    h('div', { class: 'grid2' },
      h('div', {}, h('label', { class: 'label' }, 'Default'), h('input', { class: 'input mono', value: c.default, list: 'dv-defaults', placeholder: 'none', disabled: !!c.identity, onInput: (e) => cu((col) => { col.default = e.target.value; }, 'default') })),
      h('div', {}, h('label', { class: 'label' }, 'Identity'), h('select', { class: 'select', onChange: (e) => cs((col) => { col.identity = e.target.value; if (col.identity) col.default = ''; }) },
        ...[['', 'none'], ['by default', 'by default'], ['always', 'always']].map(([v, l]) => h('option', { value: v, selected: c.identity === v ? 'selected' : null }, l))))),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: c.unique, onChange: (e) => cs((col) => { col.unique = e.target.checked; }) }), 'Unique'),
    h('div', {}, h('label', { class: 'label' }, 'References'),
      h('select', { class: 'select mono', onChange: (e) => cs((col) => {
        if (!e.target.value) { col.fk = null; return; }
        const [tid, cid] = e.target.value.split('|');
        const target = targets.find((x) => x.t.id === tid && x.c.id === cid);
        col.fk = { tableId: tid, columnId: cid, onDelete: col.fk?.onDelete || 'no action', onUpdate: 'no action', name: col.fk?.name ?? null };
        // The old identity or default belonged to the old type.
        if (col.type !== refType(target.c)) col.default = '';
        col.identity = '';
        col.type = refType(target.c);
      }) },
        h('option', { value: '' }, 'nothing'),
        ...targets.filter((x) => !(x.t.id === t.id && x.c.id === c.id)).map((x) => h('option', { value: `${x.t.id}|${x.c.id}`, selected: fkVal === `${x.t.id}|${x.c.id}` ? 'selected' : null }, `${tableLabel(x.t)}.${x.c.name}`)))),
    c.fk ? h('div', { class: 'grid2' },
      h('div', {}, h('label', { class: 'label' }, 'On delete'), actionSelect(c.fk.onDelete, (v) => cs((col) => { col.fk.onDelete = v; }))),
      h('div', {}, h('label', { class: 'label' }, 'On update'), actionSelect(c.fk.onUpdate, (v) => cs((col) => { col.fk.onUpdate = v; })))) : null,
    h('div', {}, h('label', { class: 'label' }, 'Comment'), h('input', { class: 'input', value: c.comment, placeholder: 'What this value means', onInput: (e) => cu((col) => { col.comment = e.target.value; }, 'comment') })),
    h('div', { class: 'add-row' },
      h('button', { class: 'btn sm ghost', disabled: i === 0, onClick: () => struct((x) => { x.columns.splice(i - 1, 0, x.columns.splice(i, 1)[0]); }) }, 'Move up'),
      h('button', { class: 'btn sm ghost', disabled: i === t.columns.length - 1, onClick: () => struct((x) => { x.columns.splice(i + 1, 0, x.columns.splice(i, 1)[0]); }) }, 'Move down'),
      h('button', { class: 'btn sm danger', html: `${icon('trash')}Remove`, onClick: () => {
        openCols.delete(c.id);
        let gone = { indexes: [], checks: [] };
        edit((d) => { gone = removeColumn(d, t.id, c.id); });
        const more = alsoRemoved(gone);
        if (more) toast(`Removed ${t.name}.${c.name}.${more} Ctrl+Z brings them back.`, { timeout: 8000 });
      } }))));
  return box;
}

const actionSelect = (val, set) => h('select', { class: 'select', onChange: (e) => set(e.target.value) },
  ...ACTIONS.map((a) => h('option', { value: a, selected: a === val ? 'selected' : null }, a)));

function indexesSection(t, struct) {
  const picked = new Set();
  let unique = false;
  const picker = h('div', { class: 'pick' }, ...t.columns.map((c) => {
    const b = h('button', { onClick: () => { picked.has(c.id) ? picked.delete(c.id) : picked.add(c.id); b.classList.toggle('on'); } }, c.name);
    return b;
  }));
  const colName = (id) => t.columns.find((c) => c.id === id)?.name;
  return h('div', {},
    h('h3', {}, `Indexes · ${t.indexes.length}`),
    ...t.indexes.map((ix) => h('div', { class: 'idx' },
      h('span', { class: 'grow' }, `${ix.unique ? 'unique ' : ''}(${ix.columnIds.map(colName).join(', ')})`),
      ix.name ? h('span', { class: 'faint' }, ix.name) : null,
      h('button', { class: 'btn sm ghost icon', 'aria-label': 'Remove index', html: icon('x'), onClick: () => struct((x) => { x.indexes = x.indexes.filter((q) => q.id !== ix.id); }) }))),
    h('details', {}, h('summary', { class: 'faint', style: { cursor: 'pointer', margin: '6px 0' } }, 'Add an index'),
      picker,
      h('div', { class: 'add-row' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', onChange: (e) => { unique = e.target.checked; } }), 'Unique'),
        h('button', { class: 'btn sm', onClick: () => { if (picked.size) struct((x) => x.indexes.push(newIndex({ columnIds: t.columns.filter((c) => picked.has(c.id)).map((c) => c.id), unique }))); } }, 'Add index'))));
}

function checksSection(t, upd, struct) {
  return h('div', {},
    h('h3', {}, `Checks · ${(t.checks || []).length}`, h('button', { class: 'btn sm ghost', html: `${icon('plus')}Check`, onClick: () => struct((x) => x.checks.push(newCheck({ expr: 'true' }))) })),
    ...(t.checks || []).map((k) => h('div', { class: 'add-row' },
      h('input', { class: 'input mono', value: k.expr, placeholder: 'price >= 0', onInput: (e) => upd((x) => { x.checks.find((q) => q.id === k.id).expr = e.target.value; }, `check:${k.id}`) }),
      h('button', { class: 'btn sm ghost icon', 'aria-label': 'Remove check', html: icon('x'), onClick: () => struct((x) => { x.checks = x.checks.filter((q) => q.id !== k.id); }) }))));
}

/** Plain-words list of every relationship touching this table, both directions. */
function relationsSection(t) {
  const rels = relations(S.project.draft).filter((r) => r.from.id === t.id || r.to.id === t.id);
  const one = (r) => r.column.unique || (r.column.pk && r.from.columns.filter((c) => c.pk).length === 1);
  const line = (r) => {
    const out = r.from.id === t.id;
    const text = out
      ? `belongs to ${r.to.name}${one(r) ? ' (one-to-one)' : ''}`
      : `has ${one(r) ? 'one' : 'many'} ${r.from.name}`;
    return h('button', { class: 'rel-line', title: 'Select this relationship', onClick: () => { select(r.from.id, r.column.id, r.column.id); emit('center', { tableId: out ? r.to.id : r.from.id }); } },
      h('span', { class: 'rel-card mono' }, out ? (one(r) ? '1─1' : 'N─1') : (one(r) ? '1─1' : '1─N')),
      h('span', {}, text),
      h('span', { class: 'faint mono' }, `${r.from.name}.${r.column.name}`));
  };
  return h('div', {},
    h('h3', {}, `Relationships · ${rels.length}`, h('button', { class: 'btn sm ghost', title: 'Link two tables through a junction table', onClick: () => openRelate({ oneId: t.id, kind: 'many-to-many' }) }, 'Many-to-many…')),
    rels.length ? h('div', { class: 'rel-list' }, ...rels.map(line)) : h('p', { class: 'faint', style: { fontSize: '12px', margin: 0 } }, 'None yet. Drag the ● at the end of a column onto another table: one-to-many or one-to-one is worked out from the columns.'));
}
