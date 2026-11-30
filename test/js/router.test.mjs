// core/router.js: route table, section visibility, legacy redirects, auth
// redirects, aria-current, and the document title.
import { test } from "node:test";
import assert from "node:assert/strict";

import { boot, flushMicrotasks } from "./dom.mjs";

const signedIn = {
    authenticated: true,
    user: { id: 1, username: "testuser" },
    csrfToken: "csrf-token",
    mustCreateAccount: false,
};

const { harness, router } = await boot({
    route: "/",
    session: signedIn,
    stub: (fetcher) => {
        fetcher.route("/api/account", {
            user: {
                id: 1,
                username: "testuser",
                displayName: null,
                email: null,
                isAdmin: true,
                isDefault: false,
                canEditAdmin: false,
            },
        });
        fetcher.route("/api/auth/logout", {});
    },
});

const viewFor = {
    "/": "view-common-games",
    "/admin-panel": "view-dashboard",
    "/import": "view-import",
    "/user": "view-user",
    "/group": "view-group",
    "/account": "view-account",
    "/login": "view-login",
    "/create-account": "view-create-account",
};

async function visit(route) {
    harness.location.assign(route);
    router.renderRoute();
    await flushMicrotasks();
}

test("the route table matches the shell sections", () => {
    assert.deepEqual(
        [...router.ROUTES.entries()],
        [
            ["/", "commonGames"],
            ["/admin-panel", "dashboard"],
            ["/import", "import"],
            ["/user", "user"],
            ["/group", "group"],
            ["/account", "account"],
            ["/login", "login"],
            ["/create-account", "createAccount"],
        ],
    );
    for (const [route, page] of router.ROUTES) {
        const section = harness.find(`#${viewFor[route]}`);
        assert.ok(section, `section for ${route}`);
        assert.equal(section.getAttribute("data-view"), route);
        assert.ok(page in router.ROUTE_TITLES, `title for ${page}`);
    }
});

test("each route shows exactly its own section", async () => {
    for (const route of Object.keys(viewFor).filter((path) => path !== "/login" && path !== "/create-account")) {
        await visit(route);
        assert.deepEqual(harness.shownViews, [viewFor[route]], `visible sections at ${route}`);
        assert.equal(router.currentRoute, router.ROUTES.get(route));
    }
});

test("the active nav link is marked and the title follows the route", async () => {
    await visit("/group");
    assert.equal(
        harness.find('.site-nav a[aria-current="page"]')?.getAttribute("data-route"),
        "/group",
    );
    assert.equal(harness.document.title, "Groups · Game Picker Utility");

    await visit("/admin-panel");
    assert.equal(
        harness.find('.site-nav a[aria-current="page"]')?.getAttribute("data-route"),
        "/admin-panel",
    );
    assert.equal(harness.document.title, "Admin Panel · Game Picker Utility");

    await visit("/account");
    assert.equal(harness.document.title, "User Settings · Game Picker Utility");
});

test("normalizePath trims trailing slashes", () => {
    assert.equal(router.normalizePath("/"), "/");
    assert.equal(router.normalizePath("/import/"), "/import");
    assert.equal(router.normalizePath("/user///"), "/user");
    assert.equal(router.normalizePath("/"), "/");
});

test("trailing slashes still render the same section", async () => {
    await visit("/import/");
    assert.deepEqual(harness.shownViews, ["view-import"]);
    assert.equal(router.currentRoute, "import");
    await visit("/group///");
    assert.deepEqual(harness.shownViews, ["view-group"]);
});

test("legacy routes redirect with their query intact", async () => {
    await visit("/search?name=gaben&list=wishlist");
    assert.equal(harness.location.pathname, "/user");
    assert.match(harness.location.search, /^\?name=gaben&list=wishlist/);
    assert.deepEqual(harness.shownViews, ["view-user"]);

    await visit("/search-groups?name=Friday");
    assert.equal(harness.location.pathname, "/group");
    assert.equal(harness.location.search, "?name=Friday");
    assert.deepEqual(harness.shownViews, ["view-group"]);
});

test("unknown routes fall back to the default page", async () => {
    await visit("/no-such-page");
    assert.equal(harness.location.pathname, "/");
    assert.deepEqual(harness.shownViews, ["view-common-games"]);
    assert.equal(router.currentRoute, "commonGames");
});

test("nav clicks push a route instead of reloading", async () => {
    await visit("/");
    const before = harness.history.entries().length;
    const link = harness.find('.site-nav a[data-route="/user"]');
    link.click();
    await flushMicrotasks();

    assert.equal(harness.location.pathname, "/user");
    assert.deepEqual(harness.shownViews, ["view-user"]);
    assert.equal(harness.history.entries().length, before + 1, "a history entry was pushed");
});

test("popstate re-renders the restored route", async () => {
    harness.history.back();
    await flushMicrotasks();
    assert.equal(harness.location.pathname, "/");
    assert.deepEqual(harness.shownViews, ["view-common-games"]);

    harness.history.forward();
    await flushMicrotasks();
    assert.equal(harness.location.pathname, "/user");
    assert.deepEqual(harness.shownViews, ["view-user"]);
});

test("an open filter panel is not left behind when leaving the dashboard", async () => {
    await visit("/admin-panel");
    const panel = harness.byId("import-jobs-status-panel");
    panel.hidden = false;
    await visit("/user");
    assert.equal(panel.hidden, true, "leaveDashboard closed the panel");
});

test("the heading of the incoming section receives focus", async () => {
    await visit("/group");
    assert.equal(harness.find("#view-group h1")?.getAttribute("tabindex"), "-1");
    assert.equal(harness.find("#view-group h1"), harness.activeElement ?? harness.activeElement);
});

test("auth chrome shows the user and starts with its menu closed", async () => {
    await visit("/");
    assert.equal(harness.byId("auth-display-name").textContent, "testuser");
    assert.equal(harness.byId("auth-menu-button").hidden, false);
    assert.equal(harness.byId("auth-menu").hidden, true);
    assert.equal(harness.byId("auth-menu-button").getAttribute("aria-expanded"), "false");
    assert.equal(harness.byId("site-nav").hidden, false);
    assert.equal(harness.findAll("#logout-button").length, 1);
    assert.equal(harness.byId("logout-button").getAttribute("role"), "menuitem");
    assert.equal(harness.byId("auth-menu").contains(harness.byId("logout-button")), true);
});

test("the header label prefers a trimmed display name and falls back to username", async () => {
    const auth = await harness.load("js/core/auth.js");
    auth.applyLoginResult({
        user: { username: "testuser", displayName: "  Display Name  " },
    });
    router.updateAuthChrome();
    assert.equal(harness.byId("auth-display-name").textContent, "Display Name");

    for (const displayName of [null, "", "   "]) {
        auth.applyLoginResult({ user: { username: "testuser", displayName } });
        router.updateAuthChrome();
        assert.equal(harness.byId("auth-display-name").textContent, "testuser");
    }
});

test("the account menu toggles, closes outside, and Escape returns focus", async () => {
    await visit("/");
    const trigger = harness.byId("auth-menu-button");
    const menu = harness.byId("auth-menu");

    trigger.click();
    assert.equal(menu.hidden, false);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    harness.key("Escape");
    assert.equal(menu.hidden, true);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(harness.activeElement, trigger);

    trigger.click();
    assert.equal(menu.hidden, false);
    harness.fire(harness.find(".page"), "click");
    assert.equal(menu.hidden, true);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
});

test("User Settings navigates to account and closes the menu", async () => {
    await visit("/");
    harness.byId("auth-menu-button").click();
    harness.byId("auth-settings-link").click();
    await flushMicrotasks();

    assert.equal(harness.location.pathname, "/account");
    assert.deepEqual(harness.shownViews, ["view-account"]);
    assert.equal(harness.byId("auth-menu").hidden, true);
    assert.equal(harness.byId("auth-menu-button").getAttribute("aria-expanded"), "false");
});

test("Escape does not steal Escape from an open password dialog", async () => {
    await visit("/account");
    harness.byId("auth-menu-button").click();
    harness.byId("change-password-dialog").showModal();

    harness.key("Escape");
    assert.equal(harness.byId("auth-menu").hidden, false);
    assert.equal(harness.byId("change-password-dialog").open, true);

    harness.byId("change-password-dialog").close();
    harness.byId("auth-menu-button").click();
});

test("Sign out is a menu item and still logs out", async () => {
    await visit("/");
    harness.byId("auth-menu-button").click();
    harness.byId("logout-button").click();
    await flushMicrotasks();

    assert.equal(harness.fetch.last("/api/auth/logout").method, "POST");
    assert.equal(harness.byId("auth-menu").hidden, true);
    assert.equal(harness.byId("auth-menu-button").hidden, true);
    assert.equal(harness.location.pathname, "/login");
});

test("a default account is forced to create-account", async () => {
    const auth = await harness.load("js/core/auth.js");
    auth.applyLoginResult({ user: { username: "default" }, csrfToken: "c", mustCreateAccount: true });
    await visit("/import");
    assert.equal(harness.location.pathname, "/create-account");
    assert.deepEqual(harness.shownViews, ["view-create-account"]);
    assert.equal(harness.byId("auth-display-name").textContent, "default · Setup required");
    assert.equal(harness.byId("auth-settings-link").hidden, true);

    harness.byId("auth-menu-button").click();
    assert.equal(harness.byId("auth-menu").hidden, false);
    assert.equal(harness.byId("logout-button").hidden, false);

    await visit("/create-account");
    assert.deepEqual(harness.shownViews, ["view-create-account"]);
    assert.equal(harness.byId("auth-menu").hidden, true);
    auth.clearAuthState();
});

test("anonymous visitors are sent to login with a next target", async () => {
    const auth = await harness.load("js/core/auth.js");
    auth.clearAuthState();
    auth.authState.loaded = true;
    await visit("/group?name=Friday");

    assert.equal(harness.location.pathname, "/login");
    assert.equal(harness.location.search, "?next=%2Fgroup%3Fname%3DFriday");
    assert.equal(decodeURIComponent(harness.location.search), "?next=/group?name=Friday");
    assert.deepEqual(harness.shownViews, ["view-login"]);
    assert.equal(harness.byId("site-nav").hidden, true, "nav is hidden on the login page");
    assert.equal(harness.byId("auth-menu-button").hidden, true);
    assert.equal(harness.byId("auth-menu").hidden, true);

    // Only a default account may open create-account; anonymous is sent back.
    await visit("/create-account");
    assert.deepEqual(harness.shownViews, ["view-login"]);
    assert.equal(harness.location.pathname, "/login");

    await visit("/login");
    assert.deepEqual(harness.shownViews, ["view-login"]);
    assert.equal(harness.document.title, "Sign in · Game Picker Utility");
});

test("a signed-in visitor never stays on login or create-account", async () => {
    const auth = await harness.load("js/core/auth.js");
    auth.applyLoginResult(signedIn);
    await visit("/login?next=%2Fuser");
    assert.equal(harness.location.pathname, "/");
    assert.deepEqual(harness.shownViews, ["view-common-games"]);
});
