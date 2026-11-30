import { readError } from "./api.js";

export const authState = {
    loaded: false,
    authenticated: false,
    user: null,
    csrfToken: null,
    mustCreateAccount: false,
};

export async function refreshSession() {
    try {
        const response = await fetch("/api/auth/session", {
            headers: { Accept: "application/json" },
            credentials: "same-origin",
        });
        if (!response.ok) {
            throw await readError(response);
        }
        applyAuthSession(await response.json());
    } catch {
        clearAuthState();
    } finally {
        authState.loaded = true;
    }
}

export function applyAuthSession(session) {
    authState.authenticated = Boolean(session?.authenticated);
    authState.user = session?.user ?? null;
    authState.csrfToken = session?.csrfToken ?? null;
    authState.mustCreateAccount = Boolean(session?.mustCreateAccount);
}

export function applyLoginResult(result) {
    authState.loaded = true;
    authState.authenticated = true;
    authState.user = result?.user ?? null;
    authState.csrfToken = result?.csrfToken ?? null;
    authState.mustCreateAccount = Boolean(result?.mustCreateAccount);
}

export function applyAccount(account) {
    if (!authState.user || !account) {
        return;
    }
    authState.user = {
        ...authState.user,
        username: account.username,
        displayName: account.displayName,
        email: account.email,
        isAdmin: account.isAdmin,
    };
}

export function clearAuthState() {
    authState.authenticated = false;
    authState.user = null;
    authState.csrfToken = null;
    authState.mustCreateAccount = false;
}

export function authRedirectFor(routePath) {
    if (!authState.authenticated) {
        if (routePath === "/login") {
            return null;
        }
        const next = location.pathname + location.search + location.hash;
        return `/login?next=${encodeURIComponent(next)}`;
    }
    if (authState.mustCreateAccount) {
        return routePath === "/create-account" ? null : "/create-account";
    }
    if (routePath === "/login" || routePath === "/create-account") {
        return "/";
    }
    return null;
}

export function nextRouteAfterLogin() {
    const next = new URLSearchParams(location.search).get("next");
    if (!next || !next.startsWith("/") || next.startsWith("//")) {
        return "/";
    }
    return next;
}
