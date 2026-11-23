// Searchable type picker: every PostgreSQL type (and Supabase extension types) with a short
// description, the project's enums first, an "array" toggle and sizes like varchar(50).
// Keyboard: type to search, ↑/↓ to move, Enter to choose, Tab to choose and move on, Esc.

import { h, esc } from './dom.js';
import { searchTypes } from '../core/pgtypes.js';
import { typeFamily, normalizeType } from '../core/types.js';

let open = null;

export function closeTypePicker() { open?.close(); }

/** anchor: DOMRect (client coords). onPick(type, how) where how is 'enter' | 'tab' | 'click'. */
export function openTypePicker({ anchor, value = '', enums = [], onPick, onCancel }) {
  closeTypePicker();
  const isArray0 = /\[\]$/.test(String(value).trim());
  let isArray = isArray0;
  let at = 0;
  let items = [];
  const current = normalizeType(String(value).replace(/(\[\])+$/, ''));
  // Start with every type listed (current one highlighted); typing filters.
  const input = h('input', { class: 'tp-search', value: '', spellcheck: 'false', autocomplete: 'off', placeholder: 'Search 50+ types: uuid, time, money…', 'aria-label': 'Search column types' });
  let first = true;
  const list = h('div', { class: 'tp-list', role: 'listbox' });
  const arr = h('button', { class: `tp-arr${isArray ? ' on' : ''}`, title: 'Store a list of values (Postgres array)', onClick: () => { isArray = !isArray; arr.classList.toggle('on', isArray); input.focus(); } }, '[ ] Array');
  const pop = h('div', { class: 'type-pop', role: 'dialog', 'aria-label': 'Choose a column type' },
    h('div', { class: 'tp-head' }, input, arr), h('div', { class: 'tp-now' }, 'Current: ', h('b', { class: 'mono' }, value || 'none')), list,
    h('div', { class: 'tp-foot' }, '↑↓ move · Enter choose · Tab next column · sizes: varchar(50), numeric(12,2)'));
  document.body.append(pop);

  const finalType = (it) => {
    const q = input.value.trim();
    let t;
    if (it.custom) t = q;
    else if (it.param) {
      // Keep a size the user typed (varchar(50)); otherwise use the sensible example.
      const typedSize = q.match(/^\s*[\w ]+?\s*(\(.*\))\s*$/);
      t = typedSize && normalizeType(q).startsWith(it.name) ? normalizeType(q) : (it.example || it.name);
    } else t = it.name;
    return normalizeType(t) + (isArray ? '[]' : '');
  };

  function draw() {
    const q = input.value.trim();
    // Best match first, but keep each group together (no "Numbers" header twice).
    const ranked = searchTypes(q, enums);
    const groups = new Map();
    for (const t of ranked) (groups.get(t.group) || groups.set(t.group, []).get(t.group)).push(t);
    const found = [...groups.values()].flat();
    items = [];
    const exact = found.some((t) => t.name === normalizeType(q).replace(/\(.*$/, ''));
    const custom = q && !exact && /^[a-z_][\w .]*(\([\d, ]+\))?$/i.test(q) ? { custom: true, name: q, group: 'As typed', desc: 'Use exactly this type name' } : null;
    // Real matches first; "use as typed" only leads when nothing matches.
    if (custom && !found.length) items.push(custom);
    items.push(...found);
    if (custom && found.length) items.push(custom);
    if (first) { first = false; const i = items.findIndex((it) => (it.example ? normalizeType(it.example) : it.name) === current || it.name === current.replace(/\(.*$/, '')); if (i >= 0) at = i; }
    at = Math.min(at, Math.max(0, items.length - 1));
    let lastGroup = null;
    const rows = [];
    items.forEach((it, i) => {
      if (it.group !== lastGroup) {
        lastGroup = it.group;
        rows.push(`<div class="tp-group">${esc(it.group)}</div>`);
      }
      const fam = it.group === 'Your enums' ? 'enum' : typeFamily(it.example || it.name, enums);
      rows.push(`<div class="tp-item${i === at ? ' on' : ''}" role="option" data-i="${i}" aria-selected="${i === at}">
        <i class="tp-dot" style="background: var(--t-${fam})"></i>
        <b class="mono">${esc(it.custom ? `“${it.name}”` : it.example || it.name)}</b>
        <span>${esc(it.desc)}</span>${it.ext ? `<em title="Needs the ${esc(it.ext)} extension. DataVisual adds 'create extension' to the migration.">${esc(it.ext)}</em>` : ''}</div>`);
    });
    list.innerHTML = rows.join('') || '<div class="tp-empty">No type matches. Press Enter to use it as typed.</div>';
    list.querySelector('.tp-item.on')?.scrollIntoView({ block: 'nearest' });
  }

  const pick = (how) => {
    const it = items[at];
    const t = it ? finalType(it) : normalizeType(input.value) + (isArray ? '[]' : '');
    close();
    if (t) onPick(t, how);
  };

  input.addEventListener('input', () => { at = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown') { at = Math.min(items.length - 1, at + 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { at = Math.max(0, at - 1); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); pick('enter'); }
    else if (e.key === 'Tab') { e.preventDefault(); pick('tab'); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); onCancel?.(); }
  });
  list.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.tp-item');
    if (!el) return;
    e.preventDefault();
    at = Number(el.dataset.i);
    pick('click');
  });
  list.addEventListener('pointermove', (e) => {
    const el = e.target.closest('.tp-item');
    if (el && Number(el.dataset.i) !== at) { at = Number(el.dataset.i); for (const x of list.querySelectorAll('.tp-item')) x.classList.toggle('on', x === el); }
  });

  // Place under the anchor, flipped above when there's no room; never off-screen.
  const W = Math.min(440, innerWidth - 16);
  const H = Math.min(380, innerHeight - 16);
  pop.style.width = `${W}px`;
  pop.style.maxHeight = `${H}px`;
  const left = Math.max(8, Math.min(anchor.left, innerWidth - W - 8));
  const below = anchor.bottom + 6 + H < innerHeight;
  pop.style.left = `${left}px`;
  pop.style.top = `${below ? anchor.bottom + 6 : Math.max(8, anchor.top - H - 6)}px`;

  const away = (e) => { if (!pop.contains(e.target)) { close(); onCancel?.(); } };
  setTimeout(() => addEventListener('pointerdown', away, true), 0);
  function close() { pop.remove(); removeEventListener('pointerdown', away, true); if (open?.pop === pop) open = null; }
  open = { pop, close };
  draw();
  requestAnimationFrame(() => { input.focus(); input.select(); });
  return { close };
}
