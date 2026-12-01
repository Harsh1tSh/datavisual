// Dialogs: new project, import (SQL, migrations folder, Supabase query, backup), export menu.

import { S, edit } from './state.js';
import { h, icon, copy, download, toast, openMenu, highlightSql } from './dom.js';
import { putProject } from './store.js';
import { newProject, relations, clone, mergeSchema } from '../core/model.js';
import { summaryLine } from '../core/import/report.js';
import { applySql, parseSql } from '../core/import/ddl.js';
import { CATALOG_QUERY, importCatalog } from '../core/import/catalog.js';
import { sortMigrationFiles, guessDialect } from '../core/import/replay.js';
import { projectFromMigrations, projectFromSchema, restoreBackup, backupJson } from '../core/project.js';
import { autoLayout } from '../core/layout.js';
import { schemaMarkdown } from '../core/context.js';
import { schemaFile, DIALECTS } from '../core/sqlgen.js';
import { exportSvg, exportPng } from './export-image.js';
import { sampleProject } from './sample.js';

/** True while a dialog is open: canvas shortcuts must not act behind it. */
export const dialogOpen = () => !!document.querySelector('.scrim');

const FOCUSABLE = 'button:not([disabled]), [href], input:not([type="hidden"]):not([hidden]), select, textarea, [tabindex]:not([tabindex="-1"])';

export function modal({ title, body, foot = [], size = '' }) {
  const opener = document.activeElement;
  const close = () => {
    scrim.remove();
    removeEventListener('keydown', onKey, true);
    // After the key that closed it has finished: an Enter still in progress would otherwise
    // press the button that just got focus and open the dialog again.
    setTimeout(() => { if (opener?.isConnected && !document.querySelector('.scrim')) opener.focus?.(); }, 0);
  };
  // Captured first, so no shortcut behind the dialog ever sees a key while it is open.
  const onKey = (e) => {
    if (!scrim.isConnected) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'Tab') {
      // Keep focus inside the dialog.
      const items = [...dialog.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null || x === document.activeElement);
      if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1];
      if (!dialog.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  const dialog = h('div', { class: `dialog ${size}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    h('div', { class: 'dialog-head' }, h('h2', {}, title), h('button', { class: 'btn ghost icon', 'aria-label': 'Close', html: icon('x'), onClick: () => close() })),
    h('div', { class: 'dialog-body' }, body),
    foot.length ? h('div', { class: 'dialog-foot' }, ...foot) : null);
  const scrim = h('div', { class: 'scrim', onClick: (e) => { if (e.target === scrim) close(); } }, dialog);
  document.body.append(scrim);
  addEventListener('keydown', onKey, true);
  setTimeout(() => (scrim.querySelector('input:not([hidden]), textarea, select') || dialog).focus(), 30);
  return close;
}

const go = (id) => { location.hash = `#/p/${id}`; };

export function openNewProject() {
  const name = h('input', { class: 'input', value: '', placeholder: 'e.g. Habit tracker' });
  const db = h('select', { class: 'select' }, ...Object.values(DIALECTS).map((d) => h('option', { value: d.id }, d.label)));
  const create = async () => {
    const p = newProject(name.value.trim() || 'Untitled project');
    p.settings.dialect = db.value;
    if (db.value === 'mysql' || db.value === 'sqlite') p.settings.fileNaming = 'numbered';
    await putProject(p); close(); go(p.id);
  };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') create(); });
  const close = modal({ title: 'New project', size: 'sm', body: h('div', {},
    h('div', { class: 'field' }, h('label', { class: 'label' }, 'Name'), name),
    h('div', { class: 'field' }, h('label', { class: 'label' }, 'Main database'), db),
    h('p', { class: 'faint' }, 'You can switch databases at any time; every version keeps files for all of them.')),
  foot: [
    h('button', { class: 'btn ghost', onClick: async () => { const p = sampleProject(); await putProject(p); close(); go(p.id); } }, 'Open the sample instead'),
    h('button', { class: 'btn primary', onClick: create }, 'Create project')] });
}

/** tab: 'sql' | 'migrations' | 'supabase' | 'backup'. into: add to the open project. */
export function openImport(tab = 'sql', { into = false } = {}) {
  let current = tab;
  const tabs = h('div', { class: 'tabs', role: 'tablist' });
  const pane = h('div', { style: { marginTop: '16px' } });
  const foot = h('div', { style: { display: 'contents' } });
  const close = modal({ title: into ? 'Import into this design' : 'Open existing work', body: h('div', {}, tabs, pane), foot: [foot] });
  const TABS = into ? [['sql', 'SQL or dump'], ['migrations', 'Migrations folder'], ['supabase', 'From Supabase']]
    : [['migrations', 'Migrations folder'], ['sql', 'SQL or dump'], ['supabase', 'From Supabase'], ['backup', 'Backup file']];
  if (into && current === 'backup') current = 'sql';
  const draw = () => {
    tabs.replaceChildren(...TABS.map(([id, l]) => h('button', { class: `tab${current === id ? ' on' : ''}`, role: 'tab', onClick: () => { current = id; draw(); } }, l)));
    ({ sql: sqlPane, migrations: migrationsPane, supabase: supabasePane, backup: backupPane })[current]();
  };

  // Finishing: either merge into the open draft or create a project.
  async function finishSchema(schema, name, report, dialect = 'supabase') {
    if (into && S.project) {
      let r;
      try {
        // Tables the design already has are kept; links from new tables to them are pointed
        // at the design's own copy, so nothing is left pointing at a table that isn't there.
        const merged = { tables: clone(S.project.draft.tables), enums: clone(S.project.draft.enums) };
        r = mergeSchema(merged, clone(schema));
        autoLayout({ tables: r.tables, enums: [] }, { origin: { x: Math.max(80, ...S.project.draft.tables.map((t) => t.x + 420)), y: 80 } });
        edit((d) => { d.tables = merged.tables; d.enums = merged.enums; });
      } catch (err) { toast(`Couldn't import: ${err.message}`, { timeout: 8000 }); return; }
      close();
      const kept = r.kept ? ` · ${r.kept} already in the design, kept as they are` : '';
      const lost = r.unlinked.length ? ` · ${r.unlinked.length} link${r.unlinked.length === 1 ? '' : 's'} removed (target not found: ${r.unlinked.slice(0, 3).join(', ')})` : '';
      toast(`Imported ${r.tables.length} table${r.tables.length === 1 ? '' : 's'}${kept}${lost}${report}`, { timeout: lost ? 10000 : 5000 });
      return;
    }
    const p = projectFromSchema(name, schema, dialect);
    await putProject(p); close(); go(p.id);
    toast(`Imported as version 1 (marked as already applied)${report}`);
  }

  /** ALTER-only SQL pasted into a design changes the design itself. */
  function applyAlters(text) {
    const before = JSON.stringify(S.project.draft);
    const r = applySql(clone(S.project.draft), text);
    if (JSON.stringify(r.schema) === before) return false;
    edit((d) => { d.tables = r.schema.tables; d.enums = r.schema.enums; });
    close();
    toast(`Applied ${r.applied || 'the'} change${r.applied === 1 ? '' : 's'} to the design${skipNote(r.skipped)}`);
    return true;
  }

  // What wasn't drawn, grouped by why (see core/import/report.js).
  function skipNote(skipped, long = false) {
    const line = summaryLine(skipped);
    if (!line) return '';
    return long ? ` ${line}.` : ` · ${line}`;
  }

  function sqlPane() {
    const ta = h('textarea', { class: 'textarea mono', rows: 12, placeholder: 'Paste CREATE TABLE statements, a pg_dump / supabase db dump --schema-only file, or a MySQL / SQLite dump…' });
    const out = h('div', { class: 'faint', style: { marginTop: '8px', fontSize: '12px' } });
    let fileName = null; // one uploaded file names the project: showcase.sql → "showcase"
    const fileIn = h('input', { type: 'file', accept: '.sql,.txt', multiple: true, hidden: true, onChange: async (e) => {
      const fs = [...e.target.files];
      ta.value = (await Promise.all(fs.map((f) => f.text()))).join('\n;\n');
      fileName = fs.length === 1 ? fs[0].name.replace(/\.(sql|txt)$/i, '') : null;
      preview();
    } });
    const preview = () => {
      if (!ta.value.trim()) { out.textContent = ''; return; }
      const r = parseSql(ta.value);
      const notes = r.notes.length ? ` Not kept: ${r.notes.slice(0, 4).map((n) => n.replace(/^[^:]*: /, '').replace(/ is not kept.*$| not modelled.*$/, '')).join('; ')}${r.notes.length > 4 ? ` and ${r.notes.length - 4} more` : ''}.` : '';
      out.textContent = `Reads ${r.schema.tables.filter((t) => !t.external).length} tables, ${r.schema.enums.length} enums.${skipNote(r.skipped, true)}${notes}`;
    };
    ta.addEventListener('input', preview);
    pane.replaceChildren(ta, h('div', { class: 'add-row' }, h('button', { class: 'btn sm', html: `${icon('upload')}Open .sql files`, onClick: () => fileIn.click() }), fileIn), out);
    foot.replaceChildren(h('button', { class: 'btn primary', onClick: () => {
      const r = into ? applySql({ tables: [], enums: [] }, ta.value) : parseSql(ta.value);
      if (!r.schema.tables.length) {
        if (into && applyAlters(ta.value)) return;
        toast('No CREATE TABLE statements found in that text, and nothing in it changes this design.');
        return;
      }
      // A MySQL or SQLite dump makes a MySQL or SQLite project, not a Supabase one.
      const guess = guessDialect([{ name: fileName || 'schema.sql', text: ta.value }]);
      finishSchema(r.schema, fileName || 'Imported schema', `${skipNote(r.skipped)}${r.notes.length ? ` · ${r.notes.length} feature${r.notes.length === 1 ? '' : 's'} not kept (listed before importing)` : ''}`, guess === 'mysql' || guess === 'sqlite' ? guess : 'supabase');
    } }, into ? 'Add to the design' : 'Create project'));
  }

  function migrationsPane() {
    let files = [];
    const db = h('select', { class: 'select', style: { width: 'auto' }, onChange: () => { db.dataset.chosen = '1'; } }, ...Object.values(DIALECTS).map((d) => h('option', { value: d.id }, d.label)));
    const list = h('ul', { class: 'filelist' });
    const pickFolder = h('input', { type: 'file', webkitdirectory: true, multiple: true, hidden: true, onChange: (e) => load(e.target.files) });
    const pickFiles = h('input', { type: 'file', accept: '.sql', multiple: true, hidden: true, onChange: (e) => load(e.target.files) });
    const drop = h('div', { class: 'drop', onClick: () => pickFolder.click() },
      h('div', { html: icon('folder'), style: { width: '28px', margin: '0 auto 8px', color: 'var(--accent)' } }),
      h('b', {}, 'Choose your migrations folder'), h('div', { class: 'faint' }, 'supabase/migrations, prisma/migrations, drizzle, or any folder of .sql files. Files are read in name order.'));
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); load(e.dataTransfer.files); });
    async function load(fileList) {
      const sql = [...fileList].filter((f) => /\.sql$/i.test(f.name));
      files = sortMigrationFiles(await Promise.all(sql.map(async (f) => ({ name: (f.webkitRelativePath || f.name).split('/').slice(-2).join('/').replace(/^[^/]*migrations\//, ''), path: f.webkitRelativePath || f.name, text: await f.text() }))));
      files = files.map((f) => ({ ...f, name: f.name.endsWith('/migration.sql') ? f.name : f.name.split('/').pop() }));
      list.replaceChildren(...files.map((f, i) => h('li', {}, h('span', { class: 'n' }, String(i + 1)), h('span', { class: 'grow' }, f.name), h('span', { class: 'faint' }, `${(f.text.length / 1024).toFixed(1)} KB`))));
      if (files.length && !db.dataset.chosen) db.value = guessDialect(files); // the user's own pick wins
      go2.disabled = !files.length;
      go2.textContent = files.length ? `Open ${files.length} migration${files.length > 1 ? 's' : ''}` : 'Open';
    }
    const go2 = h('button', { class: 'btn primary', disabled: true, onClick: async () => {
      const top = files[0]?.path.includes('/') ? files[0].path.split('/')[0] : '';
      const { project: p, steps } = projectFromMigrations(top && !/^(migrations|supabase)$/i.test(top) ? top : 'Imported migrations', files, db.value);
      if (into && S.project) { finishSchema(p.draft, p.name, ''); return; }
      const all = steps.flatMap((s) => s.skipped);
      const tables = p.draft.tables.filter((t) => !t.external).length;
      await putProject(p); close(); go(p.id);
      toast(`Opened ${steps.length} migration${steps.length === 1 ? '' : 's'} as versions: ${tables} tables, ${p.draft.enums.length} enums, ${relations(p.draft).length} links. ${summaryLine(all) || 'Every statement was read'}.${all.length ? ' Details in Versions.' : ''}`, { timeout: 10000 });
    } }, 'Open');
    pane.replaceChildren(drop, pickFolder, pickFiles,
      h('div', { class: 'add-row' }, h('button', { class: 'btn sm ghost', onClick: () => pickFiles.click() }, 'Or pick individual .sql files')),
      list, h('div', { class: 'field', style: { marginTop: '14px' } }, h('label', { class: 'label' }, 'These migrations are for'), db),
      h('p', { class: 'faint', style: { fontSize: '12px' } }, 'Each file becomes a saved version marked "applied", with its original SQL kept. Your next save is the next file in the same folder.'));
    foot.replaceChildren(go2);
  }

  function supabasePane() {
    const ta = h('textarea', { class: 'textarea mono', rows: 6, placeholder: 'Paste the JSON result here' });
    pane.replaceChildren(
      h('ol', { class: 'steps' },
        h('li', {}, 'Open your project in Supabase → SQL Editor.'),
        h('li', {}, 'Run the query below. It only reads the system catalog: nothing is created or changed.'),
        h('li', {}, 'Click the result cell, copy the whole value, and paste it here.')),
      h('div', { class: 'code-head' }, h('span', { class: 'label', style: { margin: 0 } }, 'Read-only query'), h('span', { class: 'grow' }),
        h('button', { class: 'btn sm', html: `${icon('copy')}Copy query`, onClick: () => copy(CATALOG_QUERY, 'Query copied') })),
      h('pre', { class: 'code', style: { maxHeight: '180px' }, html: highlightSql(CATALOG_QUERY) }),
      h('div', { style: { marginTop: '14px' } }, ta));
    foot.replaceChildren(h('button', { class: 'btn primary', onClick: () => {
      try {
        const r = importCatalog(ta.value);
        finishSchema(r.schema, 'From Supabase', r.notes.length ? ` · ${r.notes.length} notes` : '');
      } catch (err) { toast(err.message, { timeout: 8000 }); }
    } }, into ? 'Add to the design' : 'Create project'));
  }

  function backupPane() {
    const fileIn = h('input', { type: 'file', accept: '.json', hidden: true, onChange: async (e) => {
      try {
        const p = restoreBackup(await e.target.files[0].text());
        await putProject(p); close(); go(p.id); toast(`Restored "${p.name}"`);
      } catch (err) { toast(err.message, { timeout: 8000 }); }
    } });
    pane.replaceChildren(h('div', { class: 'drop', onClick: () => fileIn.click() }, h('b', {}, 'Choose a .datavisual.json backup'), h('div', { class: 'faint' }, 'Restores as a new project; nothing is overwritten.')), fileIn);
    foot.replaceChildren();
  }

  draw();
}

export function exportMenu(anchor) {
  const p = S.project;
  const label = DIALECTS[p.settings.dialect].label;
  openMenu(anchor, [
    { label: 'Copy schema as context', icon: 'context', hint: 'Markdown', run: () => copy(schemaMarkdown(p.draft, { project: p.name, dialect: label }), 'Schema context copied') },
    { label: 'Download SCHEMA.md', icon: 'file', run: () => download('SCHEMA.md', schemaMarkdown(p.draft, { project: p.name, dialect: label }), 'text/markdown') },
    { label: `Download schema.sql`, icon: 'terminal', hint: label, run: () => download('schema.sql', schemaFile(p.draft, p.settings.dialect, { project: p.name }), 'application/sql') },
    '-',
    { label: 'Diagram as SVG', icon: 'image', run: () => exportSvg(p) },
    { label: 'Diagram as PNG', icon: 'image', hint: '2×', run: () => exportPng(p) },
    '-',
    { label: 'Download backup', icon: 'download', hint: '.json', run: () => download(`${p.name}.datavisual.json`, backupJson(p), 'application/json') },
  ]);
}

