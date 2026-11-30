package database

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"io/fs"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/pressly/goose/v3"
)

func TestAppUserProfileMigrationBackfillsAdministrators(t *testing.T) {
	tests := []struct {
		name          string
		insertUsers   func(*testing.T, *sql.DB)
		wantAdminUser string
	}{
		{
			name: "earliest active real user is promoted",
			insertUsers: func(t *testing.T, db *sql.DB) {
				t.Helper()
				if _, err := db.Exec(`DROP INDEX app_users_single_real`); err != nil {
					t.Fatalf("drop legacy single-real index for migration fixture: %v", err)
				}
				_, err := db.Exec(`
					INSERT INTO app_users (username, password_hash, is_default, disabled_at, created_at, updated_at)
					VALUES
						('default', 'hash', TRUE, NULL, '2026-01-01', '2026-01-01'),
						('disabled', 'hash', FALSE, '2026-01-01', '2025-01-01', '2026-01-01'),
						('first-real', 'hash', FALSE, NULL, '2026-02-01', '2026-02-01'),
						('later-real', 'hash', FALSE, NULL, '2026-03-01', '2026-03-01')
				`)
				if err != nil {
					t.Fatalf("insert pre-migration accounts: %v", err)
				}
			},
			wantAdminUser: "first-real",
		},
		{
			name: "default user promoted when no active admin exists",
			insertUsers: func(t *testing.T, db *sql.DB) {
				t.Helper()
				if _, err := db.Exec(`
					INSERT INTO app_users (username, password_hash, is_default, disabled_at, created_at, updated_at)
					VALUES ('default', 'hash', TRUE, NULL, '2026-01-01', '2026-01-01')
				`); err != nil {
					t.Fatalf("insert pre-migration default account: %v", err)
				}
			},
			wantAdminUser: "default",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			db, provider := openMigrationTestDatabase(t)
			ctx := context.Background()
			if _, err := provider.UpTo(ctx, 4); err != nil {
				t.Fatalf("migrate to version 4: %v", err)
			}
			test.insertUsers(t, db)
			if _, err := provider.UpTo(ctx, 5); err != nil {
				t.Fatalf("apply profile migration: %v", err)
			}

			rows, err := db.Query(`SELECT username, is_admin FROM app_users WHERE disabled_at IS NULL`)
			if err != nil {
				t.Fatalf("query migrated users: %v", err)
			}
			defer rows.Close()
			admins := 0
			for rows.Next() {
				var username string
				var isAdmin bool
				if err := rows.Scan(&username, &isAdmin); err != nil {
					t.Fatalf("scan migrated user: %v", err)
				}
				if isAdmin {
					admins++
					if username != test.wantAdminUser {
						t.Errorf("administrator = %q, want %q", username, test.wantAdminUser)
					}
				}
			}
			if err := rows.Err(); err != nil {
				t.Fatalf("iterate migrated users: %v", err)
			}
			if admins != 1 {
				t.Fatalf("active administrator count = %d, want 1", admins)
			}
		})
	}
}

func openMigrationTestDatabase(t *testing.T) (*sql.DB, *goose.Provider) {
	t.Helper()
	baseURL := os.Getenv("TEST_DATABASE_URL")
	if baseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	admin, err := Open(ctx, baseURL, 1)
	if err != nil {
		t.Fatalf("open migration test database: %v", err)
	}
	t.Cleanup(func() { admin.Close() })

	suffix := make([]byte, 6)
	if _, err := rand.Read(suffix); err != nil {
		t.Fatalf("generate schema name: %v", err)
	}
	schema := "migration_test_" + hex.EncodeToString(suffix)
	if _, err := admin.ExecContext(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatalf("create migration test schema: %v", err)
	}
	t.Cleanup(func() {
		if _, err := admin.ExecContext(context.Background(), "DROP SCHEMA "+schema+" CASCADE"); err != nil {
			t.Errorf("drop migration test schema: %v", err)
		}
	})

	parsed, err := url.Parse(baseURL)
	if err != nil {
		t.Fatalf("parse TEST_DATABASE_URL: %v", err)
	}
	query := parsed.Query()
	query.Set("search_path", schema)
	parsed.RawQuery = query.Encode()
	db, err := Open(ctx, parsed.String(), 2)
	if err != nil {
		t.Fatalf("open schema database: %v", err)
	}
	t.Cleanup(func() { db.Close() })

	migrationFiles, err := fs.Sub(embeddedMigrations, "migrations")
	if err != nil {
		t.Fatalf("open embedded migrations: %v", err)
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, db, migrationFiles)
	if err != nil {
		t.Fatalf("create migration provider: %v", err)
	}
	return db, provider
}
