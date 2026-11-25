-- Re-declare a check with the same rule (a no-op), then version rows: the old composite
-- unique becomes unique among the latest rows only.
ALTER TABLE book DROP CONSTRAINT IF EXISTS chk_book_edition;
ALTER TABLE book ADD CONSTRAINT chk_book_edition CHECK (edition   >   0);

ALTER TABLE book ADD COLUMN IF NOT EXISTS is_latest BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE book DROP CONSTRAINT IF EXISTS uq_book_shelf_edition;
CREATE UNIQUE INDEX IF NOT EXISTS uq_book_latest ON book (shelf_code, edition) WHERE is_latest = true;
