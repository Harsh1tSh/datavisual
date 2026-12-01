# Interface checks: importing into a design twice, shortcuts
# behind an open dialog, focus leaving a dialog, damaged backups, and the phone toolbar.
# Needs the app served: python -m http.server 5173

import json
import sys
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

URL = 'http://127.0.0.1:5173/'
results = []
errors = []


def check(name, cond, info=''):
    results.append(bool(cond))
    print(('PASS  ' if cond else 'FAIL  ') + name)
    if not cond and info != '':
        print('      ', info)


def new_project(page, name):
    page.goto(URL); page.wait_for_timeout(500)
    page.get_by_role('button', name='New project').first.click(); page.wait_for_timeout(300)
    page.fill('.dialog input.input', name); page.keyboard.press('Enter'); page.wait_for_timeout(900)


def import_into(page, sql):
    page.locator('.topbar button', has_text='Import').first.click(); page.wait_for_timeout(300)
    page.fill('.dialog textarea', sql)
    page.locator('.dialog button', has_text='Add to the design').click(); page.wait_for_timeout(700)


with sync_playwright() as pw:
    b = pw.chromium.launch()

    # ---- 1. Import into a design twice: the second import's link must not break the project.
    ctx = b.new_context(viewport={'width': 1280, 'height': 800})
    page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
    new_project(page, 'import-twice')
    import_into(page, 'create table users(id bigint primary key);')
    import_into(page, 'create table users(id bigint primary key);\ncreate table posts(id bigint primary key, user_id bigint references users(id));')
    check('import-into twice: the dialog closes', page.locator('.scrim').count() == 0)
    page.reload(); page.wait_for_timeout(1000)
    check('import-into twice: after reload both tables are drawn', page.locator('.cards .card').count() == 2, page.locator('.cards .card').count())
    check('import-into twice: the Save button still has its label', 'Save' in page.locator('.topbar .btn.primary').inner_text())
    check('import-into twice: posts.user_id points at the design’s users', page.locator('.edges .edge').count() >= 1, page.locator('.edges .edge').count())

    # ---- 2. Shortcuts never act behind a dialog, and Tab stays inside it.
    page.locator('.cards .card .title').first.click(); page.wait_for_timeout(200)
    page.locator('.topbar button', has_text='Import').first.click(); page.wait_for_timeout(300)
    page.locator('.dialog').focus()
    n = page.locator('.cards .card').count()
    for key in ['Delete', 'Backspace', 'n', 'N', 'c']:
        page.keyboard.press(key); page.wait_for_timeout(80)
    page.locator('.dialog textarea').evaluate('(t) => t.blur()')
    for key in ['Delete', 'n']:
        page.keyboard.press(key); page.wait_for_timeout(80)
    check('dialog open: Delete, Backspace, N and C change nothing on the canvas', page.locator('.cards .card').count() == n, (page.locator('.cards .card').count(), n))
    inside = 0
    for _ in range(30):
        page.keyboard.press('Tab')
        inside += page.evaluate("() => !!document.activeElement.closest('.dialog')")
    check('dialog open: Tab stays inside the dialog (30 of 30 presses)', inside == 30, inside)
    page.keyboard.press('Escape'); page.wait_for_timeout(200)
    check('Escape closes the dialog', page.locator('.scrim').count() == 0)

    # ---- 3. Keyboard on the diagram: Tab reaches it, arrows select tables and columns.
    page.locator('.canvas').focus()
    page.keyboard.press('Escape'); page.keyboard.press('ArrowRight'); page.wait_for_timeout(200)
    page.keyboard.press('ArrowDown'); page.wait_for_timeout(200)
    said = page.locator('.canvas-wrap [role="status"]').inner_text()
    check('arrow keys select a column and say what it is', ':' in said and ('bigint' in said or 'required' in said), said)
    ctx.close()

    # ---- 4. Damaged backups are refused with a reason; the home page still lists projects.
    ctx = b.new_context(viewport={'width': 1280, 'height': 800})
    page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
    new_project(page, 'keeper')
    tmp = Path(tempfile.mkdtemp())
    good_cols = [{'id': 'c_1', 'name': 'id', 'type': 'bigint', 'pk': True, 'nullable': False}]
    shapes = {
        'no-columns': {'tables': [{'id': 't_1', 'name': 'a'}], 'enums': []},
        'empty-draft': {},
        'null-tables': {'tables': None, 'enums': []},
    }
    for label, draft in shapes.items():
        f = tmp / f'{label}.datavisual.json'
        f.write_text(json.dumps({'format': 'datavisual', 'formatVersion': 1, 'project': {'name': label, 'draft': draft, 'versions': []}}), encoding='utf8')
        page.goto(URL); page.wait_for_timeout(500)
        page.get_by_role('button', name='Restore backup').click(); page.wait_for_timeout(300)
        page.set_input_files('.dialog input[type=file]', str(f)); page.wait_for_timeout(600)
        toast = ' '.join(page.locator('.toast').all_inner_texts())
        check(f'damaged backup ({label}) is refused with a reason', 'Damaged backup' in toast, toast)
        page.goto(URL); page.wait_for_timeout(600)
        check(f'…and the home page still lists the projects ({label})', page.locator('.pcard:not(.new)').count() >= 1, page.locator('.pcard:not(.new)').count())
    # A file name with folders in it never leaves the zip's folder.
    f = tmp / 'traversal.datavisual.json'
    snap = {'tables': [{'id': 't_1', 'name': 'a', 'columns': good_cols}], 'enums': []}
    files = {d: {'up': '-- up', 'down': '-- down'} for d in ['supabase', 'postgres', 'mysql', 'sqlite']}
    f.write_text(json.dumps({'format': 'datavisual', 'formatVersion': 1, 'project': {'name': 'trav', 'draft': snap, 'versions': [
        {'id': 'v_1', 'n': 1, 'name': 'x', 'createdAt': '2026-11-01T00:00:00.000Z', 'originalName': '../../../.bashrc', 'snapshot': snap, 'files': files}]}}), encoding='utf8')
    page.get_by_role('button', name='Restore backup').click(); page.wait_for_timeout(300)
    page.set_input_files('.dialog input[type=file]', str(f)); page.wait_for_timeout(900)
    names = page.evaluate("async () => { const m = await import('./src/core/project.js'); const s = await import('./src/ui/state.js'); return s.S.project.versions.map((v) => m.versionFileName(s.S.project, v)); }")
    check('restored file names have no folders in them', names == ['.bashrc'] or all('/' not in n and '..' not in n for n in names), names)
    ctx.close()

    # ---- 5. Phones keep Undo, Find, Import, Export and Theme in a menu.
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, has_touch=True)
    page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(URL); page.wait_for_timeout(400)
    page.get_by_text('Open the sample shop').click(); page.wait_for_timeout(1000)
    page.get_by_role('button', name='More actions').click(); page.wait_for_timeout(200)
    items = page.locator('.menu button').all_inner_texts()
    for want in ['Undo', 'Find a table', 'Import SQL', 'Export', 'theme']:
        check(f'phone menu has {want}', any(want in i for i in items), items)
    small = page.evaluate("""() => [...document.querySelectorAll('.topbar button, .float button, .rail-tab')]
      .filter((e) => e.offsetParent && (e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44)).length""")
    check('phone: top bar, canvas controls and panel tabs are at least 44 px', small == 0, small)
    ctx.close()
    b.close()

check('no page errors', not errors, errors[:3])
print(f'{sum(results)}/{len(results)} passed')
sys.exit(0 if all(results) else 1)
