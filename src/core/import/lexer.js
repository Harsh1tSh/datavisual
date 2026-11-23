// SQL lexer and token cursor shared by the importers. Understands Postgres, MySQL and SQLite
// quoting: 'strings', "idents", `idents`, $tag$ bodies $tag$, -- and /* */ comments.

export function tokenize(src) {
  const toks = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '-' && src[i + 1] === '-') { while (i < n && src[i] !== '\n') i++; continue; }
    if (ch === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    const s = i;
    if (ch === "'" || ((ch === 'E' || ch === 'e') && src[i + 1] === "'")) {
      if (ch !== "'") i++;
      i++;
      let v = '';
      while (i < n) {
        if (src[i] === '\\' && src[i + 1] === "'") { v += "'"; i += 2; continue; }
        if (src[i] === "'") { if (src[i + 1] === "'") { v += "'"; i += 2; continue; } i++; break; }
        v += src[i++];
      }
      toks.push({ t: 'str', v, s, e: i });
      continue;
    }
    if (ch === '"' || ch === '`') {
      i++;
      let v = '';
      while (i < n) {
        if (src[i] === ch) { if (src[i + 1] === ch) { v += ch; i += 2; continue; } i++; break; }
        v += src[i++];
      }
      toks.push({ t: 'id', v, q: true, s, e: i });
      continue;
    }
    if (ch === '$') {
      const m = src.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (m) {
        const tag = m[0];
        const end = src.indexOf(tag, i + tag.length);
        const stop = end < 0 ? n : end + tag.length;
        toks.push({ t: 'str', v: src.slice(i + tag.length, end < 0 ? n : end), s, e: stop, dollar: true });
        i = stop;
        continue;
      }
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      while (i < n && /[0-9.eE]/.test(src[i])) i++;
      toks.push({ t: 'num', v: src.slice(s, i), s, e: i });
      continue;
    }
    if (/[A-Za-z_\u0080-￿]/.test(ch)) {
      while (i < n && /[A-Za-z0-9_$\u0080-￿]/.test(src[i])) i++;
      toks.push({ t: 'id', v: src.slice(s, i), q: false, s, e: i });
      continue;
    }
    if (ch === ':' && src[i + 1] === ':') { toks.push({ t: 'op', v: '::', s, e: i + 2 }); i += 2; continue; }
    const two = src.slice(i, i + 2);
    if (['<=', '>=', '<>', '!=', '||', '->'].includes(two)) { toks.push({ t: 'op', v: two, s, e: i + 2 }); i += 2; continue; }
    toks.push({ t: '(),;.[]'.includes(ch) ? ch : 'op', v: ch, s, e: i + 1 });
    i++;
  }
  return toks;
}

/** Split into statements: [{ toks, text }]. */
export function statements(src) {
  const toks = tokenize(src);
  const out = [];
  let cur = [];
  const flush = () => {
    if (cur.length) out.push({ toks: cur, text: src.slice(cur[0].s, cur[cur.length - 1].e) });
    cur = [];
  };
  for (const t of toks) {
    if (t.t === ';') flush();
    else cur.push(t);
  }
  flush();
  return out;
}

/** Cursor over one statement's tokens. Keyword matching ignores case on unquoted words. */
export class Cursor {
  constructor(toks, src) { this.toks = toks; this.i = 0; this.src = src; }
  peek(k = 0) { return this.toks[this.i + k]; }
  next() { return this.toks[this.i++]; }
  done() { return this.i >= this.toks.length; }
  isWord(tok, w) { return tok && tok.t === 'id' && !tok.q && tok.v.toLowerCase() === w; }
  at(...words) { return words.every((w, k) => this.isWord(this.peek(k), w)); }
  accept(...words) { if (this.at(...words)) { this.i += words.length; return true; } return false; }
  acceptPunct(p) { if (this.peek()?.t === p) { this.i++; return true; } return false; }
  expect(...words) { if (!this.accept(...words)) throw new Error(`Expected ${words.join(' ').toUpperCase()} near "${this.near()}"`); }
  expectPunct(p) { if (!this.acceptPunct(p)) throw new Error(`Expected "${p}" near "${this.near()}"`); }
  near() { const t = this.peek(); return t ? this.src.slice(t.s, t.s + 40) : 'end of statement'; }

  /** An identifier: unquoted words fold to lower case, as Postgres does. */
  ident() {
    const t = this.next();
    if (!t || (t.t !== 'id' && t.t !== 'str')) throw new Error(`Expected a name near "${this.near()}"`);
    return t.q || t.t === 'str' ? t.v : t.v.toLowerCase();
  }

  /** schema.name or name → { schema, name }. */
  qname(defaultSchema = 'public') {
    const a = this.ident();
    if (this.peek()?.t === '.') { this.i++; return { schema: a, name: this.ident() }; }
    return { schema: defaultSchema, name: a };
  }

  /** Read a parenthesised list of identifiers. */
  identList() {
    this.expectPunct('(');
    const out = [];
    while (!this.acceptPunct(')')) {
      out.push(this.ident());
      // skip ASC/DESC, length prefixes like (191), opclasses
      while (this.peek() && this.peek().t !== ',' && this.peek().t !== ')') this.skipBalanced();
      this.acceptPunct(',');
    }
    return out;
  }

  /** Skip one token, or a whole (...) group. */
  skipBalanced() {
    const t = this.next();
    if (t?.t !== '(') return;
    let depth = 1;
    while (depth && !this.done()) {
      const x = this.next();
      if (x.t === '(') depth++;
      else if (x.t === ')') depth--;
    }
  }

  /** Source text from here up to (not including) a stop word or , ) at depth 0. */
  captureUntil(stopWords = [], { stopComma = true } = {}) {
    const start = this.i;
    let depth = 0;
    while (!this.done()) {
      const t = this.peek();
      if (depth === 0) {
        if (t.t === ')' || (stopComma && t.t === ',')) break;
        // Stop words may be phrases ("character set"), matched word by word.
        if (stopWords.some((w) => w.split(' ').every((p, k) => this.isWord(this.toks[this.i + k], p)))) break;
      }
      if (t.t === '(') depth++;
      if (t.t === ')') depth--;
      this.i++;
    }
    if (this.i === start) return '';
    return this.src.slice(this.toks[start].s, this.toks[this.i - 1].e);
  }
}
