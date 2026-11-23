// "Add relationship": pick two tables and a kind; see exactly what will be added before saying yes.

import { S, edit, select, emit } from './state.js';
import { h, fill, toast } from './dom.js';
import { modal } from './dialogs.js';
import { addRelationship, keyOf, singular } from '../core/relate.js';
import { tableLabel } from '../core/model.js';

const KINDS = [
  { id: 'one-to-many', title: 'One to many', pic: '1 ──< N', blurb: (a, b) => `One ${singular(a)} has many ${b}` },
  { id: 'one-to-one', title: 'One to one', pic: '1 ─── 1', blurb: (a, b) => `One ${singular(a)} has at most one ${singular(b)}` },
  { id: 'many-to-many', title: 'Many to many', pic: 'N >─< N', blurb: (a, b) => `${a} and ${b} link freely, through a junction table` },
  { id: 'self', title: 'Tree (self)', pic: '↺ parent', blurb: (a) => `A ${singular(a)} can have a parent ${singular(a)}` },
];

export function openRelate({ oneId = null, manyId = null, kind = 'one-to-many' } = {}) {
  const tables = S.project.draft.tables;
  if (!tables.length) { toast('Add a table first.'); return; }
  const own = tables.filter((t) => !t.external);
  const st = {
    kind, oneId: oneId || own[0]?.id || tables[0].id,
    manyId: manyId || (own.find((t) => t.id !== (oneId || own[0]?.id)) || own[0]).id,
    columnName: '', required: true, onDelete: '',
  };
  const body = h('div');
  const err = h('p', { class: 'rel-err' });
  const ok = h('button', { class: 'btn primary' }, 'Add relationship');
  const close = modal({ title: 'Add a relationship', body, foot: [ok] });

  const tableSelect = (val, set, includeExternal) => h('select', { class: 'select mono', onChange: (e) => { set(e.target.value); draw(); } },
    ...tables.filter((t) => includeExternal || !t.external).map((t) => h('option', { value: t.id, selected: t.id === val ? 'selected' : null }, tableLabel(t))));

  function preview() {
    const a = tables.find((t) => t.id === st.oneId);
    const b = tables.find((t) => t.id === (st.kind === 'self' ? st.oneId : st.manyId));
    const key = a && keyOf(a);
    if (!key) return { error: `${a?.name} has no primary key or unique column. Give it an id first.` };
    if (st.kind === 'many-to-many') {
      const kb = keyOf(b);
      if (!kb) return { error: `${b.name} has no primary key or unique column.` };
      const jn = st.columnName || (a === b ? `${singular(a.name)}_links` : `${singular(a.name)}_${b.name}`);
      return { lines: [`New table <b>${jn}</b>`, `${jn}.${singular(a.name)}_${key.name} → ${a.name}.${key.name}`, `${jn}.${a === b ? 'related_' : ''}${singular(b.name)}_${kb.name} → ${b.name}.${kb.name}`, 'Both columns form the primary key; deleting either side deletes the link.'] };
    }
    const col = st.columnName || (st.kind === 'self' ? `parent_${key.name}` : `${singular(a.name)}_${key.name}`);
    return { lines: [`New column <b>${b.name}.${col}</b> (${key.type}) → ${a.name}.${key.name}`,
      st.kind === 'one-to-one' ? 'Marked unique, so each row is used at most once.' : 'Indexed, so lookups by it stay fast.',
      st.kind === 'self' ? 'Optional, so top-level rows have no parent.' : st.required ? `Required: every ${singular(b.name)} needs a ${singular(a.name)}.` : `Optional: a ${singular(b.name)} may have no ${singular(a.name)}.`] };
  }

  function draw() {
    const a = tables.find((t) => t.id === st.oneId);
    const b = tables.find((t) => t.id === st.manyId);
    const kinds = h('div', { class: 'rel-kinds', role: 'radiogroup' }, ...KINDS.map((k) => h('button', {
      class: `rel-kind${st.kind === k.id ? ' on' : ''}`, role: 'radio', 'aria-checked': String(st.kind === k.id), onClick: () => { st.kind = k.id; draw(); },
    }, h('span', { class: 'rel-pic mono' }, k.pic), h('b', {}, k.title))));
    const p = preview();
    const many = st.kind === 'self' ? null : h('div', { class: 'field' }, h('label', { class: 'label' }, st.kind === 'many-to-many' ? 'and' : st.kind === 'one-to-one' ? 'has one' : 'has many'), tableSelect(st.manyId, (v) => { st.manyId = v; }, false));
    fill(body, kinds,
      h('p', { class: 'rel-sentence' }, KINDS.find((k) => k.id === st.kind).blurb(a?.name || '…', b?.name || '…')),
      h('div', { class: 'grid2', style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' } },
        h('div', { class: 'field' }, h('label', { class: 'label' }, st.kind === 'many-to-many' ? 'Link' : st.kind === 'self' ? 'Table' : 'One'), tableSelect(st.oneId, (v) => { st.oneId = v; }, true)),
        many),
      h('div', { class: 'grid2', style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' } },
        h('div', { class: 'field' }, h('label', { class: 'label' }, st.kind === 'many-to-many' ? 'Junction table name' : 'Column name'),
          h('input', { class: 'input mono', value: st.columnName, placeholder: 'automatic', onInput: (e) => { st.columnName = e.target.value.trim(); refreshPreview(); } })),
        st.kind === 'many-to-many' || st.kind === 'self' ? null : h('div', { class: 'field' }, h('label', { class: 'label' }, 'Required'),
          h('label', { class: 'check', style: { height: '32px' } }, h('input', { type: 'checkbox', checked: st.required, onChange: (e) => { st.required = e.target.checked; refreshPreview(); } }), `every ${b ? singular(b.name) : 'row'} needs one`))),
      h('div', { class: 'rel-preview', id: 'rel-preview' }), err);
    refreshPreview();
  }

  function refreshPreview() {
    const p = preview();
    const box = body.querySelector('#rel-preview');
    box.innerHTML = p.error ? '' : `<div class="label">What gets added</div>${p.lines.map((l) => `<div>${l}</div>`).join('')}`;
    err.textContent = p.error || '';
    ok.disabled = !!p.error;
  }

  ok.addEventListener('click', () => {
    let res;
    try {
      edit((s) => {
        res = addRelationship(s, {
          kind: st.kind === 'self' ? 'one-to-many' : st.kind, oneId: st.oneId, manyId: st.kind === 'self' ? st.oneId : st.manyId,
          columnName: st.columnName || undefined, junctionName: st.columnName || undefined, required: st.required,
        });
      });
    } catch (e) { err.textContent = e.message; return; }
    close();
    select(res.tableId, res.columnIds[0]);
    emit('center', { tableId: res.tableId });
    toast(res.text);
  });
  draw();
}
