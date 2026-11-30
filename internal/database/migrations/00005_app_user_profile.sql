-- +goose Up
ALTER TABLE app_users
    ADD COLUMN display_name VARCHAR(64),
    ADD COLUMN email VARCHAR(255),
    ADD COLUMN is_admin BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX app_users_email_lower
    ON app_users (lower(email))
    WHERE email IS NOT NULL;

DROP INDEX IF EXISTS app_users_single_real;

UPDATE app_users
SET is_admin = TRUE
WHERE id = (
    SELECT id
    FROM app_users
    WHERE is_default = FALSE
      AND disabled_at IS NULL
    ORDER BY created_at, id
    LIMIT 1
);

UPDATE app_users
SET is_admin = TRUE
WHERE is_default = TRUE
  AND disabled_at IS NULL
  AND NOT EXISTS (
      SELECT 1
      FROM app_users
      WHERE is_admin = TRUE
        AND disabled_at IS NULL
  );

-- +goose Down
DROP INDEX IF EXISTS app_users_email_lower;
ALTER TABLE app_users
    DROP COLUMN is_admin,
    DROP COLUMN email,
    DROP COLUMN display_name;

-- This rollback fails if more than one real account exists, which is expected
-- after the feature has been used.
CREATE UNIQUE INDEX app_users_single_real
    ON app_users (is_default)
    WHERE is_default = FALSE;
