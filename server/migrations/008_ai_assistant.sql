CREATE TABLE ai_consents (
    owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    version text NOT NULL,
    accepted_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    blocked boolean NOT NULL DEFAULT false
);

CREATE TABLE ai_conversations (
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    title text NOT NULL DEFAULT '新对话',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    PRIMARY KEY (owner_id,id)
);

CREATE TABLE ai_months (
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    month text NOT NULL CHECK (month ~ '^[0-9]{4}-[0-9]{2}$'),
    used bigint NOT NULL DEFAULT 0 CHECK (used>=0),
    reserved bigint NOT NULL DEFAULT 0 CHECK (reserved>=0),
    PRIMARY KEY (owner_id,month)
);

CREATE TABLE ai_turns (
    owner_id uuid NOT NULL,
    id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    request_id uuid NOT NULL,
    request_hash text NOT NULL,
    web_session_hash text NOT NULL,
    month text NOT NULL,
    question text NOT NULL,
    answer text NOT NULL DEFAULT '',
    filters jsonb NOT NULL,
    sources jsonb NOT NULL DEFAULT '[]',
    coverage jsonb NOT NULL DEFAULT '{}',
    state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','completed','stopped','error','pending')),
    stage text NOT NULL DEFAULT '等待处理',
    error_code text NOT NULL DEFAULT '',
    cancel_requested boolean NOT NULL DEFAULT false,
    version bigint NOT NULL DEFAULT 0,
    used bigint NOT NULL DEFAULT 0,
    lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id,id),
    UNIQUE (owner_id,request_id),
    FOREIGN KEY (owner_id,conversation_id) REFERENCES ai_conversations(owner_id,id),
    FOREIGN KEY (owner_id,month) REFERENCES ai_months(owner_id,month)
);
CREATE UNIQUE INDEX ai_one_active_turn ON ai_turns(owner_id) WHERE state IN ('queued','running');
CREATE INDEX ai_conversation_turns ON ai_turns(owner_id,conversation_id,created_at);
CREATE INDEX ai_work_queue ON ai_turns(created_at) WHERE state='queued';

CREATE TABLE ai_calls (
    owner_id uuid NOT NULL,
    id uuid NOT NULL,
    turn_id uuid NOT NULL,
    reserved bigint NOT NULL CHECK (reserved>=0),
    state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','sending','settled','pending')),
    usage jsonb,
    response_id text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id,id),
    FOREIGN KEY (owner_id,turn_id) REFERENCES ai_turns(owner_id,id)
);
