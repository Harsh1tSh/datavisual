"""Hostile files: a hosted DataVisual will open SQL and backups written by strangers.
Every name below is a script payload. The page is tested with the Content-Security-Policy
switched OFF (bypass_csp), so this checks the escaping itself; a second part checks the CSP
is present and blocks inline script on its own. Needs the app served on :5173.
Run: python -I -X utf8 tests/e2e/security_e2e.py
"""
import json, pathlib, sys
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
URL = 'http://127.0.0.1:5173/'
results, errors, dialogs = [], [], []

def check(name, cond, info=''):
    results.append(('PASS' if cond else 'FAIL', name, '' if cond else str(info)[:800]))

def p(n): return f'<img src=x onerror=window.__pwn={n}>'

HOSTILE_SQL = f'''
create type "mood{p(1)}" as enum ('{p(2)}', 'b"><svg onload=window.__pwn=3>', 'c');
create table "users{p(4)}" (
  "id""><svg onload=window.__pwn=5>" bigint primary key,
  "nick' onmouseover='window.__pwn=6" text not null default '<script>window.__pwn=7</script>'
    check ("nick' onmouseover='window.__pwn=6" <> '</text><img src=x onerror=window.__pwn=8>'),
  "mood" "mood{p(1)}",
  "</title></text></svg><img src=x onerror=window.__pwn=9>" "weird<b>type</b>"
);
comment on table "users{p(4)}" is '{p(10)}';
comment on column "users{p(4)}"."mood" is '{p(11)}';
create table "posts</textarea><img src=x onerror=window.__pwn=12>" (
  id bigint primary key,
  author bigint references "users{p(4)}" ("id""><svg onload=window.__pwn=5>") on delete cascade,
  constraint "uq{p(13)}" unique (id, author)
);
create index "ix{p(14)}" on "posts</textarea><img src=x onerror=window.__pwn=12>" (author);
create schema "s{p(15)}";
create table "s{p(15)}"."t{p(16)}" (id uuid primary key, u bigint references "users{p(4)}" ("id""><svg onload=window.__pwn=5>"));
'''

SCAN = """() => {
  const bad = [];
  for (const el of document.querySelectorAll('*')) {
    for (const a of el.attributes) if (/^on/i.test(a.name)) bad.push(`${el.tagName} ${a.name}`);
    if (el.tagName === 'IMG' && el.getAttribute('src') === 'x') bad.push('img src=x');
    if (el.tagName === 'SCRIPT' && !el.src) bad.push('inline script ' + el.textContent.slice(0, 40));
    if (el.tagName === 'B' && el.closest('.card')) bad.push('html inside an svg card');
  }
  return { pwn: window.__pwn ?? null, bad: [...new Set(bad)] };
}"""

def open_tab(page, name):
    # Clicking the open tab collapses the panel (by design), so only click a closed one.
    if page.locator('.editor.rail-closed').count(): page.locator('.cards .card .title').first.click(force=True); page.wait_for_timeout(200)
    tab = page.get_by_role('tab', name=name)
    if tab.get_attribute('aria-selected') != 'true': tab.click(timeout=4000)
    page.wait_for_timeout(300)

def scan(page, where):
    r = page.evaluate(SCAN)
    check(f'nothing injected: {where}', r['pwn'] is None and not r['bad'] and not dialogs, (r, dialogs))

with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, bypass_csp=True, accept_downloads=True)
    page = ctx.new_page()
    page.on('dialog', lambda d: (dialogs.append(d.message), d.dismiss()))
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: m.type == 'error' and errors.append(m.text))

    page.goto(URL); page.wait_for_timeout(600)
    page.get_by_role('button', name='Open migrations').first.click()
    page.get_by_role('tab', name='SQL or dump').click()
    page.fill('.dialog textarea', HOSTILE_SQL); page.wait_for_timeout(300)
    scan(page, 'import preview')
    page.get_by_role('button', name='Create project').click(); page.wait_for_timeout(1500)
    n = page.locator('.cards .card').count()
    check('the hostile schema still imports (names are just text)', n == 3 or n == 4, n)
    scan(page, 'canvas after import')

    # Visit everything that shows a name: cards, inspector, menus, palette, panels, files.
    page.get_by_role('button', name='Fit to screen').click(); page.wait_for_timeout(400)
    for i in range(page.locator('.cards .card').count()):
        page.locator('.cards .card').nth(i).locator('.title').click(force=True, timeout=3000); page.wait_for_timeout(150)
        scan(page, f'inspector for table {i + 1}')
    page.locator('.cards .card').first.click(button='right'); page.wait_for_timeout(200); scan(page, 'table menu')
    page.keyboard.press('Escape')
    page.locator('.cards .card [data-c]').first.click(button='right'); page.wait_for_timeout(200); scan(page, 'column menu')
    page.keyboard.press('Escape')
    page.locator('.cards .card [data-c] .ctype').first.dblclick(); page.wait_for_timeout(300); scan(page, 'type picker')
    page.keyboard.press('Escape')
    page.keyboard.press('Control+k'); page.keyboard.type('u'); page.wait_for_timeout(300); scan(page, 'find palette')
    page.keyboard.press('Escape')
    if page.locator('.edges .edge').count():
        page.locator('.edges .edge').first.click(button='right', force=True); page.wait_for_timeout(200); scan(page, 'relationship menu')
        page.keyboard.press('Escape')
    page.keyboard.press('Escape'); page.locator('.cards .card .title').first.click(force=True); page.wait_for_timeout(200)  # side panel shows for a selection
    for tab in ['Inspect', 'Changes', 'Versions', 'Doctor']:
        open_tab(page, tab); page.wait_for_timeout(300); scan(page, f'{tab} panel')
    open_tab(page, 'Versions')
    for db in page.locator('.dbtabs button').all():
        db.click(); page.wait_for_timeout(150)
        scan(page, f'Versions file: {db.inner_text()}')
    page.get_by_role('button', name='Export').click(); page.wait_for_timeout(200); scan(page, 'export menu')
    with page.expect_download() as dl: page.get_by_text('Download backup').click()
    backup = pathlib.Path(dl.value.path()).read_text(encoding='utf-8')
    page.goto(URL); page.wait_for_timeout(600); scan(page, 'home thumbnails')

    # Restore the (hostile but well-formed) backup: allowed, must render safely.
    def restore(text, fname='b.datavisual.json'):
        before = page.locator('.pcard').count()
        page.get_by_role('button', name='Restore backup').click(); page.wait_for_timeout(200)
        page.locator('.dialog input[type=file][accept=".json"]').set_input_files(files=[{'name': fname, 'mimeType': 'application/json', 'buffer': text.encode()}])
        page.wait_for_timeout(1000)
        toast = ' '.join(page.locator('.toast').all_inner_texts())
        page.goto(URL); page.wait_for_timeout(500)
        return page.locator('.pcard').count() - before, toast
    added, _ = restore(backup)
    check('a hostile-but-valid backup restores', added == 1, added)
    scan(page, 'home after restore')

    # Tampered backups: ids, positions and prototype keys that would reach markup are refused.
    data = json.loads(backup)
    t0 = data['project']['draft']['tables'][0]
    cases = {
        'id with markup': lambda d: d['project']['draft']['tables'][0].__setitem__('id', 't"><img src=x onerror=window.__pwn=20>'),
        'position as text': lambda d: d['project']['draft']['tables'][0].__setitem__('x', '1" onload="window.__pwn=21'),
        'column ids with markup': lambda d: d['project']['draft']['tables'][0]['indexes'].append({'id': 'i_1', 'columnIds': ['"><b>'], 'unique': True}),
        'prototype key': lambda d: d['project']['draft'].__setitem__('__proto__', {'x': 1}),
        'not json': None,
    }
    for name, mutate in cases.items():
        if mutate is None: text = 'not json {'
        else:
            d = json.loads(backup); mutate(d); text = json.dumps(d)
            if name == 'prototype key': text = text.replace('"__proto__"', '"__proto__"')
        added, toast = restore(text)
        check(f'tampered backup refused with a clear message: {name}', added == 0 and ('backup' in toast.lower()), (added, toast))
    scan(page, 'home after tampered backups')
    check('no console errors or page errors', not errors, errors)
    b.close()

    # The CSP itself: present, and blocks inline script and outside connections without help.
    b = pw.chromium.launch(); page = b.new_page()
    page.goto(URL); page.wait_for_timeout(500)
    csp = page.evaluate("document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]')?.content || ''")
    check('a Content-Security-Policy is set', "script-src 'self'" in csp and "connect-src 'self'" in csp and "object-src 'none'" in csp, csp)
    page.evaluate("""() => { const d = document.createElement('div'); d.innerHTML = '<img src=x onerror="window.__pwn=99">'; document.body.append(d); }""")
    page.wait_for_timeout(300)
    check('CSP blocks an injected inline handler on its own', page.evaluate('window.__pwn ?? null') is None)
    blocked = page.evaluate("fetch('https://example.com/', { mode: 'no-cors' }).then(() => 'sent').catch(() => 'blocked')")
    check('CSP stops the page sending data to any other site (even a no-cors request)', blocked == 'blocked', blocked)
    other = page.evaluate("performance.getEntriesByType('resource').map((r) => r.name).filter((u) => !u.startsWith(location.origin))")
    check('the page loads nothing from any other site (fonts are self-hosted)', not other, other)
    page.set_content(f'<iframe src="{URL}" width="900" height="500"></iframe>'); page.wait_for_timeout(1500)
    fr = page.frames[1]
    check('inside another page (a frame) it refuses to run and offers its own tab', 'doesn’t run inside other pages' in fr.inner_text('body') and fr.locator('.pcard, .editor').count() == 0, fr.inner_text('body')[:200])
    b.close()

for s, n, i in results: print(f'{s}  {n}' + (f'\n      {i}' if i else ''))
print(f"\n{sum(r[0] == 'PASS' for r in results)}/{len(results)} passed")
sys.exit(0 if all(r[0] == 'PASS' for r in results) else 1)
