-- Columns added inside guards; one in an ELSE branch (never runs on a fresh database);
-- a loop of dynamic SQL; and a guard that re-adds something that already exists.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'member' AND column_name = 'last_seen_at') THEN
        ALTER TABLE member ADD COLUMN last_seen_at TIMESTAMP;
    ELSE
        ALTER TABLE member ADD COLUMN last_seen_backup TIMESTAMP;
    END IF;
END $$;

DO $$
DECLARE
    v_idx TEXT;
BEGIN
    FOREACH v_idx IN ARRAY ARRAY['old_idx_a', 'old_idx_b'] LOOP
        IF EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = v_idx) THEN
            EXECUTE format('DROP INDEX %I', v_idx);
        END IF;
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_book_shelf_edition') THEN
        ALTER TABLE book ADD CONSTRAINT uq_book_shelf_edition UNIQUE (shelf_code, edition);
    END IF;
END $$;

ALTER TABLE book DROP CONSTRAINT IF EXISTS chk_book_never_existed;
UPDATE book SET edition = 1 WHERE edition IS NULL;
