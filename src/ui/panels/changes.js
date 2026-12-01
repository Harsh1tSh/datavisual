// Changes: the live diff against the last version, its SQL per database, and Save version.

import { S, edit, select, emit, currentPlan, currentLint, changed, flush } from '../state.js';
import { h, fill, icon, highlightSql, copy, download, toast } from '../dom.js';
import { DIALECTS, migrationFile, fileName, suggestName } from '../../core/sqlgen.js';
import { saveVersion, lastSnapshot, versionFileName } from '../../core/project.js';
import { clone } from '../../core/model.js';

let draftName = null;
let draftNameFor = null;

const GLYPH = (op) => (/drop|removeValue/.test(op.op) ? ['del', '−'] : /create|add/.test(op.op) ? ['add', '+'] : ['chg', '~']);

export function renderChanges(body, ctx) {
  const p = S.project;
  const dialect = S.viewDialect || p.settings.dialect;
  const plan = currentPlan(dialect);
  const n = p.versions.length + 1;

  if (!plan.ops.length) {
    const last = p.versions[p.versions.length - 1];
    fill(body, h('div', { class: 'panel-empty', html: `${icon('check')}<b>No changes since ${last ? `version ${last.n}` : 'you started'}</b>` }),
      h('p', { class: 'faint', style: { textAlign: 'center', marginTop: '-12px' } }, last
        ? 'Edit the canvas and every change appears here, with the SQL it will write.'
        : 'Add tables to the canvas. Your first version becomes the migration that creates them all.'));
    return;
  }

  const key = `${p.id}:${p.versions.length}`;
  if (draftNameFor !== key) { draftName = null; draftNameFor = key; }
  const suggested = suggestName(plan.ops);
  const name = draftName ?? suggested;
  const now = new Date();
  const fname = () => fileName({ n, name: nameIn.value || suggested, createdAt: now.toISOString() }, p.settings.fileNaming, p.versions);

  const counts = { add: 0, chg: 0, del: 0 };
  for (const op of plan.ops) counts[GLYPH(op)[0]]++;
  const risky = plan.ops.filter((o) => o.severity);

  const fnameEl = h('div', { class: 'filename' });
  const nameIn = h('input', { class: 'input', value: name, 'aria-label': 'Version name', spellcheck: 'false', onInput: (e) => { draftName = e.target.value; fnameEl.textContent = fname(); } });
  fnameEl.textContent = fname();
  // Errors make SQL that can't run: they must be fixed first. Warnings only need a tick.
  const errors = currentLint().filter((i) => i.level === 'error');
  let reviewed = !risky.length;
  const saveBtn = h('button', { class: 'btn primary', disabled: !reviewed || errors.length > 0, onClick: doSave }, `Save version ${n}`);
  const blocked = errors.length ? h('div', { class: 'review blocked', role: 'alert' },
    h('span', {}, h('b', {}, `${errors.length} problem${errors.length > 1 ? 's' : ''} would make this migration fail: `),
      errors.slice(0, 3).map((i) => i.text).join('; '), errors.length > 3 ? '…' : '', '. '),
    h('button', { class: 'btn sm', onClick: () => ctx.showPanel('doctor', true) }, 'Show in Doctor')) : null;

  const review = risky.length ? h('label', { class: 'review' },
    h('input', { type: 'checkbox', onChange: (e) => { reviewed = e.target.checked; saveBtn.disabled = !reviewed || errors.length > 0; } }),
    h('span', {}, h('b', {}, `${risky.length} change${risky.length > 1 ? 's' : ''} can lose data or fail on existing rows.`), ' I have read them (marked below) and want to save anyway.')) : null;

  const ops = h('ul', { class: 'ops' }, ...plan.ops.map((op) => {
    const [cls, g] = GLYPH(op);
    const tid = op.table?.id;
    return h('li', { class: `op ${cls}${op.severity ? ` ${op.severity}` : ''}`, title: op.severity === 'danger' ? 'Destructive' : op.severity === 'caution' ? 'May fail on existing data' : '',
      onClick: () => { if (tid && p.draft.tables.some((t) => t.id === tid)) { select(tid); emit('center', { tableId: tid }); } } },
    h('span', { class: 'g' }, g), h('span', {}, op.text));
  }));

  const file = migrationFile(lastSnapshot(p), p.draft, dialect, { title: `Version ${n}: ${name}`, project: p.name, wrapInTransaction: p.settings.wrapInTransaction }).text;
  const dbtabs = h('div', { class: 'dbtabs', role: 'tablist' }, ...Object.values(DIALECTS).map((d) => h('button', {
    class: d.id === dialect ? 'on' : '', role: 'tab', onClick: () => { S.viewDialect = d.id; renderChanges(body, ctx); },
  }, d.label.replace(' / MariaDB', ''))));

  fill(body, 
    h('div', { class: 'summary' },
      counts.add ? h('span', { class: 'chip ok' }, `+${counts.add} added`) : null,
      counts.chg ? h('span', { class: 'chip warn' }, `~${counts.chg} changed`) : null,
      counts.del ? h('span', { class: 'chip danger' }, `−${counts.del} removed`) : null,
      h('span', { class: 'chip' }, `since ${p.versions.length ? `v${p.versions.length}` : 'empty'}`)),
    h('div', { class: 'save-box' },
      h('label', { class: 'label' }, `Save as version ${n}`),
      h('div', { class: 'row', style: { marginTop: 0 } }, nameIn, saveBtn),
      fnameEl, blocked, review),
    h('h3', {}, `What changes · ${plan.ops.length}`,
      h('button', { class: 'btn sm ghost danger', html: `${icon('undo')}Discard`, title: 'Go back to the last saved version (undoable)', onClick: () => {
        const snap = clone(lastSnapshot(p));
        edit((d) => { d.tables = snap.tables; d.enums = snap.enums; });
        toast('Draft reset to the last version. Ctrl+Z brings your changes back.');
      } })),
    ops,
    h('h3', {}, 'SQL it will write'),
    h('div', { class: 'code-head' }, dbtabs, h('span', { class: 'grow' }),
      h('button', { class: 'btn sm ghost icon', title: 'Copy SQL', 'aria-label': 'Copy SQL', html: icon('copy'), onClick: () => copy(file, 'SQL copied') })),
    h('pre', { class: 'code', html: highlightSql(file) }));

  async function doSave() {
    if (currentLint().some((i) => i.level === 'error')) return;
    const vname = (nameIn.value || suggested).trim();
    const v = saveVersion(p, vname, new Date());
    draftName = null;
    changed({ structural: true });
    await flush();
    const f = v.files[p.settings.dialect];
    const fn = versionFileName(p, v);
    toast(h('span', {}, `Saved version ${v.n} · `, h('span', { class: 'mono' }, fn)), {
      timeout: 9000,
      actions: [
        { label: 'Download', run: () => download(fn, f.up, 'application/sql') },
        { label: 'Copy', run: () => copy(f.up, 'Migration copied') },
      ],
    });
    ctx.showPanel('versions', true);
  }
}
