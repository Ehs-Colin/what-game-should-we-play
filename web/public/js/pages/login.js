// Sign in page: markup lives in web/public/pages/login.html.
import { errorMessage, readError } from "../core/api.js";
import {
    applyLoginResult,
    authState,
    nextRouteAfterLogin,
} from "../core/auth.js";
import {
    registerPage,
    renderRoute,
    updateAuthChrome,
} from "../core/router.js";

const loginForm = document.querySelector("#login-form");
const loginUsername = document.querySelector("#login-username");
const loginPassword = document.querySelector("#login-password");
const loginButton = document.querySelector("#login-button");
const loginStatus = document.querySelector("#login-status");

loginForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void login();
});

function setLoginStatus(message, state) {
    loginStatus.textContent = message;
    if (state) {
        loginStatus.dataset.state = state;
    } else {
        delete loginStatus.dataset.state;
    }
}

function setLoginBusy(busy) {
    loginUsername.disabled = busy;
    loginPassword.disabled = busy;
    loginButton.disabled = busy;
}

async function login() {
    const username = loginUsername.value.trim();
    const password = loginPassword.value;

    if (!username || !password) {
        setLoginStatus("Enter your username and password.", "error");
        (username ? loginPassword : loginUsername).focus();
        return;
    }

    const next = nextRouteAfterLogin();
    setLoginBusy(true);
    setLoginStatus("Signing in…");

    try {
        const response = await fetch("/api/auth/login", {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
            },
            credentials: "same-origin",
            body: JSON.stringify({ username, password }),
        });

        if (response.status === 401) {
            setLoginStatus("Invalid username or password.", "error");
            return;
        }
        if (response.status === 429) {
            setLoginStatus("Too many attempts. Try again shortly.", "error");
            return;
        }
        if (!response.ok) {
            throw await readError(response);
        }

        const body = await response.json();
        applyLoginResult(body);
        loginForm.reset();

        const target = authState.mustCreateAccount ? "/create-account" : next;
        history.replaceState({}, "", target);
        updateAuthChrome();
        renderRoute();
    } catch (error) {
        setLoginStatus(errorMessage(error), "error");
    } finally {
        setLoginBusy(false);
    }
}

function enterLogin() {
    setLoginStatus("");
}

registerPage("login", { enter: enterLogin });
