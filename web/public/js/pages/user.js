// Users page: markup lives in web/public/pages/user.html.
import { apiFetch, errorMessage, isAbort, readError } from "../core/api.js";
import {
    badge,
    detailRow,
    detailRowNode,
    formatCount,
    newElement,
} from "../core/dom.js";
import {
    clampPage,
    renderPagination,
    totalPageCount,
} from "../core/pagination.js";
import { registerPage, setCurrentHref } from "../core/router.js";
import {
    SEARCH_SORT_DEFAULT_DIRECTIONS,
    appPlatformsLabel,
    appPriceDetail,
    appPriceLabel,
    appReleaseLabel,
    buildAppPriceContent,
    buildAppWebsiteRow,
    buildGroupURL,
    buildProfileURLRow,
    buildSteamUserRows,
    countValue,
    importStatus,
    searchPageSizeFromValue,
    setGroupFormStatus,
    sortSteamUsers,
} from "../core/ui.js";

const searchControls = document.querySelector("#search-controls");
const searchSort = document.querySelector("#search-sort");
const searchDirection = document.querySelector("#search-direction");
const searchWishlist = document.querySelector("#search-wishlist");
const searchReset = document.querySelector("#search-reset");
const searchStatus = document.querySelector("#search-status");
const searchToolbar = document.querySelector("#search-toolbar");
const searchCount = document.querySelector("#search-count");
const searchPageSize = document.querySelector("#search-page-size");
const searchResultsPanel = document.querySelector("#search-results-panel");
const searchResults = document.querySelector("#search-results");
const searchPagination = document.querySelector("#search-pagination");
const userForm = document.querySelector("#user-form");
const userInput = document.querySelector("#user-name");
const userSubmit = document.querySelector("#user-submit");
const userStatus = document.querySelector("#user-status");
const userSummary = document.querySelector("#user-summary");
const userStatusBadge = document.querySelector("#user-status-badge");
const userSummaryDetails = document.querySelector("#user-summary-details");
const userSummaryNotice = document.querySelector("#user-summary-notice");
const userApps = document.querySelector("#user-apps");
const tabOwned = document.querySelector("#tab-owned");
const tabWishlist = document.querySelector("#tab-wishlist");
const ownedTabCount = document.querySelector("#owned-tab-count");
const wishlistTabCount = document.querySelector("#wishlist-tab-count");
const userAppPanel = document.querySelector("#user-app-panel");
const userListCount = document.querySelector("#user-list-count");
const userPageSize = document.querySelector("#user-page-size");
const userAppRows = document.querySelector("#user-app-rows");
const userPagination = document.querySelector("#user-pagination");
const userGroups = document.querySelector("#user-groups");
const userGroupsEmpty = document.querySelector("#user-groups-empty");
const userGroupsList = document.querySelector("#user-groups-list");
const userGroupsStatus = document.querySelector("#user-groups-status");
const userGroupAddForm = document.querySelector("#user-group-add-form");
const userGroupAddInput = document.querySelector("#user-group-add-name");
const userGroupAddButton = document.querySelector("#user-group-add-button");
const userGroupAddResults = document.querySelector("#user-group-add-results");
let searchToken = 0;
let searchController = null;
let searchBusy = false;
let searchUsers = [];
let searchPage = 1;
let searchRowsPerPage = 10;
const APP_PAGE_SIZES = [25, 50, 100];
let userToken = 0;
let userController = null;

const userState = {
    name: "",
    list: "owned",
    page: 1,
    pageSize: 25,
    pages: { owned: 1, wishlist: 1 },
    data: null,
};

let userGroupSearchToken = 0;
let userGroupSearchController = null;
let userGroupSearchResults = [];

// Only one View User group add/remove runs at a time.
let userGroupsBusy = false;

searchSort.addEventListener("change", () => {
    searchDirection.value =
        SEARCH_SORT_DEFAULT_DIRECTIONS[searchSort.value] ?? "asc";
    searchPage = 1;
    renderSearchPipeline();
});

searchDirection.addEventListener("change", () => {
    searchPage = 1;
    renderSearchPipeline();
});

searchWishlist.addEventListener("change", () => {
    searchPage = 1;
    renderSearchPipeline();
});

searchPageSize.addEventListener("change", () => {
    searchRowsPerPage = searchPageSizeFromValue(searchPageSize.value);
    searchPage = 1;
    renderSearchPipeline();
});

searchReset.addEventListener("click", () => {
    resetSearchControls();
    renderSearchPipeline();
});

userForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = userInput.value.trim();
    if (!name) {
        setUserStatus("Enter a Steam name.", "error");
        userInput.focus();
        return;
    }
    userState.pages = { owned: 1, wishlist: 1 };
    setActiveTab("owned");
    pushUserURL(name, "owned", 1, userPageSizeFromValue(userPageSize.value));
});

userGroupAddForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void performUserGroupSearch();
});

userGroupAddResults.addEventListener("click", (event) => {
    const target = event.target.closest("button[data-user-group-add-id]");
    if (target) {
        void addUserToGroup(target.dataset.userGroupAddId ?? "");
    }
});

userGroupsList.addEventListener("click", (event) => {
    const target = event.target.closest("button[data-user-group-remove-id]");
    if (target) {
        void removeUserFromGroup(target.dataset.userGroupRemoveId ?? "");
    }
});

tabOwned.addEventListener("click", () => {
    selectUserList("owned");
});

tabWishlist.addEventListener("click", () => {
    selectUserList("wishlist");
});

userPageSize.addEventListener("change", () => {
    const pageSize = userPageSizeFromValue(userPageSize.value);
    userState.pages = { owned: 1, wishlist: 1 };
    if (!userState.name) {
        userState.pageSize = pageSize;
        return;
    }
    pushUserURL(userState.name, userState.list, 1, pageSize);
});

// Shows the combined Users page's search state for the given term. The term
// also arrives from loadUser when the exact by-name lookup misses.
async function performSearch(term) {
    const token = ++searchToken;
    searchController?.abort();
    const controller = new AbortController();
    searchController = controller;

    const name = String(term ?? "").trim();
    if (!name) {
        clearSearchResults();
        setSearchStatus("Enter a Steam name.", "error");
        userInput.focus();
        return;
    }

    setSearchBusy(true);
    setSearchStatus(`Searching for “${name}”…`);

    try {
        const response = await apiFetch(
            `/api/steamusers/search?name=${encodeURIComponent(name)}`,
            {
                headers: { Accept: "application/json" },
                signal: controller.signal,
            },
        );
        if (!isSearchCurrent(token)) {
            return;
        }
        if (!response.ok) {
            throw await readError(response);
        }

        const body = await response.json();
        if (!isSearchCurrent(token)) {
            return;
        }

        searchUsers = Array.isArray(body.steamUsers) ? body.steamUsers : [];
        resetSearchControls();

        if (searchUsers.length === 0) {
            clearSearchResults();
            setSearchStatus(`No users match “${name}”.`);
            return;
        }

        searchControls.hidden = false;
        setSearchStatus("");
        renderSearchPipeline();
    } catch (error) {
        if (isAbort(error) || !isSearchCurrent(token)) {
            return;
        }
        clearSearchResults();
        setSearchStatus(errorMessage(error), "error");
    } finally {
        if (isSearchCurrent(token)) {
            setSearchBusy(false);
            searchController = null;
        }
    }
}

function clearSearchResults() {
    searchUsers = [];
    searchResults.replaceChildren();
    searchResultsPanel.hidden = true;
    searchControls.hidden = true;
    searchToolbar.hidden = true;
    searchCount.textContent = "";
    searchCount.hidden = true;
    searchPagination.replaceChildren();
}

function renderSearchPipeline() {
    if (searchUsers.length === 0) {
        searchResultsPanel.hidden = true;
        searchControls.hidden = true;
        searchToolbar.hidden = true;
        searchPagination.replaceChildren();
        return;
    }

    searchControls.hidden = false;
    searchPageSize.value = String(searchRowsPerPage);
    const visible = visibleSearchUsers();
    const totalPages = totalPageCount(visible.length, searchRowsPerPage);
    searchPage = clampPage(searchPage, totalPages);
    const start = (searchPage - 1) * searchRowsPerPage;
    const pageUsers = visible.slice(start, start + searchRowsPerPage);

    searchResults.replaceChildren(
        ...pageUsers.flatMap((user, index) =>
            buildSteamUserRows(user, index, { includeGroups: true }),
        ),
    );
    searchToolbar.hidden = false;
    searchResultsPanel.hidden = visible.length === 0;
    searchCount.hidden = false;

    if (visible.length === 0) {
        searchCount.textContent = "No users match the current filters.";
        searchPagination.replaceChildren();
        return;
    }

    const hiddenCount = searchUsers.length - visible.length;
    const noun = visible.length === 1 ? "user" : "users";
    searchCount.textContent = `Page ${searchPage} of ${totalPages} · ${formatCount(
        visible.length,
    )} ${noun}`;
    if (hiddenCount > 0) {
        searchCount.textContent += ` · ${formatCount(hiddenCount)} hidden by filters`;
    }
    renderPagination(searchPagination, searchPage, totalPages, goToSearchPage);
}

function goToSearchPage(page) {
    const totalPages = totalPageCount(
        visibleSearchUsers().length,
        searchRowsPerPage,
    );
    if (
        !Number.isInteger(page) ||
        page < 1 ||
        page > totalPages ||
        page === searchPage
    ) {
        return;
    }
    searchPage = page;
    renderSearchPipeline();
}

function visibleSearchUsers() {
    return sortSteamUsers(
        searchUsers.filter(matchesSearchFilters),
        searchSort.value,
        searchDirection.value,
    );
}

function matchesSearchFilters(user) {
    const wishlist = searchWishlist.value;
    if (wishlist === "public" && user.wishlistPrivate) {
        return false;
    }
    if (wishlist === "private" && !user.wishlistPrivate) {
        return false;
    }

    return true;
}

function resetSearchControls() {
    searchSort.value = "name";
    searchDirection.value = SEARCH_SORT_DEFAULT_DIRECTIONS.name;
    searchWishlist.value = "all";
    searchPage = 1;
}

function setSearchStatus(message, state) {
    searchStatus.textContent = message;
    if (state) {
        searchStatus.dataset.state = state;
    } else {
        delete searchStatus.dataset.state;
    }
}

function setSearchBusy(busy) {
    searchBusy = busy;
    userInput.disabled = busy;
    userSubmit.disabled = busy;
}

function isSearchCurrent(token) {
    return token === searchToken;
}

function enterUser() {
    const parsed = parseUserQuery(location.search);

    userState.name = parsed.name;
    userState.list = parsed.list;
    userState.page = parsed.page;
    userState.pageSize = parsed.pageSize;
    userState.pages = { owned: 1, wishlist: 1 };
    userState.pages[parsed.list] = parsed.page;
    userState.data = null;

    userController?.abort();
    userController = null;
    userToken += 1;
    searchController?.abort();
    searchController = null;
    searchToken += 1;
    if (searchBusy) {
        setSearchBusy(false);
    }

    userInput.value = parsed.name;
    userPageSize.value = String(parsed.pageSize);
    setActiveTab(parsed.list);
    setUserLoading(false);
    clearUserPage();
    resetUserGroupSearch();

    if (!parsed.name) {
        setUserStatus("");
        return;
    }

    syncUserURL();
    void loadUser();
}

function leaveUser() {
    userController?.abort();
    userController = null;
    userToken += 1;
    resetUserGroupSearch();
    // The combined page may also have a Search Users request in flight.
    searchController?.abort();
    searchToken += 1;
    if (searchBusy) {
        setSearchBusy(false);
        setSearchStatus("");
    }
}

function parseUserQuery(search) {
    const params = new URLSearchParams(search);
    const name = (params.get("name") ?? "").trim();
    const list = params.get("list") === "wishlist" ? "wishlist" : "owned";
    const page = parsePositiveInteger(params.get("page"), 1);
    const pageSize = userPageSizeFromValue(params.get("pageSize"));

    return { name, list, page, pageSize };
}

function parsePositiveInteger(value, fallback) {
    const number = Number(value);
    return Number.isInteger(number) && number >= 1 ? number : fallback;
}

function userPageSizeFromValue(value) {
    const number = Number(value);
    return APP_PAGE_SIZES.includes(number) ? number : 25;
}

function buildUserURL(name, list, page, pageSize) {
    const query = [
        `name=${encodeURIComponent(name)}`,
        `list=${encodeURIComponent(list)}`,
        `page=${page}`,
        `pageSize=${pageSize}`,
    ];
    return `/user?${query.join("&")}`;
}

function pushUserURL(name, list, page, pageSize) {
    const url = buildUserURL(name, list, page, pageSize);
    if (url !== location.pathname + location.search + location.hash) {
        history.pushState({}, "", url);
        setCurrentHref(url);
    }

    if (name !== userState.name) {
        // A new term: hide the previous view or search results until the
        // combined lookup decides which mode to render.
        clearUserPage();
    }

    userState.name = name;
    userState.list = list;
    userState.page = page;
    userState.pageSize = pageSize;
    userState.pages[list] = page;

    userInput.value = name;
    userPageSize.value = String(pageSize);
    setActiveTab(list);
    void loadUser();
}

function syncUserURL() {
    if (!userState.name) {
        return;
    }

    const url = buildUserURL(
        userState.name,
        userState.list,
        userState.page,
        userState.pageSize,
    );
    if (url !== location.pathname + location.search + location.hash) {
        history.replaceState({}, "", url);
        setCurrentHref(url);
    }
}

function selectUserList(list) {
    if (!userState.name) {
        setActiveTab(list);
        return;
    }
    if (userState.list === list) {
        return;
    }

    const page = userState.pages[list] ?? 1;
    userState.pages[list] = page;
    pushUserURL(userState.name, list, page, userState.pageSize);
}

function goToUserPage(page) {
    if (!userState.name || page === userState.page) {
        return;
    }

    const totalPages = countValue(userState.data?.totalPages);
    if (!Number.isInteger(page) || page < 1 || page > totalPages) {
        return;
    }

    userState.pages[userState.list] = page;
    pushUserURL(userState.name, userState.list, page, userState.pageSize);
}

async function loadUser() {
    const token = ++userToken;
    userController?.abort();
    const controller = new AbortController();
    userController = controller;

    if (!userState.name) {
        setUserLoading(false);
        clearUserView();
        setUserStatus("");
        userController = null;
        return;
    }

    // Pin the term for this request so a late 404 can search for exactly
    // what was looked up.
    const name = userState.name;

    setUserLoading(true);
    setUserStatus(`Loading “${name}”…`);

    const params = new URLSearchParams({
        name,
        list: userState.list,
        page: String(userState.page),
        pageSize: String(userState.pageSize),
    });

    try {
        const response = await apiFetch(
            `/api/steamusers/by-name?${params.toString()}`,
            {
                headers: { Accept: "application/json" },
                signal: controller.signal,
            },
        );
        if (!isUserCurrent(token)) {
            return;
        }

        if (response.status === 404) {
            // Not an exact match: fall through to search results for the
            // same term.
            setUserLoading(false);
            clearUserView();
            setUserStatus("");
            void performSearch(name);
            return;
        }
        if (!response.ok) {
            throw await readError(response);
        }

        const body = await response.json();
        if (!isUserCurrent(token)) {
            return;
        }

        applyUserResponse(body);
        setUserStatus("");
    } catch (error) {
        if (isAbort(error) || !isUserCurrent(token)) {
            return;
        }
        setUserStatus(errorMessage(error), "error");
    } finally {
        if (isUserCurrent(token)) {
            setUserLoading(false);
            userController = null;
        }
    }
}

function applyUserResponse(body) {
    const user = body?.steamUser;
    if (!user) {
        throw new Error("The server did not return a Steam user.");
    }

    // View mode: never leave search results showing alongside the user.
    clearSearchResults();
    setSearchStatus("");

    userState.data = body;

    if (typeof user.name === "string" && user.name !== "") {
        userState.name = user.name;
        userInput.value = user.name;
    }
    userState.list = body.list === "wishlist" ? "wishlist" : "owned";
    userState.page = parsePositiveInteger(body.page, 1);
    userState.pageSize = userPageSizeFromValue(body.pageSize);
    userState.pages[userState.list] = userState.page;

    userPageSize.value = String(userState.pageSize);
    setActiveTab(userState.list);

    renderUserSummary(body);
    renderUserGroups(body);
    renderUserApps(body);
    syncUserURL();
}

function userGroupIDs() {
    const groups = Array.isArray(userState.data?.groups)
        ? userState.data.groups
        : [];
    return new Set(groups.map((group) => String(group.groupId ?? "")));
}

function renderUserGroups(data) {
    const groups = Array.isArray(data?.groups) ? data.groups : [];
    userGroups.hidden = false;
    userGroupsEmpty.hidden = groups.length > 0;
    userGroupsList.replaceChildren(...groups.map(buildUserGroupItem));
    renderUserGroupSearchResults();
}

function buildUserGroupItem(group) {
    const userName = userState.data?.steamUser?.name ?? "user";
    const item = newElement("li", "selected-user");
    const main = newElement("div", "selected-user__main");
    const link = newElement("a", "selected-user__name", group.name ?? "");
    link.href = buildGroupURL(group.name);
    link.dataset.route = "/group";
    main.append(link);

    const remove = newElement(
        "button",
        "button--secondary selected-user__remove",
        "Remove",
    );
    remove.type = "button";
    remove.dataset.userGroupRemoveId = String(group.groupId ?? "");
    remove.disabled = userGroupsBusy;
    remove.setAttribute(
        "aria-label",
        `Remove ${userName} from ${group.name ?? "group"}`,
    );
    item.append(main, remove);
    return item;
}

function resetUserGroupSearch() {
    userGroupSearchController?.abort();
    userGroupSearchController = null;
    userGroupSearchToken += 1;
    userGroupSearchResults = [];
    userGroupAddInput.value = "";
    userGroupAddInput.disabled = false;
    userGroupAddButton.disabled = false;
    userGroupAddResults.replaceChildren();
    setGroupFormStatus(userGroupsStatus, "");
}

async function performUserGroupSearch() {
    const token = ++userGroupSearchToken;
    userGroupSearchController?.abort();
    const controller = new AbortController();
    userGroupSearchController = controller;

    const name = userGroupAddInput.value.trim();
    if (!name) {
        userGroupSearchResults = [];
        renderUserGroupSearchResults();
        setGroupFormStatus(userGroupsStatus, "Enter a group name.", "error");
        userGroupAddInput.focus();
        return;
    }

    userGroupAddInput.disabled = true;
    userGroupAddButton.disabled = true;
    setGroupFormStatus(userGroupsStatus, `Searching for “${name}”…`);

    try {
        const response = await apiFetch(
            `/api/groups/search?name=${encodeURIComponent(name)}`,
            {
                headers: { Accept: "application/json" },
                signal: controller.signal,
            },
        );
        if (token !== userGroupSearchToken) {
            return;
        }
        if (!response.ok) {
            throw await readError(response);
        }
        const body = await response.json();
        if (token !== userGroupSearchToken) {
            return;
        }

        userGroupSearchResults = Array.isArray(body.groups) ? body.groups : [];
        renderUserGroupSearchResults();
        setGroupFormStatus(
            userGroupsStatus,
            userGroupSearchResults.length === 0
                ? `No groups match “${name}”.`
                : "",
        );
    } catch (error) {
        if (isAbort(error) || token !== userGroupSearchToken) {
            return;
        }
        userGroupSearchResults = [];
        renderUserGroupSearchResults();
        setGroupFormStatus(userGroupsStatus, errorMessage(error), "error");
    } finally {
        if (token === userGroupSearchToken) {
            userGroupAddInput.disabled = false;
            userGroupAddButton.disabled = false;
            userGroupSearchController = null;
        }
    }
}

function renderUserGroupSearchResults() {
    const memberOf = userGroupIDs();
    userGroupAddResults.replaceChildren(
        ...userGroupSearchResults.map((group) =>
            buildUserGroupSearchResult(group, memberOf),
        ),
    );
}

// Member counts and availability aren't shown: they'd go stale as soon as
// this page adds or removes the user.
function buildUserGroupSearchResult(group, memberOf) {
    const item = newElement("li", "result");
    const main = newElement("div", "result__main");
    const heading = newElement("div", "result__heading");
    heading.append(newElement("p", "result__name", group.name ?? ""));
    main.append(heading);

    const groupID = String(group.groupId ?? "");
    const member = memberOf.has(groupID);
    const action = newElement(
        "button",
        "result__link",
        member ? "Added" : "Add",
    );
    action.type = "button";
    action.dataset.userGroupAddId = groupID;
    action.disabled = member || userGroupsBusy;
    if (!member) {
        action.setAttribute(
            "aria-label",
            `Add ${userState.data?.steamUser?.name ?? "user"} to ${
                group.name ?? "group"
            }`,
        );
    }

    item.append(main, action);
    return item;
}

function setUserGroupsBusy(busy) {
    userGroupsBusy = busy;
    for (const button of userGroupsList.querySelectorAll(
        "button[data-user-group-remove-id]",
    )) {
        button.disabled = busy;
    }
    renderUserGroupSearchResults();
}

async function addUserToGroup(groupID) {
    const user = userState.data?.steamUser;
    const group = userGroupSearchResults.find(
        (candidate) => String(candidate.groupId ?? "") === groupID,
    );
    if (userGroupsBusy || !user || !group || userGroupIDs().has(groupID)) {
        return;
    }

    await mutateUserGroup(
        "PUT",
        group,
        user,
        `Adding “${user.name}” to “${group.name}”…`,
        `Added “${user.name}” to “${group.name}”.`,
    );
}

async function removeUserFromGroup(groupID) {
    const user = userState.data?.steamUser;
    const group = (userState.data?.groups ?? []).find(
        (candidate) => String(candidate.groupId ?? "") === groupID,
    );
    if (userGroupsBusy || !user || !group) {
        return;
    }

    await mutateUserGroup(
        "DELETE",
        group,
        user,
        `Removing “${user.name}” from “${group.name}”…`,
        `Removed “${user.name}” from “${group.name}”.`,
    );
}

// Applies a membership change, then reloads the user view. The Apps tab,
// page and page size live in the URL, so the reload keeps them.
async function mutateUserGroup(
    method,
    group,
    user,
    pendingMessage,
    doneMessage,
) {
    setUserGroupsBusy(true);
    setGroupFormStatus(userGroupsStatus, pendingMessage);
    try {
        const response = await apiFetch(
            `/api/groups/${encodeURIComponent(group.groupId)}/members/${encodeURIComponent(user.steamId)}`,
            { method },
        );
        if (!response.ok) {
            throw await readError(response);
        }
        await loadUser();
        // Another user may have been opened while this was in flight.
        if (
            String(userState.data?.steamUser?.steamId ?? "") ===
            String(user.steamId)
        ) {
            setGroupFormStatus(userGroupsStatus, doneMessage);
        } else {
            setGroupFormStatus(userGroupsStatus, "");
        }
    } catch (error) {
        setGroupFormStatus(userGroupsStatus, errorMessage(error), "error");
    } finally {
        setUserGroupsBusy(false);
    }
}

function renderUserSummary(data) {
    const user = data.steamUser;
    const latest = data.latestImport ?? null;

    userSummary.hidden = false;
    const status = importStatus(latest?.status ?? null);
    userStatusBadge.textContent = status.label;
    userStatusBadge.dataset.status = status.tone;

    const rows = [];

    // Show the Steam avatar above the name, the same way Search Users shows
    // it in each result row. Users without profile data have no avatar.
    const avatar = user.avatarMedium || user.avatarFull || user.avatar;
    if (avatar) {
        const image = newElement("img", "user-summary__avatar");
        image.src = avatar;
        image.alt = "";
        image.loading = "lazy";
        const avatarValue = newElement("dd");
        avatarValue.append(image);
        const avatarRow = newElement(
            "div",
            "details__row details__row--avatar",
        );
        avatarRow.append(
            newElement("dt", "visually-hidden", "Avatar"),
            avatarValue,
        );
        rows.push(avatarRow);
    }

    rows.push(
        detailRowNode("Steam name", steamNameNode(user)),
        // Steam IDs exceed JavaScript's safe integer range, so keep them as text.
        detailRow(
            "Steam ID",
            user.steamId === null || user.steamId === undefined
                ? ""
                : String(user.steamId),
        ),
        detailRow("Personaname", user.personaName || "—"),
        buildProfileURLRow(user.profileUrl),
        detailRowNode(
            "Wishlist privacy",
            badge(
                user.wishlistPrivate ? "Private" : "Public",
                user.wishlistPrivate ? "private" : "public",
            ),
        ),
        detailRow("Owned apps", formatCount(data.ownedAppCount ?? 0)),
        detailRow("Wishlist apps", formatCount(data.wishlistAppCount ?? 0)),
    );

    if (latest?.error) {
        rows.push(detailRow("Import error", latest.error));
    }

    userSummaryDetails.replaceChildren(...rows);

    if (user.wishlistPrivate) {
        userSummaryNotice.textContent =
            "This user's wishlist is private; imported wishlist data may be incomplete.";
        userSummaryNotice.hidden = false;
    } else {
        userSummaryNotice.textContent = "";
        userSummaryNotice.hidden = true;
    }
}

// steamNameNode shows the stored handle, with a quiet badge for users whose
// name is a custom label rather than a real Steam vanity.
function steamNameNode(user) {
    const node = newElement("span");
    node.append(user.name ?? "");
    if (user.customUsername) {
        node.append(document.createTextNode(" "), badge("Custom name", "none"));
    }
    return node;
}

function renderUserApps(data) {
    const list = data.list === "wishlist" ? "wishlist" : "owned";
    const apps = Array.isArray(data.apps) ? data.apps : [];
    const total = countValue(data.total);
    const page = parsePositiveInteger(data.page, 1);
    const totalPages = countValue(data.totalPages);

    userApps.hidden = false;
    ownedTabCount.textContent = formatCount(data.ownedAppCount ?? 0);
    wishlistTabCount.textContent = formatCount(data.wishlistAppCount ?? 0);

    if (total === 0) {
        userListCount.textContent =
            list === "wishlist" ? "No wishlist apps." : "No owned apps.";
    } else {
        const noun = total === 1 ? "app" : "apps";
        userListCount.textContent = `Page ${page} of ${totalPages} · ${formatCount(
            total,
        )} ${list} ${noun}`;
    }

    userAppRows.replaceChildren(
        ...apps.flatMap((app, index) => buildUserAppRows(app, index)),
    );
    renderUserPagination(data);
}

function buildUserAppRows(app, index) {
    const row = document.createElement("tr");
    row.className = "app-row";

    const nameCell = newElement("td", "app-cell");
    const body = newElement("div", "app-cell__body");
    if (app.headerImage) {
        const image = newElement("img", "app-cell__image");
        image.src = app.headerImage;
        image.alt = "";
        image.loading = "lazy";
        body.append(image);
    }
    const info = newElement("div", "app-cell__info");
    info.append(
        newElement("span", "app-cell__name", app.name ?? "Unknown app"),
    );

    const releaseLabel = appReleaseLabel(app);
    if (releaseLabel !== "—") {
        info.append(newElement("p", "app-cell__meta", releaseLabel));
    }

    body.append(info);
    nameCell.append(body);

    const storeCell = newElement("td", "app-store");

    const priceLabel = appPriceLabel(app);
    const storeLink = newElement("a", "app-store__link");
    storeLink.append(buildAppPriceContent(app));
    storeLink.href = `https://store.steampowered.com/app/${encodeURIComponent(app.appId)}/`;
    storeLink.target = "_blank";
    storeLink.rel = "noopener noreferrer";
    storeLink.setAttribute(
        "aria-label",
        `View ${app.name ?? "app"} on Steam (${priceLabel})`,
    );
    storeCell.append(storeLink);

    const detailsID = `user-app-details-${app.appId ?? "unknown"}-${index}`;
    const toggle = newElement("button", "button--secondary app-expand");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", detailsID);
    toggle.setAttribute("aria-label", `Show details for ${app.name ?? "app"}`);

    const chevron = newElement("span", "app-expand__chevron");
    chevron.setAttribute("aria-hidden", "true");
    toggle.append(chevron);

    const expandCell = newElement("td", "app-expand-cell");
    expandCell.append(toggle);

    const detailsRow = document.createElement("tr");
    detailsRow.className = "app-details-row";
    detailsRow.hidden = true;

    const detailsCell = newElement("td", "app-details-cell");
    detailsCell.colSpan = 3;

    const details = newElement("div", "app-details");
    details.id = detailsID;
    details.append(buildUserAppDetails(app));
    detailsCell.append(details);
    detailsRow.append(detailsCell);

    toggle.addEventListener("click", () => {
        const expanded = toggle.getAttribute("aria-expanded") === "true";
        toggle.setAttribute("aria-expanded", String(!expanded));
        toggle.setAttribute(
            "aria-label",
            expanded
                ? `Show details for ${app.name ?? "app"}`
                : `Hide details for ${app.name ?? "app"}`,
        );
        detailsRow.hidden = expanded;
    });

    row.append(nameCell, storeCell, expandCell);

    return [row, detailsRow];
}

function buildUserAppDetails(app) {
    const fragment = document.createDocumentFragment();

    if (app.headerImage) {
        const image = newElement(
            "img",
            "app-cell__image app-cell__image--large",
        );
        image.src = app.headerImage;
        image.alt = "";
        image.loading = "lazy";
        fragment.append(image);
    }

    if (
        typeof app.shortDescription === "string" &&
        app.shortDescription.trim() !== ""
    ) {
        fragment.append(
            newElement(
                "p",
                "app-details__description",
                app.shortDescription.trim(),
            ),
        );
    }

    const rows = newElement("dl", "details app-details__list");
    rows.append(
        detailRow("Release date", appReleaseLabel(app)),
        detailRow("Price", appPriceDetail(app)),
        detailRow("Platforms", appPlatformsLabel(app)),
        buildAppWebsiteRow(app.website),
    );
    fragment.append(rows);

    return fragment;
}

function renderUserPagination(data) {
    const current = parsePositiveInteger(data.page, 1);
    const totalPages = countValue(data.totalPages);
    renderPagination(userPagination, current, totalPages, goToUserPage);
}

function setActiveTab(list) {
    const wishlist = list === "wishlist";
    tabOwned.setAttribute("aria-selected", String(!wishlist));
    tabWishlist.setAttribute("aria-selected", String(wishlist));
    userAppPanel.setAttribute(
        "aria-labelledby",
        wishlist ? "tab-wishlist" : "tab-owned",
    );
}

function clearUserView() {
    userState.data = null;
    userSummary.hidden = true;
    userGroups.hidden = true;
    userGroupsList.replaceChildren();
    userApps.hidden = true;
    userSummaryDetails.replaceChildren();
    userSummaryNotice.textContent = "";
    userSummaryNotice.hidden = true;
    ownedTabCount.textContent = "0";
    wishlistTabCount.textContent = "0";
    userListCount.textContent = "";
    userAppRows.replaceChildren();
    userPagination.replaceChildren();
}

function setUserLoading(loading) {
    userSummary.setAttribute("aria-busy", String(loading));
    userGroups.setAttribute("aria-busy", String(loading));
    userApps.setAttribute("aria-busy", String(loading));
}

// The combined page shows either the user view or search results, never
// both. This hides both states while a new lookup is pending.
function clearUserPage() {
    clearUserView();
    clearSearchResults();
    setUserStatus("");
    setSearchStatus("");
}

function setUserStatus(message, state) {
    userStatus.replaceChildren();
    userStatus.textContent = message;
    if (state) {
        userStatus.dataset.state = state;
    } else {
        delete userStatus.dataset.state;
    }
}

function isUserCurrent(token) {
    return token === userToken;
}

registerPage("user", { enter: enterUser, leave: leaveUser });
