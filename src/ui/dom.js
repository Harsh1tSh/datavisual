// Tiny DOM helpers, icons, toasts, menus, downloads.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}

/** Replace an element's children, skipping null / false like h() does. */
export function fill(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// 24×24 stroke icons drawn for DataVisual.
const P = {
  plus: 'M12 5v14M5 12h14',
  undo: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3',
  redo: 'm15 14 5-5-5-5M20 9H9a5 5 0 0 0 0 10h3',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4',
  key: 'M8 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM11 11h10M18 11v3M15 11v2',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  x: 'M6 6l12 12M18 6 6 18',
  chevron: 'm9 6 6 6-6 6',
  chevronDown: 'm6 9 6 6 6-6',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  upload: 'M12 20V9M7 14l5-5 5 5M5 4h14',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  db: 'M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3ZM4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  layout: 'M4 4h6v6H4zM14 14h6v6h-6zM10 7h4a3 3 0 0 1 3 3v4',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  zoomIn: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4M11 8v6M8 11h6',
  zoomOut: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4M8 11h6',
  versions: 'M12 3v4M12 17v4M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z',
  diff: 'M7 3v12M3 7h8M13 17h8M17 9v12',
  alert: 'M12 3 2 20h20L12 3ZM12 10v4M12 17h.01',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5M12 8h.01',
  check: 'm5 12 5 5 9-10',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10ZM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z',
  file: 'M6 2h8l5 5v15H6zM14 2v5h5M9 13h6M9 17h6',
  image: 'M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  table: 'M3 5h18v14H3zM3 10h18M9 10v9',
  inspect: 'M4 6h16M4 12h10M4 18h7',
  doctor: 'M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10Z',
  shield: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Z',
  sparkle: 'M12 3v5M12 16v5M3 12h5M16 12h5M6 6l3 3M15 15l3 3M18 6l-3 3M9 15l-3 3',
  arrowLeft: 'M19 12H5M11 6l-6 6 6 6',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
  context: 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5',
  terminal: 'M4 5h16v14H4zM7 10l3 2-3 2M12 15h5',
  panel: 'M3 4h18v16H3zM15 4v16',
};

export function icon(name, cls = '') {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${P[name] || P.info}"/></svg>`;
}

export const iconEl = (name) => h('span', { html: icon(name), style: { display: 'contents' } });

export const LOGO = `<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
  <rect x="2" y="5" width="13" height="10" rx="2.5" fill="none" stroke="var(--accent)" stroke-width="2"/>
  <rect x="17" y="17" width="13" height="10" rx="2.5" fill="none" stroke="var(--text)" stroke-width="2"/>
  <path d="M15 10h4a4 4 0 0 1 4 4v3" fill="none" stroke="var(--text-3)" stroke-width="2" stroke-linecap="round"/>
  <circle cx="23" cy="17" r="2" fill="var(--accent)"/></svg>`;

// ---- toasts --------------------------------------------------------------------
export function toast(message, { actions = [], timeout = 4200 } = {}) {
  const box = document.getElementById('toasts');
  const t = h('div', { class: 'toast' }, h('div', { class: 'grow' }, message),
    ...actions.map((a) => h('button', { class: 'btn sm', onClick: () => { a.run(); close(); } }, a.label)));
  const close = () => t.remove();
  while (box.children.length >= 2) box.firstChild.remove(); // never bury the canvas in toasts
  box.append(t);
  if (timeout) setTimeout(close, timeout);
  return close;
}

// ---- menus ---------------------------------------------------------------------
export function openMenu(anchor, items) {
  const r = anchor.getBoundingClientRect();
  openMenuAt(r.left, r.bottom, items, r.top);
}

/** items: { label, run, icon?, hint?, danger?, checked?, disabled? } | '-' | { heading } */
export function openMenuAt(x, y, items, flipY = y) {
  closeMenus();
  const m = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (it === '-') { m.append(h('hr')); continue; }
    if (it.heading) { m.append(h('div', { class: 'menu-head' }, it.heading)); continue; }
    m.append(h('button', { class: it.danger ? 'danger' : '', role: 'menuitem', disabled: !!it.disabled, onClick: () => { closeMenus(); it.run(); } },
      it.checked !== undefined ? h('span', { class: `tick${it.checked ? ' on' : ''}` }, it.checked ? '✓' : '') : it.icon ? iconEl(it.icon) : null,
      it.label, it.hint ? h('small', {}, it.hint) : null));
  }
  document.body.append(m);
  const mr = m.getBoundingClientRect();
  m.style.left = `${Math.max(8, Math.min(x, innerWidth - mr.width - 8))}px`;
  m.style.top = `${Math.max(8, y + mr.height + 6 > innerHeight ? flipY - mr.height - 6 : y + 6)}px`;
  setTimeout(() => addEventListener('pointerdown', onAway, { once: true }), 0);
  function onAway(e) { if (!m.contains(e.target)) closeMenus(); else addEventListener('pointerdown', onAway, { once: true }); }
}
export const closeMenus = () => document.querySelectorAll('.menu').forEach((m) => m.remove());

// ---- files ---------------------------------------------------------------------
export function download(name, data, type = 'text/plain') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function copy(text, what = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(`${what} to the clipboard`); }
  catch { toast('Copy was blocked by the browser. Use the download button instead.'); }
}

/** Light SQL highlighting for the code views. */
const KW = /\b(create|table|alter|add|drop|column|constraint|primary|key|foreign|references|unique|index|on|not|null|default|type|as|enum|rename|to|set|using|comment|is|enable|disable|row|level|security|generated|by|identity|always|cascade|delete|update|modify|insert|into|select|from|begin|commit|pragma|check|value|after|before|if|exists|auto_increment|autoincrement)\b/gi;

export function highlightSql(sql) {
  return sql.split('\n').map((line) => {
    const t = line.trimStart();
    if (t.startsWith('--')) return `<span class="c${t.includes('⚠') ? ' w' : ''}">${esc(line)}</span>`;
    // Odd parts are string literals; even parts are code.
    return line.split(/('(?:[^']|'')*')/).map((part, i) => {
      if (i % 2) return `<span class="s">${esc(part)}</span>`;
      const cut = part.indexOf('--');
      const code = cut >= 0 ? part.slice(0, cut) : part;
      const rest = cut >= 0 ? `<span class="c">${esc(part.slice(cut))}</span>` : '';
      return esc(code).replace(KW, '<span class="k">$1</span>') + rest;
    }).join('');
  }).join('\n');
}

export const timeAgo = (iso) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
};
