// Boot, routing (#/ and #/p/<id>), theme.

import { getProject, askPersist } from './store.js';
import { S, flush, resetHistory, on, reloadDiscarding } from './state.js';
import { renderHome } from './home.js';
import { renderEditor } from './editor.js';
import { toast, h } from './dom.js';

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
    S.project = p;
    S.selection = { tableId: null, columnId: null };
    S.viewDialect = null;
    resetHistory();
    teardown = renderEditor(root);
    document.title = `${p.name} · DataVisual`;
  } else {
    S.project = null;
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
on('conflict', () => {
  if (Date.now() - conflictShown < 15000) return;
  conflictShown = Date.now();
  toast('This project was just saved in another tab. Reload to see that version; if you keep editing here, this tab’s version replaces it.',
    { timeout: 0, actions: [{ label: 'Reload', run: reloadDiscarding }] });
});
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
