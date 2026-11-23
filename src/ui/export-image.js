// Diagram export: a self-contained SVG (theme colours inlined) and a 2× PNG made from it.

import { bounds } from '../core/geometry.js';
import { cardSvg, edgesSvg, enumNamesOf } from './render-svg.js';
import { download, toast } from './dom.js';

const VARS = ['--ground', '--card', '--card-head', '--shadow', '--line', '--line-strong', '--text', '--text-2', '--text-3', '--accent', '--accent-strong', '--accent-soft', '--edge',
  '--t-id', '--t-text', '--t-number', '--t-time', '--t-bool', '--t-json', '--t-enum', '--t-other'];

const CSS = `
.card .shadow{fill:var(--shadow);opacity:.75}.card .body{fill:var(--card);stroke:var(--line-strong)}
.card .head{fill:var(--card-head)}.card .head-line{stroke:var(--line)}
.card .title{fill:var(--text);font:600 13px var(--mono)}.card .schema{fill:var(--text-3);font:400 13px var(--mono)}
.card .row-hit{fill:transparent}.card .cname{fill:var(--text);font:400 12px var(--mono)}.card .cname.pk{font-weight:600}
.card .ctype{font:400 12px var(--mono)}.card .nullq{fill:var(--text-3)}.card .glyph{font:400 11px var(--mono);fill:var(--text-3)}
.card .glyph.pk{fill:var(--t-id)}.card .glyph.fk{fill:var(--accent)}.card .rls{fill:var(--accent-soft)}
.card .rls-t{fill:var(--accent-strong);font:600 9px var(--font);letter-spacing:.08em}.card .handle{display:none}
.card.external .body{stroke-dasharray:5 4;fill:transparent}.card.external .head{fill:transparent}.card.external .title{fill:var(--text-2)}
.ty-id{fill:var(--t-id)}.ty-text{fill:var(--t-text)}.ty-number{fill:var(--t-number)}.ty-time{fill:var(--t-time)}
.ty-bool{fill:var(--t-bool)}.ty-json{fill:var(--t-json)}.ty-enum{fill:var(--t-enum)}.ty-other{fill:var(--t-other)}
.edge path{fill:none;stroke:var(--edge);stroke-width:1.25}.edge path.hit{stroke:none}.edge circle{fill:var(--ground);stroke:var(--edge);stroke-width:1.25}
.edge .card-lbl{fill:var(--text-3);font:600 10px var(--mono)}.card .ext-t{fill:var(--text-3);font:500 10px var(--font)}
.card [class^=chip-] text{font:700 8.5px var(--font)}.chip-pk rect{fill:var(--t-id);opacity:.2}.chip-pk text{fill:var(--t-id)}
.chip-fk rect{fill:var(--accent);opacity:.18}.chip-fk text{fill:var(--accent-strong)}.chip-uq rect{fill:var(--t-time);opacity:.2}.chip-uq text{fill:var(--t-time)}
.chip-ix rect{fill:var(--text-3);opacity:.2}.chip-ix text{fill:var(--text-2)}`;

export function diagramSvg(p) {
  const s = p.draft;
  const b = bounds(s.tables) || { x: 0, y: 0, w: 400, h: 200 };
  const pad = 48;
  const cs = getComputedStyle(document.documentElement);
  const vars = VARS.map((v) => `${v}:${cs.getPropertyValue(v).trim()}`).join(';');
  const fonts = "--font:'Geist',system-ui,sans-serif;--mono:'Geist Mono',ui-monospace,Consolas,monospace";
  const w = b.w + pad * 2, h = b.h + pad * 2;
  const enums = enumNamesOf(s);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${b.x - pad} ${b.y - pad} ${w} ${h}">
<style>svg{${vars};${fonts}}${CSS}</style>
<rect x="${b.x - pad}" y="${b.y - pad}" width="${w}" height="${h}" fill="var(--ground)"/>
<g>${edgesSvg(s)}</g><g>${s.tables.map((t) => cardSvg(t, { enums })).join('')}</g>
<text x="${b.x + b.w + pad - 12}" y="${b.y + b.h + pad - 14}" text-anchor="end" style="fill:var(--text-3);font:11px var(--font)">${p.name.replace(/[<&]/g, '')} · DataVisual</text>
</svg>`;
}

export function exportSvg(p) {
  download(`${p.name}-diagram.svg`, diagramSvg(p), 'image/svg+xml');
}

export function exportPng(p, scale = 2) {
  const svg = diagramSvg(p);
  const img = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = img.width * scale;
    c.height = img.height * scale;
    const ctx = c.getContext('2d');
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);
    URL.revokeObjectURL(url);
    c.toBlob((blob) => (blob ? download(`${p.name}-diagram.png`, blob) : toast('PNG export failed in this browser; use SVG.')), 'image/png');
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast('PNG export failed in this browser; use SVG.'); };
  img.src = url;
}
