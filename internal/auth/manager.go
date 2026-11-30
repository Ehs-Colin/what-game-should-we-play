package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/mail"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Ehs-Colin/what-game-should-we-play/internal/database/dbgen"
	"github.com/Ehs-Colin/what-game-should-we-play/internal/logging"
	"github.com/jackc/pgx/v5/pgconn"
)

const (
	SessionCookieName      = "wgs_session"
	SessionIdleTimeout     = 30 * time.Minute
	SessionAbsoluteTimeout = 24 * time.Hour
	sessionTouchInterval   = time.Minute
	minPasswordLength      = 12
	maxPasswordLength      = 128
	minUsernameLength      = 3
	maxUsernameLength      = 64

	// defaultUserAdvisoryLockKey serializes default-account bootstrap across
	// server instances. The value is arbitrary but must stay stable.
	defaultUserAdvisoryLockKey int64 = 0x7767735f61757468
	adminInvariantLockKey      int64 = 0x7767735f61646d6e
)

var (
	ErrInvalidCredentials      = errors.New("invalid credentials")
	ErrNoSession               = errors.New("no session")
	ErrAccountCreationRequired = errors.New("account creation required")
	ErrRealAccountExists       = errors.New("real account already exists")
	ErrUsernameTaken           = errors.New("username is already taken")
	ErrInvalidUsername         = errors.New("invalid username")
	ErrInvalidDisplayName      = errors.New("invalid display name")
	ErrInvalidEmail            = errors.New("invalid email")
	ErrEmailTaken              = errors.New("email is already in use")
	ErrAdminChangeNotAllowed   = errors.New("not allowed to change administrator access")
	ErrLastAdmin               = errors.New("at least one administrator is required")
	ErrInvalidPassword         = errors.New("invalid password")
)

// dummyPasswordHash is a valid Argon2id hash used to equalize login timing
// when no matching account exists.
const dummyPasswordHash = "$argon2id$v=19$m=19456,t=2,p=1$Ms3257xpwUlyQEUk5Lgdrg$164dNAjDEzmkvqYJ7pgPiXCyjizl4kyGOz3fUzTXG2Q"

type Principal struct {
	UserID            int64
	Username          string
	DisplayName       *string
	Email             *string
	IsAdmin           bool
	IsDefault         bool
	MustCreateAccount bool
	CSRFToken         string
}

type Account struct {
	ID           int64
	Username     string
	DisplayName  *string
	Email        *string
	IsAdmin      bool
	IsDefault    bool
	CanEditAdmin bool
}

type AccountUpdate struct {
	Username    string
	DisplayName string
	Email       string
	IsAdmin     bool
}

type LoginResult struct {
	Principal Principal
	Token     string
	ExpiresAt time.Time
}

type Manager struct {
	db      *sql.DB
	queries *dbgen.Queries
	logger  *logging.Logger
	now     func() time.Time
}

func NewManager(database *sql.DB, logger *logging.Logger) *Manager {
	return &Manager{
		db:      database,
		queries: dbgen.New(database),
		logger:  logger,
		now:     time.Now,
	}
}

// EnsureDefaultUser creates the bootstrap account when app_users is empty. If
// any account already exists it does nothing, so the environment values are
// only read on the very first startup.
func (manager *Manager) EnsureDefaultUser(ctx context.Context, username, password string) error {
	transaction, err := manager.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin default user transaction: %w", err)
	}
	defer transaction.Rollback()

	if _, err := transaction.ExecContext(
		ctx,
		"SELECT pg_advisory_xact_lock($1)",
		defaultUserAdvisoryLockKey,
	); err != nil {
		return fmt.Errorf("lock default user bootstrap: %w", err)
	}

	queries := manager.queries.WithTx(transaction)
	userCount, err := queries.CountAppUsers(ctx)
	if err != nil {
		return fmt.Errorf("count app users: %w", err)
	}
	if userCount > 0 {
		if err := transaction.Commit(); err != nil {
			return fmt.Errorf("commit default user transaction: %w", err)
		}
		return nil
	}

	username = strings.TrimSpace(username)
	if username == "" || password == "" {
		return errors.New("no accounts exist; set DEFAULT_ADMIN_USERNAME and DEFAULT_ADMIN_PASSWORD")
	}
	if err := validateUsername(username); err != nil {
		return fmt.Errorf("DEFAULT_ADMIN_USERNAME: %w", err)
	}
	if err := validatePassword(password); err != nil {
		return fmt.Errorf("DEFAULT_ADMIN_PASSWORD: %w", err)
	}

	passwordHash, err := HashPassword(password)
	if err != nil {
		return fmt.Errorf("hash default password: %w", err)
	}

	user, err := queries.CreateAppUser(ctx, dbgen.CreateAppUserParams{
		Username:     username,
		DisplayName:  sql.NullString{},
		Email:        sql.NullString{},
		PasswordHash: passwordHash,
		IsDefault:    true,
		IsAdmin:      true,
		Now:          manager.now().UTC(),
	})
	if err != nil {
		return fmt.Errorf("create default user: %w", err)
	}
	if err := transaction.Commit(); err != nil {
		return fmt.Errorf("commit default user transaction: %w", err)
	}

	manager.logEvent("auth_default_user_created", map[string]any{
		"userId":   user.ID,
		"username": user.Username,
	})
	return nil
}

// Login verifies credentials and creates a session. Every credential failure
// returns ErrInvalidCredentials, including disabled accounts and a default
// account that has already been retired.
func (manager *Manager) Login(ctx context.Context, username, password string) (LoginResult, error) {
	username = strings.TrimSpace(username)

	user, err := manager.queries.GetAppUserByUsername(ctx, username)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			// Spend the same work as a real verification to limit username
			// enumeration through response timing.
			_, _ = VerifyPassword(dummyPasswordHash, password)
			return LoginResult{}, ErrInvalidCredentials
		}
		return LoginResult{}, fmt.Errorf("load app user: %w", err)
	}

	if user.DisabledAt.Valid {
		return LoginResult{}, ErrInvalidCredentials
	}
	if user.IsDefault {
		realUserCount, err := manager.queries.CountRealAppUsers(ctx)
		if err != nil {
			return LoginResult{}, fmt.Errorf("count real app users: %w", err)
		}
		if realUserCount > 0 {
			return LoginResult{}, ErrInvalidCredentials
		}
	}

	valid, err := VerifyPassword(user.PasswordHash, password)
	if err != nil || !valid {
		return LoginResult{}, ErrInvalidCredentials
	}

	result, err := manager.createSession(ctx, manager.queries, user)
	if err != nil {
		return LoginResult{}, err
	}
	if err := manager.queries.TouchAppUserLogin(ctx, dbgen.TouchAppUserLoginParams{
		Now: manager.now().UTC(),
		ID:  user.ID,
	}); err != nil {
		return LoginResult{}, fmt.Errorf("record login: %w", err)
	}

	if err := manager.PruneExpiredSessions(ctx); err != nil {
		manager.logEvent("auth_session_prune_failed", map[string]any{"error": err.Error()})
	}
	return result, nil
}

// ResolveSession validates a raw session token and returns its principal.
// Expired, disabled, and retired-default sessions are deleted.
func (manager *Manager) ResolveSession(ctx context.Context, token string) (Principal, error) {
	if token == "" {
		return Principal{}, ErrNoSession
	}

	session, err := manager.queries.GetAppSession(ctx, HashSessionToken(token))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Principal{}, ErrNoSession
		}
		return Principal{}, fmt.Errorf("load app session: %w", err)
	}

	now := manager.now().UTC()
	discard := func() {
		if err := manager.queries.DeleteAppSession(ctx, session.TokenHash); err != nil {
			manager.logEvent("auth_session_delete_failed", map[string]any{"error": err.Error()})
		}
	}

	if session.DisabledAt.Valid {
		discard()
		return Principal{}, ErrNoSession
	}
	if session.IsDefault {
		realUserCount, err := manager.queries.CountRealAppUsers(ctx)
		if err != nil {
			return Principal{}, fmt.Errorf("count real app users: %w", err)
		}
		if realUserCount > 0 {
			discard()
			return Principal{}, ErrNoSession
		}
	}
	if !now.Before(session.ExpiresAt) {
		discard()
		return Principal{}, ErrNoSession
	}
	if !now.Before(session.LastSeenAt.Add(SessionIdleTimeout)) {
		discard()
		return Principal{}, ErrNoSession
	}

	if now.Sub(session.LastSeenAt) >= sessionTouchInterval {
		if err := manager.queries.TouchAppSession(ctx, dbgen.TouchAppSessionParams{
			Now:       now,
			TokenHash: session.TokenHash,
		}); err != nil {
			manager.logEvent("auth_session_touch_failed", map[string]any{"error": err.Error()})
		}
	}

	return Principal{
		UserID:            session.UserID,
		Username:          session.Username,
		DisplayName:       nullStringPointer(session.DisplayName),
		Email:             nullStringPointer(session.Email),
		IsAdmin:           session.IsAdmin,
		IsDefault:         session.IsDefault,
		MustCreateAccount: session.IsDefault,
		CSRFToken:         session.CsrfToken,
	}, nil
}

// CreateRealAccount promotes the signed-in default account by creating the one
// real account, disabling the default account, and returning a session for the
// new account. The whole change is one transaction.
func (manager *Manager) CreateRealAccount(
	ctx context.Context,
	current Principal,
	defaultPassword string,
	username string,
	password string,
) (LoginResult, error) {
	if !current.IsDefault {
		return LoginResult{}, ErrAccountCreationRequired
	}

	transaction, err := manager.db.BeginTx(ctx, nil)
	if err != nil {
		return LoginResult{}, fmt.Errorf("begin account creation transaction: %w", err)
	}
	defer transaction.Rollback()

	queries := manager.queries.WithTx(transaction)
	defaultUser, err := queries.GetDefaultAppUserForUpdate(ctx)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return LoginResult{}, ErrAccountCreationRequired
		}
		return LoginResult{}, fmt.Errorf("load default app user: %w", err)
	}
	if defaultUser.ID != current.UserID ||
		!defaultUser.IsDefault ||
		defaultUser.DisabledAt.Valid {
		return LoginResult{}, ErrAccountCreationRequired
	}

	valid, err := VerifyPassword(defaultUser.PasswordHash, defaultPassword)
	if err != nil || !valid {
		return LoginResult{}, ErrInvalidCredentials
	}

	realUserCount, err := queries.CountRealAppUsers(ctx)
	if err != nil {
		return LoginResult{}, fmt.Errorf("count real app users: %w", err)
	}
	if realUserCount > 0 {
		return LoginResult{}, ErrRealAccountExists
	}

	username = strings.TrimSpace(username)
	if err := validateUsername(username); err != nil {
		return LoginResult{}, err
	}
	if err := validatePassword(password); err != nil {
		return LoginResult{}, err
	}

	passwordHash, err := HashPassword(password)
	if err != nil {
		return LoginResult{}, fmt.Errorf("hash password: %w", err)
	}

	now := manager.now().UTC()
	user, err := queries.CreateAppUser(ctx, dbgen.CreateAppUserParams{
		Username:     username,
		DisplayName:  sql.NullString{},
		Email:        sql.NullString{},
		PasswordHash: passwordHash,
		IsDefault:    false,
		IsAdmin:      true,
		Now:          now,
	})
	if err != nil {
		return LoginResult{}, mapCreateAppUserError(err)
	}

	if err := queries.DisableAppUser(ctx, dbgen.DisableAppUserParams{
		Now: now,
		ID:  defaultUser.ID,
	}); err != nil {
		return LoginResult{}, fmt.Errorf("disable default app user: %w", err)
	}
	if _, err := queries.DeleteAppSessionsForUser(ctx, defaultUser.ID); err != nil {
		return LoginResult{}, fmt.Errorf("delete default app user sessions: %w", err)
	}

	result, err := manager.createSession(ctx, queries, user)
	if err != nil {
		return LoginResult{}, err
	}
	if err := transaction.Commit(); err != nil {
		return LoginResult{}, fmt.Errorf("commit account creation transaction: %w", err)
	}

	manager.logEvent("auth_real_account_created", map[string]any{
		"userId":   user.ID,
		"username": user.Username,
	})
	return result, nil
}

// GetAccount returns the current account and whether its administrator flag
// can be edited without risking the last-admin invariant.
func (manager *Manager) GetAccount(ctx context.Context, principal Principal) (Account, error) {
	user, err := manager.queries.GetAppUserByID(ctx, principal.UserID)
	if err != nil {
		return Account{}, fmt.Errorf("load app account: %w", err)
	}
	otherAdmins, err := manager.queries.CountOtherActiveAdmins(ctx, user.ID)
	if err != nil {
		return Account{}, fmt.Errorf("count other active administrators: %w", err)
	}
	return accountFromUser(user, otherAdmins > 0), nil
}

// UpdateAccount replaces the current user's profile fields. Administrator
// demotions are serialized to ensure that concurrent changes cannot remove
// the last active administrator.
func (manager *Manager) UpdateAccount(
	ctx context.Context,
	principal Principal,
	update AccountUpdate,
) (Account, error) {
	if principal.IsDefault {
		return Account{}, ErrAccountCreationRequired
	}

	transaction, err := manager.db.BeginTx(ctx, nil)
	if err != nil {
		return Account{}, fmt.Errorf("begin account update transaction: %w", err)
	}
	defer transaction.Rollback()

	queries := manager.queries.WithTx(transaction)
	user, err := queries.GetAppUserByIDForUpdate(ctx, principal.UserID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Account{}, ErrAccountCreationRequired
		}
		return Account{}, fmt.Errorf("load account for update: %w", err)
	}

	username := strings.TrimSpace(update.Username)
	if err := validateUsername(username); err != nil {
		return Account{}, err
	}
	displayName, err := normalizeDisplayName(update.DisplayName)
	if err != nil {
		return Account{}, err
	}
	email, err := normalizeEmail(update.Email)
	if err != nil {
		return Account{}, err
	}

	if update.IsAdmin != user.IsAdmin {
		if !user.IsAdmin {
			return Account{}, ErrAdminChangeNotAllowed
		}
		if _, err := transaction.ExecContext(ctx, "SELECT pg_advisory_xact_lock($1)", adminInvariantLockKey); err != nil {
			return Account{}, fmt.Errorf("lock administrator invariant: %w", err)
		}
		otherAdmins, err := queries.CountOtherActiveAdmins(ctx, user.ID)
		if err != nil {
			return Account{}, fmt.Errorf("count other active administrators: %w", err)
		}
		if otherAdmins == 0 {
			return Account{}, ErrLastAdmin
		}
	}

	now := manager.now().UTC()
	updated, err := queries.UpdateAppUserProfile(ctx, dbgen.UpdateAppUserProfileParams{
		Username:    username,
		DisplayName: displayName,
		Email:       email,
		IsAdmin:     update.IsAdmin,
		Now:         now,
		ID:          user.ID,
	})
	if err != nil {
		return Account{}, mapUpdateAppUserProfileError(err)
	}

	otherAdmins, err := queries.CountOtherActiveAdmins(ctx, updated.ID)
	if err != nil {
		return Account{}, fmt.Errorf("count other active administrators: %w", err)
	}
	account := accountFromUser(updated, otherAdmins > 0)
	if err := transaction.Commit(); err != nil {
		return Account{}, fmt.Errorf("commit account update transaction: %w", err)
	}

	changedFields := make([]string, 0, 4)
	if user.Username != updated.Username {
		changedFields = append(changedFields, "username")
	}
	if !nullStringsEqual(user.DisplayName, updated.DisplayName) {
		changedFields = append(changedFields, "displayName")
	}
	if !nullStringsEqual(user.Email, updated.Email) {
		changedFields = append(changedFields, "email")
	}
	if user.IsAdmin != updated.IsAdmin {
		changedFields = append(changedFields, "isAdmin")
	}
	manager.logEvent("auth_account_updated", map[string]any{
		"userId": user.ID,
		"fields": changedFields,
	})
	return account, nil
}

// ChangePassword updates the password and revokes all sessions other than the
// session used by the current request. If currentToken is empty, all sessions
// are revoked.
func (manager *Manager) ChangePassword(
	ctx context.Context,
	principal Principal,
	currentToken string,
	currentPassword string,
	newPassword string,
) error {
	if principal.IsDefault {
		return ErrAccountCreationRequired
	}

	transaction, err := manager.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin password change transaction: %w", err)
	}
	defer transaction.Rollback()

	queries := manager.queries.WithTx(transaction)
	user, err := queries.GetAppUserByIDForUpdate(ctx, principal.UserID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrAccountCreationRequired
		}
		return fmt.Errorf("load account for password change: %w", err)
	}

	valid, err := VerifyPassword(user.PasswordHash, currentPassword)
	if err != nil || !valid {
		return ErrInvalidCredentials
	}
	passwordHash, err := HashPassword(newPassword)
	if err != nil {
		return err
	}
	now := manager.now().UTC()
	if err := queries.UpdateAppUserPassword(ctx, dbgen.UpdateAppUserPasswordParams{
		PasswordHash: passwordHash,
		Now:          now,
		ID:           user.ID,
	}); err != nil {
		return fmt.Errorf("update account password: %w", err)
	}

	var revokedSessions int64
	if currentToken == "" {
		revokedSessions, err = queries.DeleteAppSessionsForUser(ctx, user.ID)
		if err != nil {
			return fmt.Errorf("delete account sessions: %w", err)
		}
	} else {
		revokedSessions, err = queries.DeleteAppSessionsForUserExcept(ctx, dbgen.DeleteAppSessionsForUserExceptParams{
			UserID:    user.ID,
			TokenHash: HashSessionToken(currentToken),
		})
		if err != nil {
			return fmt.Errorf("delete other account sessions: %w", err)
		}
	}

	if err := transaction.Commit(); err != nil {
		return fmt.Errorf("commit password change transaction: %w", err)
	}
	manager.logEvent("auth_password_changed", map[string]any{
		"userId":          user.ID,
		"revokedSessions": revokedSessions,
	})
	return nil
}

// Logout deletes the session for token. It is idempotent, including when the
// token is empty or the row is already gone.
func (manager *Manager) Logout(ctx context.Context, token string) error {
	if token == "" {
		return nil
	}
	if err := manager.queries.DeleteAppSession(ctx, HashSessionToken(token)); err != nil {
		return fmt.Errorf("delete app session: %w", err)
	}
	return nil
}

// PruneExpiredSessions deletes sessions past their absolute or idle expiry.
func (manager *Manager) PruneExpiredSessions(ctx context.Context) error {
	now := manager.now().UTC()
	if err := manager.queries.DeleteExpiredAppSessions(ctx, dbgen.DeleteExpiredAppSessionsParams{
		Now:        now,
		IdleCutoff: now.Add(-SessionIdleTimeout),
	}); err != nil {
		return fmt.Errorf("delete expired app sessions: %w", err)
	}
	return nil
}

func (manager *Manager) createSession(
	ctx context.Context,
	queries *dbgen.Queries,
	user dbgen.AppUser,
) (LoginResult, error) {
	token, tokenHash, err := NewSessionToken()
	if err != nil {
		return LoginResult{}, err
	}
	csrfToken, err := NewCSRFToken()
	if err != nil {
		return LoginResult{}, err
	}

	now := manager.now().UTC()
	expiresAt := now.Add(SessionAbsoluteTimeout)
	if err := queries.CreateAppSession(ctx, dbgen.CreateAppSessionParams{
		TokenHash:  tokenHash,
		UserID:     user.ID,
		CsrfToken:  csrfToken,
		CreatedAt:  now,
		LastSeenAt: now,
		ExpiresAt:  expiresAt,
	}); err != nil {
		return LoginResult{}, fmt.Errorf("create app session: %w", err)
	}

	return LoginResult{
		Principal: Principal{
			UserID:            user.ID,
			Username:          user.Username,
			DisplayName:       nullStringPointer(user.DisplayName),
			Email:             nullStringPointer(user.Email),
			IsAdmin:           user.IsAdmin,
			IsDefault:         user.IsDefault,
			MustCreateAccount: user.IsDefault,
			CSRFToken:         csrfToken,
		},
		Token:     token,
		ExpiresAt: expiresAt,
	}, nil
}

func (manager *Manager) logEvent(eventName string, fields map[string]any) {
	if manager.logger == nil {
		return
	}
	_ = manager.logger.Event(eventName, fields)
}

func validateUsername(username string) error {
	if len(username) < minUsernameLength || len(username) > maxUsernameLength {
		return fmt.Errorf(
			"%w: username must be between %d and %d characters",
			ErrInvalidUsername,
			minUsernameLength,
			maxUsernameLength,
		)
	}
	for index, character := range username {
		alphanumeric := character >= 'a' && character <= 'z' ||
			character >= 'A' && character <= 'Z' ||
			character >= '0' && character <= '9'
		if index == 0 && !alphanumeric {
			return fmt.Errorf("%w: username must start with a letter or number", ErrInvalidUsername)
		}
		if !alphanumeric && character != '.' && character != '_' && character != '-' {
			return fmt.Errorf("%w: username may only contain letters, numbers, '.', '_', and '-'", ErrInvalidUsername)
		}
	}
	return nil
}

func mapCreateAppUserError(err error) error {
	var postgresError *pgconn.PgError
	if errors.As(err, &postgresError) && postgresError.Code == "23505" {
		switch postgresError.ConstraintName {
		case "app_users_username_lower":
			return ErrUsernameTaken
		}
	}
	return fmt.Errorf("create app user: %w", err)
}

func mapUpdateAppUserProfileError(err error) error {
	var postgresError *pgconn.PgError
	if errors.As(err, &postgresError) && postgresError.Code == "23505" {
		switch postgresError.ConstraintName {
		case "app_users_username_lower":
			return ErrUsernameTaken
		case "app_users_email_lower":
			return ErrEmailTaken
		}
	}
	return fmt.Errorf("update app user profile: %w", err)
}

func normalizeDisplayName(value string) (sql.NullString, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return sql.NullString{}, nil
	}
	if utf8.RuneCountInString(value) > 64 {
		return sql.NullString{}, fmt.Errorf("%w: display name must be between 1 and 64 characters", ErrInvalidDisplayName)
	}
	return sql.NullString{String: value, Valid: true}, nil
}

func normalizeEmail(value string) (sql.NullString, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return sql.NullString{}, nil
	}
	if utf8.RuneCountInString(value) > 255 {
		return sql.NullString{}, fmt.Errorf("%w: email must be at most 255 characters", ErrInvalidEmail)
	}
	parsed, err := mail.ParseAddress(value)
	if err != nil || parsed.Address != value {
		return sql.NullString{}, fmt.Errorf("%w: email must be a valid address", ErrInvalidEmail)
	}
	return sql.NullString{String: value, Valid: true}, nil
}

func accountFromUser(user dbgen.AppUser, hasOtherAdmins bool) Account {
	return Account{
		ID:           user.ID,
		Username:     user.Username,
		DisplayName:  nullStringPointer(user.DisplayName),
		Email:        nullStringPointer(user.Email),
		IsAdmin:      user.IsAdmin,
		IsDefault:    user.IsDefault,
		CanEditAdmin: user.IsAdmin && hasOtherAdmins,
	}
}

func nullStringsEqual(first, second sql.NullString) bool {
	return first.Valid == second.Valid && (!first.Valid || first.String == second.String)
}

func nullStringPointer(value sql.NullString) *string {
	if !value.Valid {
		return nil
	}
	result := value.String
	return &result
}
