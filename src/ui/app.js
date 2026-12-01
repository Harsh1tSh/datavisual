// Boot, routing (#/ and #/p/<id>), theme.

import { getProject, askPersist } from './store.js';
import { S, flush, resetHistory, on, reloadDiscarding, adopt, saveAsCopy, hasUnsavedEdits } from './state.js';
import { renderHome } from './home.js';
import { renderEditor } from './editor.js';
import { toast, h, download } from './dom.js';
import { backupJson } from '../core/project.js';

const root = document.getElementById('app');
let teardown = null;

async function route() {
  await flush();
  teardown?.();
  teardown = null;
  const m = location.hash.match(/^#\/p\/([\w-]+)/);
  if (m) {
    const p = await getProject(m[1]);
    if (!p) { location.hash = '#/'; return; }
    adopt(p);
    S.selection = { tableId: null, columnId: null };
    S.viewDialect = null;
    resetHistory();
    document.title = `${p.name} · DataVisual`;
    try { teardown = renderEditor(root); } catch (err) {
      // Never a blank page: say what failed and keep the project downloadable.
      console.error(err);
      root.replaceChildren(h('div', { class: 'noscript' },
        h('p', {}, `This project couldn’t be opened: ${err.message}`),
        h('p', {}, h('button', { class: 'btn primary', onClick: () => download(`${p.name}.datavisual.json`, backupJson(p), 'application/json') }, 'Download a backup'),
          ' ', h('a', { class: 'btn', href: '#/' }, 'Back to projects'))));
    }
  } else {
    adopt(null);
    document.title = 'DataVisual';
    teardown = await renderHome(root);
  }
}

export function openProject(id) { location.hash = `#/p/${id}`; }

export function toggleTheme() {
  const cur = document.documentElement.dataset.theme
    || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const next = cur === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('dv-theme', next); } catch { /* optional */ }
}

on('error', ({ message }) => toast(message, { timeout: 8000 }));
let conflictShown = 0;
// Another tab saved this project. With no edits here, show its newer copy; with edits here,
// nothing is overwritten either way: the user picks.
on('conflict', () => {
  if (!hasUnsavedEdits()) { route().then(() => toast('This project was changed in another tab. Showing the newer version.')); return; }
  if (Date.now() - conflictShown < 15000) return;
  conflictShown = Date.now();
  toast('This project was just saved in another tab. Your edits here will not be saved over it.',
    { timeout: 0, actions: [{ label: 'Show newer version', run: reloadDiscarding }, { label: 'Keep mine as a copy', run: saveAsCopy }] });
});
on('stale', () => {
  toast('Another tab saved newer changes to this project, so this tab’s edits were not saved over them.',
    { timeout: 0, actions: [{ label: 'Show newer version', run: reloadDiscarding }, { label: 'Keep mine as a copy', run: saveAsCopy }] });
});

// If anything breaks while a project is open, the work can still be downloaded.
let crashShown = 0;
function offerBackup(err) {
  if (!S.project || Date.now() - crashShown < 10000) return;
  crashShown = Date.now();
  const p = S.project;
  toast(`Something went wrong${err?.message ? `: ${err.message}` : ''}. Download a backup of this project to keep your work safe.`,
    { timeout: 0, actions: [{ label: 'Download backup', run: () => download(`${p.name}.datavisual.json`, backupJson(p), 'application/json') }] });
}
addEventListener('error', (e) => offerBackup(e.error));
addEventListener('unhandledrejection', (e) => offerBackup(e.reason));
on('crash', ({ error }) => offerBackup(error));
addEventListener('hashchange', route);
addEventListener('beforeunload', () => { flush(); });
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

// Inside someone else's page (a frame), a site could trick people into clicking buttons here.
const framed = (() => { try { return window.top !== window.self; } catch { return true; } })();
if (framed) {
  document.getElementById('app').replaceChildren(h('div', { class: 'noscript' }, 'DataVisual doesn’t run inside other pages. ',
    h('a', { href: location.href, target: '_blank', rel: 'noopener noreferrer' }, 'Open it in its own tab')));
} else {
  askPersist();
  route();
}

if (!framed && 'serviceWorker' in navigator && location.protocol !== 'file:' && !/localhost|127\.0\.0\.1/.test(location.hostname)) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* offline support is optional */ });
  // A new version arrived while the app was open: offer a reload instead of mixing versions.
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) toast('DataVisual has been updated.', { timeout: 0, actions: [{ label: 'Reload', run: () => flush().then(() => location.reload()) }] });
    hadController = true;
  });
}
