ALTER TABLE entries ADD COLUMN attachments jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE entries ADD COLUMN updated_by text NOT NULL DEFAULT 'miniprogram' CHECK (updated_by IN ('miniprogram', 'web'));

DO $$
DECLARE constraint_name text;
BEGIN
    FOR constraint_name IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'entries'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%char_length(content)%'
    LOOP
        EXECUTE format('ALTER TABLE entries DROP CONSTRAINT %I', constraint_name);
    END LOOP;
END $$;

ALTER TABLE entries ADD CONSTRAINT entries_content_check CHECK (
    (deleted AND content = '' AND title = '' AND mood = '' AND place = '' AND weather = '' AND attachments = '[]'::jsonb)
    OR (
        NOT deleted
        AND char_length(content) BETWEEN 0 AND CASE WHEN kind = 'diary' THEN 10000 ELSE 1000 END
        AND (char_length(btrim(content)) > 0 OR jsonb_array_length(attachments) > 0)
    )
);
ALTER TABLE entries ADD CONSTRAINT entries_attachments_array CHECK (
    jsonb_typeof(attachments) = 'array' AND jsonb_array_length(attachments) <= 9
);

CREATE TABLE media_assets (
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_id text NOT NULL CHECK (media_id ~ '^[a-zA-Z0-9_-]{16,80}$'),
    sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    width integer NOT NULL CHECK (width > 0 AND width <= 10000),
    height integer NOT NULL CHECK (height > 0 AND height <= 10000),
    byte_size integer NOT NULL CHECK (byte_size > 0),
    thumb_size integer NOT NULL CHECK (thumb_size > 0),
    referenced boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, media_id)
);
CREATE INDEX media_assets_age ON media_assets(created_at);
