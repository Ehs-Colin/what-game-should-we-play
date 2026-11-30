# Current user account page plan

Status: planned

## Original Prompt

> Make a plan to create a user page for the current logged in user. The user
> page should allow changing the user name and updating the password. Updating
> the password should require entering a new password, confirming the new
> password, and confirming the existing password. There should be a Change
> Password button below all other user changeable fields. The button should
> display a dialog box similar to the Create Group dialog on the Group page.
>
> Add an Email field, a Display Name field, and an is_admin flag to the app
> users. The new user page should have editable fields in this order: Username,
> Display Name, Email, Administrator (the is_admin flag). Completing the update
> should require a "Save" button click. There should also be a "Reset" button to
> set all the fields back to the current settings that match the database. The
> is_admin flag should only be editable if there are other users that are
> flagged as an admin. Update the first login creation process to set the first
> created user as an admin. Adding, editing, and managing other users is outside
> the scope of this plan. Operate as if there will be other users available in
> the database. The is_admin flag should also be verified on save. There should
> always be at least one user that is flagged as an admin.
>
> The display Name field should be used on the menu bar in place of the username
> if the display name is not null or empty. The Display Name should produce a
> drop down menu with a link to the newly created user page listed as "User
> Settings". The Sign out functionality should be moved to within this menu and
> the existing button should be removed.
>
> Ask questions for unresolved issues. Organize the plan into distinct phases
> that can be implemented, reviewed, and validated one at a time.

## Goal

1. Add `display_name`, `email`, and `is_admin` to `app_users`, and allow more
   than one real account.
2. Add a current-user account page at `/account` where the signed-in user can
   edit Username, Display Name, Email, and Administrator, with explicit **Save**
   and **Reset** actions.
3. Add a **Change Password** dialog that requires the current password, a new
   password, and a confirmation of the new password.
4. Replace the header's plain username and standalone Sign out button with a
   display-name menu containing **User Settings** and **Sign out**.
5. Enforce that at least one active account remains an administrator whenever
   the flag is changed.

## Decisions

| Topic | Decision |
| --- | --- |
| Page route | `/account`. `/user` remains the Steam Users page. |
| Page title | "User Settings". |
| Profile fields | Username, Display Name, Email, Administrator, in that order. |
| Profile actions | **Save** writes all four fields in one `PATCH`; **Reset** re-fetches `GET /api/account` and restores the database values. |
| Admin edit permission | Only an account that is currently an administrator may change its own `is_admin` value. The control is disabled for everyone else. |
| Last-admin protection | An administrator may uncheck Administrator only while at least one other active (not disabled) administrator exists. The server re-checks this inside a transaction. |
| Admin gating | Not part of this plan. The existing Admin Panel remains available to every signed-in user. Gating it by `is_admin` is a follow-up plan. |
| Migration backfill | The earliest active non-default account (`ORDER BY created_at, id`) becomes an administrator. The bootstrap/default account stays non-administrator when an active real account exists; if the installation has no active administrator, the default is promoted so the invariant holds. |
| First real account | `CreateRealAccount` creates the first real account with `is_admin = TRUE`. |
| Bootstrap account | `EnsureDefaultUser` creates the bootstrap account with `is_admin = TRUE` so a fresh installation always has an administrator. It cannot use the application until it creates the first real account. |
| Multiple real accounts | Drop the `app_users_single_real` unique index. No user-creation UI or API is added; future user management can insert additional accounts. `CreateRealAccount` still refuses a second real account through the first-login flow. |
| Display Name | Optional, trimmed, 1–64 characters when present, not unique, stored as `NULL` when blank. |
| Email | Optional, trimmed, maximum 255 characters, basic address validation, unique ignoring case when present, stored as `NULL` when blank. |
| Email login | Not added. Email is profile data only. |
| Password change | Keep the current session signed in; delete every other session for the account. |
| Password confirmation | Confirmation is a client-side check in the dialog. The server receives only `currentPassword` and `newPassword`. |
| Password policy | Reuse the existing 12–128 character policy and Argon2id hashing. |
| Username policy | Reuse the existing 3–64 character, case-insensitively unique policy. |
| Admin invariant | "At least one administrator" is enforced by the application in a transaction. No database trigger is added. |
| Test fixture | The test environment gains a second administrator, `otheradmin`, so the enabled Administrator control can be exercised manually. |

## Non-goals

- No list, create, edit, disable, or delete UI/API for other app users.
- No admin-only routes or navigation changes.
- No email verification, password reset by email, or email login.
- No avatar upload, theme preferences, or other profile fields.
- No password history, strength meter, or forced rotation.
- No change to Steam user pages, groups, imports, or common games.

## Data model

Add `internal/database/migrations/00005_app_user_profile.sql`:

```sql
-- +goose Up
ALTER TABLE app_users
    ADD COLUMN display_name VARCHAR(64),
    ADD COLUMN email VARCHAR(255),
    ADD COLUMN is_admin BOOLEAN NOT NULL DEFAULT FALSE;

-- Emails are unique without regard to case when present.
CREATE UNIQUE INDEX app_users_email_lower
    ON app_users (lower(email))
    WHERE email IS NOT NULL;

-- More than one real account is allowed now. The first-login flow still
-- creates only the first one.
DROP INDEX IF EXISTS app_users_single_real;

-- Existing installations: the earliest active real account becomes the
-- administrator. The bootstrap/default account stays non-administrator when an
-- active real account exists. If there is no active administrator, promote the
-- default so the installation still has one.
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
```

Notes:

- `VARCHAR(64)` and `VARCHAR(255)` count characters in Postgres. Validate with
  `utf8.RuneCountInString`, not `len`.
- Blank Display Name and Email are normalized to `NULL` by the API, so the
  partial unique email index never sees an empty string.
- The existing `app_users_username_lower` index keeps username uniqueness
  unchanged.

## API summary

All responses use the existing `httpx.RespondWithJSON` /
`httpx.RespondWithError` shapes. The routes require a session. `PATCH` and
`POST` are covered by the existing Origin/Referer and CSRF middleware.

| Method and path | Body | Success | Errors |
| --- | --- | --- | --- |
| `GET /api/account` | none | 200 `{ user }` | 401 |
| `PATCH /api/account` | `{ username, displayName, email, isAdmin }` | 200 `{ user }` | 400 invalid field or missing `isAdmin`, 403 admin change not allowed, 409 username/email taken, 409 last administrator, 401 |
| `POST /api/account/password` | `{ currentPassword, newPassword }` | 204 | 400 invalid new password, 403 current password incorrect, 401 |

`GET /api/account` and the `PATCH` response use:

```json
{
    "user": {
        "id": 2,
        "username": "testuser",
        "displayName": "Test User",
        "email": "test@example.com",
        "isAdmin": true,
        "isDefault": false,
        "canEditAdmin": true
    }
}
```

- `displayName` and `email` are `null` when unset.
- `PATCH` is a full replacement of the four fields: an omitted `displayName` or
  `email` clears the stored value, and an omitted `isAdmin` is a 400 error.
- `canEditAdmin` is computed by the server as
  `user.isAdmin && COUNT(other active admins) > 0`. It is a UI hint, not a
  security boundary; `PATCH` re-checks the same rule.
- The session, login, and account-creation responses gain `displayName`,
  `email`, and `isAdmin` on their `user` object so the header can render
  without another request.

## Validation rules

| Field | Rule | Error |
| --- | --- | --- |
| Username | Trim; 3–64 characters; starts alphanumeric; `A-Z a-z 0-9 . _ -`; case-insensitive unique | 400 invalid username, 409 username is already taken |
| Display Name | Trim; 0–64 characters; blank becomes `NULL` | 400 display name must be between 1 and 64 characters |
| Email | Trim; 0–255 characters; blank becomes `NULL`; otherwise `net/mail.ParseAddress` and the parsed address must equal the input; case-insensitive unique | 400 invalid email, 409 email is already in use |
| Administrator | Only a current administrator may change it; unchecking requires another active administrator | 403 not allowed to change administrator access, 409 at least one administrator is required |
| New password | 12–128 characters; not trimmed | 400 invalid password |
| Current password | Must verify against the stored hash | 403 current password is incorrect |

## Phase 1: Schema, queries, and auth model

**Goal:** the database and auth layer carry the new fields, the first real
account is an administrator, and sessions expose the profile fields.

### 1.1 Migration and queries

Add the migration above. Update `internal/database/queries/auth.sql`:

- `GetAppSession`: add `u.display_name`, `u.email`, `u.is_admin` to the
  `SELECT`.
- `CreateAppUser`: add `display_name`, `email`, and `is_admin` columns and
  parameters.
- Add `GetAppUserByIDForUpdate :one`:
  `SELECT * FROM app_users WHERE id = @id FOR UPDATE`.
- Add `CountOtherActiveAdmins :one`:
  ```sql
  SELECT COUNT(*)
  FROM app_users
  WHERE is_admin = TRUE
    AND disabled_at IS NULL
    AND id <> @id;
  ```
- Add `UpdateAppUserProfile :one`: update `username`, `display_name`, `email`,
  `is_admin`, and `updated_at`, `RETURNING *`.
- Add `UpdateAppUserPassword :exec`: update `password_hash` and `updated_at`.
- Add `DeleteAppSessionsForUserExcept :execrows`:
  `DELETE FROM app_sessions WHERE user_id = @user_id AND token_hash <> @token_hash`.

Run `sqlc generate`.

### 1.2 Auth model

Update `internal/auth/manager.go`:

- Add `DisplayName *string`, `Email *string`, and `IsAdmin bool` to `Principal`.
- Add:
  ```go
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
  ```
- Add exported errors: `ErrInvalidDisplayName`, `ErrInvalidEmail`,
  `ErrEmailTaken`, `ErrAdminChangeNotAllowed`, and `ErrLastAdmin`.
- Add a stable advisory-lock key for administrator changes, next to
  `defaultUserAdvisoryLockKey`:
  ```go
  const adminInvariantLockKey int64 = 0x7767735f61646d6e
  ```
- `EnsureDefaultUser`: pass `IsAdmin: true`, `DisplayName: sql.NullString{}`,
  and `Email: sql.NullString{}` to `CreateAppUser`.
- `CreateRealAccount`: pass `IsAdmin: true`, `DisplayName: sql.NullString{}`,
  and `Email: sql.NullString{}`.
- `ResolveSession`: copy `DisplayName`, `Email`, and `IsAdmin` from the session
  row into the principal.
- `createSession`: copy the same fields from `dbgen.AppUser`.
- Remove the now-dead `app_users_single_real` branch from
  `mapCreateAppUserError`; the constraint no longer exists.

### 1.3 Tests and verification

- `internal/auth/manager_test.go`:
    - `EnsureDefaultUser` creates an administrator.
    - `CreateRealAccount` creates an administrator.
    - `ResolveSession` returns the profile fields.
    - Direct `CreateAppUser` calls compile with the new parameters.
    - The migration allows two non-default accounts and rejects duplicate
      emails ignoring case.
    - The migration promotes the earliest active real account, and promotes the
      default account only when no active administrator exists.
- Update `internal/api/auth_handler_test.go` and
  `internal/api/handler_test.go` for the new `CreateAppUserParams` fields.
- Run:
  ```sh
  sqlc generate
  go build ./...
  go vet ./...
  TEST_DATABASE_URL=... go test ./internal/auth/... ./internal/api/... ./internal/httpserver/...
  ```

## Phase 2: Account and password API

**Goal:** the server can read the current account, update its profile with the
administrator invariant, and change its password.

### 2.1 Auth manager methods

Add to `internal/auth/manager.go`:

- `GetAccount(ctx, principal) (Account, error)`:
    - Load the user by `principal.UserID`.
    - Count other active administrators.
    - Return `CanEditAdmin: user.IsAdmin && otherAdmins > 0`.
- `UpdateAccount(ctx, principal, update) (Account, error)`:
    - Reject `principal.IsDefault` with `ErrAccountCreationRequired`.
    - Begin a transaction and load the user with
      `GetAppUserByIDForUpdate(principal.UserID)`.
    - Validate and normalize username, display name, and email.
    - If `update.IsAdmin != user.IsAdmin`:
        - Reject promotion (`!user.IsAdmin` and `update.IsAdmin`) with
          `ErrAdminChangeNotAllowed`.
        - For demotion (`user.IsAdmin` and `!update.IsAdmin`), acquire
          `pg_advisory_xact_lock(adminInvariantLockKey)`, then call
          `CountOtherActiveAdmins`. If the count is zero, return `ErrLastAdmin`.
    - Call `UpdateAppUserProfile`.
    - Map `23505` on `app_users_username_lower` to `ErrUsernameTaken` and on
      `app_users_email_lower` to `ErrEmailTaken`.
    - Commit and return the updated account with a fresh `CanEditAdmin`.
    - Log `auth_account_updated` with the user ID and the names of the changed
      fields. Do not log the email or display name.
- `ChangePassword(ctx, principal, currentToken, currentPassword, newPassword) error`:
    - Reject `principal.IsDefault` with `ErrAccountCreationRequired`.
    - Begin a transaction and load the user with `FOR UPDATE`.
    - Verify `currentPassword`; return `ErrInvalidCredentials` when it does not
      match.
    - Validate and hash `newPassword`, then update the hash.
    - Delete all sessions for the user except the current token. If the token
      is empty, delete all sessions for the user.
    - Commit and log `auth_password_changed` with the user ID and revoked
      session count. Never log passwords.

Add small helpers in `internal/auth` for normalizing display names and emails,
and for converting `sql.NullString` to `*string`.

### 2.2 Handlers and routes

Add `internal/api/account_handler.go`:

- `GetAccount`: read the principal from the request context and return
  `{ "user": accountView }`. A missing principal returns 401, and a nil auth
  service uses `internalError`, matching the other handlers.
- `UpdateAccount`: decode a body capped at 4 KiB. The request struct uses
  `IsAdmin *bool` so a missing field is distinguishable from `false`; a missing
  `isAdmin` returns 400 "isAdmin is required". Call
  `handler.auth.UpdateAccount` and return `{ "user": accountView }`.
- `ChangePassword`: decode a body capped at 4 KiB containing
  `currentPassword` and `newPassword`, call
  `handler.auth.ChangePassword` with the raw session cookie value, and return
  204.

Map errors:

| Error | Status and message |
| --- | --- |
| `auth.ErrInvalidUsername`, `auth.ErrInvalidDisplayName`, `auth.ErrInvalidEmail`, `auth.ErrInvalidPassword` | 400, `err.Error()` |
| `auth.ErrUsernameTaken` | 409, "username is already taken" |
| `auth.ErrEmailTaken` | 409, "email is already in use" |
| `auth.ErrAdminChangeNotAllowed` | 403, "not allowed to change administrator access" |
| `auth.ErrLastAdmin` | 409, "at least one administrator is required" |
| `auth.ErrInvalidCredentials` (password change) | 403, "current password is incorrect" |
| `auth.ErrAccountCreationRequired` | 403, "account creation required" |

Extend `AuthService` in `internal/api/handler.go` with the three new methods and
update `stubAuthService` in `internal/api/handler_test.go`.

Extend `authUserResponse` in `internal/api/auth_handler.go` with
`DisplayName *string`, `Email *string`, and `IsAdmin bool`, and map them in
`authUser(principal)`.

Register in `internal/httpserver/app.go`:

```go
dynamicMux.HandleFunc("GET /api/account", apiHandler.GetAccount)
dynamicMux.HandleFunc("PATCH /api/account", apiHandler.UpdateAccount)
dynamicMux.HandleFunc("POST /api/account/password", apiHandler.ChangePassword)
```

### 2.3 Tests and verification

Add `internal/api/account_handler_test.go`:

- `GET` returns the profile and `canEditAdmin`.
- A sole administrator has `canEditAdmin: false`.
- With a second administrator, `canEditAdmin: true`.
- `PATCH` updates username, display name, and email; trims values; blank
  display name and email become `null`.
- Duplicate username and duplicate email (different case) return 409.
- Invalid email and an over-long display name return 400.
- A non-administrator cannot promote themselves (403) and can still save other
  fields.
- The only administrator cannot demote themselves (409).
- An administrator with another administrator can demote themselves; the
  response has `isAdmin: false` and `canEditAdmin: false`.
- `POST /api/account/password` with a wrong current password returns 403.
- A successful password change returns 204; the old password no longer logs in;
  the new password logs in; the current session still resolves; another
  session for the same user is rejected.
- `internal/api/auth_handler_test.go`: login and session responses include
  `displayName`, `email`, and `isAdmin`.
- `internal/auth/manager_test.go`: unit tests for the normalization helpers and
  the manager methods.

Run the same build, vet, and test commands as Phase 1.

## Phase 3: Account page and profile editing

**Goal:** a complete `/account` page that loads the current account and lets the
user save or reset the four profile fields. The Change Password dialog is
Phase 4.

### 3.1 Route and shell

- `web/public/index.html`: add
  ```html
  <section id="view-account" data-view="/account" hidden>
      {{template "account" .}}
  </section>
  ```
- `web/public/js/core/router.js`: add `["/account", "account"]` to `ROUTES` and
  `account: "User Settings"` to `ROUTE_TITLES`.
- `web/public/js/main.js`: import `./pages/account.js`.
- `web/public/pages/account.html`: add the page partial.

### 3.2 Markup

Use the existing `.card`, `.card__header`, `.eyebrow`, `.lede`, `.lookup`,
`.status`, and `.group-actions` patterns. The form field order is fixed:

```html
{{define "account"}}
<div class="card">
    <header class="card__header">
        <p class="eyebrow">Account</p>
        <h1 tabindex="-1">User settings</h1>
        <p class="lede">
            Update the profile shown in the menu bar, or change your password.
        </p>
    </header>

    <form id="account-form" class="account-form" novalidate>
        <label for="account-username">Username</label>
        <input id="account-username" name="username" type="text"
               autocomplete="username" spellcheck="false" maxlength="64" required />

        <label for="account-display-name">Display Name</label>
        <input id="account-display-name" name="displayName" type="text"
               autocomplete="nickname" maxlength="64" />

        <label for="account-email">Email</label>
        <input id="account-email" name="email" type="email"
               autocomplete="email" maxlength="255" />

        <label class="account-form__admin" for="account-is-admin">
            <input id="account-is-admin" name="isAdmin" type="checkbox" />
            Administrator
        </label>
        <p id="account-admin-hint" class="hint"></p>

        <div class="group-actions">
            <button id="account-save" type="submit">Save</button>
            <button id="account-reset" type="button" class="button--secondary">
                Reset
            </button>
        </div>
        <p id="account-status" class="status" role="status" aria-live="polite"></p>
    </form>
</div>
{{end}}
```

### 3.3 Page behavior

Add `web/public/js/pages/account.js`:

- `enterAccount()`: fetch `GET /api/account`, then populate the fields. Show
  "Loading…" in `#account-status` and mark the form busy while the request is
  in flight.
- `populateAccount(user)`:
    - `username.value = user.username ?? ""`
    - `displayName.value = user.displayName ?? ""`
    - `email.value = user.email ?? ""`
    - `isAdmin.checked = Boolean(user.isAdmin)`
    - `isAdmin.disabled = !user.canEditAdmin`
    - Hint text:
        - Non-administrator: "Only administrators can change this setting."
        - Administrator with no other administrator: "At least one other
          administrator is required to change this setting."
        - Editable: empty.
- `saveAccount()`:
    - Prevent double submits.
    - Require a non-empty username.
    - Send `PATCH /api/account` with
      `{ username, displayName, email, isAdmin: isAdmin.checked }`.
    - On success:
        - Call `populateAccount(body.user)` so the form shows the
          server-normalized values and the new `canEditAdmin` state.
        - Call `applyAccount(body.user)` in `web/public/js/core/auth.js` to
          merge `username`, `displayName`, `email`, and `isAdmin` into
          `authState.user`.
        - Call `updateAuthChrome()` so the menu label reflects a new display
          name or username immediately.
        - Show "Saved.".
    - On failure, show the server error in `#account-status` and keep the
      user's edits.
- `resetAccount()`:
    - Re-fetch `GET /api/account` and repopulate, so Reset always matches the
      database rather than the last local edit.
    - Show "Reset to saved values." or clear the status.
- `leaveAccount()`: abort in-flight requests, clear status, and close any open
  dialog (Phase 4).
- `registerPage("account", { enter: enterAccount, leave: leaveAccount })`.

Use the existing `apiFetch`, `readError`, `errorMessage`, and `isAbort` helpers.

### 3.4 Styles

Add a small `.account-form` block to `web/public/styles.css`:

- Vertical stack with consistent label/input spacing.
- Full-width text and email inputs, matching `.lookup`.
- `.account-form__admin` as an inline checkbox row with the checkbox sized
  normally.
- `.account-form__admin input:disabled + span` (or the hint) uses the muted
  color.
- Keep the existing `.group-actions` row for Save and Reset.
- No new colors or fonts.

### 3.5 Tests and verification

- `test/js/pages.test.mjs`:
    - Add an `/api/account` route to the fetch stub returning a signed-in user
      with a display name, email, and `canEditAdmin`.
    - Visit `/account`; assert the fields are populated in the required order.
    - Submit the form; assert a `PATCH /api/account` request with the edited
      values and CSRF header, and assert the status shows "Saved.".
    - Click Reset; assert a second `GET /api/account` and that the fields
      return to the stubbed values.
    - With `canEditAdmin: false` and `isAdmin: false`, assert the checkbox is
      disabled and the non-administrator hint is shown.
    - With `isAdmin: true` and `canEditAdmin: false`, assert the checkbox is
      checked and the last-administrator hint is shown.
- `test/js/auth.test.mjs`: add a small `applyAccount` test that the merged
  `authState.user` fields are visible to `updateAuthChrome`.
- `test/js/router.test.mjs`:
    - Add `/account` to the route table and view map.
    - Assert the title is "User Settings · Game Picker Utility".
- Run `npm test` and fix every missing selector.

## Phase 4: Change Password dialog

**Goal:** the Change Password button opens a native `<dialog>` modeled on the
Create Group dialog, validates the three password fields, and calls the password
API.

### 4.1 Markup

Append inside `web/public/pages/account.html`, after the profile form and below
all profile fields:

```html
<button id="change-password-button" type="button" class="button--secondary">
    Change Password
</button>

<dialog id="change-password-dialog" aria-labelledby="change-password-title">
    <h2 id="change-password-title" class="section-title">Change password</h2>
    <form id="change-password-form" class="lookup" novalidate>
        <label for="change-password-current">Current password</label>
        <input id="change-password-current" name="currentPassword"
               type="password" autocomplete="current-password" required />

        <label for="change-password-new">New password</label>
        <input id="change-password-new" name="newPassword" type="password"
               autocomplete="new-password" minlength="12" maxlength="128" required />

        <label for="change-password-confirm">Confirm new password</label>
        <input id="change-password-confirm" name="confirmPassword"
               type="password" autocomplete="new-password" minlength="12"
               maxlength="128" required />

        <p id="change-password-status" class="status" role="status"
           aria-live="polite"></p>
        <div class="group-actions">
            <button id="change-password-submit" type="submit">Change Password</button>
            <button id="change-password-cancel" type="button"
                    class="button--secondary">Cancel</button>
        </div>
    </form>
</dialog>
```

The dialog is placed below the profile form so the button is below all other
user-changeable fields.

### 4.2 Behavior

Mirror `openCreateGroupDialog`, `createGroup`, and the dialog event handlers in
`web/public/js/pages/group.js`:

- Clicking `#change-password-button` clears the form and status, calls
  `showModal()`, and focuses the current-password field.
- Clicking `#change-password-cancel` closes the dialog.
- Clicking the dialog backdrop (`event.target === dialog`) closes it.
- The dialog `close` event returns focus to `#change-password-button`.
- Submitting:
    - Require all three fields.
    - Require `newPassword === confirmPassword`; otherwise show "The new
      passwords do not match." and focus the confirmation field.
    - Require 12–128 characters for the new password; the server enforces the
      same rule.
    - Disable all fields and buttons while the request is in flight.
    - `POST /api/account/password` with
      `{ currentPassword, newPassword }`.
    - On 204: close the dialog, reset the form, and show "Password changed." in
      `#account-status`.
    - On 403: show "Current password is incorrect." in
      `#change-password-status`.
    - On other errors: show `errorMessage(error)` in the dialog status.
- Do not clear the profile form when the password changes.

### 4.3 Tests and verification

- `test/js/pages.test.mjs`:
    - Clicking Change Password opens the dialog and focuses the current-password
      field.
    - Cancel closes it and restores focus to the button.
    - Mismatched new passwords show the mismatch message and make no request.
    - A successful submit sends `POST /api/account/password` with the CSRF
      header, closes the dialog, and shows "Password changed.".
    - A 403 response shows "Current password is incorrect." and keeps the dialog
      open.
- Manual: confirm the backdrop click and Escape behavior match the Create Group
  dialog.
- Run `npm test`.

## Phase 5: Header account menu

**Goal:** the header shows the display name when set, opens a dropdown with
**User Settings** and **Sign out**, and no longer has a standalone Sign out
button.

### 5.1 Markup

Replace the current `.auth-status` contents in `web/public/index.html`:

```html
<div class="auth-status">
    <button
        id="auth-menu-button"
        type="button"
        class="auth-menu__trigger"
        aria-haspopup="menu"
        aria-expanded="false"
        aria-controls="auth-menu"
        hidden
    >
        <span id="auth-display-name"></span>
        <span class="auth-menu__chevron" aria-hidden="true">▾</span>
    </button>
    <div id="auth-menu" class="auth-menu" role="menu" hidden>
        <a
            id="auth-settings-link"
            href="/account"
            data-route="/account"
            role="menuitem"
        >
            User Settings
        </a>
        <button id="logout-button" type="button" role="menuitem">
            Sign out
        </button>
    </div>
</div>
```

The standalone `#logout-button` is gone; the only `#logout-button` is the menu
item.

### 5.2 Router behavior

Update `web/public/js/core/router.js`:

- Replace `authUsername` with `authDisplayName`, `authMenuButton`, `authMenu`,
  and `authSettingsLink`.
- `updateAuthChrome()`:
    - If authenticated, set the trigger label to
      `authState.user.displayName?.trim() || authState.user.username`.
    - During `mustCreateAccount`, append " · Setup required" and hide
      `#auth-settings-link` so the user cannot navigate to `/account`; keep
      Sign out available.
    - Hide the trigger and the menu when unauthenticated.
    - Close the menu whenever the route changes or the chrome updates.
- Add `setAuthMenuOpen(open)`:
    - Toggle `#auth-menu.hidden`.
    - Set `aria-expanded` on the trigger.
    - When closing after Escape, return focus to the trigger.
- In `startRouter()`:
    - Click on the trigger toggles the menu.
    - Click outside `.auth-status` closes it.
    - `Escape` closes the menu only when it is open and returns focus to the
      trigger; it must not interfere with an open Change Password dialog.
    - The existing delegated `a[data-route]` handler already navigates
      **User Settings**; `renderRoute()` closes the menu.
    - The existing logout handler stays, but `logout()` closes the menu before
      clearing state.
- Keep the current `data-route` handling and `aria-current` logic unchanged.

### 5.3 Styles

Add a compact menu block to `web/public/styles.css`:

- `.auth-status { position: relative; }`.
- `.auth-menu__trigger` looks like a text button: transparent background, no
  border, muted-to-strong hover/focus, small chevron.
- `.auth-menu` is an absolutely positioned panel below the trigger, right
  aligned, with the existing border, radius, and shadow variables.
- `.auth-menu[hidden] { display: none; }`.
- `.auth-menu a` and `.auth-menu button` are full-width, left-aligned menu items
  with hover/focus backgrounds; the button resets the default button chrome.
- On narrow screens, keep the menu within the viewport; the existing
  `@media (max-width: 30rem)` header stacking already gives it room.
- Remove the now-unused `.auth-status .button--secondary` rule if nothing else
  uses it.

### 5.4 Tests and verification

- `test/js/router.test.mjs`:
    - Update the route table to include `/account`.
    - Replace `auth-username` assertions with `auth-display-name`.
    - Assert the trigger shows `displayName` when present and falls back to
      `username` when `displayName` is `null`, empty, or whitespace.
    - Assert the menu is hidden initially; clicking the trigger opens it and
      sets `aria-expanded="true"`; Escape closes it and focuses the trigger;
      an outside click closes it.
    - Assert **User Settings** navigates to `/account` and the menu closes.
    - Assert **Sign out** is inside the menu and there is no standalone button.
    - Assert the default-account setup state shows "username · Setup required"
      and hides **User Settings**.
    - Assert anonymous visitors see no trigger and no menu.
- `test/js/pages.test.mjs`: the selector audit must still pass with the new
  header IDs.
- Run `npm test`.

## Phase 6: Fixtures, docs, and end-to-end verification

**Goal:** the shared test environment exercises the multi-administrator path,
and the documentation matches the new behavior.

### 6.1 Test fixture

In `cmd/test/start.sh`, after `create_first_user` succeeds, insert a second
administrator so `testuser` has an "other administrator" and the Administrator
checkbox is enabled:

```sh
psql "${db_url}" -v ON_ERROR_STOP=1 -q -c "
INSERT INTO app_users (
    username, display_name, email, password_hash, is_default, is_admin,
    created_at, updated_at
) VALUES (
    'otheradmin',
    'Other Admin',
    'otheradmin@example.com',
    '<a valid Argon2id hash>',
    FALSE,
    TRUE,
    now(),
    now()
);"
```

Use the existing `dummyPasswordHash` value from `internal/auth/manager.go` as
the fixture hash. `otheradmin` exists to satisfy the "another administrator"
rule and is not intended for interactive login. Its email also gives the manual
checklist a second address for the duplicate-email conflict. Document both
facts in `cmd/test/README.md`.

If the insert is made idempotent, use `WHERE NOT EXISTS` rather than relying on
the expression unique index. A fresh `start.sh` always recreates the database,
so a plain insert is sufficient.

### 6.2 Documentation

- `README.md`: add `/account` to the page/feature list and mention the
  display-name menu and Change Password dialog.
- `cmd/test/README.md`: list `otheradmin` under seeded/fixture data and explain
  that it makes the Administrator control editable for `testuser`.
- Note in the plan-completion summary that `is_admin` is stored but does not
  gate the Admin Panel yet.

### 6.3 End-to-end verification

Run:

```sh
cmd/test/stop.sh
cmd/test/start.sh
```

Then, in the browser at <http://localhost:3999>:

1. Sign in as `testuser` / `test-password-123`.
2. Confirm the header shows the username initially, and the menu contains
   **User Settings** and **Sign out**.
3. Open **User Settings**; confirm the field order Username, Display Name,
   Email, Administrator.
4. Set a Display Name and Email, click **Save**, and confirm the header label
   changes immediately.
5. Reload; confirm the saved values persist and the header uses the display
   name.
6. Change fields without saving, click **Reset**, and confirm the values return
   to the database state.
7. With `otheradmin` present, uncheck Administrator, click **Save**, and confirm
   the checkbox becomes disabled with the non-administrator hint. Restart the
   test environment to restore `testuser` as an administrator.
8. Enter an email already used by another account and confirm the 409 message.
9. Open **Change Password**; confirm the dialog matches the Create Group dialog
   behavior. Try a mismatched confirmation, a wrong current password, then a
   successful change.
10. Confirm the current session stays signed in, and a second browser session
    for the same account is signed out.
11. Click **Sign out** in the menu and confirm it returns to `/login`.

Run the full automated suites:

```sh
go build ./...
go vet ./...
TEST_DATABASE_URL=... go test ./...
npm test
```

## File change summary

| File | Change |
| --- | --- |
| `internal/database/migrations/00005_app_user_profile.sql` | New columns, email index, drop single-real index, admin backfill. |
| `internal/database/queries/auth.sql` | Session columns, create params, profile/password updates, admin count, session revocation. |
| `internal/database/dbgen/*` | Regenerated by `sqlc generate`. |
| `internal/auth/manager.go` | Principal/Account types, bootstrap admin, profile update, password change, admin invariant. |
| `internal/auth/manager_test.go` | Manager and validation tests. |
| `internal/api/handler.go` | Extend `AuthService`. |
| `internal/api/account_handler.go` | New account and password handlers. |
| `internal/api/account_handler_test.go` | New handler tests. |
| `internal/api/auth_handler.go` | Session user fields. |
| `internal/api/auth_handler_test.go` | New params and response assertions. |
| `internal/api/handler_test.go` | Stub auth service methods and params. |
| `internal/httpserver/app.go` | Register `/api/account` routes. |
| `web/public/index.html` | `/account` section and header account menu. |
| `web/public/pages/account.html` | New account page and Change Password dialog. |
| `web/public/js/pages/account.js` | Load, save, reset, and password dialog behavior. |
| `web/public/js/core/auth.js` | `applyAccount` helper for header refresh after a save. |
| `web/public/js/main.js` | Import the account page module. |
| `web/public/js/core/router.js` | `/account` route, display-name menu, sign-out move. |
| `web/public/styles.css` | Account form and account menu styles. |
| `test/js/pages.test.mjs` | Account page and dialog tests, selector audit. |
| `test/js/auth.test.mjs` | `applyAccount` merge test. |
| `test/js/router.test.mjs` | Route and header menu tests. |
| `cmd/test/start.sh` | Insert the `otheradmin` fixture. |
| `cmd/test/README.md` | Document the fixture. |
| `README.md` | Document the account page and menu. |

## Testing approach

- **Go unit/integration:** `TEST_DATABASE_URL=... go test ./...`. The database
  tests run all migrations, so a broken migration fails immediately.
- **Front-end:** `npm test` from the repository root. Every new selector must
  exist in the rendered shell; the selector audit fails otherwise.
- **Manual:** use `cmd/test/start.sh` and the checklist in Phase 6. Do not start
  a scratch database or an alternate port.
- **Per-phase review:** each phase ends with a build, vet, focused tests, and a
  manual check of only the behavior that phase adds. Later phases must not be
  required for an earlier phase to work.

## Risks and notes

- **Multiple accounts change the old invariant.** The schema previously allowed
  exactly one real account. Dropping `app_users_single_real` is required for
  "other users in the database", but no public endpoint creates a second real
  account. Future user-management work must revisit `CreateRealAccount` and
  `CountRealAppUsers`.
- **Default account is an administrator until setup completes.** It cannot
  reach `/account` because `requireAuth` forces `/create-account`. The first
  real account is created as an administrator, and the disabled default account
  no longer counts toward the "other administrator" rule.
- **Admin changes are serialized with an advisory lock.** The check-then-update
  sequence would otherwise allow two administrators to demote themselves
  concurrently and leave zero administrators.
- **`canEditAdmin` is advisory.** The PATCH handler re-checks the current
  account's role and the other-administrator count; disabling the checkbox in
  the browser is not a security boundary.
- **Email uniqueness is case-insensitive and partial.** Existing rows and blank
  values are `NULL`; only non-null emails participate in the index.
- **Password change keeps the current session.** Other sessions are deleted,
  but the current cookie and CSRF token remain valid. This is intentional so
  the user is not signed out of the page they are using.
- **Username changes are visible on the next session resolution.** The session
  query joins `app_users` and reads the current username, so other tabs update
  on their next request. The account page also updates `authState.user` from the
  PATCH response so the header changes immediately.
- **No Admin Panel gating yet.** `is_admin` is stored and editable, but the
  Admin Panel remains open to every signed-in user. Gating is explicitly
  deferred.
- **Rollback limitation.** The Down migration recreates
  `app_users_single_real`, which fails if more than one real account exists.
