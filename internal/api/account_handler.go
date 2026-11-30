package api

import (
	"errors"
	"net/http"

	"github.com/Ehs-Colin/what-game-should-we-play/internal/auth"
	"github.com/Ehs-Colin/what-game-should-we-play/internal/httpx"
)

type accountUserResponse struct {
	ID           int64   `json:"id"`
	Username     string  `json:"username"`
	DisplayName  *string `json:"displayName"`
	Email        *string `json:"email"`
	IsAdmin      bool    `json:"isAdmin"`
	IsDefault    bool    `json:"isDefault"`
	CanEditAdmin bool    `json:"canEditAdmin"`
}

type accountResponse struct {
	User accountUserResponse `json:"user"`
}

type updateAccountRequest struct {
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Email       string `json:"email"`
	IsAdmin     *bool  `json:"isAdmin"`
}

type changePasswordRequest struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
}

// GetAccount handles GET /api/account.
func (handler *Handler) GetAccount(responseWriter http.ResponseWriter, request *http.Request) {
	responseWriter.Header().Set("Cache-Control", "no-store")
	principal, ok := auth.PrincipalFromContext(request.Context())
	if !ok {
		httpx.RespondWithError(responseWriter, http.StatusUnauthorized, "unauthorized")
		return
	}
	if handler.auth == nil {
		handler.internalError(responseWriter, request, errors.New("auth service is not configured"))
		return
	}

	account, err := handler.auth.GetAccount(request.Context(), principal)
	if err != nil {
		writeAccountError(handler, responseWriter, request, err, false)
		return
	}
	httpx.RespondWithJSON(responseWriter, http.StatusOK, accountResponse{User: accountUser(account)})
}

// UpdateAccount handles PATCH /api/account.
func (handler *Handler) UpdateAccount(responseWriter http.ResponseWriter, request *http.Request) {
	responseWriter.Header().Set("Cache-Control", "no-store")
	principal, ok := auth.PrincipalFromContext(request.Context())
	if !ok {
		httpx.RespondWithError(responseWriter, http.StatusUnauthorized, "unauthorized")
		return
	}
	if handler.auth == nil {
		handler.internalError(responseWriter, request, errors.New("auth service is not configured"))
		return
	}

	var body updateAccountRequest
	if err := decodeAuthBody(responseWriter, request, &body); err != nil {
		httpx.RespondWithError(responseWriter, http.StatusBadRequest, "invalid request body")
		return
	}
	if body.IsAdmin == nil {
		httpx.RespondWithError(responseWriter, http.StatusBadRequest, "isAdmin is required")
		return
	}

	account, err := handler.auth.UpdateAccount(request.Context(), principal, auth.AccountUpdate{
		Username:    body.Username,
		DisplayName: body.DisplayName,
		Email:       body.Email,
		IsAdmin:     *body.IsAdmin,
	})
	if err != nil {
		writeAccountError(handler, responseWriter, request, err, false)
		return
	}
	httpx.RespondWithJSON(responseWriter, http.StatusOK, accountResponse{User: accountUser(account)})
}

// ChangePassword handles POST /api/account/password.
func (handler *Handler) ChangePassword(responseWriter http.ResponseWriter, request *http.Request) {
	responseWriter.Header().Set("Cache-Control", "no-store")
	principal, ok := auth.PrincipalFromContext(request.Context())
	if !ok {
		httpx.RespondWithError(responseWriter, http.StatusUnauthorized, "unauthorized")
		return
	}
	if handler.auth == nil {
		handler.internalError(responseWriter, request, errors.New("auth service is not configured"))
		return
	}

	var body changePasswordRequest
	if err := decodeAuthBody(responseWriter, request, &body); err != nil {
		httpx.RespondWithError(responseWriter, http.StatusBadRequest, "invalid request body")
		return
	}
	if err := handler.auth.ChangePassword(
		request.Context(),
		principal,
		sessionCookieValue(request),
		body.CurrentPassword,
		body.NewPassword,
	); err != nil {
		writeAccountError(handler, responseWriter, request, err, true)
		return
	}
	responseWriter.WriteHeader(http.StatusNoContent)
}

func accountUser(account auth.Account) accountUserResponse {
	return accountUserResponse{
		ID:           account.ID,
		Username:     account.Username,
		DisplayName:  account.DisplayName,
		Email:        account.Email,
		IsAdmin:      account.IsAdmin,
		IsDefault:    account.IsDefault,
		CanEditAdmin: account.CanEditAdmin,
	}
}

func writeAccountError(
	handler *Handler,
	responseWriter http.ResponseWriter,
	request *http.Request,
	err error,
	passwordChange bool,
) {
	switch {
	case errors.Is(err, auth.ErrInvalidUsername),
		errors.Is(err, auth.ErrInvalidDisplayName),
		errors.Is(err, auth.ErrInvalidEmail),
		errors.Is(err, auth.ErrInvalidPassword):
		httpx.RespondWithError(responseWriter, http.StatusBadRequest, err.Error())
	case errors.Is(err, auth.ErrUsernameTaken):
		httpx.RespondWithError(responseWriter, http.StatusConflict, "username is already taken")
	case errors.Is(err, auth.ErrEmailTaken):
		httpx.RespondWithError(responseWriter, http.StatusConflict, "email is already in use")
	case errors.Is(err, auth.ErrAdminChangeNotAllowed):
		httpx.RespondWithError(responseWriter, http.StatusForbidden, "not allowed to change administrator access")
	case errors.Is(err, auth.ErrLastAdmin):
		httpx.RespondWithError(responseWriter, http.StatusConflict, "at least one administrator is required")
	case passwordChange && errors.Is(err, auth.ErrInvalidCredentials):
		httpx.RespondWithError(responseWriter, http.StatusForbidden, "current password is incorrect")
	case errors.Is(err, auth.ErrAccountCreationRequired):
		httpx.RespondWithError(responseWriter, http.StatusForbidden, "account creation required")
	default:
		handler.internalError(responseWriter, request, err)
	}
}
