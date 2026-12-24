CREATE TABLE mcp_connections (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
    token_hash text NOT NULL UNIQUE,
    resource_url text NOT NULL,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mcp_connections_user ON mcp_connections(user_id, created_at DESC);
CREATE INDEX mcp_connections_expiry ON mcp_connections(expires_at);
