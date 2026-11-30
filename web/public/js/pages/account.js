// Current account settings page.
import { apiFetch, errorMessage, isAbort, readError } from "../core/api.js";
import { applyAccount } from "../core/auth.js";
import { registerPage, updateAuthChrome } from "../core/router.js";

const accountForm = document.querySelector("#account-form");
const accountUsername = document.querySelector("#account-username");
const accountDisplayName = document.querySelector("#account-display-name");
const accountEmail = document.querySelector("#account-email");
const accountIsAdmin = document.querySelector("#account-is-admin");
const accountAdminHint = document.querySelector("#account-admin-hint");
const accountSave = document.querySelector("#account-save");
const accountReset = document.querySelector("#account-reset");
const accountStatus = document.querySelector("#account-status");
const changePasswordButton = document.querySelector("#change-password-button");
const changePasswordDialog = document.querySelector("#change-password-dialog");
const changePasswordForm = document.querySelector("#change-password-form");
const changePasswordCurrent = document.querySelector("#change-password-current");
const changePasswordNew = document.querySelector("#change-password-new");
const changePasswordConfirm = document.querySelector("#change-password-confirm");
const changePasswordStatus = document.querySelector("#change-password-status");
const changePasswordSubmit = document.querySelector("#change-password-submit");
const changePasswordCancel = document.querySelector("#change-password-cancel");

let requestController = null;
let passwordRequestController = null;
let passwordBusy = false;
let canEditAdmin = false;

accountForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveAccount();
});

accountReset.addEventListener("click", () => {
    void resetAccount();
});

changePasswordButton.addEventListener("click", () => {
    clearPasswordForm();
    setPasswordStatus("");
    changePasswordDialog.showModal();
    changePasswordCurrent.focus();
});

changePasswordCancel.addEventListener("click", () => {
    changePasswordDialog.close();
});

changePasswordDialog.addEventListener("click", (event) => {
    if (event.target === changePasswordDialog) {
        changePasswordDialog.close();
    }
});

changePasswordDialog.addEventListener("close", () => {
    changePasswordButton.focus();
});

changePasswordForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void changePassword();
});

function setAccountStatus(message, state) {
    accountStatus.textContent = message;
    if (state) {
        accountStatus.dataset.state = state;
    } else {
        delete accountStatus.dataset.state;
    }
}

function setPasswordStatus(message, state) {
    changePasswordStatus.textContent = message;
    if (state) {
        changePasswordStatus.dataset.state = state;
    } else {
        delete changePasswordStatus.dataset.state;
    }
}

function clearPasswordForm() {
    changePasswordCurrent.value = "";
    changePasswordNew.value = "";
    changePasswordConfirm.value = "";
}

function setAccountBusy(busy) {
    accountForm.setAttribute("aria-busy", String(busy));
    accountUsername.disabled = busy;
    accountDisplayName.disabled = busy;
    accountEmail.disabled = busy;
    accountIsAdmin.disabled = busy || !canEditAdmin;
    accountSave.disabled = busy;
    accountReset.disabled = busy;
    changePasswordButton.disabled = busy;
}

function setPasswordBusy(busy) {
    passwordBusy = busy;
    changePasswordCurrent.disabled = busy;
    changePasswordNew.disabled = busy;
    changePasswordConfirm.disabled = busy;
    changePasswordSubmit.disabled = busy;
    changePasswordCancel.disabled = busy;
}

function populateAccount(user) {
    accountUsername.value = user.username ?? "";
    accountDisplayName.value = user.displayName ?? "";
    accountEmail.value = user.email ?? "";
    accountIsAdmin.checked = Boolean(user.isAdmin);
    canEditAdmin = Boolean(user.canEditAdmin);
    accountIsAdmin.disabled = !canEditAdmin;

    if (!user.isAdmin) {
        accountAdminHint.textContent = "Only administrators can change this setting.";
    } else if (!user.canEditAdmin) {
        accountAdminHint.textContent =
            "At least one other administrator is required to change this setting.";
    } else {
        accountAdminHint.textContent = "";
    }
}

async function fetchAccount(successMessage = "") {
    if (requestController) {
        return;
    }
    const controller = new AbortController();
    requestController = controller;
    setAccountBusy(true);
    setAccountStatus("Loading…");

    try {
        const response = await apiFetch("/api/account", {
            headers: { Accept: "application/json" },
            signal: controller.signal,
        });
        if (!response.ok) {
            throw await readError(response);
        }
        const body = await response.json();
        if (requestController !== controller) {
            return;
        }
        populateAccount(body.user);
        setAccountStatus(successMessage);
    } catch (error) {
        if (isAbort(error) || requestController !== controller) {
            return;
        }
        setAccountStatus(errorMessage(error), "error");
    } finally {
        if (requestController === controller) {
            requestController = null;
            setAccountBusy(false);
        }
    }
}

async function saveAccount() {
    if (requestController) {
        return;
    }
    if (!accountUsername.value.trim()) {
        setAccountStatus("Username is required.", "error");
        accountUsername.focus();
        return;
    }

    const controller = new AbortController();
    requestController = controller;
    setAccountBusy(true);
    setAccountStatus("Saving…");

    try {
        const response = await apiFetch("/api/account", {
            method: "PATCH",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                username: accountUsername.value,
                displayName: accountDisplayName.value,
                email: accountEmail.value,
                isAdmin: accountIsAdmin.checked,
            }),
            signal: controller.signal,
        });
        if (!response.ok) {
            throw await readError(response);
        }
        const body = await response.json();
        if (requestController !== controller) {
            return;
        }
        populateAccount(body.user);
        applyAccount(body.user);
        updateAuthChrome();
        setAccountStatus("Saved.");
    } catch (error) {
        if (isAbort(error) || requestController !== controller) {
            return;
        }
        setAccountStatus(errorMessage(error), "error");
    } finally {
        if (requestController === controller) {
            requestController = null;
            setAccountBusy(false);
        }
    }
}

async function changePassword() {
    if (passwordBusy || passwordRequestController) {
        return;
    }

    const values = [
        changePasswordCurrent.value,
        changePasswordNew.value,
        changePasswordConfirm.value,
    ];
    const missingIndex = values.findIndex((value) => value === "");
    if (missingIndex !== -1) {
        setPasswordStatus("Enter all password fields.", "error");
        [
            changePasswordCurrent,
            changePasswordNew,
            changePasswordConfirm,
        ][missingIndex].focus();
        return;
    }
    if (changePasswordNew.value !== changePasswordConfirm.value) {
        setPasswordStatus("The new passwords do not match.", "error");
        changePasswordConfirm.focus();
        return;
    }
    const passwordLength = Array.from(changePasswordNew.value).length;
    if (passwordLength < 12 || passwordLength > 128) {
        setPasswordStatus(
            "New password must be between 12 and 128 characters.",
            "error",
        );
        changePasswordNew.focus();
        return;
    }

    const controller = new AbortController();
    passwordRequestController = controller;
    setPasswordBusy(true);
    setPasswordStatus("Changing password…");

    try {
        const response = await apiFetch("/api/account/password", {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                currentPassword: changePasswordCurrent.value,
                newPassword: changePasswordNew.value,
            }),
            signal: controller.signal,
        });
        if (passwordRequestController !== controller) {
            return;
        }
        if (response.status === 403) {
            setPasswordStatus("Current password is incorrect.", "error");
            return;
        }
        if (!response.ok) {
            throw await readError(response);
        }

        changePasswordDialog.close();
        clearPasswordForm();
        setPasswordStatus("");
        setAccountStatus("Password changed.");
    } catch (error) {
        if (isAbort(error) || passwordRequestController !== controller) {
            return;
        }
        setPasswordStatus(errorMessage(error), "error");
    } finally {
        if (passwordRequestController === controller) {
            passwordRequestController = null;
            setPasswordBusy(false);
        }
    }
}

function resetAccount() {
    return fetchAccount("Reset to saved values.");
}

function enterAccount() {
    void fetchAccount();
}

function leaveAccount() {
    requestController?.abort();
    requestController = null;
    passwordRequestController?.abort();
    passwordRequestController = null;
    setAccountBusy(false);
    setPasswordBusy(false);
    if (changePasswordDialog.open) {
        changePasswordDialog.close();
    }
    setAccountStatus("");
    setPasswordStatus("");
}

registerPage("account", { enter: enterAccount, leave: leaveAccount });
