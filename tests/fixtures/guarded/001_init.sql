-- Guarded, "safe to run twice" style: enums and late foreign keys inside DO blocks.
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'loan_status') THEN
        CREATE TYPE loan_status AS ENUM ('Open', 'Returned', 'Lost');
    ELSE
        RAISE NOTICE 'loan_status already exists';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS member (
    member_id SERIAL PRIMARY KEY,
    email VARCHAR(100) NOT NULL UNIQUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS book (
    book_id SERIAL PRIMARY KEY,
    isbn VARCHAR(13),
    shelf_code VARCHAR(10) NOT NULL,
    edition INTEGER NOT NULL DEFAULT 1,
    tags TEXT[] NOT NULL DEFAULT '{}',
    CONSTRAINT uq_book_shelf_edition UNIQUE (shelf_code, edition),
    CONSTRAINT chk_book_edition CHECK (edition > 0)
);

CREATE TABLE IF NOT EXISTS loan (
    loan_id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    book_id INTEGER NOT NULL REFERENCES book(book_id),
    member_id INTEGER NOT NULL,
    status loan_status NOT NULL DEFAULT 'Open',
    payment_ref INTEGER
);

CREATE TABLE IF NOT EXISTS payment (
    payment_id SERIAL PRIMARY KEY,
    amount DECIMAL(10,2) NOT NULL
);

-- The FK is added once both tables exist, inside a guard.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.table_constraints
        WHERE constraint_name = 'fk_loan_member' AND table_name = 'loan'
    ) THEN
        ALTER TABLE loan ADD CONSTRAINT fk_loan_member
            FOREIGN KEY (member_id) REFERENCES member(member_id) ON DELETE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_loan_payment') THEN
        ALTER TABLE loan ADD CONSTRAINT fk_loan_payment
            FOREIGN KEY (payment_ref) REFERENCES payment(payment_id) ON DELETE SET NULL;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_book_tags ON book USING GIN(tags);
CREATE INDEX IF NOT EXISTS idx_loan_open ON loan(member_id) WHERE status = 'Open';

INSERT INTO member (email) VALUES ('first@example.com') ON CONFLICT (email) DO NOTHING;

CREATE OR REPLACE FUNCTION touch() RETURNS TRIGGER AS $$
BEGIN NEW.created_at = CURRENT_TIMESTAMP; RETURN NEW; END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_member_touch ON member;
CREATE TRIGGER trg_member_touch BEFORE UPDATE ON member FOR EACH ROW EXECUTE FUNCTION touch();
