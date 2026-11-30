// Every page module must import against the real shell, query only nodes that
// exist, and register the lifecycle the router calls on enter and leave.
import { test } from "node:test";
import assert from "node:assert/strict";

import { Response, boot, flushMicrotasks } from "./dom.mjs";

const signedIn = {
    authenticated: true,
    user: { id: 1, username: "testuser", displayName: null, email: null, isAdmin: true },
    csrfToken: "csrf-token",
    mustCreateAccount: false,
};

const accountFixture = {
    id: 1,
    username: "testuser",
    displayName: "Test User",
    email: "test@example.com",
    isAdmin: true,
    isDefault: false,
    canEditAdmin: true,
};

let changePasswordResponse = new Response(null, { status: 204 });

const { harness, router } = await boot({
    route: "/",
    session: signedIn,
    stub: (fetcher) => {
        fetcher.route("/api/dashboard", {
            totalSteamUsers: 35,
            totalApps: 63,
            importJobs: { running: 1, queued: 2 },
        });
        fetcher.route("/api/import-jobs", { importJobs: [] });
        fetcher.route(/^\/api\/account$/, (_url, init) => {
            if (init.method === "PATCH") {
                const update = JSON.parse(init.body);
                return {
                    user: {
                        ...accountFixture,
                        ...update,
                        displayName: update.displayName.trim() || null,
                        email: update.email.trim() || null,
                        canEditAdmin: update.isAdmin && accountFixture.canEditAdmin,
                    },
                };
            }
            return { user: { ...accountFixture } };
        });
        fetcher.route("/api/account/password", () => changePasswordResponse);
        fetcher.route("/api/steamusers/by-name", (url) => ({
            steamUser: {
                steamId: "76561198000000001",
                name: "SomePlayer",
                personaName: "Some Player",
                profileUrl: "https://steamcommunity.com/id/someplayer",
                ownedAppCount: 34,
                wishlistAppCount: 27,
                wishlistPrivate: false,
                latestImport: { status: "succeeded" },
            },
            groups: [{ groupId: 1, name: "Friday Night" }],
            list: url.includes("list=wishlist") ? "wishlist" : "owned",
            page: 1,
            pageSize: 25,
            total: 34,
            totalPages: 2,
            ownedAppCount: 34,
            wishlistAppCount: 27,
            apps: Array.from({ length: 25 }, (_unused, index) => ({
                appId: 100 + index,
                name: `Game ${index}`,
                priceFinalFormatted: "$9.99",
                releaseDate: "1 Jan 2020",
                platformWindows: true,
            })),
        }));
        fetcher.route("/api/groups/by-name", (url) =>
            url.includes("Empty")
                ? { group: { groupId: 5, name: "Empty Group", memberCount: 0, unavailableMemberCount: 0 }, members: [] }
                : {
                      group: { groupId: 1, name: "Friday Night", memberCount: 2, unavailableMemberCount: 0 },
                      members: [
                          { steamId: "76561198000000001", name: "SomePlayer", ownedAppCount: 34, latestImportStatus: "succeeded" },
                          { steamId: "76561198000000008", name: "WishlistOnly", ownedAppCount: 0, latestImportStatus: null },
                      ],
                  },
        );
        fetcher.route("/api/steamusers/by-ids", {
            steamUsers: [
                { steamId: "76561198000000001", name: "SomePlayer", ownedAppCount: 34, wishlistAppCount: 27, latestImportStatus: "succeeded", hasSucceededImport: true },
                { steamId: "76561198000000008", name: "WishlistOnly", ownedAppCount: 0, wishlistAppCount: 20, latestImportStatus: "succeeded", hasSucceededImport: true },
            ],
        });
        fetcher.route("/api/common-games", {
            users: [
                { steamId: "76561198000000001", name: "SomePlayer" },
                { steamId: "76561198000000008", name: "WishlistOnly" },
            ],
            games: [
                {
                    appId: 730,
                    name: "Counter-Strike 2",
                    headerImage: "https://cdn.example/cs2.jpg",
                    totalCommonUsers: 2,
                    ownedUserCount: 1,
                    wishlistedUserCount: 1,
                    ownedSteamIds: ["76561198000000001"],
                    wishlistedSteamIds: ["76561198000000008"],
                    priceFinalFormatted: "$12.00",
                    releaseDate: "21 Aug 2012",
                    platformWindows: true,
                },
            ],
        });
    },
});

async function visit(route) {
    harness.location.assign(route);
    router.renderRoute();
    await flushMicrotasks();
}

test("the page modules only query nodes that exist in the shell", () => {
    assert.deepEqual(
        [...harness.missingSelectors],
        [],
        "a selector matched nothing in web/public/index.html or pages/*.html",
    );
});

test("the shell has one section per route, hidden until the router shows it", () => {
    const sections = harness.findAll("[data-view]");
    assert.equal(sections.length, router.ROUTES.size);
    for (const route of router.ROUTES.keys()) {
        assert.ok(harness.find(`section[data-view="${route}"]`), `section for ${route}`);
    }
    assert.equal(harness.shownViews.length, 1, "exactly one section is visible");
    assert.deepEqual(harness.shownViews, ["view-common-games"]);
});

test("the account lifecycle loads profile fields in order", async () => {
    await visit("/account");
    assert.deepEqual(harness.shownViews, ["view-account"]);
    assert.equal(harness.byId("account-username").value, "testuser");
    assert.equal(harness.byId("account-display-name").value, "Test User");
    assert.equal(harness.byId("account-email").value, "test@example.com");
    assert.equal(harness.byId("account-is-admin").checked, true);
    assert.equal(harness.byId("account-is-admin").disabled, false);
    assert.equal(harness.byId("account-admin-hint").textContent, "");
    assert.equal(harness.byId("account-status").textContent, "");
    assert.equal(harness.byId("account-form").getAttribute("aria-busy"), "false");
    assert.equal(
        harness.byId("change-password-button").parentNode,
        harness.find("#account-form .group-actions"),
        "Change Password shares the Save and Reset actions row",
    );

    const fieldOrder = harness.byId("account-form")
        .descendants()
        .filter((node) => node.id?.startsWith("account-") && node.localName === "input")
        .map((node) => node.id);
    assert.deepEqual(fieldOrder, [
        "account-username",
        "account-display-name",
        "account-email",
        "account-is-admin",
    ]);
});

test("the account form saves with CSRF and Reset reloads saved values", async () => {
    const initialGets = harness.fetch.requests.filter(
        (request) => request.method === "GET" && request.url.startsWith("/api/account"),
    ).length;
    await visit("/account?save=1");
    harness.byId("account-username").value = "renamed-user";
    harness.byId("account-display-name").value = "Renamed User";
    harness.byId("account-email").value = "renamed@example.com";
    harness.byId("account-is-admin").checked = false;
    harness.submit(harness.byId("account-form"));
    await flushMicrotasks();

    const patch = harness.fetch.last("/api/account");
    assert.equal(patch.method, "PATCH");
    assert.deepEqual(JSON.parse(patch.init.body), {
        username: "renamed-user",
        displayName: "Renamed User",
        email: "renamed@example.com",
        isAdmin: false,
    });
    assert.equal(patch.init.headers.get("X-CSRF-Token"), "csrf-token");
    assert.equal(harness.byId("account-status").textContent, "Saved.");
    assert.equal(harness.byId("account-username").value, "renamed-user");

    const auth = await harness.load("js/core/auth.js");
    assert.equal(auth.authState.user.username, "renamed-user");
    assert.equal(auth.authState.user.displayName, "Renamed User");
    assert.equal(auth.authState.user.email, "renamed@example.com");
    assert.equal(auth.authState.user.isAdmin, false);
    assert.equal(harness.byId("auth-display-name").textContent, "Renamed User");

    harness.byId("account-reset").click();
    await flushMicrotasks();
    assert.equal(harness.fetch.requests.filter(
        (request) => request.method === "GET" && request.url.startsWith("/api/account"),
    ).length, initialGets + 2, "enter and Reset made GET /api/account requests");
    assert.equal(harness.byId("account-username").value, "testuser");
    assert.equal(harness.byId("account-display-name").value, "Test User");
    assert.equal(harness.byId("account-email").value, "test@example.com");
    assert.equal(harness.byId("account-is-admin").checked, true);
    assert.equal(harness.byId("account-status").textContent, "Reset to saved values.");
});

test("the administrator control shows the correct disabled hints", async () => {
    Object.assign(accountFixture, { isAdmin: false, canEditAdmin: false });
    await visit("/account?roles=1");
    assert.equal(harness.byId("account-is-admin").checked, false);
    assert.equal(harness.byId("account-is-admin").disabled, true);
    assert.equal(
        harness.byId("account-admin-hint").textContent,
        "Only administrators can change this setting.",
    );

    Object.assign(accountFixture, { isAdmin: true, canEditAdmin: false });
    await visit("/account?reload=1");
    assert.equal(harness.byId("account-is-admin").checked, true);
    assert.equal(harness.byId("account-is-admin").disabled, true);
    assert.equal(
        harness.byId("account-admin-hint").textContent,
        "At least one other administrator is required to change this setting.",
    );
    Object.assign(accountFixture, { isAdmin: true, canEditAdmin: true });
});

test("account save errors preserve the user's edits", async () => {
    await visit("/account?error=1");
    harness.byId("account-username").value = "my-unsaved-name";
    harness.fetch.route(
        /^\/api\/account$/,
        new Response({ error: "email is already in use" }, { status: 409 }),
    );
    harness.submit(harness.byId("account-form"));
    await flushMicrotasks();
    assert.equal(harness.byId("account-status").textContent, "email is already in use");
    assert.equal(harness.byId("account-username").value, "my-unsaved-name");
});

test("account save requires a non-empty username", async () => {
    await visit("/account?required=1");
    harness.byId("account-username").value = "   ";
    const patchCount = harness.fetch.requests.filter((request) => request.method === "PATCH").length;
    harness.submit(harness.byId("account-form"));
    await flushMicrotasks();

    assert.equal(harness.byId("account-status").textContent, "Username is required.");
    assert.equal(harness.activeElement, harness.byId("account-username"));
    assert.equal(
        harness.fetch.requests.filter((request) => request.method === "PATCH").length,
        patchCount,
        "invalid username did not send a request",
    );
});

test("leaving account aborts its pending request and clears status", async () => {
    harness.fetch.route(/^\/api\/account$/, { pending: true });
    await visit("/account?pending=1");
    const pending = harness.fetch.last("/api/account");
    assert.equal(harness.byId("account-status").textContent, "Loading…");
    assert.equal(harness.byId("account-form").getAttribute("aria-busy"), "true");
    await visit("/");
    assert.equal(pending.init.signal.aborted, true);
    assert.equal(harness.byId("account-status").textContent, "");
});

test("Change Password opens the dialog and Cancel restores focus", async () => {
    await visit("/account?password-open=1");
    const trigger = harness.byId("change-password-button");
    harness.byId("change-password-current").value = "stale password";
    harness.byId("change-password-status").textContent = "stale status";
    trigger.click();

    assert.equal(harness.byId("change-password-dialog").open, true);
    assert.equal(harness.activeElement, harness.byId("change-password-current"));
    assert.equal(harness.byId("change-password-current").value, "");
    assert.equal(harness.byId("change-password-status").textContent, "");

    harness.byId("change-password-cancel").click();
    assert.equal(harness.byId("change-password-dialog").open, false);
    assert.equal(harness.activeElement, trigger);
});

test("clicking the password dialog backdrop closes it and restores focus", async () => {
    await visit("/account?password-backdrop=1");
    const trigger = harness.byId("change-password-button");
    trigger.click();
    harness.fire(harness.byId("change-password-dialog"), "click");

    assert.equal(harness.byId("change-password-dialog").open, false);
    assert.equal(harness.activeElement, trigger);
});

test("mismatched passwords are rejected without a request", async () => {
    await visit("/account?password-mismatch=1");
    harness.byId("change-password-button").click();
    harness.byId("change-password-current").value = "current-password-123";
    harness.byId("change-password-new").value = "new-password-123";
    harness.byId("change-password-confirm").value = "different-password-123";
    const requestCount = harness.fetch.requests.filter(
        (request) => request.url.startsWith("/api/account/password"),
    ).length;
    harness.submit(harness.byId("change-password-form"));
    await flushMicrotasks();

    assert.equal(
        harness.byId("change-password-status").textContent,
        "The new passwords do not match.",
    );
    assert.equal(harness.activeElement, harness.byId("change-password-confirm"));
    assert.equal(
        harness.fetch.requests.filter((request) => request.url.startsWith("/api/account/password")).length,
        requestCount,
    );

    harness.byId("change-password-new").value = "short";
    harness.byId("change-password-confirm").value = "short";
    harness.submit(harness.byId("change-password-form"));
    await flushMicrotasks();
    assert.equal(
        harness.byId("change-password-status").textContent,
        "New password must be between 12 and 128 characters.",
    );
    assert.equal(
        harness.fetch.requests.filter((request) => request.url.startsWith("/api/account/password")).length,
        requestCount,
    );
});

test("a successful password change sends CSRF and preserves the profile form", async () => {
    changePasswordResponse = new Response(null, { status: 204 });
    await visit("/account?password-success=1");
    harness.byId("account-username").value = "unsaved-profile";
    harness.byId("change-password-button").click();
    harness.byId("change-password-current").value = "current-password-123";
    harness.byId("change-password-new").value = "new-password-123";
    harness.byId("change-password-confirm").value = "new-password-123";
    harness.submit(harness.byId("change-password-form"));
    await flushMicrotasks();

    const request = harness.fetch.last("/api/account/password");
    assert.equal(request.method, "POST");
    assert.deepEqual(JSON.parse(request.init.body), {
        currentPassword: "current-password-123",
        newPassword: "new-password-123",
    });
    assert.equal(request.init.headers.get("X-CSRF-Token"), "csrf-token");
    assert.equal(harness.byId("change-password-dialog").open, false);
    assert.equal(harness.byId("account-status").textContent, "Password changed.");
    assert.equal(harness.byId("account-username").value, "unsaved-profile");
});

test("an incorrect current password keeps the dialog open", async () => {
    changePasswordResponse = new Response(
        { error: "current password is incorrect" },
        { status: 403 },
    );
    await visit("/account?password-forbidden=1");
    harness.byId("change-password-button").click();
    harness.byId("change-password-current").value = "wrong-password-123";
    harness.byId("change-password-new").value = "new-password-123";
    harness.byId("change-password-confirm").value = "new-password-123";
    harness.submit(harness.byId("change-password-form"));
    await flushMicrotasks();

    assert.equal(harness.byId("change-password-dialog").open, true);
    assert.equal(
        harness.byId("change-password-status").textContent,
        "Current password is incorrect.",
    );
    changePasswordResponse = new Response(null, { status: 204 });
});

test("leaving account closes an open password dialog", async () => {
    await visit("/account?password-leave=1");
    harness.byId("change-password-button").click();
    await visit("/");
    assert.equal(harness.byId("change-password-dialog").open, false);
});

test("the dashboard lifecycle loads and stops its refresh", async () => {
    await visit("/admin-panel");
    assert.deepEqual(harness.shownViews, ["view-dashboard"]);
    assert.ok(harness.fetch.last("/api/dashboard"), "enterDashboard fetched the metrics");
    assert.ok(harness.fetch.last("/api/import-jobs"), "enterDashboard fetched the jobs");
    assert.equal(harness.byId("metric-users").textContent, "35");
    assert.equal(harness.byId("metric-running").textContent, "1");
    assert.equal(harness.byId("metric-queued").textContent, "2");
    assert.equal(harness.byId("dashboard-metrics").getAttribute("aria-busy"), "false");
    assert.match(harness.byId("dashboard-updated").textContent, /^Updated at /);
    assert.equal(harness.byId("import-jobs-status").textContent, "No import jobs yet.");
    assert.ok(harness.clock.pending().length > 0, "the refresh was scheduled");

    await visit("/");
    assert.deepEqual(harness.clock.pending(), [], "leaveDashboard cleared the timer");
});

test("the user lifecycle reads the query and renders the profile", async () => {
    await visit("/user?name=SomePlayer&list=wishlist&page=1&pageSize=25");
    assert.deepEqual(harness.shownViews, ["view-user"]);
    assert.equal(harness.byId("user-name").value, "SomePlayer");
    assert.equal(harness.byId("tab-wishlist").getAttribute("aria-selected"), "true");
    assert.equal(harness.byId("user-summary").hidden, false);
    assert.equal(harness.byId("result-name")?.textContent ?? "", "");
    assert.match(harness.byId("user-status-badge").textContent, /Available|Out-of-Date/);
    assert.ok(
        harness.findAll("#user-summary-details .details__row").length >= 5,
        "detail rows rendered",
    );
    assert.ok(
        harness.find('#user-groups-list a[data-route="/group"]'),
        "group link rendered with buildGroupURL",
    );
    const request = harness.fetch.last("/api/steamusers/by-name");
    assert.match(request.url, /list=wishlist/);
    assert.equal(harness.findAll("#user-app-rows .app-row").length, 25);
    assert.equal(harness.byId("wishlist-tab-count").textContent, "27");

    // A request still in flight when the page is left must be aborted.
    harness.fetch.route(/by-name\?name=LatePlayer/, { pending: true });
    await visit("/user?name=LatePlayer");
    const pending = harness.fetch.last("/api/steamusers/by-name");
    await visit("/");
    assert.equal(pending.init.signal.aborted, true, "leaveUser aborted the lookup");
});

test("the group lifecycle loads members and rebuilds the member table", async () => {
    await visit("/group?name=Friday Night");
    assert.deepEqual(harness.shownViews, ["view-group"]);
    assert.equal(harness.byId("group-name").value, "Friday Night");
    assert.equal(harness.byId("group-summary").hidden, false);
    assert.equal(harness.byId("group-members").hidden, false);
    assert.equal(harness.byId("group-members-count").textContent, "2 members");
    assert.equal(harness.findAll("#group-member-rows .app-row").length, 2);
    assert.equal(
        harness.findAll("#group-member-rows button[data-group-remove-steam-id]").length,
        2,
    );
    assert.ok(harness.fetch.last("/api/groups/by-name"));

    // The member table is rebuilt from the group's own members, using the
    // shared user-row builder with an action cell.
    assert.match(harness.byId("group-members-count").textContent, /2 members/);
    assert.ok(
        harness.findAll("#group-member-rows .app-cell__name-row a[href^=\"/user?name=\"]").length >= 2,
    );

    await visit("/group?name=Empty%20Group");
    assert.equal(harness.byId("group-members-count").textContent, "No members yet.");
    assert.equal(harness.byId("group-members-panel").hidden, true);
});

test("the import lifecycle reports a lookup and stops it on leave", async () => {
    harness.fetch.route("/api/steamusers?name=pending", { pending: true });
    harness.fetch.route(/^\/api\/steamusers\?name=/, { pending: true });
    await visit("/import");
    assert.deepEqual(harness.shownViews, ["view-import"]);

    harness.byId("steam-name").value = "pending";
    harness.submit(harness.byId("lookup-form"));
    await flushMicrotasks();
    assert.equal(harness.byId("status").textContent, "Looking up “pending”…");
    assert.equal(harness.byId("steam-name").disabled, true);
    assert.equal(harness.byId("lookup-button").disabled, true);

    await visit("/user");
    assert.equal(harness.byId("status").textContent, "", "leaveImport cleared the status line");
    assert.equal(harness.byId("steam-name").disabled, false);
});

test("the common games lifecycle restores its selection from the query", async () => {
    await visit("/?steamIds=76561198000000001,76561198000000008&limit=25&submitted=1");
    assert.deepEqual(harness.shownViews, ["view-common-games"]);
    assert.equal(harness.byId("common-games-limit").value, "25");
    assert.ok(harness.fetch.last("/api/steamusers/by-ids"), "enterCommonGames restored the users");
    await flushMicrotasks();
    assert.equal(harness.byId("common-games-selected-count").textContent.trim(), "2 / 25");
    assert.equal(harness.byId("common-games-submit").disabled, false);
    assert.equal(harness.byId("common-games-selected-empty").hidden, true);
    assert.equal(harness.byId("common-games-status").textContent, "Found 1 game.");
    assert.ok(harness.fetch.last("/api/common-games"), "submitted=1 ran the search");
    assert.equal(harness.byId("common-games-results").hidden, false);
    assert.equal(harness.byId("common-games-results-count").textContent.trim(), "1 game");
    assert.equal(harness.findAll("#common-games-game-rows .app-row").length, 1);
    assert.equal(
        harness.find("#common-games-game-rows .app-cell__percent").textContent,
        "100%",
    );
    assert.equal(harness.findAll("#common-games-query-users .query-users__chip").length, 2);

    await visit("/?limit=25");
    assert.equal(harness.byId("common-games-selected-count").textContent.trim(), "0 / 25");
    assert.equal(harness.byId("common-games-submit").disabled, true);
    assert.equal(harness.byId("common-games-selected-empty").hidden, false);
});

test("the login lifecycle clears its status line", async () => {
    const auth = await harness.load("js/core/auth.js");
    auth.clearAuthState();
    auth.authState.loaded = true;

    harness.byId("login-status").textContent = "stale message";
    await visit("/login");
    assert.deepEqual(harness.shownViews, ["view-login"]);
    assert.equal(harness.byId("login-status").textContent, "", "enterLogin reset the status");
    assert.equal(harness.byId("login-username").disabled, false);
});

test("the create-account lifecycle clears its status line", async () => {
    const auth = await harness.load("js/core/auth.js");
    auth.applyLoginResult({ user: { username: "default" }, csrfToken: "c", mustCreateAccount: true });

    harness.byId("create-account-status").textContent = "stale message";
    await visit("/create-account");
    assert.deepEqual(harness.shownViews, ["view-create-account"]);
    assert.equal(harness.byId("create-account-status").textContent, "", "enterCreateAccount reset the status");
});
