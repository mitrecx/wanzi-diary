CREATE TABLE goals (
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    goal_id text NOT NULL CHECK (goal_id ~ '^goal-[a-zA-Z0-9_-]{1,90}$'),
    title text NOT NULL DEFAULT '',
    deadline date NOT NULL,
    status text NOT NULL CHECK (status IN ('active', 'completed', 'abandoned')),
    ended_at timestamptz,
    revision bigint NOT NULL CHECK (revision > 0),
    change_seq bigint NOT NULL CHECK (change_seq > 0),
    deleted boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by text NOT NULL CHECK (updated_by IN ('miniprogram', 'web')),
    PRIMARY KEY (owner_id, goal_id),
    UNIQUE (owner_id, change_seq),
    CHECK ((deleted AND title = '') OR (NOT deleted AND char_length(title) BETWEEN 1 AND 40)),
    CHECK ((status = 'active' AND ended_at IS NULL) OR (status IN ('completed', 'abandoned') AND ended_at IS NOT NULL))
);
CREATE INDEX goals_timeline ON goals(owner_id, status, deadline) WHERE NOT deleted;

CREATE TABLE goal_reviews (
    owner_id uuid NOT NULL,
    review_id text NOT NULL CHECK (review_id ~ '^review-[a-zA-Z0-9_-]{1,90}$'),
    goal_id text NOT NULL,
    review_date date NOT NULL,
    content text NOT NULL DEFAULT '',
    revision bigint NOT NULL CHECK (revision > 0),
    change_seq bigint NOT NULL CHECK (change_seq > 0),
    deleted boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by text NOT NULL CHECK (updated_by IN ('miniprogram', 'web')),
    PRIMARY KEY (owner_id, review_id),
    UNIQUE (owner_id, change_seq),
    FOREIGN KEY (owner_id, goal_id) REFERENCES goals(owner_id, goal_id) ON DELETE CASCADE,
    CHECK ((deleted AND content = '') OR (NOT deleted AND char_length(content) BETWEEN 1 AND 1000))
);
CREATE INDEX goal_reviews_timeline ON goal_reviews(owner_id, goal_id, review_date DESC, created_at DESC) WHERE NOT deleted;

CREATE TABLE goal_mutations (
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mutation_id text NOT NULL,
    entity_kind text NOT NULL CHECK (entity_kind IN ('goal', 'review')),
    entity_id text NOT NULL,
    request_digest text NOT NULL,
    result_revision bigint NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, mutation_id)
);
