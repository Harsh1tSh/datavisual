// Doctor: schema checks in plain words, with one-click fixes.

import { S, select, emit, currentLint } from '../state.js';
import { h, fill, icon } from '../dom.js';
import { applyFix, fixAll } from '../actions.js';

const FIX_LABEL = {
  'enable-rls': 'Enable RLS', 'add-pk': 'Add an id column', 'use-jsonb': 'Use jsonb', 'use-timestamptz': 'Use timestamptz',
  'add-fk-index': 'Add index', 'match-fk-type': 'Match the type', 'quote-default': 'Quote it',
  'no-set-null': 'Use cascade', 'no-identity': 'Remove identity', 'not-null': 'Make it required',
};

export function renderDoctor(body) {
  const issues = currentLint();
  if (!issues.length) {
    fill(body, h('div', { class: 'panel-empty', html: `${icon('check')}<b>No problems found</b><br>Keys, types, indexes${S.project.settings.dialect === 'supabase' ? ', RLS' : ''} and names all check out.` }));
    return;
  }
  const fixable = issues.filter((i) => i.fix);
  const errors = issues.filter((i) => i.level === 'error');
  const warns = issues.filter((i) => i.level === 'warn');
  const infos = issues.filter((i) => i.level === 'info');
  const item = (i) => h('div', { class: `issue ${i.level}`, onClick: (e) => {
    if (e.target.closest('button')) return;
    if (i.tableId) { select(i.tableId, i.columnId || null); emit('center', { tableId: i.tableId }); }
  } },
  h('span', { html: icon(i.level === 'info' ? 'info' : 'alert') }),
  h('div', {}, h('b', {}, i.text), h('p', {}, i.why),
    i.fix ? h('button', { class: 'btn sm', onClick: () => applyFix(i) }, FIX_LABEL[i.fix] || 'Fix') : null));

  fill(body, 
    h('div', { class: 'summary' },
      errors.length ? h('span', { class: 'chip danger' }, `${errors.length} block saving`) : null,
      warns.length ? h('span', { class: 'chip warn' }, `${warns.length} to fix`) : null,
      infos.length ? h('span', { class: 'chip' }, `${infos.length} suggestion${infos.length > 1 ? 's' : ''}`) : null,
      fixable.length > 1 ? h('button', { class: 'btn sm', style: { marginLeft: 'auto' }, onClick: () => fixAll(fixable) }, `Fix all ${fixable.length}`) : null),
    errors.length ? h('h3', {}, 'Must fix before saving') : null, ...errors.map(item),
    warns.length ? h('h3', {}, 'Should fix') : null, ...warns.map(item),
    infos.length ? h('h3', {}, 'Worth a look') : null, ...infos.map(item));
}
