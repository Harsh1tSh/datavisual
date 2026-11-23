// Project overview (nothing selected): stats, settings, enums, shortcuts.

import { S, edit, changed, select, emit } from '../state.js';
import { h, fill, icon } from '../dom.js';
import { newEnum, renameEnum, relations, enumLabel } from '../../core/model.js';
import { DIALECTS } from '../../core/sqlgen.js';

export function renderOverview(body) {
  const p = S.project;
  const s = p.draft;
  const own = s.tables.filter((t) => !t.external);
  const setting = (fn) => { fn(p.settings); changed({ structural: true }); };

  const stats = h('div', { class: 'stat-row' },
    stat(own.length, own.length === 1 ? 'table' : 'tables'),
    stat(relations(s).length, 'relations'),
    stat(p.versions.length, p.versions.length === 1 ? 'version' : 'versions'));

  const settings = h('div', {},
    h('div', { class: 'field' }, h('label', { class: 'label', for: 'dv-db' }, 'Main database'),
      h('select', { id: 'dv-db', class: 'select', onChange: (e) => setting((x) => { x.dialect = e.target.value; }) },
        ...Object.values(DIALECTS).map((d) => h('option', { value: d.id, selected: d.id === p.settings.dialect ? 'selected' : null }, d.label)))),
    h('div', { class: 'field' }, h('label', { class: 'label', for: 'dv-naming' }, 'Migration file names'),
      h('select', { id: 'dv-naming', class: 'select', onChange: (e) => setting((x) => { x.fileNaming = e.target.value; }) },
        ...[['supabase', 'Timestamp · 20261123091500_name.sql'], ['numbered', 'Numbered · 0002_name.sql'], ['plain', 'Plain · name.sql']]
          .map(([v, l]) => h('option', { value: v, selected: v === p.settings.fileNaming ? 'selected' : null }, l)))),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: p.settings.wrapInTransaction, onChange: (e) => setting((x) => { x.wrapInTransaction = e.target.checked; }) }),
      'Wrap each migration in BEGIN / COMMIT'),
    h('p', { class: 'faint', style: { margin: '6px 0 0', fontSize: '12px' } }, 'Leave this off for Supabase: its CLI already runs each file in a transaction. MySQL ignores it.'));

  const enums = h('div', {}, ...s.enums.map((e) => enumEditor(e)),
    h('button', { class: 'btn sm', html: `${icon('plus')}New enum`, onClick: () => edit((d) => {
      let n = 'status', i = 2;
      while (d.enums.some((x) => x.name === n)) n = `status_${i++}`;
      d.enums.push(newEnum({ name: n, values: ['draft', 'active'] }));
    }) }));

  fill(body, 
    h('h3', {}, 'Project'), stats, tableList(s),
    h('h3', {}, 'Settings'), settings,
    h('h3', {}, `Enums · ${s.enums.length}`), enums,
    h('h3', {}, 'Shortcuts'),
    h('div', { class: 'faint', style: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 12px', fontSize: '12px', justifyItems: 'start', alignItems: 'center' } },
      ...[['N', 'new table'], ['Double-click', 'new table here'], ['Drag ○', 'from a column to another table to link them'], ['Ctrl K', 'find a table or column'], ['F', 'fit to screen'], ['Ctrl Z', 'undo'], ['Delete', 'remove the selected table'], ['Ctrl S', 'save a version']]
        .flatMap(([k, v]) => [h('kbd', {}, k), h('span', {}, v)])));
}

const stat = (n, label) => h('div', { class: 'stat' }, h('b', {}, String(n)), h('span', {}, label));

function enumEditor(e) {
  const used = S.project.draft.tables.reduce((n, t) => n + t.columns.filter((c) => c.type.replace(/\[\]$/, '') === enumLabel(e)).length, 0);
  const addIn = h('input', { class: 'enum-add', placeholder: '+ value', 'aria-label': `Add a value to ${e.name}`, onKeydown: (ev) => {
    if (ev.key !== 'Enter') return;
    const v = ev.target.value.trim();
    if (!v) return;
    edit((d) => { const x = d.enums.find((q) => q.id === e.id); if (!x.values.includes(v)) x.values.push(v); });
    setTimeout(() => document.querySelector(`[aria-label="Add a value to ${e.name}"]`)?.focus(), 20);
  } });
  return h('div', { class: 'enum' },
    h('div', { class: 'enum-head' },
      h('input', { class: 'input', value: e.name, 'aria-label': 'Enum name', spellcheck: 'false', onChange: (ev) => edit((d) => renameEnum(d, e.id, ev.target.value.trim() || e.name)) }),
      h('span', { class: 'faint', style: { fontSize: '11px', whiteSpace: 'nowrap' } }, `${used} col${used === 1 ? '' : 's'}`),
      h('button', { class: 'btn sm ghost icon', 'aria-label': `Delete enum ${e.name}`, title: used ? 'Columns still use this enum' : 'Delete enum', disabled: used > 0, html: icon('trash'), onClick: () => edit((d) => { d.enums = d.enums.filter((x) => x.id !== e.id); }) })),
    h('div', { class: 'enum-values' },
      ...e.values.map((v) => h('span', { class: 'enum-val' }, v,
        h('button', { 'aria-label': `Remove ${v}`, html: '×', onClick: () => edit((d) => { const x = d.enums.find((q) => q.id === e.id); x.values = x.values.filter((q) => q !== v); }) }))),
      addIn));
}

/** Every table, filterable; click to jump there on the canvas. */
function tableList(s) {
  const list = h('div', { class: 'tlist' });
  const draw = (q = '') => {
    const rows = s.tables.filter((t) => !q || t.name.includes(q) || t.columns.some((c) => c.name.includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name));
    fill(list, ...rows.map((t) => h('button', { class: 'tl-row', onClick: () => { select(t.id); emit('center', { tableId: t.id }); } },
      h('span', { class: 'mono' }, t.schema !== 'public' ? `${t.schema}.${t.name}` : t.name),
      h('span', { class: 'faint' }, `${t.columns.length} col${t.columns.length === 1 ? '' : 's'}`))),
    rows.length ? null : h('p', { class: 'faint' }, 'No match.'));
  };
  draw();
  return h('div', { class: 'field' },
    h('input', { class: 'input', placeholder: `Find among ${s.tables.length} tables…`, 'aria-label': 'Filter tables', onInput: (e) => draw(e.target.value.trim().toLowerCase()) }),
    list);
}
