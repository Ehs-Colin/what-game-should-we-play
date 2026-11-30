package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Ehs-Colin/what-game-should-we-play/internal/auth"
	"github.com/Ehs-Colin/what-game-should-we-play/internal/database/dbgen"
)

func accountCookie(login auth.LoginResult) *http.Cookie {
	return &http.Cookie{Name: auth.SessionCookieName, Value: login.Token}
}

func accountPatchBody(username, displayName, email string, isAdmin bool) string {
	body, _ := json.Marshal(map[string]any{
		"username":    username,
		"displayName": displayName,
		"email":       email,
		"isAdmin":     isAdmin,
	})
	return string(body)
}

func decodeAccountResponse(t *testing.T, recorder *httptest.ResponseRecorder) accountResponse {
	t.Helper()
	var body accountResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode account response %q: %v", recorder.Body.String(), err)
	}
	return body
}

func createAccountUserDirect(t *testing.T, env *authHandlerEnv, username, email string, isAdmin bool) {
	t.Helper()
	passwordHash, err := auth.HashPassword("account-test-password-123")
	if err != nil {
		t.Fatalf("hash account password: %v", err)
	}
	_, err = env.queries.CreateAppUser(context.Background(), dbgen.CreateAppUserParams{
		Username:     username,
		DisplayName:  sql.NullString{},
		Email:        sql.NullString{String: email, Valid: email != ""},
		PasswordHash: passwordHash,
		IsDefault:    false,
		IsAdmin:      isAdmin,
		Now:          time.Now().UTC(),
	})
	if err != nil {
		t.Fatalf("create account %q: %v", username, err)
	}
}

func TestGetAccountReturnsProfileAndAdminEditability(t *testing.T) {
	env := newAuthHandlerEnv(t)
	login := env.promoteDefault(t)

	recorder := env.do(t, http.MethodGet, "/api/account", "", accountCookie(login))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", recorder.Code, recorder.Body.String())
	}
	body := decodeAccountResponse(t, recorder)
	if body.User.Username != authTestRealUsername || !body.User.IsAdmin || body.User.CanEditAdmin {
		t.Fatalf("sole-admin account = %+v", body.User)
	}
	if body.User.DisplayName != nil || body.User.Email != nil {
		t.Fatalf("unset profile values = %+v, want null", body.User)
	}

	createAccountUserDirect(t, env, "otheradmin", "otheradmin@example.com", true)
	recorder = env.do(t, http.MethodGet, "/api/account", "", accountCookie(login))
	body = decodeAccountResponse(t, recorder)
	if !body.User.CanEditAdmin {
		t.Fatalf("account with a second active administrator cannot edit admin: %+v", body.User)
	}
}

func TestGetAccountRequiresPrincipal(t *testing.T) {
	env := newAuthHandlerEnv(t)
	recorder := env.do(t, http.MethodGet, "/api/account", "")
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401 (%s)", recorder.Code, recorder.Body.String())
	}
}

func TestUpdateAccountTrimsAndClearsOptionalFields(t *testing.T) {
	env := newAuthHandlerEnv(t)
	login := env.promoteDefault(t)
	createAccountUserDirect(t, env, "otheradmin", "", true)

	recorder := env.do(t, http.MethodPatch, "/api/account",
		accountPatchBody(" player-renamed ", " Test Player ", " player@example.com ", true),
		accountCookie(login))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", recorder.Code, recorder.Body.String())
	}
	body := decodeAccountResponse(t, recorder)
	if body.User.Username != "player-renamed" || body.User.DisplayName == nil || *body.User.DisplayName != "Test Player" ||
		body.User.Email == nil || *body.User.Email != "player@example.com" {
		t.Fatalf("updated profile = %+v", body.User)
	}

	recorder = env.do(t, http.MethodPatch, "/api/account",
		accountPatchBody("player-renamed", " ", "  ", true),
		accountCookie(login))
	if recorder.Code != http.StatusOK {
		t.Fatalf("clear profile status = %d, want 200 (%s)", recorder.Code, recorder.Body.String())
	}
	body = decodeAccountResponse(t, recorder)
	if body.User.DisplayName != nil || body.User.Email != nil {
		t.Fatalf("blank profile values = %+v, want null", body.User)
	}
}

func TestUpdateAccountValidationAndUniquenessErrors(t *testing.T) {
	env := newAuthHandlerEnv(t)
	login := env.promoteDefault(t)
	createAccountUserDirect(t, env, "otheradmin", "otheradmin@example.com", true)
	cookie := accountCookie(login)

	tests := []struct {
		name       string
		body       string
		wantStatus int
		wantError  string
	}{
		{
			name:       "missing isAdmin",
			body:       `{"username":"player","displayName":"","email":""}`,
			wantStatus: http.StatusBadRequest,
			wantError:  "isAdmin is required",
		},
		{
			name:       "duplicate username",
			body:       accountPatchBody("OTHERADMIN", "", "", true),
			wantStatus: http.StatusConflict,
			wantError:  "username is already taken",
		},
		{
			name:       "duplicate email ignoring case",
			body:       accountPatchBody(authTestRealUsername, "", "OTHERADMIN@example.com", true),
			wantStatus: http.StatusConflict,
			wantError:  "email is already in use",
		},
		{
			name:       "invalid email",
			body:       accountPatchBody(authTestRealUsername, "", "not-an-email", true),
			wantStatus: http.StatusBadRequest,
			wantError:  "invalid email: email must be a valid address",
		},
		{
			name:       "overlong display name",
			body:       accountPatchBody(authTestRealUsername, strings.Repeat("x", 65), "", true),
			wantStatus: http.StatusBadRequest,
			wantError:  "invalid display name: display name must be between 1 and 64 characters",
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			recorder := env.do(t, http.MethodPatch, "/api/account", test.body, cookie)
			if recorder.Code != test.wantStatus {
				t.Fatalf("status = %d, want %d (%s)", recorder.Code, test.wantStatus, recorder.Body.String())
			}
			if got := decodeError(t, recorder); got != test.wantError {
				t.Fatalf("error = %q, want %q", got, test.wantError)
			}
		})
	}
}

func TestUpdateAccountAdminRules(t *testing.T) {
	t.Run("non-admin cannot promote but can save profile", func(t *testing.T) {
		env := newAuthHandlerEnv(t)
		if err := env.manager.EnsureDefaultUser(context.Background(), authTestDefaultUsername, authTestDefaultPassword); err != nil {
			t.Fatalf("ensure default user: %v", err)
		}
		createAccountUserDirect(t, env, "nonadmin", "", false)
		cookie, _ := env.login(t, "nonadmin", "account-test-password-123")

		recorder := env.do(t, http.MethodPatch, "/api/account",
			accountPatchBody("nonadmin", "Changed", "", true), cookie)
		if recorder.Code != http.StatusForbidden || decodeError(t, recorder) != "not allowed to change administrator access" {
			t.Fatalf("promotion response = %d %s", recorder.Code, recorder.Body.String())
		}

		recorder = env.do(t, http.MethodPatch, "/api/account",
			accountPatchBody("nonadmin-updated", "Changed", "", false), cookie)
		if recorder.Code != http.StatusOK {
			t.Fatalf("non-admin profile save status = %d, want 200 (%s)", recorder.Code, recorder.Body.String())
		}
		body := decodeAccountResponse(t, recorder)
		if body.User.Username != "nonadmin-updated" || body.User.DisplayName == nil || *body.User.DisplayName != "Changed" {
			t.Fatalf("non-admin profile save = %+v", body.User)
		}
	})

	t.Run("sole admin cannot demote", func(t *testing.T) {
		env := newAuthHandlerEnv(t)
		login := env.promoteDefault(t)
		recorder := env.do(t, http.MethodPatch, "/api/account",
			accountPatchBody(authTestRealUsername, "", "", false), accountCookie(login))
		if recorder.Code != http.StatusConflict || decodeError(t, recorder) != "at least one administrator is required" {
			t.Fatalf("last-admin response = %d %s", recorder.Code, recorder.Body.String())
		}
	})

	t.Run("admin with another admin can demote", func(t *testing.T) {
		env := newAuthHandlerEnv(t)
		login := env.promoteDefault(t)
		createAccountUserDirect(t, env, "otheradmin", "", true)
		recorder := env.do(t, http.MethodPatch, "/api/account",
			accountPatchBody(authTestRealUsername, "", "", false), accountCookie(login))
		if recorder.Code != http.StatusOK {
			t.Fatalf("demotion status = %d, want 200 (%s)", recorder.Code, recorder.Body.String())
		}
		body := decodeAccountResponse(t, recorder)
		if body.User.IsAdmin || body.User.CanEditAdmin {
			t.Fatalf("demoted response = %+v", body.User)
		}
	})
}

func TestChangePasswordAPI(t *testing.T) {
	env := newAuthHandlerEnv(t)
	login := env.promoteDefault(t)
	secondLogin, err := env.manager.Login(context.Background(), authTestRealUsername, authTestRealPassword)
	if err != nil {
		t.Fatalf("create second session: %v", err)
	}

	invalidNewPassword := fmt.Sprintf(`{"currentPassword":%q,"newPassword":"short"}`, authTestRealPassword)
	recorder := env.do(t, http.MethodPost, "/api/account/password", invalidNewPassword, accountCookie(login))
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("invalid new password status = %d, want 400 (%s)", recorder.Code, recorder.Body.String())
	}

	wrong := fmt.Sprintf(`{"currentPassword":%q,"newPassword":%q}`, "wrong-password-123", "new-password-789")
	recorder = env.do(t, http.MethodPost, "/api/account/password", wrong, accountCookie(login))
	if recorder.Code != http.StatusForbidden || decodeError(t, recorder) != "current password is incorrect" {
		t.Fatalf("wrong-password response = %d %s", recorder.Code, recorder.Body.String())
	}

	const newPassword = "new-password-789"
	body := fmt.Sprintf(`{"currentPassword":%q,"newPassword":%q}`, authTestRealPassword, newPassword)
	recorder = env.do(t, http.MethodPost, "/api/account/password", body, accountCookie(login))
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("change-password status = %d, want 204 (%s)", recorder.Code, recorder.Body.String())
	}
	currentAccount := env.do(t, http.MethodGet, "/api/account", "", accountCookie(login))
	if currentAccount.Code != http.StatusOK {
		t.Fatalf("current session was revoked, status = %d", currentAccount.Code)
	}
	otherSession := env.do(t, http.MethodGet, "/api/account", "", accountCookie(secondLogin))
	if otherSession.Code != http.StatusUnauthorized {
		t.Fatalf("other session status = %d, want 401", otherSession.Code)
	}
	oldLogin := env.do(t, http.MethodPost, "/api/auth/login",
		fmt.Sprintf(`{"username":%q,"password":%q}`, authTestRealUsername, authTestRealPassword))
	if oldLogin.Code != http.StatusUnauthorized {
		t.Fatalf("old password login status = %d, want 401", oldLogin.Code)
	}
	newLogin := env.do(t, http.MethodPost, "/api/auth/login",
		fmt.Sprintf(`{"username":%q,"password":%q}`, authTestRealUsername, newPassword))
	if newLogin.Code != http.StatusOK {
		t.Fatalf("new password login status = %d, want 200 (%s)", newLogin.Code, newLogin.Body.String())
	}
}
