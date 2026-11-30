import { apiFetch, setAuthHooks } from "./api.js";
import { authRedirectFor, authState, clearAuthState } from "./auth.js";

export const ROUTES = new Map([
    ["/", "commonGames"],
    ["/admin-panel", "dashboard"],
    ["/import", "import"],
    ["/user", "user"],
    ["/group", "group"],
    ["/account", "account"],
    ["/login", "login"],
    ["/create-account", "createAccount"],
]);

// The standalone Search pages were merged into the combined Users and
// Groups pages. Old links keep working by redirecting, carrying the query.
export const LEGACY_ROUTE_REDIRECTS = new Map([
    ["/search", "/user"],
    ["/search-groups", "/group"],
]);

export const ROUTE_TITLES = {
    dashboard: "Admin Panel",
    import: "Import Steam User",
    user: "Users",
    group: "Groups",
    account: "User Settings",
    commonGames: "Find Common Games",
    login: "Sign in",
    createAccount: "Create Account",
};

export let currentRoute = null;
export let currentHref = null;

const viewSections = document.querySelectorAll("[data-view]");
const navLinks = document.querySelectorAll(".site-nav a[data-route]");
const siteNav = document.querySelector("#site-nav");
const authStatus = document.querySelector(".auth-status");
const authDisplayName = document.querySelector("#auth-display-name");
const authMenuButton = document.querySelector("#auth-menu-button");
const authMenu = document.querySelector("#auth-menu");
const authSettingsLink = document.querySelector("#auth-settings-link");
const logoutButton = document.querySelector("#logout-button");

const pageLifecycles = new Map();

export function registerPage(page, lifecycle) {
    pageLifecycles.set(page, lifecycle);
}

export function updateAuthChrome() {
    setAuthMenuOpen(false);
    if (authState.authenticated && authState.user) {
        const label = authState.mustCreateAccount
            ? `${authState.user.username} · Setup required`
            : authState.user.displayName?.trim() || authState.user.username;
        authDisplayName.textContent = label;
        authMenuButton.hidden = false;
        authSettingsLink.hidden = authState.mustCreateAccount;
    } else {
        authDisplayName.textContent = "";
        authMenuButton.hidden = true;
        authSettingsLink.hidden = false;
    }

    const path = normalizePath(location.pathname);
    siteNav.hidden = path === "/login" || path === "/create-account";
}

export function setAuthMenuOpen(open) {
    const isOpen = Boolean(open && authState.authenticated && authState.user);
    authMenu.hidden = !isOpen;
    authMenuButton.setAttribute("aria-expanded", String(isOpen));
}

export async function logout() {
    setAuthMenuOpen(false);
    logoutButton.disabled = true;
    try {
        await apiFetch("/api/auth/logout", {
            method: "POST",
            headers: { Accept: "application/json" },
        });
    } catch {
        // Clear local state even when the session was already gone.
    } finally {
        logoutButton.disabled = false;
    }

    clearAuthState();
    authState.loaded = true;
    history.replaceState({}, "", "/login");
    updateAuthChrome();
    renderRoute();
}

function onRouteChange(previous, next) {
    const previousPage = previous ? pageLifecycles.get(previous) : null;
    if (previousPage?.leave) {
        previousPage.leave();
    }
    const nextPage = pageLifecycles.get(next);
    if (nextPage?.enter) {
        nextPage.enter();
    }
}

export function renderRoute() {
    if (!authState.loaded) {
        return;
    }

    const path = normalizePath(location.pathname);
    const legacyRedirect = LEGACY_ROUTE_REDIRECTS.get(path);
    if (legacyRedirect !== undefined) {
        history.replaceState(
            {},
            "",
            legacyRedirect + location.search + location.hash,
        );
        renderRoute();
        return;
    }

    const routePath = ROUTES.has(path) ? path : "/";
    if (!ROUTES.has(path)) {
        history.replaceState({}, "", "/");
    }

    const redirect = authRedirectFor(routePath);
    if (redirect !== null) {
        history.replaceState({}, "", redirect);
        renderRoute();
        return;
    }

    updateAuthChrome();

    const route = ROUTES.get(routePath);
    const previous = currentRoute;
    const href = location.pathname + location.search + location.hash;
    const changed = previous !== route || currentHref !== href;
    currentRoute = route;
    currentHref = href;

    let activeSection = null;
    for (const section of viewSections) {
        const isActive = section.dataset.view === routePath;
        section.hidden = !isActive;
        if (isActive) {
            activeSection = section;
        }
    }

    for (const link of navLinks) {
        if (link.dataset.route === routePath) {
            link.setAttribute("aria-current", "page");
        } else {
            link.removeAttribute("aria-current");
        }
    }

    document.title = `${ROUTE_TITLES[route]} · Game Picker Utility`;

    if (changed) {
        onRouteChange(previous, route);
    }

    if (previous !== route) {
        activeSection?.querySelector("h1")?.focus({ preventScroll: true });
    }
}

export function normalizePath(pathname) {
    if (pathname === "/") {
        return "/";
    }
    return pathname.replace(/\/+$/, "") || "/";
}

function handleRouteClick(event) {
    if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
    ) {
        return;
    }

    const anchor = event.target.closest("a[data-route]");
    if (!anchor) {
        return;
    }

    const url = new URL(anchor.href, location.href);
    if (url.origin !== location.origin) {
        return;
    }

    event.preventDefault();

    const target = url.pathname + url.search + url.hash;
    const current = location.pathname + location.search + location.hash;
    if (target !== current) {
        history.pushState({}, "", target);
    }
    renderRoute();
}

export function startRouter() {
    document.addEventListener("click", handleRouteClick);
    window.addEventListener("popstate", renderRoute);
    authMenuButton.addEventListener("click", () => {
        setAuthMenuOpen(authMenu.hidden);
    });
    document.addEventListener("click", (event) => {
        if (!authStatus.contains(event.target)) {
            setAuthMenuOpen(false);
        }
    });
    document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || authMenu.hidden) {
            return;
        }
        if ([...document.querySelectorAll("dialog")].some((dialog) => dialog.open)) {
            return;
        }
        setAuthMenuOpen(false);
        authMenuButton.focus();
    });
    logoutButton.addEventListener("click", () => {
        void logout();
    });
}

export function setCurrentHref(href) {
    currentHref = href;
}

setAuthHooks({
    getCsrfToken: () => authState.csrfToken,
    unauthorized() {
        clearAuthState();
        authState.loaded = true;
        const next = encodeURIComponent(location.pathname + location.search);
        history.replaceState({}, "", `/login?next=${next}`);
        updateAuthChrome();
        renderRoute();
    },
    accountCreationRequired() {
        history.replaceState({}, "", "/create-account");
        updateAuthChrome();
        renderRoute();
    },
});
