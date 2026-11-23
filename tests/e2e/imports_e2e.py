"""Browser import tests: real schemas built by hand and imported (fixtures in tests/fixtures). Needs the app served on :5173 and:
   node tests/pg/make-expectations.mjs tests/e2e/.fixture
Run: python -I -X utf8 tests/e2e/imports_e2e.py
"""
import json, pathlib, sqlite3, subprocess, sys
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIX = ROOT / 'tests/e2e/.fixture'
SHOTS = ROOT / 'tests/e2e/.shots'
SHOTS.mkdir(parents=True, exist_ok=True)
URL = 'http://127.0.0.1:5173/'
results, errors = [], []

def check(name, cond, info=''):
    results.append(('PASS' if cond else 'FAIL', name, '' if cond else str(info)[:600]))

def run_pg(files):
    out = subprocess.run(['node', str(ROOT / 'tests/pg/run-migrations.mjs'), *map(str, files)], capture_output=True, text=True, cwd=ROOT)
    return json.loads(out.stdout.strip().splitlines()[-1])

READ_DOM = """() => {
  const name = (el) => [...el.childNodes].filter((n) => n.nodeName !== 'title').map((n) => n.textContent).join('').trim();
  const cols = {}, edges = {}, tables = [];
  for (const card of document.querySelectorAll('.cards .card')) {
    const t = name(card.querySelector('.title'));
    if (card.classList.contains('external')) continue;
    tables.push(t);
    for (const row of card.querySelectorAll('[data-c]')) {
      cols[`${t}.${row.querySelector('.cname').textContent}`] = {
        badges: [...row.querySelectorAll('[data-b]')].map((x) => x.dataset.b).sort().join(' '),
        nullable: !!row.querySelector('.ico-null'),
        type: [...row.querySelector('.ctype').childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(''),
      };
    }
  }
  for (const e of document.querySelectorAll('.edges .edge')) {
    const row = document.querySelector(`.cards [data-c="${e.dataset.edge}"]`);
    const card = row.closest('.card');
    edges[`${name(card.querySelector('.title'))}.${row.querySelector('.cname').textContent}`] = [...e.querySelectorAll('.card-lbl')].map((x) => x.textContent).join('-');
  }
  return { tables: tables.sort(), cols, edges };
}"""

CARD_ID = """(n) => { for (const c of document.querySelectorAll('.cards .card')) {
  const t = [...c.querySelector('.title').childNodes].filter((x) => x.nodeName !== 'title').map((x) => x.textContent).join('').trim();
  if (t === n) return c.dataset.t; } return null; }"""

def card(page, name):
    cid = page.evaluate(CARD_ID, name)
    assert cid, f'no card {name}'
    return page.locator(f'.cards .card[data-t="{cid}"]')

def go_to(page, name):
    """How an engineer jumps to a table: Ctrl+K, type, Enter (centres it)."""
    page.mouse.click(30, 300)
    page.keyboard.press('Control+k'); page.keyboard.type(name)
    page.locator('.palette li', has_text=name).first.click(); page.wait_for_timeout(350)

def select_card(page, name):
    go_to(page, name)
    card(page, name).locator('.title').click()
    page.wait_for_timeout(150)

def add_table(page, name):
    page.mouse.click(30, 300)  # canvas background: clears focus/selection
    page.keyboard.press('n'); page.wait_for_selector('.inline-in')
    page.fill('.inline-in', name); page.keyboard.press('Enter'); page.wait_for_timeout(200)

def add_columns(page, table, specs):
    select_card(page, table)
    for spec in specs:
        # Real flow: "Add column" adds column_N and opens its name for typing.
        card(page, table).locator('.add-col').click(); page.wait_for_selector('.inline-in')
        page.fill('.inline-in', spec); page.keyboard.press('Enter'); page.wait_for_timeout(200)

def relate(page, kind, one, many=None, column=None, required=True):
    page.mouse.click(30, 300)
    card(page, one).locator('.title').click(button='right'); page.get_by_role('menuitem', name='Many-to-many with…').click(); page.wait_for_selector('.rel-kinds')
    page.locator('.rel-kind', has_text=kind).click()
    sels = page.locator('.dialog select')
    sels.nth(0).select_option(label=one)
    if many: sels.nth(1).select_option(label=many)
    if column: page.fill('.dialog input[placeholder="automatic"]', column)
    box = page.locator('.dialog input[type=checkbox]')
    if box.count() and box.is_checked() != required: box.click()
    page.get_by_role('button', name='Add relationship').click(); page.wait_for_timeout(250)

def drag_link(page, src_table, src_col, dst_table):
    page.get_by_role('button', name='Fit to screen').click(); page.wait_for_timeout(350)
    c = card(page, src_table)
    c.hover()
    row_id = page.evaluate("""([cid, col]) => [...document.querySelectorAll(`.card[data-t="${cid}"] [data-c]`)].find((r) => r.querySelector('.cname').textContent === col).dataset.c""", [page.evaluate(CARD_ID, src_table), src_col])
    hb = page.locator(f'[data-handle="{row_id}"]').bounding_box()
    tb = card(page, dst_table).bounding_box()
    page.mouse.move(hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2); page.mouse.down()
    page.mouse.move(tb['x'] + tb['width'] / 2, tb['y'] + 20, steps=10); page.mouse.up(); page.wait_for_timeout(250)

def drag_to_column(page, src_table, src_col, dst_table, dst_col):
    page.get_by_role('button', name='Fit to screen').click(); page.wait_for_timeout(350)
    rid = lambda t, c: page.evaluate("""([cid, col]) => [...document.querySelectorAll(`.card[data-t="${cid}"] [data-c]`)].find((r) => r.querySelector('.cname').textContent === col).dataset.c""", [page.evaluate(CARD_ID, t), c])
    card(page, src_table).hover()
    hb = page.locator(f'[data-handle="{rid(src_table, src_col)}"]').bounding_box()
    tb = page.locator(f'.cards [data-c="{rid(dst_table, dst_col)}"] .cname').bounding_box()
    page.mouse.move(hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2); page.mouse.down()
    page.mouse.move(tb['x'] + 10, tb['y'] + tb['height'] / 2, steps=10); page.mouse.up(); page.wait_for_timeout(250)

def tidy(page):
    page.get_by_role('button', name='Auto-layout').click(); page.wait_for_timeout(500)

def compare(label, got, want):
    bad = []
    if got['tables'] != want['tables']: bad.append(f"tables {got['tables']} != {want['tables']}")
    for k, v in want['cols'].items():
        g = got['cols'].get(k)
        if not g: bad.append(f'{k} missing'); continue
        if g['badges'] != v['badges']: bad.append(f"{k} badges '{g['badges']}' want '{v['badges']}'")
        if g['nullable'] != v['nullable']: bad.append(f"{k} nullable {g['nullable']} want {v['nullable']}")
        if g['type'] != v['type']: bad.append(f"{k} type {g['type']} want {v['type']}")
    if got['edges'] != want['edges']: bad.append(f"edges {got['edges']} != {want['edges']}")
    check(label, not bad, '; '.join(bad))

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1600, 'height': 1000}, color_scheme='dark', accept_downloads=True)
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)

    # ---- Build a complex schema by hand, on the canvas --------------------------------
    page.goto(URL); page.wait_for_timeout(600)
    page.get_by_role('button', name='New project').first.click()
    page.fill('input[placeholder="e.g. Habit tracker"]', 'Built by hand'); page.get_by_role('button', name='Create project').click()
    page.wait_for_timeout(800)
    for t in ['profiles', 'organisations', 'projects', 'tasks', 'labels', 'profile_settings']:
        add_table(page, t)
    tidy(page)
    add_columns(page, 'profiles', ['username text unique !', 'full_name text'])
    add_columns(page, 'organisations', ['slug text unique !', 'name text !', 'owner_id -> profiles !'])
    add_columns(page, 'projects', ['name text !'])
    add_columns(page, 'tasks', ['title text !', 'due_on date', 'created_by -> profiles !', 'assignee_id -> profiles', 'parent_id bigint'])
    add_columns(page, 'labels', ['name varchar(40) !'])
    add_columns(page, 'profile_settings', ["theme text ! = 'dark'", 'profile_id bigint unique !'])
    tidy(page)
    drag_link(page, 'organisations', 'id', 'projects')          # key → table: projects gets organisation_id (one-to-many)
    tidy(page)
    drag_link(page, 'projects', 'id', 'tasks')
    drag_to_column(page, 'tasks', 'parent_id', 'tasks', 'id')    # self link by dragging, no dialog
    drag_to_column(page, 'profile_settings', 'profile_id', 'profiles', 'id')  # unique column → one-to-one, inferred
    relate(page, 'Many to many', 'tasks', 'labels')             # the only menu-driven kind
    tidy(page)
    page.get_by_role('button', name='Fit to screen').click(); page.wait_for_timeout(400)
    page.screenshot(path=str(SHOTS / 'tasks-built-dark.png'))
    dom = page.evaluate(READ_DOM)
    want_edges = {'organisations.owner_id': 'N-1', 'projects.organisation_id': 'N-1', 'tasks.project_id': 'N-1', 'tasks.created_by': 'N-1',
                  'tasks.parent_id': 'N-1', 'tasks.assignee_id': 'N-1', 'task_labels.task_id': 'N-1', 'task_labels.label_id': 'N-1',
                  'profile_settings.profile_id': '1-1'}
    check('Tasks app: 7 tables built on the canvas', dom['tables'] == sorted(['profiles', 'organisations', 'projects', 'tasks', 'labels', 'profile_settings', 'task_labels']), dom['tables'])
    check('Tasks app: every relationship drawn, right way round, with 1/N labels', dom['edges'] == want_edges, dom['edges'])
    c = dom['cols']
    check('Tasks app: quick syntax made username unique + required', c.get('profiles.username') == {'badges': 'UQ', 'nullable': False, 'type': 'text'}, c.get('profiles.username'))
    check('Tasks app: drag from organisations.id created projects.organisation_id (FK, indexed)', c.get('projects.organisation_id', {}).get('badges') == 'FK IX', c.get('projects.organisation_id'))
    check('Tasks app: junction columns are PK + FK', c.get('task_labels.task_id', {}).get('badges') == 'FK PK' and c.get('task_labels.label_id', {}).get('badges') == 'FK PK', (c.get('task_labels.task_id'), c.get('task_labels.label_id')))
    check('Tasks app: one-to-one column shows FK + UQ', c.get('profile_settings.profile_id', {}).get('badges') == 'FK UQ', c.get('profile_settings.profile_id'))
    check('Tasks app: optional assignee shows "?", required creator does not', c.get('tasks.assignee_id', {}).get('nullable') is True and c.get('tasks.created_by', {}).get('nullable') is False, (c.get('tasks.assignee_id'), c.get('tasks.created_by')))
    check('Tasks app: quick "-> profiles" took the key type', c.get('tasks.created_by', {}).get('type') == 'bigint', c.get('tasks.created_by'))

    # Rename on the canvas (double-click), delete via menus, undo.
    card(page, 'labels').locator('.title').dblclick(); page.wait_for_selector('.inline-in')
    page.fill('.inline-in', 'tags'); page.keyboard.press('Enter'); page.wait_for_timeout(250)
    dom = page.evaluate(READ_DOM)
    check('Tasks app: double-click rename renames (no stray copy) and keeps the relationship',
          'tags' in dom['tables'] and 'labels' not in dom['tables'] and 'new_table' not in dom['tables'] and len(dom['tables']) == 7
          and dom['edges'].get('task_labels.label_id') == 'N-1', dom['tables'])
    row = card(page, 'tasks').locator('[data-c]').filter(has=page.locator('.cname', has_text='due_on'))
    row.click(button='right'); page.get_by_role('menuitem', name='Delete column').click(); page.wait_for_timeout(250)
    check('Tasks app: right-click → Delete column', 'tasks.due_on' not in page.evaluate(READ_DOM)['cols'])
    card(page, 'profile_settings').hover(); card(page, 'profile_settings').locator('.corner.del').click(); page.wait_for_timeout(250)
    check('Tasks app: toolbar Delete removes the table', 'profile_settings' not in page.evaluate(READ_DOM)['tables'])
    page.mouse.click(30, 300); page.keyboard.press('Control+z'); page.wait_for_timeout(300)
    check('Tasks app: Ctrl+Z brings it back with its relationship', page.evaluate(READ_DOM)['edges'].get('profile_settings.profile_id') == '1-1')

    # Getting lost and finding the way back.
    for _ in range(12): page.mouse.move(700, 500); page.mouse.wheel(0, 2500)
    page.wait_for_timeout(300)
    check('Tasks app: "Back to your tables" appears when lost', page.locator('.btn.lost').is_visible())
    page.locator('.btn.lost').click(); page.wait_for_timeout(500)
    check('Tasks app: and brings the tables back', not page.locator('.btn.lost').is_visible())
    check('Tasks app: minimap shows every table', page.locator('.minimap rect').count() == 8, page.locator('.minimap rect').count())

    # Save and prove the migration runs in Postgres.
    page.get_by_role('tab', name='Changes').click(); page.wait_for_timeout(300)
    if page.locator('.review input').count(): page.locator('.review input').check()
    page.locator('.save-box .btn.primary').click(); page.wait_for_timeout(700)
    with page.expect_download() as dl: page.locator('.vbody [aria-label="Download"]').click()
    f1 = FIX / 'tasks_v1.sql'; dl.value.save_as(f1)
    r = run_pg([f1])
    check('Tasks app: the hand-built migration runs in real Postgres (7 tables, 9 FKs)', r.get('ok') and len(r['tables']) == 7 and r['foreignKeys'] == 9, r)
    page.evaluate("document.documentElement.dataset.theme = 'light'"); page.wait_for_timeout(200)
    page.get_by_role('button', name='Fit to screen').click(); page.wait_for_timeout(400)
    page.screenshot(path=str(SHOTS / 'tasks-built-light.png'))
    page.evaluate("document.documentElement.dataset.theme = 'dark'")

    # ---- Upload SQL and check the drawing follows every rule (every fixture) ----------
    for fixture, fname in [('tasks', 'tasks_app.sql'), ('social', 'social_app.sql'), ('library', 'library_sqlite.sql'), ('shop', 'shop_mysql.sql')]:
        page.goto(URL); page.wait_for_timeout(500)
        page.get_by_role('button', name='Open migrations').first.click()
        page.get_by_role('tab', name='SQL or dump').click()
        page.fill('.dialog textarea', (FIX / fname).read_text(encoding='utf-8')); page.wait_for_timeout(200)
        page.get_by_role('button', name='Create project').click(); page.wait_for_timeout(1200)
        compare(f'{fixture}: uploaded SQL is drawn rule for rule (badges, ?, types, 1/N lines)', page.evaluate(READ_DOM), json.loads((FIX / f'expect-{fixture}.json').read_text()))
        page.screenshot(path=str(SHOTS / f'import-{fixture}.png'))
        if fixture == 'library':
            page.get_by_role('tab', name='Versions').click(); page.wait_for_timeout(200)
            page.locator('.dbtabs button', has_text='SQLite').first.click(); page.wait_for_timeout(200)
            with page.expect_download() as dl: page.get_by_role('button', name='schema.sql').click()
            f = FIX / 'library_out.sqlite.sql'; dl.value.save_as(f)
            con = sqlite3.connect(':memory:'); con.executescript(f.read_text(encoding='utf-8'))
            names = sorted(r[0] for r in con.execute("select name from sqlite_master where type='table' and name not like 'sqlite_%'"))
            uq = [r for r in con.execute("pragma index_list('authors')") if r[2] == 1]
            check('Library (SQLite): downloaded SQLite file runs and keeps the unique index', names == ['authors', 'book_authors', 'books', 'loans', 'members'] and len(uq) == 1, (names, uq))

    # ---- Migrations folder: open the migrations folder, change one thing, get one file ------------
    page.goto(URL); page.wait_for_timeout(500)
    page.get_by_role('button', name='Open migrations').first.click()
    mig = sorted((ROOT / 'tests/fixtures/migrations_folder').glob('*.sql'))
    page.locator('input[type=file][accept=".sql"]').set_input_files([str(x) for x in mig]); page.wait_for_timeout(400)
    page.get_by_role('button', name='Open 4 migrations').click(); page.wait_for_timeout(1200)
    check('Migrations folder: four files → four versions, nothing pending', page.locator('.changes-chip').inner_text().strip() == '0')
    select_card(page, 'tickets')
    card(page, 'tickets').locator('.add-col').click(); page.wait_for_selector('.inline-in')
    page.fill('.inline-in', 'priority smallint ! = 3'); page.keyboard.press('Enter'); page.wait_for_timeout(250)
    page.get_by_role('tab', name='Changes').click(); page.wait_for_timeout(300)
    ops = page.locator('.op').all_inner_texts()
    check('Migrations folder: exactly one change is pending', len(ops) == 1 and 'priority' in ops[0], ops)
    if page.locator('.review input').count(): page.locator('.review input').check()
    page.locator('.save-box .btn.primary').click(); page.wait_for_timeout(700)
    with page.expect_download() as dl: page.locator('.vbody [aria-label="Download"]').click()
    f5 = FIX / dl.value.suggested_filename; dl.value.save_as(f5)
    r = run_pg([*mig, f5])
    check('Migrations folder: the new file runs on top of the four existing migrations', r.get('ok') is True, r)
    check('Migrations folder: and contains only that change', (f5.read_text(encoding='utf-8')).count('alter table') == 1)
    page.screenshot(path=str(SHOTS / 'migrations-folder.png'))
    b.close()

for status, name, info in results:
    print(f'{status} {name}' + (f'\n     -> {info}' if info else ''))
print(f"\n{sum(r[0] == 'PASS' for r in results)} passed, {sum(r[0] == 'FAIL' for r in results)} failed")
print('ERRORS:', errors or 'none')
sys.exit(1 if any(r[0] == 'FAIL' for r in results) or errors else 0)
