# DataVisual

**Design your database on a canvas and get migration files for it, without ever touching a
live database.**

Draw tables, columns, types and relationships. Every time you save a version, DataVisual
writes the migration from your last version to this one: the first file creates everything,
and each later file holds only what changed. One design produces files for **Supabase,
PostgreSQL, MySQL / MariaDB and SQLite**, each following that database's own rules.

It runs entirely in your browser. There's no server, no account and no database connection,
and your designs never leave your machine.

**Open it: https://harsh1tsh.github.io/datavisual/**

![A 15-table course marketplace in DataVisual: tables with typed columns, key icons, and right-angled relationship lines marked 1 and N](docs/screenshots/canvas-dark.png)

## Why it exists

Supabase's schema visualizer is great for *looking*, but designing there means creating real
tables in a real database. DataVisual is the place before that. You sketch the schema, see
how it fits together, and walk away with ordinary `.sql` migration files to review, commit
and run yourself.

- **Never connects to a database.** Nothing it does can change your data.
- **Migrations, not just pictures.** Each version is a real migration on top of the previous
  one, with a rollback.
- **Starts from what you already have:** a `supabase/migrations` folder, a SQL dump, or a
  read-only query you run in Supabase.

## Try it in a minute

1. Open the app.
2. Download [`samples/showcase.sql`](samples/showcase.sql), a 15-table online-course
   marketplace that uses every kind of relationship.
3. Click **Open migrations → SQL or dump → Open .sql files** and pick it.

You'll see the diagram above. Change something, open **Changes**, and the migration for that
change is already written.

## Features

### Edit right on the diagram

Hover a table and two round buttons appear on its corners: **🗑** deletes the table, and **＋**
creates a new one beside it. Every table ends with an **+ Add column** row. Each click adds
`column_1`, `column_2`… with the name ready to type, so you can add several in a row. Each
column has its own delete button in a fixed slot, so nothing shifts when you hover.
Double-click any name to rename it. Every delete can be undone.

You can set a column's rules in its name: typing `email text unique !` makes a required,
unique text column, and `price numeric(10,2) = 0`, `author_id -> users` and `id pk` work the
same way.

### Relationships come from how you connect

Drag the dot at the end of a column onto another table. DataVisual works out the kind of
relationship from the columns involved, and says what it will do before you let go:

| Green: what will happen | Red: why it can't |
| --- | --- |
| ![Dragging users.id onto posts: "Adds posts.user_id → users.id: one user has many posts"](docs/screenshots/connect-ok.png) | ![Dragging onto a table without a key: "Can't connect: logs has no primary key or unique column to point at"](docs/screenshots/connect-refused.png) |

- Drag a key such as `users.id` onto `posts` → `posts.user_id` is added → **one-to-many**.
- Drag a unique column (`profiles.user_id`) onto `users.id` → **one-to-one**.
- Drag `tasks.parent_id` onto `tasks.id` → a **tree** (the table points at itself).
- **Many-to-many**: right-click a table → *Many-to-many with…* builds the in-between table.

If it can't connect, it tells you exactly why: the target has no key, its key is made of two
columns, neither column is unique, the table is external, or the two are already connected.

### Every Postgres type, explained

Double-click a type to pick from 50+ PostgreSQL types plus the extension types Supabase users
reach for (pgvector `vector`, PostGIS, `citext`, `ltree`, `hstore`). Each has a one-line
description, and your own enums are listed first. Search by name, alias (`int8`, `bool`) or
meaning (`embedding`, `ip`, `money`). Type sizes directly (`varchar(50)`) and switch on
**Array** for a list. Extension types add `create extension if not exists …` to the
migration for you.

![The type picker searching "num": numeric, smallint, integer, bigint and money under Numbers, numrange under Ranges, each with a description](docs/screenshots/type-picker.png)

### See the migration as you edit

**Changes** lists every edit since your last version in plain words, with the exact SQL for
each database. Changes that can lose data or fail on existing rows (drops, type changes,
`NOT NULL`) are flagged, and saving them needs a tick.

![The Changes panel: one added column, and the SQL it will write for Supabase](docs/screenshots/changes.png)

### Versions you can ship

**Versions** is the timeline. Each version keeps its migration *and* rollback for every
database, frozen when you saved it. You can download:

- one file
- all of them as a zip laid out like `supabase/migrations/`
- the whole schema as `schema.sql`
- `SCHEMA.md`, a Markdown description of the schema for docs, pull requests or an AI assistant

![The Versions panel: v2 add_course_rating with its migration, above the v1 baseline marked applied](docs/screenshots/versions.png)

### Bring your existing work

![The import dialog: Migrations folder, SQL or dump, From Supabase, Backup file](docs/screenshots/import.png)

| You have | You get |
| --- | --- |
| A migrations folder (`supabase/migrations`, Prisma, Drizzle, any `.sql` folder) | Each file becomes a version marked *applied*, original SQL kept. Your next save is the next file in that folder. |
| A `pg_dump`, `supabase db dump`, MySQL dump or SQLite DDL | The schema as version 1 |
| A live Supabase project | Copy a **read-only** query, run it in the Supabase SQL editor, paste the result back: the exact schema, including constraint names and RLS |

Statements that don't describe table shape (policies, functions, triggers, views) are listed
as *not modelled*. Nothing is dropped silently.

### A doctor for common mistakes

It finds missing primary keys, foreign keys without an index, foreign keys whose type
doesn't match, Supabase tables with row-level security off, `json` instead of `jsonb`,
timestamps without a time zone, and naming problems. Most have a one-click fix.

Problems that would make the migration fail are marked **Must fix before saving**, and
**Save version** waits until they are gone: two tables or columns with one name, an empty
name, a misspelled type, a text default without quotes (`active` instead of `'active'`), a
link to half of a two-column key or to a column that isn't unique, `on delete set null` on a
required column, an identity column that isn't an integer, and a database's size limits.

![The Doctor panel listing problems such as "events has no primary key" with fix buttons](docs/screenshots/doctor.png)

### Reading the diagram

The legend sits at the bottom of the canvas:

- **Keys and indexes:** key = primary key · link = foreign key · fingerprint = unique ·
  **U1/U2** = unique together · bolt = indexed
- **Nullability:** ◆ required · ◇ can be empty
- **Lines:** right-angled, dashed when the link is optional, with **1** and **N** at the ends

To find your way, use:

- the minimap
- `Ctrl K` to jump to a table
- the schema picker
- `F` to fit everything on screen
- auto-layout

A table that grows pushes the ones below it down instead of covering them. There's a light
theme too:

![The same diagram in the light theme](docs/screenshots/canvas-light.png)

Shortcuts: `N` new table · `C` add column · `Enter`/`F2` rename · `Ctrl K` find · `F` fit ·
`Ctrl Z` / `Ctrl Shift Z` undo / redo · `Delete` remove the selection. `Tab` reaches the
diagram: arrow keys move between tables, `↑`/`↓` through a table's columns, and each move is
read out to screen readers. Shortcuts never act while a dialog is open.

On a phone, the actions the top bar has no room for (undo, find, import, export, theme) are
under **⋯**, and a large design opens on its busiest table rather than a tiny overview.

## Each database gets its own rules

| | Postgres and Supabase | MySQL / MariaDB | SQLite |
| --- | --- | --- | --- |
| Enums | `CREATE TYPE`. Renaming a value writes `RENAME VALUE`; removing or reordering values rebuilds the type and converts the columns. | Inline `ENUM(…)`; a renamed value's rows are moved to the new spelling | `TEXT` + `CHECK`; renamed values are rewritten as the table is copied |
| Changing a column | `ALTER COLUMN` | `MODIFY COLUMN` with the full definition. `text` becomes `varchar(255)` before it gets a key. | Table rebuild: create, copy, drop, rename |
| Transactions | Yes (optional `BEGIN`/`COMMIT`) | No; the file warns you | Yes; pragmas stay outside |

**Why the files are right:**

- **Renames stay renames.** Every table, column and enum has a stable ID, so renaming
  `email` writes `RENAME COLUMN`, never a drop and re-add that would lose data.
- **Constraint names are remembered.** Postgres keeps `orders_pkey` even after `orders` is
  renamed, so later changes use the name the database really has. This holds for imported
  migrations too: a rename in an old file keeps the names the database gave before it.
- **Statements run in an order that works.** Drops run before anything that reuses a name;
  swapped names go through a temporary name; foreign keys and checks are dropped and added
  back around a key or type change; unique keys exist before the foreign keys that need them.
- **External means "not mine".** Ticking *External* on a table stops DataVisual managing it.
  It never writes `DROP TABLE` for it.
- **Saved files never change.** A version's SQL is stored, not regenerated, so a file you've
  already run stays exactly as it was.

## Privacy and security

DataVisual is a static website. GitHub Pages serves the files, and everything else happens
in your browser.

- **Your data stays in your browser.** Projects are saved in your browser's own storage
  (IndexedDB) for this site. Someone else who opens the same link gets their own empty copy.
  They can't see your projects, and you can't see theirs. Nothing is uploaded, and there is
  no server that could store it.
- **It can't send anything anywhere.** The page's Content-Security-Policy only allows files
  from this site. Scripts from anywhere else, inline scripts and connections to other sites
  are all blocked by the browser. The fonts are self-hosted too, so opening the app contacts
  no one but GitHub Pages.
- **Files from strangers are treated as data.** SQL and backup files are read as text and
  shown as text. Names full of HTML or script are drawn literally, never run. A backup whose
  internal IDs or positions have been tampered with is refused. An automated test
  (`tests/e2e/security_e2e.py`) attacks every panel this way.
- **It won't run inside other sites.** If another page embeds it in a frame, it shows a link
  to open it in its own tab instead.
- **It never touches your database.** It only *writes* SQL; you decide what to run, and
  where. Read a migration before you run it, as you would one written by hand.

### Where your data lives, and how to keep it

- Projects belong to **this browser, on this address**. A different browser, a different
  device, or a local copy at `localhost` has its own separate list.
- Clearing your browser's site data deletes them. Safari may also clear data for sites you
  haven't visited in a while. Installing the app from the address bar helps keep it.
- **Download backup** (on a project card or in *Export*) saves a `.datavisual.json` file you
  can keep or move. **Restore backup** brings it back, anywhere. The migration files you
  download are ordinary `.sql` files: commit them to your repo.

### Things you might run into

| What happens | What you'll see |
| --- | --- |
| The same project is open in two tabs | A tab with no edits of its own switches to the newer version. A tab that has edits never saves over newer work: it offers **Show newer version** or **Keep mine as a copy**. |
| A project can't be opened or drawn | You're offered a backup download; other projects still list on the home page. |
| Storage is blocked (some private windows) | The app still works and tells you projects only last until the tab closes; download a backup. |
| A new version of the app is published while you have it open | A **Reload** prompt. Your work is saved first. |
| No internet | After your first visit the app opens offline. |
| A browser too old to run it, or scripts blocked | A message saying so, instead of a blank page. Use a recent Chrome, Edge, Firefox or Safari. |

## Run it yourself

It's plain HTML, CSS and JavaScript: no build step, no dependencies.

```sh
git clone https://github.com/Harsh1tSh/datavisual.git
cd datavisual
python -m http.server 5173    # then open http://localhost:5173
```

On Windows you can double-click `start.cmd` instead. ES modules don't load from `file://`,
so the folder has to be served. Offline mode is switched off on `localhost` on purpose, so
development never shows stale files.

To host your own copy, any static host works (GitHub Pages, Cloudflare Pages, Netlify).
Serve the folder as it is, with no build command.

## Tests

Real databases are the judge: generated SQL is run, read back, and compared with the design.

```sh
node --test "tests/**/*.test.mjs"                  # unit and database tests (incl. tests/pg/scenarios: version 1 → rows → version 2)
cd tests/pg && npm install                         # once: PGlite (Postgres in WebAssembly), dev-only
python -m http.server 5173                         # browser suites need the app served
python -I -X utf8 tests/e2e/security_e2e.py        # hostile SQL and backups, CSP, framing
python -I -X utf8 tests/e2e/visitor_e2e.py         # two tabs, blocked storage, failed load
python -I -X utf8 tests/e2e/showcase_e2e.py        # upload the sample; stop the server; still opens
python -I -X utf8 tests/e2e/interactions_e2e.py    # corner buttons, add column, type picker, connect hints
python -I -X utf8 tests/e2e/ergonomics_e2e.py      # clicks per task; no overlapping panels at 7 screen sizes
python -I -X utf8 tests/e2e/regressions_e2e.py     # import-into twice, dialogs own the keyboard, damaged backups, phone menu
node tests/e2e/make-fixture.mjs && python -I -X utf8 tests/e2e/browser_e2e.py
node tests/pg/make-expectations.mjs tests/e2e/.fixture && python -I -X utf8 tests/e2e/imports_e2e.py
python -I -X utf8 tests/e2e/screenshots.py         # regenerates the pictures in this README
```

The browser suites use Playwright for Python (`pip install playwright && playwright install chromium`).

- **Postgres and Supabase:** migration chains run in real Postgres (PGlite) with rows in the
  tables, are read back with the app's own catalog query, and must equal the design.
  Rollbacks walk back to the start. Every built-in type in the picker is created and read
  back.
- **SQLite:** the same chains run in `node:sqlite`, checking that table rebuilds keep their
  rows.
- **Imports:** realistic schemas in `tests/fixtures` (a Supabase task app, a social network,
  a SQLite library, a MySQL shop, a migrations folder) must be read and drawn exactly as the
  real database understands them.
- **MySQL:** checked as text only; it isn't run on a real MySQL server.

## Project layout

```text
index.html  sw.js  manifest.webmanifest  styles/  fonts/  samples/  docs/screenshots/
src/boot.js       theme before first paint; message if the app can't start
src/core/         pure logic, runs in Node and the browser
  diff.js         database-neutral diff by stable id
  sqlgen.js       files, names, versions
  dialects/       postgres.js (and Supabase), mysql.js, sqlite.js
  import/         SQL lexer, DDL replay, ALTER, catalog query, migrations folder
  pgtypes.js      the type catalogue behind the picker
  relate.js       relationship planning and the reasons it refuses
  project.js      versions, zip, backups (validated on restore)
src/ui/           canvas, panels, dialogs, browser storage
tests/            node --test; tests/pg = PGlite; tests/e2e = Playwright
```

## Limits

- Composite (multi-column) foreign keys are kept as a note on the table, not drawn.
- Views, functions, triggers and RLS *policies* aren't modelled; RLS on or off is.
- There's no sync between devices; use backups to move projects.

## License

[MIT](LICENSE). The software comes with no warranty: check generated SQL before running it on
a database that matters.

Fonts: [Geist and Geist Mono](https://github.com/vercel/geist-font) by Vercel, under the SIL
Open Font License ([`fonts/OFL.txt`](fonts/OFL.txt)).

DataVisual is an independent project. It is not affiliated with, endorsed by or sponsored by
Supabase, PostgreSQL, MySQL, MariaDB or SQLite. Those names are trademarks of their owners
and are used here only to say which databases the generated files are for.
