CREATE TABLE users (
    id uuid PRIMARY KEY,
    app_id text NOT NULL,
    open_id text NOT NULL,
    change_seq bigint NOT NULL DEFAULT 0 CHECK (change_seq >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (app_id, open_id)
);

CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE entries (
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_id text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('diary', 'moment')),
    entry_date date NOT NULL,
    title text NOT NULL DEFAULT '' CHECK (char_length(title) <= 40),
    content text NOT NULL,
    mood text NOT NULL DEFAULT '' CHECK (mood IN ('', 'calm', 'happy', 'moved', 'low', 'tired')),
    revision bigint NOT NULL CHECK (revision > 0),
    change_seq bigint NOT NULL CHECK (change_seq > 0),
    deleted boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, entry_id),
    CHECK ((kind = 'diary' AND entry_id = 'diary:' || to_char(entry_date, 'YYYY-MM-DD')) OR (kind = 'moment' AND entry_id ~ '^moment-[a-zA-Z0-9_-]{1,90}$')),
    CHECK ((deleted AND content = '' AND title = '' AND mood = '') OR (NOT deleted AND char_length(content) BETWEEN 1 AND CASE WHEN kind = 'diary' THEN 10000 ELSE 1000 END))
);
CREATE UNIQUE INDEX diary_per_day ON entries(owner_id, entry_date) WHERE kind = 'diary' AND NOT deleted;
CREATE UNIQUE INDEX entry_change_sequence ON entries(owner_id, change_seq);
CREATE INDEX entry_calendar ON entries(owner_id, entry_date) WHERE NOT deleted;

CREATE TABLE mutations (
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mutation_id text NOT NULL,
    entry_id text NOT NULL,
    request_digest text NOT NULL,
    result_revision bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, mutation_id),
    FOREIGN KEY (owner_id, entry_id) REFERENCES entries(owner_id, entry_id) ON DELETE CASCADE
);
