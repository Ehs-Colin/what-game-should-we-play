// core/api.js: JSON success, error bodies, network failures, aborts, and the
// auth hooks the router registers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { DomHarness, Response, abortError } from "./dom.mjs";

const harness = new DomHarness({ route: "/import" });
harness.install();
const api = await harness.load("js/core/api.js");
// Loading the router wires the auth hooks (CSRF token, 401, 403) that apiFetch
// calls through, exactly as js/main.js does in the browser.
await harness.load("js/core/router.js");
const auth = await harness.load("js/core/auth.js");
const signedInSession = {
    authenticated: true,
    user: { id: 1, username: "testuser" },
    csrfToken: "csrf-token",
    mustCreateAccount: false,
};

function stub(response) {
    harness.fetch.reset();
    harness.fetch.route("/api/", response);
    return harness.fetch;
}

test("apiFetch resolves a JSON success response", async () => {
    const fetcher = stub({ steamUser: { steamId: "76561198000000001", name: "gabe" } });

    const response = await api.apiFetch("/api/steamusers?name=gabe", {
        headers: { Accept: "application/json" },
    });
    assert.equal(response.ok, true);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        steamUser: { steamId: "76561198000000001", name: "gabe" },
    });

    const request = fetcher.last("/api/steamusers");
    assert.equal(request.method, "GET");
    assert.equal(request.init.credentials, "same-origin");
});

test("apiFetch adds the CSRF header on writes only", async () => {
    const fetcher = stub({ ok: true });
    auth.authState.csrfToken = "csrf-from-session";

    await api.apiFetch("/api/steamuser", { method: "POST", body: "{}" });
    assert.equal(fetcher.requests.at(-1).init.headers.get("X-CSRF-Token"), "csrf-from-session");

    await api.apiFetch("/api/steamusers", { method: "GET" });
    assert.equal(fetcher.requests.at(-1).init.headers.get("X-CSRF-Token"), null);

    await api.apiFetch("/api/steamuser", { method: "POST", headers: { "X-CSRF-Token": "caller" } });
    assert.equal(fetcher.requests.at(-1).init.headers.get("X-CSRF-Token"), "csrf-from-session");

    auth.authState.csrfToken = null;
    await api.apiFetch("/api/steamuser", { method: "POST", body: "{}" });
    assert.equal(fetcher.requests.at(-1).init.headers.get("X-CSRF-Token"), null);
});

test("readError prefers the server message", async () => {
    const error = await api.readError(new Response({ error: "Steam name not found" }, { status: 404 }));
    assert.equal(error.message, "Steam name not found");
});

test("readError falls back to the status code", async () => {
    assert.equal((await api.readError(new Response("nope", { status: 503 }))).message, "Request failed (HTTP 503).");
    assert.equal(
        (await api.readError(new Response({ detail: "odd" }, { status: 400 }))).message,
        "Request failed (HTTP 400).",
    );
    assert.equal(
        (await api.readError(new Response({ error: "" }, { status: 422 }))).message,
        "Request failed (HTTP 422).",
    );
});

test("errorMessage describes a network failure", () => {
    assert.equal(api.errorMessage(new TypeError("Failed to fetch")), "Could not reach the server. Try again.");
    assert.equal(api.errorMessage(new Error("Boom")), "Boom");
    assert.equal(api.errorMessage({ name: "Other" }), "Something went wrong. Try again.");
});

test("isAbort only matches abort errors", () => {
    assert.equal(api.isAbort(abortError()), true);
    assert.equal(api.isAbort(new Error("nope")), false);
    assert.equal(api.isAbort(undefined), false);
});

test("apiFetch clears the session and redirects on 401", async () => {
    stub(new Response({}, { status: 401 }));
    auth.applyLoginResult({ user: { username: "tester" }, csrfToken: "tok" });
    harness.location.assign("/admin-panel");

    await assert.rejects(() => api.apiFetch("/api/dashboard"), /Authentication required/);
    assert.equal(auth.authState.authenticated, false);
    assert.equal(auth.authState.user, null);
    assert.equal(auth.authState.csrfToken, null);
    assert.equal(harness.location.pathname, "/login");
    assert.equal(decodeURIComponent(harness.location.search), "?next=/admin-panel");
});

test("apiFetch redirects to create-account on 403 account creation required", async () => {
    harness.location.assign("/group");
    auth.applyLoginResult({ user: { username: "default" }, csrfToken: "c", mustCreateAccount: true });
    stub(new Response({ error: "account creation required" }, { status: 403 }));

    await assert.rejects(() => api.apiFetch("/api/groups", { method: "POST", body: "{}" }), /account creation required/);
    assert.equal(harness.location.pathname, "/create-account");
});

test("apiFetch leaves an unrelated 403 to the caller", async () => {
    harness.location.assign("/import");
    auth.applyLoginResult(signedInSession);
    stub(new Response({ error: "invalid CSRF token" }, { status: 403 }));

    const response = await api.apiFetch("/api/steamuser", { method: "POST", body: "{}" });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, "invalid CSRF token");
    assert.equal(harness.location.pathname, "/import");
});

test("apiFetch rejects with an abort error when the signal fires", async () => {
    stub({ pending: true });
    const controller = new AbortController();
    const inflight = api.apiFetch("/api/import-jobs", { signal: controller.signal });
    controller.abort();

    await assert.rejects(inflight, (error) => api.isAbort(error));
    assert.equal(fetchCalls().init.signal, controller.signal);
});

test("a network rejection propagates to the caller", async () => {
    const fetcher = stub({});
    fetcher.failWith(new TypeError("Failed to fetch"));

    await assert.rejects(() => api.apiFetch("/api/dashboard"), TypeError);
    assert.equal(fetcher.requests.length, 1);
});

function fetchCalls() {
    return harness.fetch.requests.at(-1);
}
