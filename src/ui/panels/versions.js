// Versions: the timeline of saved migrations, their frozen files, and project downloads.

import { S, edit, emit, currentPlan } from '../state.js';
import { h, fill, icon, highlightSql, copy, download, toast, timeAgo } from '../dom.js';
import { DIALECTS, fileName, schemaFile } from '../../core/sqlgen.js';
import { migrationsZip } from '../../core/project.js';
import { schemaMarkdown } from '../../core/context.js';
import { clone } from '../../core/model.js';
import { summarize } from '../../core/import/report.js';

let openId = null;
let dir = 'up';
let vdb = null;
let seenCount = -1;

export function renderVersions(body, ctx) {
  const p = S.project;
  const db = vdb && DIALECTS[vdb] ? vdb : p.settings.dialect;
  const label = DIALECTS[db].label;
  if ((openId === null || seenCount !== p.versions.length) && p.versions.length) openId = p.versions[p.versions.length - 1].id;
  seenCount = p.versions.length;
  const pendingOps = currentPlan(p.settings.dialect).ops.length;

  const exportGrid = h('div', { class: 'export-grid' },
    h('button', { class: 'btn', disabled: !p.versions.length, html: `${icon('folder')}All migrations`, title: `Zip of every ${label} migration, laid out for your project`, onClick: () => {
      download(`${slug(p.name)}-${db}-migrations.zip`, new Blob([migrationsZip(p, db)], { type: 'application/zip' }));
    } }),
    h('button', { class: 'btn', html: `${icon('file')}schema.sql`, title: 'The whole current design as one CREATE script', onClick: () => download(`${slug(p.name)}-${db}-schema.sql`, schemaFile(p.draft, db, { project: p.name }), 'application/sql') }),
    h('button', { class: 'btn', html: `${icon('context')}SCHEMA.md`, title: 'Markdown context for docs and AI assistants', onClick: () => download('SCHEMA.md', schemaMarkdown(p.draft, { project: p.name, dialect: label }), 'text/markdown') }),
    h('button', { class: 'btn', html: `${icon('copy')}Copy context`, title: 'Copy the schema as Markdown', onClick: () => copy(schemaMarkdown(p.draft, { project: p.name, dialect: label }), 'Schema context copied') }));

  const dbtabs = h('div', { class: 'dbtabs' }, ...Object.values(DIALECTS).map((d) => h('button', {
    class: d.id === db ? 'on' : '', onClick: () => { vdb = d.id; renderVersions(body, ctx); },
  }, d.label.replace(' / MariaDB', ''))));

  const list = h('ul', { class: 'vlist' });
  if (pendingOps) {
    list.append(h('li', { class: 'vitem draft' }, h('span', { class: 'vdot' }),
      h('button', { class: 'vbtn', onClick: () => ctx.showPanel('changes', true) },
        h('div', { class: 'vtitle' }, 'Unsaved draft', h('span', { class: 'chip warn' }, `${pendingOps} change${pendingOps > 1 ? 's' : ''}`)),
        h('div', { class: 'vmeta' }, 'Review and save it in Changes'))));
  }
  const versions = [...p.versions].reverse();
  versions.forEach((v, i) => {
    const open = v.id === openId;
    const f = v.files[db];
    const fn = fileName(v, p.settings.fileNaming);
    const rep = v.report ? summarize(v.report.skipped) : null;
    // Warnings describe a generated file. Your own imported file is shown as written, so
    // they don't apply to it.
    const warns = f.original ? [] : f.warnings || [];
    const item = h('li', { class: `vitem${i === 0 ? ' latest' : ''}${open ? ' open' : ''}` }, h('span', { class: 'vdot' }),
      h('button', { class: 'vbtn', 'aria-expanded': String(open), onClick: () => { openId = open ? '' : v.id; renderVersions(body, ctx); } },
        h('div', { class: 'vtitle' }, h('span', { class: 'n' }, `v${v.n}`), v.name,
          v.baseline ? h('span', { class: 'chip', title: 'Imported: already applied to a database elsewhere' }, 'applied') : null,
          rep?.problems ? h('span', { class: 'chip warn', title: 'Some statements in this file could not be read. Open it to see which.' }, `⚠ ${rep.problems} unread`) : null,
          warns.length ? h('span', { class: 'chip warn', title: `The ${label} file for this version has ${warns.length} step${warns.length > 1 ? 's' : ''} that can fail on existing rows or lose data:\n• ${warns.join('\n• ')}` }, `⚠ ${warns.length} to review`) : null),
        h('div', { class: 'vmeta' }, `${fn} · ${timeAgo(v.createdAt)}`)));
    if (open) {
      const text = dir === 'up' ? f.up : f.down;
      const name = dir === 'up' ? fn : fn.replace(/\.sql$/, '.down.sql');
      item.append(h('div', { class: 'vbody' },
        h('div', { class: 'code-head' },
          h('div', { class: 'dbtabs' }, ...['up', 'down'].map((x) => h('button', { class: dir === x ? 'on' : '', onClick: () => { dir = x; renderVersions(body, ctx); } }, x === 'up' ? 'Migration' : 'Rollback'))),
          h('span', { class: 'grow' }),
          h('button', { class: 'btn sm ghost icon', 'aria-label': 'Copy', title: 'Copy', html: icon('copy'), onClick: () => copy(text, 'Migration copied') }),
          h('button', { class: 'btn sm ghost icon', 'aria-label': 'Download', title: `Download ${name}`, html: icon('download'), onClick: () => download(name, text, 'application/sql') })),
        f.original && dir === 'up' ? h('p', { class: 'faint', style: { fontSize: '12px', margin: '0 0 8px' } }, 'Your original file, kept byte for byte.') : null,
        warns.length && dir === 'up' ? h('div', { class: 'review' }, h('b', {}, `⚠ ${warns.length} step${warns.length > 1 ? 's' : ''} to review before running`),
          h('ul', {}, ...warns.map((w) => h('li', {}, w))),
          h('p', { class: 'faint' }, 'They can fail if existing rows break the new rule, or they delete data. The file marks each with ⚠.')) : null,
        h('pre', { class: 'code', html: highlightSql(text) }),
        rep ? readReport(v, rep) : null,
        h('div', { class: 'vactions' },
          h('button', { class: 'btn sm', html: `${icon('undo')}Restore as draft`, title: 'Put this version back on the canvas. Saving then writes a migration that returns to it.', onClick: () => {
            const snap = clone(v.snapshot);
            edit((d) => { d.tables = snap.tables; d.enums = snap.enums; });
            toast(`Canvas restored to v${v.n}. Saving now writes the migration back to it.`);
            emit('show-panel', { name: 'changes' });
          } }))));
    }
    list.append(item);
  });

  fill(body, 
    h('h3', {}, 'Download'), exportGrid,
    h('div', { class: 'code-head', style: { margin: '14px 0 6px' } }, h('span', { class: 'label', style: { margin: 0 } }, 'Files for'), h('span', { class: 'grow' }), dbtabs),
    h('h3', {}, `Timeline · ${p.versions.length}`),
    p.versions.length || pendingOps ? list : null,
    p.versions.length ? null : h('div', { class: 'panel-empty', html: `${icon('versions')}No versions yet. Save one from Changes and its migration file appears here.` }));
}

/** How an imported file was read: what shaped the design, and what was kept as written and why. */
function readReport(v, rep) {
  return h('div', { class: 'read-report' },
    h('div', { class: 'rr-head' }, `How this file was read: ${v.report.applied} statement${v.report.applied === 1 ? '' : 's'} shape the design`),
    ...rep.groups.map((g) => h('details', { class: `rr-group${g.problem ? ' problem' : ''}` },
      h('summary', {}, h('span', { class: `chip${g.problem ? ' warn' : ''}` }, g.label), h('span', { class: 'faint' }, g.why)),
      h('pre', { class: 'code' }, g.items.map((s) => `-- ${s.kind}${s.error ? ` (${s.error})` : ''}\n${s.text}${s.dynamic ? `\n-- runs at run time: ${s.dynamic.join(' | ')}` : ''}`).join('\n\n')))),
    v.report.notes?.length ? h('details', { class: 'rr-group' }, h('summary', {}, h('span', { class: 'chip' }, `${v.report.notes.length} note${v.report.notes.length > 1 ? 's' : ''}`)),
      h('ul', { class: 'faint' }, ...v.report.notes.map((n) => h('li', {}, n)))) : null);
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
