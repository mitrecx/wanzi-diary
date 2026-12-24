CREATE TABLE web_sessions (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf_token text NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX web_sessions_expiry ON web_sessions(expires_at);

CREATE TABLE web_login_requests (
    id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{32}$'),
    browser_hash text NOT NULL,
    state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'scanned', 'confirmed', 'cancelled', 'consumed')),
    user_id uuid REFERENCES users(id) ON DELETE CASCADE,
    remember boolean NOT NULL DEFAULT false,
    qr_image bytea,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX web_login_requests_expiry ON web_login_requests(expires_at);
