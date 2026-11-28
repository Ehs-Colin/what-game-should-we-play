// Create account page: markup lives in web/public/pages/create-account.html.
import { apiFetch, errorMessage, isAbort, readError } from "../core/api.js";
import { applyLoginResult } from "../core/auth.js";
import {
    registerPage,
    renderRoute,
    updateAuthChrome,
} from "../core/router.js";

const createAccountForm = document.querySelector("#create-account-form");
const createUsername = document.querySelector("#create-username");
const createPassword = document.querySelector("#create-password");

const createPasswordConfirm = document.querySelector(
    "#create-password-confirm",
);

const createDefaultPassword = document.querySelector(
    "#create-default-password",
);

const createAccountButton = document.querySelector("#create-account-button");
const createAccountStatus = document.querySelector("#create-account-status");

createAccountForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void createRealAccount();
});

function setCreateAccountStatus(message, state) {
    createAccountStatus.textContent = message;
    if (state) {
        createAccountStatus.dataset.state = state;
    } else {
        delete createAccountStatus.dataset.state;
    }
}

function setCreateAccountBusy(busy) {
    createUsername.disabled = busy;
    createPassword.disabled = busy;
    createPasswordConfirm.disabled = busy;
    createDefaultPassword.disabled = busy;
    createAccountButton.disabled = busy;
}

async function createRealAccount() {
    const username = createUsername.value.trim();
    const password = createPassword.value;
    const confirmation = createPasswordConfirm.value;
    const defaultPassword = createDefaultPassword.value;

    if (!username || !password || !confirmation || !defaultPassword) {
        setCreateAccountStatus("Fill in every field.", "error");
        return;
    }
    if (password !== confirmation) {
        setCreateAccountStatus("The new passwords do not match.", "error");
        createPasswordConfirm.focus();
        return;
    }

    setCreateAccountBusy(true);
    setCreateAccountStatus("Creating your account…");

    try {
        const response = await apiFetch("/api/auth/account", {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ defaultPassword, username, password }),
        });
        if (!response.ok) {
            throw await readError(response);
        }

        const body = await response.json();
        applyLoginResult(body);
        createAccountForm.reset();
        history.replaceState({}, "", "/");
        updateAuthChrome();
        renderRoute();
    } catch (error) {
        if (isAbort(error)) {
            return;
        }
        setCreateAccountStatus(errorMessage(error), "error");
    } finally {
        setCreateAccountBusy(false);
    }
}

function enterCreateAccount() {
    setCreateAccountStatus("");
}

registerPage("createAccount", { enter: enterCreateAccount });
