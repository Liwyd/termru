-- One opaque encrypted password vault per account. Account deletion cascades.
CREATE TABLE password_vaults (
    user_id    UUID PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    revision   BIGINT NOT NULL CHECK (revision > 0),
    payload    JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
