package auth

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/Ehs-Colin/what-game-should-we-play/internal/database/dbgen"
	"github.com/Ehs-Colin/what-game-should-we-play/internal/database/dbtest"
)

const (
	managerTestDefaultUsername = "admin"
	managerTestDefaultPassword = "default-password-123"
	managerTestRealUsername    = "player"
	managerTestRealPassword    = "real-password-456"
)

type managerTestClock struct {
	now time.Time
}

func (clock *managerTestClock) Now() time.Time {
	return clock.now
}

func (clock *managerTestClock) Advance(duration time.Duration) {
	clock.now = clock.now.Add(duration)
}

type managerEnv struct {
	db      *sql.DB
	queries *dbgen.Queries
	manager *Manager
	clock   *managerTestClock
}

func newManagerEnv(t *testing.T) *managerEnv {
	t.Helper()
	db := dbtest.Open(t)
	clock := &managerTestClock{
		now: time.Date(2026, time.March, 4, 5, 6, 7, 0, time.UTC),
	}
	manager := NewManager(db, nil)
	manager.now = clock.Now
	return &managerEnv{
		db:      db,
		queries: dbgen.New(db),
		manager: manager,
		clock:   clock,
	}
}

func (env *managerEnv) ensureDefault(t *testing.T) {
	t.Helper()
	if err := env.manager.EnsureDefaultUser(
		context.Background(),
		managerTestDefaultUsername,
		managerTestDefaultPassword,
	); err != nil {
		t.Fatalf("ensure default user: %v", err)
	}
}

func (env *managerEnv) login(t *testing.T, username, password string) LoginResult {
	t.Helper()
	result, err := env.manager.Login(context.Background(), username, password)
	if err != nil {
		t.Fatalf("login %q: %v", username, err)
	}
	return result
}

func (env *managerEnv) createUser(t *testing.T, username, password string, isDefault bool) dbgen.AppUser {
	t.Helper()
	passwordHash, err := HashPassword(password)
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	user, err := env.queries.CreateAppUser(context.Background(), dbgen.CreateAppUserParams{
		DisplayName:  sql.NullString{},
		Email:        sql.NullString{},
		Username:     username,
		PasswordHash: passwordHash,
		IsDefault:    isDefault,
		IsAdmin:      true,
		Now:          env.clock.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("create user %q: %v", username, err)
	}
	return user
}

func (env *managerEnv) disableUser(t *testing.T, userID int64) {
	t.Helper()
	if err := env.queries.DisableAppUser(context.Background(), dbgen.DisableAppUserParams{
		Now: env.clock.Now().UTC(),
		ID:  userID,
	}); err != nil {
		t.Fatalf("disable user %d: %v", userID, err)
	}
}

func (env *managerEnv) countUsers(t *testing.T) int {
	t.Helper()
	count, err := env.queries.CountAppUsers(context.Background())
	if err != nil {
		t.Fatalf("count users: %v", err)
	}
	return int(count)
}

func (env *managerEnv) countRealUsers(t *testing.T) int {
	t.Helper()
	count, err := env.queries.CountRealAppUsers(context.Background())
	if err != nil {
		t.Fatalf("count real users: %v", err)
	}
	return int(count)
}

func (env *managerEnv) countSessions(t *testing.T) int {
	t.Helper()
	var count int
	if err := env.db.QueryRowContext(
		context.Background(),
		"SELECT COUNT(*) FROM app_sessions",
	).Scan(&count); err != nil {
		t.Fatalf("count sessions: %v", err)
	}
	return count
}

func (env *managerEnv) sessionExists(t *testing.T, token string) bool {
	t.Helper()
	_, err := env.queries.GetAppSession(context.Background(), HashSessionToken(token))
	if errors.Is(err, sql.ErrNoRows) {
		return false
	}
	if err != nil {
		t.Fatalf("load session: %v", err)
	}
	return true
}

func TestEnsureDefaultUserCreatesDefaultAccount(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)

	if got := env.countUsers(t); got != 1 {
		t.Fatalf("%d users, want 1", got)
	}
	user, err := env.queries.GetAppUserByUsername(context.Background(), managerTestDefaultUsername)
	if err != nil {
		t.Fatalf("load default user: %v", err)
	}
	if !user.IsDefault {
		t.Fatal("created user is not marked as the default account")
	}
	if !user.IsAdmin {
		t.Fatal("created default account is not an administrator")
	}
	if user.DisabledAt.Valid {
		t.Fatal("created default account is disabled")
	}
	if !strings.HasPrefix(user.PasswordHash, "$argon2id$") {
		t.Fatalf("password hash = %q, want an argon2id hash", user.PasswordHash)
	}
	if user.LastLoginAt.Valid {
		t.Fatal("bootstrap recorded a login")
	}
}

func TestEnsureDefaultUserIsIdempotent(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)

	original, err := env.queries.GetAppUserByUsername(context.Background(), managerTestDefaultUsername)
	if err != nil {
		t.Fatalf("load default user: %v", err)
	}

	if err := env.manager.EnsureDefaultUser(
		context.Background(),
		"someone-else",
		"different-password-123",
	); err != nil {
		t.Fatalf("ensure default user again: %v", err)
	}

	if got := env.countUsers(t); got != 1 {
		t.Fatalf("%d users after second bootstrap, want 1", got)
	}
	current, err := env.queries.GetAppUserByUsername(context.Background(), managerTestDefaultUsername)
	if err != nil {
		t.Fatalf("reload default user: %v", err)
	}
	if current.ID != original.ID || current.Username != original.Username {
		t.Fatalf("default user changed from %+v to %+v", original, current)
	}
	if current.PasswordHash != original.PasswordHash {
		t.Fatal("second bootstrap overwrote the default password")
	}

	env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)
	if _, err := env.manager.Login(context.Background(), managerTestDefaultUsername, "different-password-123"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("login with second bootstrap password: error = %v, want ErrInvalidCredentials", err)
	}
}

func TestEnsureDefaultUserDoesNothingWhenRealAccountExists(t *testing.T) {
	env := newManagerEnv(t)
	env.createUser(t, managerTestRealUsername, managerTestRealPassword, false)

	if err := env.manager.EnsureDefaultUser(
		context.Background(),
		managerTestDefaultUsername,
		managerTestDefaultPassword,
	); err != nil {
		t.Fatalf("ensure default user: %v", err)
	}

	if got := env.countUsers(t); got != 1 {
		t.Fatalf("%d users, want only the existing real account", got)
	}
	if _, err := env.queries.GetAppUserByUsername(context.Background(), managerTestDefaultUsername); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("default account was created despite a real account; error = %v", err)
	}
}

func TestEnsureDefaultUserRequiresCredentials(t *testing.T) {
	tests := []struct {
		name     string
		username string
		password string
	}{
		{"both missing", "", ""},
		{"missing username", "", managerTestDefaultPassword},
		{"missing password", managerTestDefaultUsername, ""},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			env := newManagerEnv(t)
			err := env.manager.EnsureDefaultUser(context.Background(), test.username, test.password)
			if err == nil {
				t.Fatal("expected an error")
			}
			if !strings.Contains(err.Error(), "no accounts exist; set DEFAULT_ADMIN_USERNAME and DEFAULT_ADMIN_PASSWORD") {
				t.Fatalf("error = %q, want the missing-credentials message", err)
			}
			if got := env.countUsers(t); got != 0 {
				t.Fatalf("%d users created, want 0", got)
			}
		})
	}
}

func TestLoginDefaultAccount(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)

	result := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)
	if result.Token == "" {
		t.Fatal("login returned an empty session token")
	}
	if result.Principal.CSRFToken == "" {
		t.Fatal("login returned an empty CSRF token")
	}
	if result.Principal.UserID == 0 {
		t.Fatal("login returned a zero user ID")
	}
	if result.Principal.Username != managerTestDefaultUsername {
		t.Fatalf("username = %q, want %q", result.Principal.Username, managerTestDefaultUsername)
	}
	if !result.Principal.IsDefault || !result.Principal.MustCreateAccount {
		t.Fatalf("principal = %+v, want a default account that must create a real account", result.Principal)
	}
	if want := env.clock.Now().Add(SessionAbsoluteTimeout); !result.ExpiresAt.Equal(want) {
		t.Fatalf("expires at = %v, want %v", result.ExpiresAt, want)
	}
	if got := env.countSessions(t); got != 1 {
		t.Fatalf("%d sessions, want 1", got)
	}

	principal, err := env.manager.ResolveSession(context.Background(), result.Token)
	if err != nil {
		t.Fatalf("resolve session: %v", err)
	}
	if principal.UserID != result.Principal.UserID ||
		principal.Username != result.Principal.Username ||
		principal.DisplayName != nil ||
		principal.Email != nil ||
		principal.IsAdmin != result.Principal.IsAdmin ||
		principal.IsDefault != result.Principal.IsDefault ||
		principal.MustCreateAccount != result.Principal.MustCreateAccount ||
		principal.CSRFToken != result.Principal.CSRFToken {
		t.Fatalf("resolved principal = %+v, want profile and session values from %+v", principal, result.Principal)
	}

	user, err := env.queries.GetAppUserByUsername(context.Background(), managerTestDefaultUsername)
	if err != nil {
		t.Fatalf("load user: %v", err)
	}
	if !user.LastLoginAt.Valid || !user.LastLoginAt.Time.Equal(env.clock.Now()) {
		t.Fatalf("last login = %v, want %v", user.LastLoginAt, env.clock.Now())
	}
}

func TestLoginIsCaseInsensitive(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)

	result := env.login(t, "ADMIN", managerTestDefaultPassword)
	if result.Principal.Username != managerTestDefaultUsername {
		t.Fatalf("username = %q, want %q", result.Principal.Username, managerTestDefaultUsername)
	}
}

func TestResolveSessionIncludesUserProfile(t *testing.T) {
	env := newManagerEnv(t)
	passwordHash, err := HashPassword(managerTestRealPassword)
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	displayName := "Test Player"
	email := "player@example.com"
	_, err = env.queries.CreateAppUser(context.Background(), dbgen.CreateAppUserParams{
		Username:     managerTestRealUsername,
		DisplayName:  sql.NullString{String: displayName, Valid: true},
		Email:        sql.NullString{String: email, Valid: true},
		PasswordHash: passwordHash,
		IsDefault:    false,
		IsAdmin:      true,
		Now:          env.clock.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("create profile account: %v", err)
	}

	login := env.login(t, managerTestRealUsername, managerTestRealPassword)
	if login.Principal.DisplayName == nil || *login.Principal.DisplayName != displayName {
		t.Fatalf("login display name = %v, want %q", login.Principal.DisplayName, displayName)
	}
	if login.Principal.Email == nil || *login.Principal.Email != email {
		t.Fatalf("login email = %v, want %q", login.Principal.Email, email)
	}
	if !login.Principal.IsAdmin {
		t.Fatal("login principal is not an administrator")
	}

	principal, err := env.manager.ResolveSession(context.Background(), login.Token)
	if err != nil {
		t.Fatalf("resolve session: %v", err)
	}
	if principal.DisplayName == nil || *principal.DisplayName != displayName {
		t.Fatalf("resolved display name = %v, want %q", principal.DisplayName, displayName)
	}
	if principal.Email == nil || *principal.Email != email {
		t.Fatalf("resolved email = %v, want %q", principal.Email, email)
	}
	if !principal.IsAdmin {
		t.Fatal("resolved principal is not an administrator")
	}
}

func TestAppUserProfileMigrationSupportsMultipleUsersAndUniqueEmails(t *testing.T) {
	env := newManagerEnv(t)
	passwordHash, err := HashPassword(managerTestRealPassword)
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}

	create := func(username, email string) {
		t.Helper()
		_, err := env.queries.CreateAppUser(context.Background(), dbgen.CreateAppUserParams{
			Username:     username,
			DisplayName:  sql.NullString{},
			Email:        sql.NullString{String: email, Valid: true},
			PasswordHash: passwordHash,
			IsDefault:    false,
			IsAdmin:      true,
			Now:          env.clock.Now().UTC(),
		})
		if err != nil {
			t.Fatalf("create account %q: %v", username, err)
		}
	}

	create("player-one", "one@example.com")
	create("player-two", "two@example.com")

	_, err = env.queries.CreateAppUser(context.Background(), dbgen.CreateAppUserParams{
		Username:     "player-three",
		DisplayName:  sql.NullString{},
		Email:        sql.NullString{String: "ONE@example.com", Valid: true},
		PasswordHash: passwordHash,
		IsDefault:    false,
		IsAdmin:      true,
		Now:          env.clock.Now().UTC(),
	})
	var postgresError interface{ SQLState() string }
	if !errors.As(err, &postgresError) || postgresError.SQLState() != "23505" {
		t.Fatalf("duplicate case-insensitive email error = %v, want unique violation", err)
	}
}

func TestLoginRejectsInvalidCredentials(t *testing.T) {
	tests := []struct {
		name     string
		username string
		password string
		setup    func(t *testing.T, env *managerEnv)
	}{
		{
			name:     "wrong password",
			username: managerTestDefaultUsername,
			password: "wrong-password-123",
		},
		{
			name:     "unknown username",
			username: "nobody",
			password: managerTestDefaultPassword,
		},
		{
			name:     "disabled account",
			username: managerTestDefaultUsername,
			password: managerTestDefaultPassword,
			setup: func(t *testing.T, env *managerEnv) {
				user, err := env.queries.GetAppUserByUsername(context.Background(), managerTestDefaultUsername)
				if err != nil {
					t.Fatalf("load default user: %v", err)
				}
				env.disableUser(t, user.ID)
			},
		},
		{
			name:     "retired default account",
			username: managerTestDefaultUsername,
			password: managerTestDefaultPassword,
			setup: func(t *testing.T, env *managerEnv) {
				env.createUser(t, managerTestRealUsername, managerTestRealPassword, false)
			},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			env := newManagerEnv(t)
			env.ensureDefault(t)
			if test.setup != nil {
				test.setup(t, env)
			}

			result, err := env.manager.Login(context.Background(), test.username, test.password)
			if !errors.Is(err, ErrInvalidCredentials) {
				t.Fatalf("error = %v, want ErrInvalidCredentials", err)
			}
			if result != (LoginResult{}) {
				t.Fatalf("result = %+v, want zero value", result)
			}
			if got := env.countSessions(t); got != 0 {
				t.Fatalf("%d sessions, want 0", got)
			}
		})
	}
}

func TestResolveSessionRejectsExpiredSessions(t *testing.T) {
	tests := []struct {
		name    string
		advance time.Duration
	}{
		{"absolute expiry", SessionAbsoluteTimeout},
		{"idle expiry", SessionIdleTimeout},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			env := newManagerEnv(t)
			env.ensureDefault(t)
			result := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)

			env.clock.Advance(test.advance)

			principal, err := env.manager.ResolveSession(context.Background(), result.Token)
			if !errors.Is(err, ErrNoSession) {
				t.Fatalf("error = %v, want ErrNoSession", err)
			}
			if principal != (Principal{}) {
				t.Fatalf("principal = %+v, want zero value", principal)
			}
			if env.sessionExists(t, result.Token) {
				t.Fatal("expired session was not deleted")
			}
		})
	}
}

func TestResolveSessionRejectsDisabledUser(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)
	result := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)

	env.disableUser(t, result.Principal.UserID)

	if _, err := env.manager.ResolveSession(context.Background(), result.Token); !errors.Is(err, ErrNoSession) {
		t.Fatalf("error = %v, want ErrNoSession", err)
	}
	if env.sessionExists(t, result.Token) {
		t.Fatal("session for disabled user was not deleted")
	}
}

func TestResolveSessionRejectsRetiredDefaultUser(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)
	result := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)

	env.createUser(t, managerTestRealUsername, managerTestRealPassword, false)

	if _, err := env.manager.ResolveSession(context.Background(), result.Token); !errors.Is(err, ErrNoSession) {
		t.Fatalf("error = %v, want ErrNoSession", err)
	}
	if env.sessionExists(t, result.Token) {
		t.Fatal("session for retired default user was not deleted")
	}
}

func TestLogoutDeletesSessionAndIsIdempotent(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)
	result := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)

	if err := env.manager.Logout(context.Background(), result.Token); err != nil {
		t.Fatalf("logout: %v", err)
	}
	if env.sessionExists(t, result.Token) {
		t.Fatal("session still exists after logout")
	}
	if got := env.countSessions(t); got != 0 {
		t.Fatalf("%d sessions after logout, want 0", got)
	}

	if err := env.manager.Logout(context.Background(), result.Token); err != nil {
		t.Fatalf("logout again: %v", err)
	}
	if err := env.manager.Logout(context.Background(), ""); err != nil {
		t.Fatalf("logout with empty token: %v", err)
	}
}

func TestCreateRealAccount(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)
	defaultLogin := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)

	result, err := env.manager.CreateRealAccount(
		context.Background(),
		defaultLogin.Principal,
		managerTestDefaultPassword,
		managerTestRealUsername,
		managerTestRealPassword,
	)
	if err != nil {
		t.Fatalf("create real account: %v", err)
	}

	if result.Principal.Username != managerTestRealUsername {
		t.Fatalf("username = %q, want %q", result.Principal.Username, managerTestRealUsername)
	}
	if result.Principal.IsDefault || result.Principal.MustCreateAccount {
		t.Fatalf("principal = %+v, want a real account that is ready to use", result.Principal)
	}
	if !result.Principal.IsAdmin {
		t.Fatal("first real account is not an administrator")
	}
	if result.Token == "" || result.Principal.CSRFToken == "" {
		t.Fatal("account creation returned an empty session or CSRF token")
	}
	if got := env.countRealUsers(t); got != 1 {
		t.Fatalf("%d real users, want 1", got)
	}
	if got := env.countSessions(t); got != 1 {
		t.Fatalf("%d sessions, want only the new session", got)
	}

	defaultUser, err := env.queries.GetAppUserByUsername(context.Background(), managerTestDefaultUsername)
	if err != nil {
		t.Fatalf("load default user: %v", err)
	}
	if !defaultUser.DisabledAt.Valid {
		t.Fatal("default account was not disabled")
	}
	if env.sessionExists(t, defaultLogin.Token) {
		t.Fatal("default account session was not deleted")
	}

	principal, err := env.manager.ResolveSession(context.Background(), result.Token)
	if err != nil {
		t.Fatalf("resolve real session: %v", err)
	}
	if principal.UserID != result.Principal.UserID ||
		principal.Username != result.Principal.Username ||
		principal.DisplayName != nil ||
		principal.Email != nil ||
		principal.IsAdmin != result.Principal.IsAdmin ||
		principal.IsDefault != result.Principal.IsDefault ||
		principal.MustCreateAccount != result.Principal.MustCreateAccount ||
		principal.CSRFToken != result.Principal.CSRFToken {
		t.Fatalf("resolved principal = %+v, want profile and session values from %+v", principal, result.Principal)
	}

	if _, err := env.manager.Login(context.Background(), managerTestDefaultUsername, managerTestDefaultPassword); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("default login after promotion: error = %v, want ErrInvalidCredentials", err)
	}
}

func TestCreateRealAccountRejectsWrongDefaultPassword(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)
	defaultLogin := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)

	_, err := env.manager.CreateRealAccount(
		context.Background(),
		defaultLogin.Principal,
		"wrong-default-password",
		managerTestRealUsername,
		managerTestRealPassword,
	)
	if !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("error = %v, want ErrInvalidCredentials", err)
	}

	if got := env.countRealUsers(t); got != 0 {
		t.Fatalf("%d real users, want 0", got)
	}
	defaultUser, err := env.queries.GetAppUserByUsername(context.Background(), managerTestDefaultUsername)
	if err != nil {
		t.Fatalf("load default user: %v", err)
	}
	if defaultUser.DisabledAt.Valid {
		t.Fatal("default account was disabled after a failed attempt")
	}
	if !env.sessionExists(t, defaultLogin.Token) {
		t.Fatal("default session was deleted after a failed attempt")
	}
	if _, err := env.manager.ResolveSession(context.Background(), defaultLogin.Token); err != nil {
		t.Fatalf("default session no longer resolves: %v", err)
	}
}

func TestCreateRealAccountRejectsNonDefaultCaller(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)
	defaultLogin := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)

	realLogin, err := env.manager.CreateRealAccount(
		context.Background(),
		defaultLogin.Principal,
		managerTestDefaultPassword,
		managerTestRealUsername,
		managerTestRealPassword,
	)
	if err != nil {
		t.Fatalf("create real account: %v", err)
	}

	if _, err := env.manager.CreateRealAccount(
		context.Background(),
		realLogin.Principal,
		managerTestRealPassword,
		"another-player",
		"another-password-789",
	); !errors.Is(err, ErrAccountCreationRequired) {
		t.Fatalf("error = %v, want ErrAccountCreationRequired", err)
	}
	if got := env.countUsers(t); got != 2 {
		t.Fatalf("%d users, want 2", got)
	}
}

func TestCreateRealAccountRejectsSecondRealAccount(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)
	defaultLogin := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)

	env.createUser(t, managerTestRealUsername, managerTestRealPassword, false)

	if _, err := env.manager.CreateRealAccount(
		context.Background(),
		defaultLogin.Principal,
		managerTestDefaultPassword,
		"another-player",
		"another-password-789",
	); !errors.Is(err, ErrRealAccountExists) {
		t.Fatalf("error = %v, want ErrRealAccountExists", err)
	}
	if got := env.countRealUsers(t); got != 1 {
		t.Fatalf("%d real users, want 1", got)
	}
	if got := env.countUsers(t); got != 2 {
		t.Fatalf("%d users, want 2", got)
	}
	defaultUser, err := env.queries.GetAppUserByUsername(context.Background(), managerTestDefaultUsername)
	if err != nil {
		t.Fatalf("load default user: %v", err)
	}
	if defaultUser.DisabledAt.Valid {
		t.Fatal("default account was disabled after a failed attempt")
	}
}

func TestCreateRealAccountRejectsDuplicateUsername(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)
	defaultLogin := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)

	_, err := env.manager.CreateRealAccount(
		context.Background(),
		defaultLogin.Principal,
		managerTestDefaultPassword,
		strings.ToUpper(managerTestDefaultUsername),
		managerTestRealPassword,
	)
	if !errors.Is(err, ErrUsernameTaken) {
		t.Fatalf("error = %v, want ErrUsernameTaken", err)
	}
}

func TestCreateRealAccountRollsBackInsertFailure(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)
	defaultLogin := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)

	if _, err := env.manager.CreateRealAccount(
		context.Background(),
		defaultLogin.Principal,
		managerTestDefaultPassword,
		strings.ToUpper(managerTestDefaultUsername),
		managerTestRealPassword,
	); !errors.Is(err, ErrUsernameTaken) {
		t.Fatalf("error = %v, want ErrUsernameTaken", err)
	}

	if got := env.countUsers(t); got != 1 {
		t.Fatalf("%d users after rollback, want 1", got)
	}
	if got := env.countRealUsers(t); got != 0 {
		t.Fatalf("%d real users after rollback, want 0", got)
	}
	defaultUser, err := env.queries.GetAppUserByUsername(context.Background(), managerTestDefaultUsername)
	if err != nil {
		t.Fatalf("load default user: %v", err)
	}
	if defaultUser.DisabledAt.Valid {
		t.Fatal("default account was disabled despite the rollback")
	}
	if !env.sessionExists(t, defaultLogin.Token) {
		t.Fatal("default session was deleted despite the rollback")
	}
	if _, err := env.manager.ResolveSession(context.Background(), defaultLogin.Token); err != nil {
		t.Fatalf("default session no longer resolves: %v", err)
	}
}

func TestPruneExpiredSessions(t *testing.T) {
	env := newManagerEnv(t)
	user := env.createUser(t, managerTestRealUsername, managerTestRealPassword, false)

	now := env.clock.Now()
	createSession := func(token string, lastSeenAt, expiresAt time.Time) {
		t.Helper()
		if err := env.queries.CreateAppSession(context.Background(), dbgen.CreateAppSessionParams{
			TokenHash:  HashSessionToken(token),
			UserID:     user.ID,
			CsrfToken:  "csrf-" + token,
			CreatedAt:  now.Add(-time.Hour),
			LastSeenAt: lastSeenAt,
			ExpiresAt:  expiresAt,
		}); err != nil {
			t.Fatalf("create session %q: %v", token, err)
		}
	}

	createSession("active-recent", now.Add(-time.Minute), now.Add(time.Hour))
	createSession("active-now", now, now.Add(2*time.Hour))
	createSession("idle-expired", now.Add(-SessionIdleTimeout-time.Second), now.Add(time.Hour))
	createSession("absolute-expired", now, now.Add(-time.Second))

	if err := env.manager.PruneExpiredSessions(context.Background()); err != nil {
		t.Fatalf("prune sessions: %v", err)
	}

	if got := env.countSessions(t); got != 2 {
		t.Fatalf("%d sessions after prune, want 2", got)
	}
	for _, token := range []string{"active-recent", "active-now"} {
		if !env.sessionExists(t, token) {
			t.Fatalf("active session %q was pruned", token)
		}
	}
	for _, token := range []string{"idle-expired", "absolute-expired"} {
		if env.sessionExists(t, token) {
			t.Fatalf("expired session %q was not pruned", token)
		}
	}
}

func createRealAccountForManagerTest(t *testing.T, env *managerEnv) LoginResult {
	t.Helper()
	env.ensureDefault(t)
	defaultLogin := env.login(t, managerTestDefaultUsername, managerTestDefaultPassword)
	result, err := env.manager.CreateRealAccount(
		context.Background(),
		defaultLogin.Principal,
		managerTestDefaultPassword,
		managerTestRealUsername,
		managerTestRealPassword,
	)
	if err != nil {
		t.Fatalf("create real account: %v", err)
	}
	return result
}

func TestGetAccountCanEditAdminRequiresOtherActiveAdmin(t *testing.T) {
	env := newManagerEnv(t)
	realLogin := createRealAccountForManagerTest(t, env)

	account, err := env.manager.GetAccount(context.Background(), realLogin.Principal)
	if err != nil {
		t.Fatalf("get account: %v", err)
	}
	if account.CanEditAdmin {
		t.Fatal("sole administrator can edit the administrator flag")
	}

	env.createUser(t, "other-admin", "another-admin-password-123", false)
	account, err = env.manager.GetAccount(context.Background(), realLogin.Principal)
	if err != nil {
		t.Fatalf("get account with another administrator: %v", err)
	}
	if !account.CanEditAdmin {
		t.Fatal("administrator with another active administrator cannot edit the flag")
	}
}

func TestUpdateAccountNormalizesFieldsAndAllowsSafeDemotion(t *testing.T) {
	env := newManagerEnv(t)
	realLogin := createRealAccountForManagerTest(t, env)
	env.createUser(t, "other-admin", "another-admin-password-123", false)

	account, err := env.manager.UpdateAccount(context.Background(), realLogin.Principal, AccountUpdate{
		Username:    " player-renamed ",
		DisplayName: "  Test Player  ",
		Email:       "  player@example.com ",
		IsAdmin:     false,
	})
	if err != nil {
		t.Fatalf("update account: %v", err)
	}
	if account.Username != "player-renamed" || account.DisplayName == nil || *account.DisplayName != "Test Player" ||
		account.Email == nil || *account.Email != "player@example.com" {
		t.Fatalf("updated account fields = %+v", account)
	}
	if account.IsAdmin || account.CanEditAdmin {
		t.Fatalf("demoted account = %+v, want isAdmin and canEditAdmin false", account)
	}

	account, err = env.manager.UpdateAccount(context.Background(), realLogin.Principal, AccountUpdate{
		Username:    "player-renamed",
		DisplayName: "  ",
		Email:       "",
		IsAdmin:     false,
	})
	if err != nil {
		t.Fatalf("clear optional profile fields: %v", err)
	}
	if account.DisplayName != nil || account.Email != nil {
		t.Fatalf("blank optional fields were not cleared: %+v", account)
	}
}

func TestUpdateAccountRejectsLastAdminDemotion(t *testing.T) {
	env := newManagerEnv(t)
	realLogin := createRealAccountForManagerTest(t, env)

	_, err := env.manager.UpdateAccount(context.Background(), realLogin.Principal, AccountUpdate{
		Username: managerTestRealUsername,
		IsAdmin:  false,
	})
	if !errors.Is(err, ErrLastAdmin) {
		t.Fatalf("error = %v, want ErrLastAdmin", err)
	}
}

func TestUpdateAccountRejectsNonAdminPromotionButAllowsProfileSave(t *testing.T) {
	env := newManagerEnv(t)
	env.ensureDefault(t)
	passwordHash, err := HashPassword(managerTestRealPassword)
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	_, err = env.queries.CreateAppUser(context.Background(), dbgen.CreateAppUserParams{
		Username:     managerTestRealUsername,
		DisplayName:  sql.NullString{},
		Email:        sql.NullString{},
		PasswordHash: passwordHash,
		IsDefault:    false,
		IsAdmin:      false,
		Now:          env.clock.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("create non-admin user: %v", err)
	}
	login := env.login(t, managerTestRealUsername, managerTestRealPassword)

	if _, err := env.manager.UpdateAccount(context.Background(), login.Principal, AccountUpdate{
		Username: "player-updated",
		IsAdmin:  true,
	}); !errors.Is(err, ErrAdminChangeNotAllowed) {
		t.Fatalf("promotion error = %v, want ErrAdminChangeNotAllowed", err)
	}
	account, err := env.manager.UpdateAccount(context.Background(), login.Principal, AccountUpdate{
		Username:    "player-updated",
		DisplayName: "Saved",
		IsAdmin:     false,
	})
	if err != nil {
		t.Fatalf("save profile without promotion: %v", err)
	}
	if account.Username != "player-updated" || account.DisplayName == nil || *account.DisplayName != "Saved" || account.IsAdmin {
		t.Fatalf("saved non-admin account = %+v", account)
	}
}

func TestNormalizeDisplayNameAndEmail(t *testing.T) {
	displayName, err := normalizeDisplayName("  Player 名  ")
	if err != nil || !displayName.Valid || displayName.String != "Player 名" {
		t.Fatalf("normalized display name = %+v, error = %v", displayName, err)
	}
	if blank, err := normalizeDisplayName(" \t "); err != nil || blank.Valid {
		t.Fatalf("blank display name = %+v, error = %v; want NULL", blank, err)
	}
	if _, err := normalizeDisplayName(strings.Repeat("名", 65)); !errors.Is(err, ErrInvalidDisplayName) {
		t.Fatalf("over-long display name error = %v, want ErrInvalidDisplayName", err)
	}

	email, err := normalizeEmail("  user@example.com ")
	if err != nil || !email.Valid || email.String != "user@example.com" {
		t.Fatalf("normalized email = %+v, error = %v", email, err)
	}
	if blank, err := normalizeEmail(" "); err != nil || blank.Valid {
		t.Fatalf("blank email = %+v, error = %v; want NULL", blank, err)
	}
	for _, invalid := range []string{"not-an-email", "Name <user@example.com>", strings.Repeat("a", 250) + "@b.com"} {
		if _, err := normalizeEmail(invalid); !errors.Is(err, ErrInvalidEmail) {
			t.Errorf("normalizeEmail(%q) error = %v, want ErrInvalidEmail", invalid, err)
		}
	}
}

func TestUpdateAccountMapsDuplicateUsernameAndEmail(t *testing.T) {
	env := newManagerEnv(t)
	realLogin := createRealAccountForManagerTest(t, env)
	passwordHash, err := HashPassword("other-admin-password-123")
	if err != nil {
		t.Fatalf("hash password: %v", err)
	}
	_, err = env.queries.CreateAppUser(context.Background(), dbgen.CreateAppUserParams{
		Username:     "other-admin",
		DisplayName:  sql.NullString{},
		Email:        sql.NullString{String: "other@example.com", Valid: true},
		PasswordHash: passwordHash,
		IsDefault:    false,
		IsAdmin:      true,
		Now:          env.clock.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("create other account: %v", err)
	}

	_, err = env.manager.UpdateAccount(context.Background(), realLogin.Principal, AccountUpdate{
		Username: "OTHER-ADMIN",
		IsAdmin:  true,
	})
	if !errors.Is(err, ErrUsernameTaken) {
		t.Fatalf("duplicate username error = %v, want ErrUsernameTaken", err)
	}
	_, err = env.manager.UpdateAccount(context.Background(), realLogin.Principal, AccountUpdate{
		Username: managerTestRealUsername,
		Email:    "OTHER@example.com",
		IsAdmin:  true,
	})
	if !errors.Is(err, ErrEmailTaken) {
		t.Fatalf("duplicate email error = %v, want ErrEmailTaken", err)
	}
}

func TestChangePasswordKeepsCurrentSessionAndRevokesOthers(t *testing.T) {
	env := newManagerEnv(t)
	firstLogin := createRealAccountForManagerTest(t, env)
	secondLogin := env.login(t, managerTestRealUsername, managerTestRealPassword)
	const newPassword = "new-password-789"

	if err := env.manager.ChangePassword(
		context.Background(),
		firstLogin.Principal,
		firstLogin.Token,
		managerTestRealPassword,
		newPassword,
	); err != nil {
		t.Fatalf("change password: %v", err)
	}
	if _, err := env.manager.ResolveSession(context.Background(), firstLogin.Token); err != nil {
		t.Fatalf("current session no longer resolves: %v", err)
	}
	if _, err := env.manager.ResolveSession(context.Background(), secondLogin.Token); !errors.Is(err, ErrNoSession) {
		t.Fatalf("other session error = %v, want ErrNoSession", err)
	}
	if env.sessionExists(t, secondLogin.Token) {
		t.Fatal("other session was not revoked")
	}
	if _, err := env.manager.Login(context.Background(), managerTestRealUsername, managerTestRealPassword); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("old password login error = %v, want ErrInvalidCredentials", err)
	}
	if _, err := env.manager.Login(context.Background(), managerTestRealUsername, newPassword); err != nil {
		t.Fatalf("new password login: %v", err)
	}
}

func TestChangePasswordRejectsWrongCurrentPasswordAndClearsAllWithNoToken(t *testing.T) {
	env := newManagerEnv(t)
	login := createRealAccountForManagerTest(t, env)
	otherLogin := env.login(t, managerTestRealUsername, managerTestRealPassword)

	if err := env.manager.ChangePassword(
		context.Background(),
		login.Principal,
		login.Token,
		"wrong-password-123",
		"new-password-789",
	); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("wrong current password error = %v, want ErrInvalidCredentials", err)
	}
	if !env.sessionExists(t, otherLogin.Token) {
		t.Fatal("wrong current password revoked a session")
	}

	if err := env.manager.ChangePassword(
		context.Background(),
		login.Principal,
		"",
		managerTestRealPassword,
		"new-password-789",
	); err != nil {
		t.Fatalf("change password without a current token: %v", err)
	}
	if env.sessionExists(t, login.Token) || env.sessionExists(t, otherLogin.Token) {
		t.Fatal("password change without a token did not delete all sessions")
	}
}
