// Home: what DataVisual is, and every project as a card with a real diagram thumbnail.

import { listProjects, putProject, deleteProject, persistent } from './store.js';
import { h, icon, LOGO, openMenu, timeAgo, toast, download } from './dom.js';
import { newProject, clone } from '../core/model.js';
import { bounds } from '../core/geometry.js';
import { cardSvg, edgesSvg, enumNamesOf } from './render-svg.js';
import { DIALECTS } from '../core/sqlgen.js';
import { pending, backupJson } from '../core/project.js';
import { openProject, toggleTheme } from './app.js';
import { openImport, openNewProject } from './dialogs.js';
import { sampleProject } from './sample.js';

function thumb(p) {
  const s = p.draft;
  const b = bounds(s.tables);
  if (!b) return `<svg viewBox="0 0 300 150"><text x="150" y="80" text-anchor="middle" fill="var(--text-3)" font-size="12" font-family="var(--font)">Empty canvas</text></svg>`;
  const pad = 40;
  const enums = enumNamesOf(s);
  return `<svg viewBox="${b.x - pad} ${b.y - pad} ${b.w + pad * 2} ${b.h + pad * 2}" preserveAspectRatio="xMidYMid meet">
    <g>${edgesSvg(s)}</g><g>${s.tables.map((t) => cardSvg(t, { enums })).join('')}</g></svg>`;
}

export async function renderHome(root) {
  const projects = await listProjects();
  const durable = await persistent();

  const grid = h('div', { class: 'grid' },
    h('button', { class: 'pcard new', onClick: () => openNewProject() },
      h('span', { class: 'plus', html: icon('plus') }), h('b', {}, 'New project'), h('small', {}, 'Blank canvas or a starting schema')),
    h('button', { class: 'pcard new', onClick: () => openImport('migrations') },
      h('span', { class: 'plus', html: icon('folder') }), h('b', {}, 'Open migrations'), h('small', {}, 'A migrations folder, SQL dump or Supabase'))
  );

  for (const p of projects) {
    // One damaged project must never hide the others: each card is built on its own, and a
    // card that can't be drawn becomes a plain one that can still be downloaded or deleted.
    try { grid.append(projectCard(p)); } catch (err) {
      console.error(err);
      grid.append(brokenCard(p, err));
    }
  }

  function brokenCard(p, err) {
    const name = typeof p?.name === 'string' ? p.name : 'Damaged project';
    return h('div', { class: 'pcard broken' },
      h('div', { class: 'pcard-thumb' }, h('p', { class: 'faint', style: { padding: '16px' } }, `This project can’t be drawn (${err.message}).`)),
      h('div', { class: 'pcard-body' },
        h('div', { class: 'pcard-name' }, name),
        h('div', { class: 'pcard-meta' },
          h('button', { class: 'btn sm', onClick: () => download(`${name}.datavisual.json`, JSON.stringify({ format: 'datavisual', formatVersion: 1, exportedAt: new Date().toISOString(), project: p }, null, 2), 'application/json') }, 'Download backup'),
          h('button', { class: 'btn sm danger', onClick: async () => { await deleteProject(p.id); rerender(); toast(`Deleted "${name}"`, { actions: [{ label: 'Undo', run: async () => { await putProject(p); rerender(); } }], timeout: 8000 }); } }, 'Delete'))));
  }

  function projectCard(p) {
    let changes = 0;
    try { changes = pending(p).ops.length; } catch { /* a broken draft still lists */ }
    const card = h('div', { class: 'pcard', role: 'button', tabindex: '0', onClick: (e) => { if (!e.target.closest('.pcard-menu')) openProject(p.id); }, onKeydown: (e) => { if (e.key === 'Enter') openProject(p.id); } },
      h('div', { class: 'pcard-thumb', html: thumb(p) }),
      h('div', { class: 'pcard-body' },
        h('div', { class: 'pcard-name' }, p.name),
        h('div', { class: 'pcard-meta' },
          h('span', { class: 'chip' }, DIALECTS[p.settings.dialect]?.label || 'Postgres'),
          h('span', {}, `${p.draft.tables.filter((t) => !t.external).length} tables`),
          h('span', {}, '·'),
          h('span', {}, `v${p.versions.length}`),
          changes ? h('span', { class: 'chip warn' }, `${changes} unsaved`) : null,
          h('span', { style: { marginLeft: 'auto' } }, timeAgo(p.updatedAt)))),
      h('button', { class: 'btn sm icon pcard-menu', 'aria-label': `More for ${p.name}`, html: icon('more'), onClick: (e) => {
        e.stopPropagation();
        openMenu(e.currentTarget, [
          { label: 'Duplicate', icon: 'copy', run: async () => { const c = clone(p); c.id = newProject().id; c.name = `${p.name} copy`; c.updatedAt = new Date().toISOString(); await putProject(c); rerender(); } },
          { label: 'Download backup', icon: 'download', run: () => download(`${p.name}.datavisual.json`, backupJson(p), 'application/json') },
          '-',
          { label: 'Delete project', icon: 'trash', danger: true, run: async () => {
            await deleteProject(p.id);
            rerender();
            toast(`Deleted "${p.name}"`, { actions: [{ label: 'Undo', run: async () => { await putProject(p); rerender(); } }], timeout: 8000 });
          } },
        ]);
      } }));
    return card;
  }

  const rerender = () => renderHome(root);
  const page = h('div', { class: 'home' }, h('div', { class: 'home-inner' },
    h('header', { class: 'home-top' },
      h('div', { class: 'brand', html: `${LOGO}<span>DataVisual</span>` }),
      h('div', { class: 'tb-group' },
        h('button', { class: 'btn ghost', onClick: () => openImport('backup') , html: `${icon('upload')}<span class="hide-sm">Restore backup</span>` }),
        h('button', { class: 'btn ghost icon', 'aria-label': 'Toggle theme', onClick: toggleTheme, html: icon('sun') }))),
    h('section', { class: 'hero' },
      h('div', {},
        h('h1', { html: 'Design the schema.<br><em>Ship the migration.</em>' }),
        h('p', {}, 'Draw tables, types and relationships without touching a live database. Every saved version becomes a migration file for Supabase, Postgres, MySQL or SQLite, written on top of the one before.')),
      h('div', { class: 'hero-facts' },
        fact('lock', 'Never connects to a database', 'Import by pasting SQL or a read-only query result. Nothing runs anywhere.'),
        fact('versions', 'Versions become migrations', 'Renames stay renames. Risky changes are flagged before you save.'),
        fact('context', 'Context in one click', 'Copy the whole schema as Markdown for docs, reviews or an AI assistant.'))),
    h('div', { class: 'section-head' },
      h('h2', {}, projects.length ? `Projects · ${projects.length}` : 'Start'),
      projects.length ? null : h('button', { class: 'btn sm', onClick: async () => { const p = sampleProject(); await putProject(p); openProject(p.id); } }, 'Open the sample shop')),
    grid,
    durable ? null : h('p', { class: 'faint', style: { marginTop: '24px' } }, 'This browser is blocking storage (private window?). Projects last only until this tab closes. Download backups to keep them.')));

  root.replaceChildren(page);
  return () => {};
}

function fact(ic, title, text) {
  return h('div', { class: 'fact' }, h('span', { html: icon(ic) }), h('div', {}, h('b', {}, title), text));
}
