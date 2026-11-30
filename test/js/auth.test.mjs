// core/auth.js: session bootstrap, login application, clearing, and the two
// redirect helpers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { DomHarness, Response } from "./dom.mjs";

const harness = new DomHarness({ route: "/login" });
harness.install();
const auth = await harness.load("js/core/auth.js");

function reset(session) {
    harness.fetch.reset();
    harness.fetch.route("/api/auth/session", session);
    auth.clearAuthState();
    auth.authState.loaded = false;
    harness.location.assign("/");
}

test("authState starts empty", () => {
    assert.deepEqual(auth.authState, {
        loaded: false,
        authenticated: false,
        user: null,
        csrfToken: null,
        mustCreateAccount: false,
    });
});

test("refreshSession applies an authenticated payload", async () => {
    reset({
        authenticated: true,
        user: { id: 7, username: "testuser" },
        csrfToken: "csrf-abc",
        mustCreateAccount: false,
    });

    await auth.refreshSession();
    assert.equal(auth.authState.loaded, true);
    assert.equal(auth.authState.authenticated, true);
    assert.equal(auth.authState.user.username, "testuser");
    assert.equal(auth.authState.csrfToken, "csrf-abc");
    assert.equal(auth.authState.mustCreateAccount, false);
    assert.equal(harness.fetch.last("/api/auth/session").init.credentials, "same-origin");
});

test("refreshSession clears state when the server says no session", async () => {
    reset({ authenticated: false });
    auth.applyLoginResult({ user: { username: "stale" }, csrfToken: "stale-token" });

    await auth.refreshSession();
    assert.equal(auth.authState.authenticated, false);
    assert.equal(auth.authState.user, null);
    assert.equal(auth.authState.csrfToken, null);
    assert.equal(auth.authState.loaded, true, "a answered request still counts as loaded");
});

test("refreshSession survives a network failure", async () => {
    reset({});
    harness.fetch.failWith(new TypeError("Failed to fetch"));

    await auth.refreshSession();
    assert.equal(auth.authState.loaded, true);
    assert.equal(auth.authState.authenticated, false);
});

test("refreshSession marks a non-OK response as signed out", async () => {
    reset(new Response({ error: "nope" }, { status: 500 }));
    auth.applyLoginResult({ user: { username: "stale" }, csrfToken: "stale" });

    await auth.refreshSession();
    assert.equal(auth.authState.authenticated, false);
    assert.equal(auth.authState.user, null);
});

test("applyLoginResult accepts a login response", () => {
    auth.applyLoginResult({
        user: { id: 3, username: "default-user" },
        csrfToken: "csrf-1",
        mustCreateAccount: true,
    });
    assert.deepEqual(auth.authState, {
        loaded: true,
        authenticated: true,
        user: { id: 3, username: "default-user" },
        csrfToken: "csrf-1",
        mustCreateAccount: true,
    });
});

test("applyAccount merges profile fields into the current user", () => {
    auth.applyLoginResult({
        user: { id: 14, username: "before", displayName: null, email: null, isAdmin: true },
        csrfToken: "csrf",
    });

    auth.applyAccount({
        username: "after",
        displayName: "After Name",
        email: "after@example.com",
        isAdmin: false,
    });

    assert.deepEqual(auth.authState.user, {
        id: 14,
        username: "after",
        displayName: "After Name",
        email: "after@example.com",
        isAdmin: false,
    });
});

test("applyLoginResult tolerates a missing body", () => {
    auth.applyLoginResult(null);
    assert.equal(auth.authState.authenticated, true);
    assert.equal(auth.authState.user, null);
    assert.equal(auth.authState.csrfToken, null);
    assert.equal(auth.authState.mustCreateAccount, false);
});

test("applyAuthSession reads the session endpoint shape", () => {
    auth.applyAuthSession({
        authenticated: true,
        user: { id: 9, username: "some-player" },
        csrfToken: "csrf-9",
        mustCreateAccount: false,
    });
    assert.equal(auth.authState.user.id, 9);
    assert.equal(auth.authState.csrfToken, "csrf-9");

    auth.applyAuthSession({ authenticated: false });
    assert.equal(auth.authState.authenticated, false);
    assert.equal(auth.authState.mustCreateAccount, false);
});

test("clearAuthState keeps the loaded flag", () => {
    auth.applyLoginResult({ user: { username: "x" }, csrfToken: "y" });
    auth.clearAuthState();
    assert.equal(auth.authState.authenticated, false);
    assert.equal(auth.authState.user, null);
    assert.equal(auth.authState.csrfToken, null);
    assert.equal(auth.authState.mustCreateAccount, false);
    assert.equal(auth.authState.loaded, true);
});

test("authRedirectFor keeps anonymous users off private routes", () => {
    auth.clearAuthState();
    harness.location.assign("/user?name=gaben");

    assert.equal(auth.authRedirectFor("/login"), null);
    assert.equal(auth.authRedirectFor("/user"), "/login?next=%2Fuser%3Fname%3Dgaben");
    assert.equal(auth.authRedirectFor("/admin-panel"), "/login?next=%2Fuser%3Fname%3Dgaben");
});

test("authRedirectFor forces the default account to create one", () => {
    auth.applyLoginResult({ user: { username: "default" }, mustCreateAccount: true });
    harness.location.assign("/");

    assert.equal(auth.authRedirectFor("/create-account"), null);
    assert.equal(auth.authRedirectFor("/import"), "/create-account");
    assert.equal(auth.authRedirectFor("/login"), "/create-account");
});

test("authRedirectFor sends signed-in users away from the auth pages", () => {
    auth.applyLoginResult({ user: { username: "testuser" }, csrfToken: "c" });

    assert.equal(auth.authRedirectFor("/login"), "/");
    assert.equal(auth.authRedirectFor("/create-account"), "/");
    assert.equal(auth.authRedirectFor("/"), null);
    assert.equal(auth.authRedirectFor("/group"), null);
});

test("nextRouteAfterLogin only accepts same-origin paths", () => {
    harness.location.assign("/login?next=%2Fimport");
    assert.equal(auth.nextRouteAfterLogin(), "/import");

    harness.location.assign("/login?next=%2Fuser%3Fname%3Dgaben");
    assert.equal(auth.nextRouteAfterLogin(), "/user?name=gaben");

    for (const hostile of ["https://evil.test/steal", "//evil.test", "evil.test/path"]) {
        harness.location.assign(`/login?next=${encodeURIComponent(hostile)}`);
        assert.equal(auth.nextRouteAfterLogin(), "/", `next=${hostile}`);
    }

    harness.location.assign("/login");
    assert.equal(auth.nextRouteAfterLogin(), "/");

    harness.location.assign("/login?next=");
    assert.equal(auth.nextRouteAfterLogin(), "/");
});
