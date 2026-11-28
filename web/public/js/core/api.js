// Fetch helpers shared by every page.

export async function readError(response) {
    try {
        const body = await response.json();
        if (body && typeof body.error === "string" && body.error !== "") {
            return new Error(body.error);
        }
    } catch {
        // Fall through to the generic message.
    }
    return new Error(`Request failed (HTTP ${response.status}).`);
}

export function errorMessage(error) {
    if (error instanceof TypeError) {
        return "Could not reach the server. Try again.";
    }
    return error.message || "Something went wrong. Try again.";
}

export function isAbort(error) {
    return error?.name === "AbortError";
}

// The login page needs apiFetch before a session exists, so this module stays
// free of local imports: the router wires the auth hooks at module load.
let authHooks = {};

export function setAuthHooks(hooks) {
    authHooks = hooks ?? {};
}

export async function apiFetch(url, options = {}) {
    const headers = new Headers(options.headers || {});
    const method = (options.method || "GET").toUpperCase();
    const csrfToken = authHooks.getCsrfToken?.();
    if (!["GET", "HEAD", "OPTIONS"].includes(method) && csrfToken) {
        headers.set("X-CSRF-Token", csrfToken);
    }

    const response = await fetch(url, {
        ...options,
        headers,
        credentials: "same-origin",
    });

    if (response.status === 401) {
        authHooks.unauthorized?.();
        throw new Error("Authentication required.");
    }

    if (response.status === 403) {
        const body = await response
            .clone()
            .json()
            .catch(() => null);
        if (body?.error === "account creation required") {
            authHooks.accountCreationRequired?.();
            throw new Error(body.error);
        }
    }

    return response;
}
