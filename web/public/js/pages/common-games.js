// Find common games page: markup lives in web/public/pages/common-games.html.
import { apiFetch, errorMessage, isAbort, readError } from "../core/api.js";
import { badge, detailRow, formatCount, newElement } from "../core/dom.js";
import { registerPage, setCurrentHref } from "../core/router.js";
import {
    appPlatformsLabel,
    appPriceDetail,
    appPriceLabel,
    appReleaseLabel,
    buildAppPriceContent,
    buildAppWebsiteRow,
    countValue,
    groupStatus,
    importStatus,
    searchStat,
} from "../core/ui.js";

const MAX_COMMON_GAME_USERS = 25;
const COMMON_GAMES_LIMIT_MIN = 1;
const COMMON_GAMES_LIMIT_MAX = 100;
const COMMON_GAMES_LIMIT_DEFAULT = 10;

const commonGamesSearchForm = document.querySelector(
    "#common-games-search-form",
);

const commonGamesSearchInput = document.querySelector(
    "#common-games-search-name",
);

const commonGamesSearchButton = document.querySelector(
    "#common-games-search-button",
);

const commonGamesSearchStatus = document.querySelector(
    "#common-games-search-status",
);

const commonGamesSearchResultsPanel = document.querySelector(
    "#common-games-search-results-panel",
);

const commonGamesUserResultsSection = document.querySelector(
    "#common-games-user-results-section",
);

const commonGamesSearchResults = document.querySelector(
    "#common-games-search-results",
);

const commonGamesGroupResultsSection = document.querySelector(
    "#common-games-group-results-section",
);

const commonGamesGroupResults = document.querySelector(
    "#common-games-group-results",
);

const commonGamesSelectedPanel = document.querySelector(
    "#common-games-selected-panel",
);

const commonGamesSelectedCount = document.querySelector(
    "#common-games-selected-count",
);

const commonGamesSelectedEmpty = document.querySelector(
    "#common-games-selected-empty",
);

const commonGamesSelectedGroupsSection = document.querySelector(
    "#common-games-selected-groups-section",
);

const commonGamesSelectedGroups = document.querySelector(
    "#common-games-selected-groups",
);

const commonGamesSelectedUsersSection = document.querySelector(
    "#common-games-selected-users-section",
);

const commonGamesSelectedList = document.querySelector(
    "#common-games-selected-list",
);

const commonGamesSelectedHint = document.querySelector(
    "#common-games-selected-hint",
);

const commonGamesLimit = document.querySelector("#common-games-limit");
const commonGamesSubmit = document.querySelector("#common-games-submit");

const commonGamesSubmitHint = document.querySelector(
    "#common-games-submit-hint",
);

const commonGamesStatus = document.querySelector("#common-games-status");
const commonGamesResults = document.querySelector("#common-games-results");

const commonGamesResultsCount = document.querySelector(
    "#common-games-results-count",
);

const commonGamesQueryUsers = document.querySelector(
    "#common-games-query-users",
);

const commonGamesResultsEmpty = document.querySelector(
    "#common-games-results-empty",
);

const commonGamesTableScroll = document.querySelector(
    "#common-games-table-scroll",
);

const commonGamesGameRows = document.querySelector("#common-games-game-rows");
const commonGamesNote = document.querySelector("#common-games-note");
let commonGamesSearchToken = 0;
let commonGamesSearchController = null;
let commonGamesSearchBusy = false;
let commonGamesRequestToken = 0;
let commonGamesRequestController = null;
let commonGamesBusy = false;
let commonGamesUsersToken = 0;
let commonGamesUsersController = null;

const commonGamesState = {
    selectedUsers: new Map(),
    // Keyed by String(groupId). Groups stay listed as groups; their members
    // are expanded into distinct Steam IDs only when counting or submitting.
    selectedGroups: new Map(),
    searchUsers: [],
    searchGroups: [],
    results: null,
    submitted: false,
};

commonGamesSearchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void performCommonGamesSearch();
});

commonGamesSubmit.addEventListener("click", () => {
    void findCommonGames();
});

commonGamesLimit.addEventListener("input", () => {
    invalidateCommonGamesResults();
});

commonGamesSearchResultsPanel.addEventListener("click", (event) => {
    const userTarget = event.target.closest("button[data-add-steam-id]");
    if (userTarget) {
        const steamID = userTarget.dataset.addSteamId ?? "";
        const user = commonGamesState.searchUsers.find(
            (candidate) => String(candidate.steamId) === steamID,
        );
        if (user) {
            addCommonGamesUser(user);
        }
        return;
    }

    const groupTarget = event.target.closest("button[data-add-group-id]");
    if (groupTarget) {
        const groupID = groupTarget.dataset.addGroupId ?? "";
        const group = commonGamesState.searchGroups.find(
            (candidate) => String(candidate.groupId) === groupID,
        );
        if (group) {
            addCommonGamesGroup(group);
        }
    }
});

commonGamesSelectedPanel.addEventListener("click", (event) => {
    const userTarget = event.target.closest("button[data-remove-steam-id]");
    if (userTarget) {
        removeCommonGamesUser(userTarget.dataset.removeSteamId ?? "");
        return;
    }

    const groupTarget = event.target.closest("button[data-remove-group-id]");
    if (groupTarget) {
        removeCommonGamesGroup(groupTarget.dataset.removeGroupId ?? "");
    }
});

function enterCommonGames() {
    const parsed = parseCommonGamesQuery(location.search);

    commonGamesState.selectedUsers.clear();
    commonGamesState.selectedGroups.clear();
    commonGamesState.results = null;
    commonGamesState.submitted = parsed.submitted;
    commonGamesLimit.value = String(parsed.limit ?? COMMON_GAMES_LIMIT_DEFAULT);

    clearCommonGamesSearchResults();
    clearCommonGamesResultsView();
    renderCommonGamesSelection();
    setCommonGamesStatus("");

    if (parsed.steamIDs.length === 0 && parsed.groupIDs.length === 0) {
        commonGamesState.submitted = false;
        return;
    }
    // Individually listed users alone can't exceed the limit in a valid link,
    // and the by-ids endpoint would reject them anyway.
    if (parsed.steamIDs.length > MAX_COMMON_GAME_USERS) {
        commonGamesState.submitted = false;
        setCommonGamesStatus(
            `This shared link now includes more than ${MAX_COMMON_GAME_USERS} users.`,
            "error",
        );
        return;
    }

    void loadCommonGamesSelectionFromURL(
        parsed.steamIDs,
        parsed.groupIDs,
        commonGamesState.submitted,
    );
}

function leaveCommonGames() {
    commonGamesSearchController?.abort();
    commonGamesSearchController = null;
    commonGamesSearchToken += 1;
    if (commonGamesSearchBusy) {
        setCommonGamesSearchBusy(false);
        setCommonGamesSearchStatus("");
    }

    commonGamesUsersController?.abort();
    commonGamesUsersController = null;
    commonGamesUsersToken += 1;

    commonGamesRequestController?.abort();
    commonGamesRequestController = null;
    commonGamesRequestToken += 1;
    if (commonGamesBusy) {
        commonGamesBusy = false;
        setCommonGamesStatus("");
    }

    commonGamesResults.setAttribute("aria-busy", "false");
    syncCommonGamesControls();
}

function parseCommonGamesQuery(search) {
    const params = new URLSearchParams(search);
    return {
        steamIDs: parseCommonGamesIDList(params.get("steamIds")),
        groupIDs: parseCommonGamesIDList(params.get("groupIds")),
        limit: commonGamesLimitFromValue(params.get("limit")),
        submitted: params.get("submitted") === "1",
    };
}

// Parses a comma-separated list of positive integer IDs, dropping invalid
// entries, leading zeros and duplicates. IDs stay strings.
function parseCommonGamesIDList(raw) {
    const seen = new Set();
    const ids = [];
    for (const rawID of (raw ?? "").split(",")) {
        const value = rawID.trim();
        if (!/^\d+$/.test(value)) {
            continue;
        }
        const id = value.replace(/^0+(?=\d)/, "");
        if (id === "0" || seen.has(id)) {
            continue;
        }
        seen.add(id);
        ids.push(id);
    }
    return ids;
}

function buildCommonGamesURL() {
    const params = new URLSearchParams();
    const steamIDs = [...commonGamesState.selectedUsers.keys()];
    if (steamIDs.length > 0) {
        params.set("steamIds", steamIDs.join(","));
    }
    const groupIDs = [...commonGamesState.selectedGroups.keys()];
    if (groupIDs.length > 0) {
        params.set("groupIds", groupIDs.join(","));
    }

    const limit = parseCommonGamesLimit();
    if (limit !== null) {
        params.set("limit", String(limit));
    }
    if (commonGamesState.submitted) {
        params.set("submitted", "1");
    }

    const query = params.toString();
    return query ? `/?${query}` : "/";
}

function syncCommonGamesURL(push = false) {
    const url = buildCommonGamesURL();
    if (url === location.pathname + location.search + location.hash) {
        return;
    }

    if (push) {
        history.pushState({}, "", url);
    } else {
        history.replaceState({}, "", url);
    }
    setCurrentHref(url);
}

async function loadCommonGamesSelectionFromURL(steamIDs, groupIDs, submitted) {
    const token = ++commonGamesUsersToken;
    commonGamesUsersController?.abort();
    const controller = new AbortController();
    commonGamesUsersController = controller;

    setCommonGamesStatus(
        `Loading ${commonGamesSharedCountPhrase(
            steamIDs.length,
            groupIDs.length,
        )}…`,
    );

    const fetchJSON = async (path, notFoundMessage) => {
        const response = await apiFetch(path, {
            headers: { Accept: "application/json" },
            signal: controller.signal,
        });
        if (response.status === 404 && notFoundMessage) {
            throw new Error(notFoundMessage);
        }
        if (!response.ok) {
            throw await readError(response);
        }
        return response.json();
    };

    try {
        // Groups are live references: membership is fetched fresh, so a
        // link reflects members added or removed since it was shared.
        const [usersBody, groupsBody] = await Promise.all([
            steamIDs.length > 0
                ? fetchJSON(
                      `/api/steamusers/by-ids?steamIds=${encodeURIComponent(
                          steamIDs.join(","),
                      )}`,
                  )
                : null,
            groupIDs.length > 0
                ? fetchJSON(
                      `/api/groups/by-ids?groupIds=${encodeURIComponent(
                          groupIDs.join(","),
                      )}`,
                      "A shared group no longer exists.",
                  )
                : null,
        ]);
        if (!isCommonGamesUsersCurrent(token)) {
            return;
        }

        const users = Array.isArray(usersBody?.steamUsers)
            ? usersBody.steamUsers
            : [];
        const usersByID = new Map(
            users.map((user) => [String(user.steamId ?? ""), user]),
        );
        const groups = Array.isArray(groupsBody?.groups)
            ? groupsBody.groups
            : [];
        const groupsByID = new Map(
            groups.map((group) => [String(group.groupId ?? ""), group]),
        );

        commonGamesState.selectedUsers.clear();
        for (const steamID of steamIDs) {
            const user = usersByID.get(steamID);
            if (user?.hasSucceededImport === true) {
                commonGamesState.selectedUsers.set(steamID, user);
            }
        }
        commonGamesState.selectedGroups.clear();
        for (const groupID of groupIDs) {
            const group = groupsByID.get(groupID);
            if (group && countValue(group.unavailableMemberCount) === 0) {
                commonGamesState.selectedGroups.set(groupID, group);
            }
        }
        renderCommonGamesSelection();

        const distinctCount = commonGamesSelectedSteamIDs().size;
        if (distinctCount > MAX_COMMON_GAME_USERS) {
            setCommonGamesStatus(
                `This shared link now includes more than ${MAX_COMMON_GAME_USERS} users.`,
                "error",
            );
            return;
        }
        if (distinctCount < 2) {
            setCommonGamesStatus(
                "This shared link no longer includes enough imported users.",
                "error",
            );
            return;
        }

        const missingUsers =
            steamIDs.length - commonGamesState.selectedUsers.size;
        const missingGroups =
            groupIDs.length - commonGamesState.selectedGroups.size;
        if (missingUsers + missingGroups > 0) {
            setCommonGamesStatus(
                `${commonGamesSharedCountPhrase(missingUsers, missingGroups)} ${
                    missingUsers + missingGroups === 1 ? "is" : "are"
                } no longer available. Select at least 2 users and try again.`,
                "error",
            );
            return;
        }

        setCommonGamesStatus("");
        if (submitted) {
            await findCommonGames();
        }
    } catch (error) {
        if (isAbort(error) || !isCommonGamesUsersCurrent(token)) {
            return;
        }
        setCommonGamesStatus(errorMessage(error), "error");
    } finally {
        if (isCommonGamesUsersCurrent(token)) {
            commonGamesUsersController = null;
        }
    }
}

// "2 shared users", "1 shared group", "1 shared user and 2 shared groups".
function commonGamesSharedCountPhrase(userCount, groupCount) {
    const parts = [];
    if (userCount > 0) {
        parts.push(
            `${formatCount(userCount)} shared ${
                userCount === 1 ? "user" : "users"
            }`,
        );
    }
    if (groupCount > 0) {
        parts.push(
            `${formatCount(groupCount)} shared ${
                groupCount === 1 ? "group" : "groups"
            }`,
        );
    }
    return parts.join(" and ");
}

function isCommonGamesUsersCurrent(token) {
    return token === commonGamesUsersToken;
}

async function performCommonGamesSearch() {
    const token = ++commonGamesSearchToken;
    commonGamesSearchController?.abort();
    commonGamesSearchController = null;

    const name = commonGamesSearchInput.value.trim();
    if (!name) {
        clearCommonGamesSearchResults();
        setCommonGamesSearchStatus("Enter a user or group name.", "error");
        commonGamesSearchInput.focus();
        return;
    }

    const controller = new AbortController();
    commonGamesSearchController = controller;

    setCommonGamesSearchBusy(true);
    setCommonGamesSearchStatus(`Searching for “${name}”…`);

    const fetchJSON = async (path) => {
        const response = await apiFetch(path, {
            headers: { Accept: "application/json" },
            signal: controller.signal,
        });
        if (!response.ok) {
            throw await readError(response);
        }
        return response.json();
    };

    try {
        const query = encodeURIComponent(name);
        const [usersBody, groupsBody] = await Promise.all([
            fetchJSON(`/api/steamusers/search?name=${query}`),
            fetchJSON(`/api/groups/search?name=${query}`),
        ]);
        if (!isCommonGamesSearchCurrent(token)) {
            return;
        }

        commonGamesState.searchUsers = Array.isArray(usersBody?.steamUsers)
            ? usersBody.steamUsers
            : [];
        commonGamesState.searchGroups = Array.isArray(groupsBody?.groups)
            ? groupsBody.groups
            : [];

        if (
            commonGamesState.searchUsers.length === 0 &&
            commonGamesState.searchGroups.length === 0
        ) {
            clearCommonGamesSearchResults();
            setCommonGamesSearchStatus(`No users or groups match “${name}”.`);
            return;
        }

        renderCommonGamesSearchResults();
        setCommonGamesSearchStatus("");
    } catch (error) {
        if (isAbort(error) || !isCommonGamesSearchCurrent(token)) {
            return;
        }
        clearCommonGamesSearchResults();
        setCommonGamesSearchStatus(errorMessage(error), "error");
    } finally {
        if (isCommonGamesSearchCurrent(token)) {
            setCommonGamesSearchBusy(false);
            commonGamesSearchController = null;
        }
    }
}

function renderCommonGamesSearchResults() {
    const { searchUsers, searchGroups } = commonGamesState;

    commonGamesSearchResultsPanel.hidden =
        searchUsers.length === 0 && searchGroups.length === 0;
    commonGamesUserResultsSection.hidden = searchUsers.length === 0;
    commonGamesGroupResultsSection.hidden = searchGroups.length === 0;
    commonGamesSearchResults.replaceChildren(
        ...searchUsers.map(buildCommonGamesSearchResult),
    );
    commonGamesGroupResults.replaceChildren(
        ...searchGroups.map(buildCommonGamesGroupResult),
    );
}

function clearCommonGamesSearchResults() {
    commonGamesState.searchUsers = [];
    commonGamesState.searchGroups = [];
    renderCommonGamesSearchResults();
}

// Distinct Steam IDs covered by the selection (individual users plus group
// members), optionally including extra IDs to preview an addition.
function commonGamesSelectedSteamIDs(extra = []) {
    const ids = new Set(commonGamesState.selectedUsers.keys());
    for (const group of commonGamesState.selectedGroups.values()) {
        for (const member of commonGamesGroupMembers(group)) {
            ids.add(String(member.steamId));
        }
    }
    for (const id of extra) {
        ids.add(String(id));
    }
    return ids;
}

function commonGamesGroupMembers(group) {
    return Array.isArray(group?.members) ? group.members : [];
}

function commonGamesGroupMemberIDs(group) {
    return commonGamesGroupMembers(group).map((member) =>
        String(member.steamId ?? ""),
    );
}

function commonGamesUserStatus(user) {
    if (user.hasSucceededImport === true) {
        return { label: "Ready", tone: "succeeded" };
    }
    if (user.latestImportStatus) {
        return importStatus(user.latestImportStatus);
    }
    return { label: "Never imported", tone: "out-of-date" };
}

function buildCommonGamesSearchResult(user) {
    const item = newElement("li", "result");
    const main = newElement("div", "result__main");
    const status = commonGamesUserStatus(user);

    const heading = newElement("div", "result__heading");
    heading.append(
        newElement("p", "result__name", user.name ?? ""),
        badge(status.label, status.tone),
    );
    main.append(heading);
    main.append(
        newElement("p", "result__id", `Steam ID ${user.steamId ?? ""}`),
    );

    const stats = newElement("dl", "result__stats");
    stats.append(
        searchStat("Owned apps", formatCount(user.ownedAppCount)),
        searchStat("Wishlist apps", formatCount(user.wishlistAppCount)),
    );
    main.append(stats);

    const steamID = String(user.steamId ?? "");
    const selected = commonGamesState.selectedUsers.has(steamID);
    // A user already covered by a selected group adds nobody, so it stays
    // addable even at the limit.
    const atLimit =
        commonGamesSelectedSteamIDs([steamID]).size > MAX_COMMON_GAME_USERS;
    const available = user.hasSucceededImport === true;

    const action = newElement("button", "result__link");
    action.type = "button";
    action.dataset.addSteamId = steamID;

    if (selected) {
        action.textContent = "Added";
        action.disabled = true;
    } else if (!available) {
        action.textContent = "Unavailable";
        action.disabled = true;
        action.title = "No completed import";
    } else if (atLimit) {
        action.textContent = "Add";
        action.disabled = true;
        action.title = `Selection limit reached (${MAX_COMMON_GAME_USERS} users).`;
    } else {
        action.textContent = "Add";
    }

    item.append(main, action);

    if (!available) {
        main.append(newElement("p", "hint", "No completed import yet."));
    }

    return item;
}

function commonGamesGroupStatus(group) {
    const status = groupStatus(group);
    if (status.label === "Available") {
        return { label: "Ready", tone: "succeeded" };
    }
    return status;
}

function buildCommonGamesGroupResult(group) {
    const item = newElement("li", "result");
    const main = newElement("div", "result__main");
    const status = commonGamesGroupStatus(group);

    const heading = newElement("div", "result__heading");
    heading.append(
        newElement("p", "result__name", group.name ?? ""),
        badge(status.label, status.tone),
    );
    main.append(heading);

    const groupID = String(group.groupId ?? "");
    const selected = commonGamesState.selectedGroups.has(groupID);
    const available = countValue(group.unavailableMemberCount) === 0;
    const currentSize = commonGamesSelectedSteamIDs().size;
    const newSize = commonGamesSelectedSteamIDs(
        commonGamesGroupMemberIDs(group),
    ).size;
    const overLimit = newSize > MAX_COMMON_GAME_USERS;
    const addable = !selected && available && !overLimit;

    let meta = `Members: ${formatCount(group.memberCount)}`;
    if (addable) {
        meta += ` · adds ${formatCount(newSize - currentSize)} new`;
    }
    main.append(newElement("p", "result__id", meta));

    const action = newElement("button", "result__link");
    action.type = "button";
    action.dataset.addGroupId = groupID;

    if (selected) {
        action.textContent = "Added";
        action.disabled = true;
    } else if (!available) {
        action.textContent = "Unavailable";
        action.disabled = true;
        action.title = "A member has no completed import";
    } else if (overLimit) {
        action.textContent = "Add";
        action.disabled = true;
        action.title = `Adding this group would exceed ${MAX_COMMON_GAME_USERS} users.`;
    } else {
        action.textContent = "Add";
    }

    item.append(main, action);
    return item;
}

function addCommonGamesUser(user) {
    const steamID = String(user.steamId ?? "");
    if (
        steamID === "" ||
        user.hasSucceededImport !== true ||
        commonGamesSelectedSteamIDs([steamID]).size > MAX_COMMON_GAME_USERS ||
        commonGamesState.selectedUsers.has(steamID)
    ) {
        return;
    }

    commonGamesState.selectedUsers.set(steamID, user);
    commonGamesSelectionChanged();
}

function removeCommonGamesUser(steamID) {
    if (!commonGamesState.selectedUsers.delete(String(steamID))) {
        return;
    }

    commonGamesSelectionChanged();
}

function addCommonGamesGroup(group) {
    const groupID = String(group.groupId ?? "");
    if (
        groupID === "" ||
        countValue(group.unavailableMemberCount) > 0 ||
        commonGamesState.selectedGroups.has(groupID) ||
        commonGamesSelectedSteamIDs(commonGamesGroupMemberIDs(group)).size >
            MAX_COMMON_GAME_USERS
    ) {
        return;
    }

    commonGamesState.selectedGroups.set(groupID, group);
    commonGamesSelectionChanged();
}

function removeCommonGamesGroup(groupID) {
    if (!commonGamesState.selectedGroups.delete(String(groupID))) {
        return;
    }

    commonGamesSelectionChanged();
}

function commonGamesSelectionChanged() {
    invalidateCommonGamesResults();
    renderCommonGamesSelection();
    renderCommonGamesSearchResults();
}

function renderCommonGamesSelection() {
    const users = [...commonGamesState.selectedUsers.values()];
    const groups = [...commonGamesState.selectedGroups.values()];
    const distinctCount = commonGamesSelectedSteamIDs().size;
    const atLimit = distinctCount >= MAX_COMMON_GAME_USERS;

    commonGamesSelectedCount.textContent = `${distinctCount} / ${MAX_COMMON_GAME_USERS}`;
    commonGamesSelectedEmpty.hidden = users.length > 0 || groups.length > 0;
    commonGamesSelectedHint.hidden = !atLimit;
    commonGamesSelectedHint.textContent = atLimit
        ? `Selection limit reached (${MAX_COMMON_GAME_USERS} users).`
        : "";
    commonGamesSelectedGroupsSection.hidden = groups.length === 0;
    commonGamesSelectedGroups.replaceChildren(
        ...groups.map(buildCommonGamesSelectedGroup),
    );
    commonGamesSelectedUsersSection.hidden = users.length === 0;
    commonGamesSelectedList.replaceChildren(
        ...users.map(buildCommonGamesSelectedUser),
    );

    syncCommonGamesControls();
}

function buildCommonGamesSelectedGroup(group) {
    const item = newElement("li", "selected-user");
    const main = newElement("div", "selected-user__main");
    const memberCount = commonGamesGroupMembers(group).length;
    main.append(
        newElement("span", "selected-user__name", group.name ?? ""),
        newElement(
            "span",
            "selected-user__id",
            `${formatCount(memberCount)} ${
                memberCount === 1 ? "member" : "members"
            }`,
        ),
    );

    const remove = newElement(
        "button",
        "button--secondary selected-user__remove",
        "Remove",
    );
    remove.type = "button";
    remove.dataset.removeGroupId = String(group.groupId ?? "");
    remove.setAttribute("aria-label", `Remove group ${group.name ?? ""}`);
    item.append(main, remove);

    return item;
}

function buildCommonGamesSelectedUser(user) {
    const item = newElement("li", "selected-user");
    const main = newElement("div", "selected-user__main");
    main.append(
        newElement("span", "selected-user__name", user.name ?? ""),
        newElement("span", "selected-user__id", String(user.steamId ?? "")),
    );

    const remove = newElement(
        "button",
        "button--secondary selected-user__remove",
        "Remove",
    );
    remove.type = "button";
    remove.dataset.removeSteamId = String(user.steamId ?? "");
    remove.setAttribute("aria-label", `Remove ${user.name ?? "user"}`);
    item.append(main, remove);

    return item;
}

function syncCommonGamesControls() {
    const enoughUsers = commonGamesSelectedSteamIDs().size >= 2;

    commonGamesSubmit.disabled = !enoughUsers || commonGamesBusy;
    commonGamesLimit.disabled = commonGamesBusy;
    commonGamesSubmitHint.hidden = enoughUsers;
    commonGamesSubmitHint.textContent = enoughUsers
        ? ""
        : "Select at least 2 distinct users to continue.";
}

function parseCommonGamesLimit() {
    return commonGamesLimitFromValue(commonGamesLimit.value);
}

function commonGamesLimitFromValue(rawValue) {
    if (rawValue === null || rawValue.trim() === "") {
        return null;
    }

    const value = Number(rawValue);
    if (
        !Number.isInteger(value) ||
        value < COMMON_GAMES_LIMIT_MIN ||
        value > COMMON_GAMES_LIMIT_MAX
    ) {
        return null;
    }
    return value;
}

async function findCommonGames() {
    const usersByID = new Map();
    for (const user of commonGamesState.selectedUsers.values()) {
        const steamID = String(user.steamId ?? "");
        usersByID.set(steamID, { steamId: steamID, name: user.name ?? "" });
    }
    for (const group of commonGamesState.selectedGroups.values()) {
        for (const member of commonGamesGroupMembers(group)) {
            const steamID = String(member.steamId ?? "");
            if (!usersByID.has(steamID)) {
                usersByID.set(steamID, {
                    steamId: steamID,
                    name: member.name ?? "",
                });
            }
        }
    }

    if (usersByID.size < 2) {
        setCommonGamesStatus("Select at least 2 distinct users.", "error");
        return;
    }
    if (usersByID.size > MAX_COMMON_GAME_USERS) {
        setCommonGamesStatus(
            `Select at most ${MAX_COMMON_GAME_USERS} distinct users.`,
            "error",
        );
        return;
    }
    const users = [...usersByID.values()];

    const limit = parseCommonGamesLimit();
    if (limit === null) {
        setCommonGamesStatus("Enter a whole number from 1 to 100.", "error");
        commonGamesLimit.focus();
        return;
    }

    const alreadySubmitted = commonGamesState.submitted;
    commonGamesState.submitted = true;
    syncCommonGamesURL(!alreadySubmitted);

    const token = ++commonGamesRequestToken;
    commonGamesRequestController?.abort();
    const controller = new AbortController();
    commonGamesRequestController = controller;

    commonGamesBusy = true;
    syncCommonGamesControls();
    commonGamesState.results = null;
    clearCommonGamesResultsView();
    commonGamesResults.setAttribute("aria-busy", "true");
    setCommonGamesStatus("Finding common games…");

    try {
        const response = await apiFetch("/api/common-games", {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                steamIds: [...usersByID.keys()],
                limit,
            }),
            signal: controller.signal,
        });
        if (!isCommonGamesRequestCurrent(token)) {
            return;
        }
        if (!response.ok) {
            throw await readError(response);
        }

        const body = await response.json();
        if (!isCommonGamesRequestCurrent(token)) {
            return;
        }

        const games = Array.isArray(body?.games) ? body.games : [];
        commonGamesState.results = { games, users, limit };
        renderCommonGamesResults();

        if (games.length === 0) {
            setCommonGamesStatus("");
        } else {
            setCommonGamesStatus(
                `Found ${formatCount(games.length)} ${
                    games.length === 1 ? "game" : "games"
                }.`,
            );
        }
    } catch (error) {
        if (isAbort(error) || !isCommonGamesRequestCurrent(token)) {
            return;
        }
        clearCommonGamesResultsView();
        setCommonGamesStatus(errorMessage(error), "error");
    } finally {
        if (isCommonGamesRequestCurrent(token)) {
            commonGamesBusy = false;
            commonGamesRequestController = null;
            commonGamesResults.setAttribute("aria-busy", "false");
            syncCommonGamesControls();
        }
    }
}

function renderCommonGamesResults() {
    const results = commonGamesState.results;
    if (!results) {
        return;
    }

    const { games, users } = results;
    commonGamesResults.hidden = false;
    commonGamesQueryUsers.replaceChildren(
        ...users.map(buildCommonGamesQueryUser),
    );
    commonGamesResultsCount.textContent = `${formatCount(games.length)} ${
        games.length === 1 ? "game" : "games"
    }`;
    commonGamesResultsEmpty.hidden = games.length !== 0;
    commonGamesTableScroll.hidden = games.length === 0;
    commonGamesNote.hidden = games.length === 0;
    commonGamesGameRows.replaceChildren(
        ...games.flatMap((game, index) =>
            buildCommonGameRows(game, users, index),
        ),
    );
}

function buildCommonGamesQueryUser(user) {
    const chip = newElement("span", "query-users__chip");
    const link = newElement("a", "query-users__name", user.name ?? "");
    link.href = `/user?name=${encodeURIComponent(user.name ?? "")}`;
    link.dataset.route = "/user";
    chip.append(link);
    return chip;
}

function buildCommonGameUsers(users) {
    if (users.length === 0) {
        return newElement("span", "details__empty", "None");
    }

    const container = newElement("span", "common-game-users");
    container.append(...users.map((user) => buildCommonGamesQueryUser(user)));
    return container;
}

function commonGamesUsersForIDs(users, steamIDs) {
    const ids = new Set(
        (Array.isArray(steamIDs) ? steamIDs : []).map((id) => String(id)),
    );
    return users.filter((user) => ids.has(String(user.steamId ?? "")));
}

function commonGamesMissingUsers(users, ownedSteamIDs, wishlistedSteamIDs) {
    const present = new Set(
        [
            ...(Array.isArray(ownedSteamIDs) ? ownedSteamIDs : []),
            ...(Array.isArray(wishlistedSteamIDs) ? wishlistedSteamIDs : []),
        ].map((id) => String(id)),
    );
    return users.filter((user) => !present.has(String(user.steamId ?? "")));
}

function detailRowWithUsers(label, value, users, accessibleLabel) {
    const summary = detailRow(label, value);
    summary.classList.add("details__row--with-users");

    const userRow = newElement("div", "details__row details__row--users");
    const term = newElement("dt", "visually-hidden", accessibleLabel);
    const description = newElement("dd", "details__users");
    description.append(buildCommonGameUsers(users));
    userRow.append(term, description);
    return [summary, userRow];
}

function buildCommonGameRows(game, users, index) {
    const row = document.createElement("tr");
    row.className = "app-row";

    const userCount = users.length;
    const nameCell = newElement("td", "app-cell");
    const body = newElement("div", "app-cell__body");
    if (game.headerImage) {
        const image = newElement("img", "app-cell__image");
        image.src = game.headerImage;
        image.alt = "";
        image.loading = "lazy";
        body.append(image);
    }

    const total = countValue(game.totalCommonUsers);
    const percent = commonGamesPercent(total, userCount);
    const meta = newElement("p", "app-cell__meta");
    meta.append(
        buildCommonGamesPercentBadge(percent),
        document.createTextNode(
            ` · ${formatCount(total)} of ${formatCount(
                userCount,
            )} users own or wishlist this game`,
        ),
    );

    const info = newElement("div", "app-cell__info");
    info.append(
        newElement("span", "app-cell__name", game.name ?? "Unknown app"),
        meta,
    );
    body.append(info);
    nameCell.append(body);

    const storeCell = newElement("td", "app-store");
    const priceLabel = appPriceLabel(game);
    const storeLink = newElement("a", "app-store__link");
    storeLink.append(buildAppPriceContent(game));
    storeLink.href = `https://store.steampowered.com/app/${encodeURIComponent(game.appId)}/`;
    storeLink.target = "_blank";
    storeLink.rel = "noopener noreferrer";
    storeLink.setAttribute(
        "aria-label",
        `View ${game.name ?? "app"} on Steam (${priceLabel})`,
    );
    storeCell.append(storeLink);

    const detailsID = `common-game-details-${game.appId ?? "unknown"}-${index}`;
    const toggle = newElement("button", "button--secondary app-expand");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", detailsID);
    toggle.setAttribute("aria-label", `Show details for ${game.name ?? "app"}`);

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
    details.append(buildCommonGameDetails(game, users));
    detailsCell.append(details);
    detailsRow.append(detailsCell);

    toggle.addEventListener("click", () => {
        const expanded = toggle.getAttribute("aria-expanded") === "true";
        toggle.setAttribute("aria-expanded", String(!expanded));
        toggle.setAttribute(
            "aria-label",
            expanded
                ? `Show details for ${game.name ?? "app"}`
                : `Hide details for ${game.name ?? "app"}`,
        );
        detailsRow.hidden = expanded;
    });

    row.append(nameCell, storeCell, expandCell);

    return [row, detailsRow];
}

function buildCommonGameDetails(game, users) {
    const fragment = document.createDocumentFragment();
    const userCount = users.length;
    const ownedUsers = commonGamesUsersForIDs(users, game.ownedSteamIds);
    const wishlistedUsers = commonGamesUsersForIDs(
        users,
        game.wishlistedSteamIds,
    );
    const missingUsers = commonGamesMissingUsers(
        users,
        game.ownedSteamIds,
        game.wishlistedSteamIds,
    );

    if (game.headerImage) {
        const image = newElement(
            "img",
            "app-cell__image app-cell__image--large",
        );
        image.src = game.headerImage;
        image.alt = "";
        image.loading = "lazy";
        fragment.append(image);
    }

    if (
        typeof game.shortDescription === "string" &&
        game.shortDescription.trim() !== ""
    ) {
        fragment.append(
            newElement(
                "p",
                "app-details__description",
                game.shortDescription.trim(),
            ),
        );
    }

    const rows = newElement("dl", "details app-details__list");
    rows.append(
        detailRow("Release date", appReleaseLabel(game)),
        ...detailRowWithUsers(
            "Owned",
            `${formatCount(game.ownedCount ?? 0)} (${commonGamesPercent(
                game.ownedCount ?? 0,
                userCount,
            )}%)`,
            ownedUsers,
            "Users who own this game",
        ),
        ...detailRowWithUsers(
            "Wishlisted",
            `${formatCount(game.wishlistCount ?? 0)} (${commonGamesPercent(
                game.wishlistCount ?? 0,
                userCount,
            )}%)`,
            wishlistedUsers,
            "Users who have this game on their wishlist",
        ),
        ...detailRowWithUsers(
            "Missing",
            "",
            missingUsers,
            "Users who do not own or wishlist this game",
        ),
        detailRow("Price", appPriceDetail(game)),
        detailRow("Platforms", appPlatformsLabel(game)),
        buildAppWebsiteRow(game.website),
    );
    fragment.append(rows);

    return fragment;
}

function commonGamesPercent(count, total) {
    const numerator = Number(count);
    const denominator = Number(total);
    if (
        !Number.isFinite(numerator) ||
        !Number.isFinite(denominator) ||
        denominator <= 0
    ) {
        return 0;
    }
    return Math.round((numerator / denominator) * 100);
}

const COMMON_GAMES_PERCENT_STOPS = [
    { percent: 40, color: [220, 38, 38] }, // red
    { percent: 60, color: [249, 115, 22] }, // orange
    { percent: 80, color: [234, 179, 8] }, // yellow
    { percent: 100, color: [22, 163, 74] }, // green
];

function buildCommonGamesPercentBadge(percent) {
    const badge = newElement("span", "app-cell__percent", `${percent}%`);
    const value = Math.min(100, Math.max(0, Number(percent) || 0));
    const color = commonGamesPercentColor(value);

    badge.style.setProperty("--percent-color", formatRGBColor(color));
    badge.style.setProperty(
        "--percent-text",
        commonGamesPercentTextColor(color),
    );
    return badge;
}

function commonGamesPercentColor(percent) {
    if (percent <= 40) {
        return COMMON_GAMES_PERCENT_STOPS[0].color;
    }

    for (let index = 1; index < COMMON_GAMES_PERCENT_STOPS.length; index += 1) {
        const next = COMMON_GAMES_PERCENT_STOPS[index];
        if (percent <= next.percent) {
            const previous = COMMON_GAMES_PERCENT_STOPS[index - 1];
            const position =
                (percent - previous.percent) /
                (next.percent - previous.percent);
            return previous.color.map((channel, channelIndex) =>
                Math.round(
                    channel + (next.color[channelIndex] - channel) * position,
                ),
            );
        }
    }

    return COMMON_GAMES_PERCENT_STOPS[COMMON_GAMES_PERCENT_STOPS.length - 1]
        .color;
}

function formatRGBColor([red, green, blue]) {
    return `rgb(${red}, ${green}, ${blue})`;
}

function commonGamesPercentTextColor([red, green, blue]) {
    const luminance =
        0.2126 * linearColorChannel(red) +
        0.7152 * linearColorChannel(green) +
        0.0722 * linearColorChannel(blue);
    return luminance > 0.22 ? "#1b2430" : "#ffffff";
}

function linearColorChannel(value) {
    const channel = value / 255;
    return channel <= 0.03928
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
}

function clearCommonGamesResultsView() {
    commonGamesResults.hidden = true;
    commonGamesResultsCount.textContent = "";
    commonGamesQueryUsers.replaceChildren();
    commonGamesResultsEmpty.hidden = true;
    commonGamesTableScroll.hidden = true;
    commonGamesGameRows.replaceChildren();
    commonGamesNote.hidden = true;
}

function invalidateCommonGamesResults() {
    commonGamesRequestToken += 1;
    commonGamesRequestController?.abort();
    commonGamesRequestController = null;
    commonGamesBusy = false;
    commonGamesState.results = null;
    commonGamesState.submitted = false;
    clearCommonGamesResultsView();
    commonGamesResults.setAttribute("aria-busy", "false");
    setCommonGamesStatus("");
    syncCommonGamesControls();
    syncCommonGamesURL();
}

function setCommonGamesSearchStatus(message, state) {
    commonGamesSearchStatus.textContent = message;
    if (state) {
        commonGamesSearchStatus.dataset.state = state;
    } else {
        delete commonGamesSearchStatus.dataset.state;
    }
}

function setCommonGamesStatus(message, state) {
    commonGamesStatus.textContent = message;
    if (state) {
        commonGamesStatus.dataset.state = state;
    } else {
        delete commonGamesStatus.dataset.state;
    }
}

function setCommonGamesSearchBusy(busy) {
    commonGamesSearchBusy = busy;
    commonGamesSearchInput.disabled = busy;
    commonGamesSearchButton.disabled = busy;
}

function isCommonGamesSearchCurrent(token) {
    return token === commonGamesSearchToken;
}

function isCommonGamesRequestCurrent(token) {
    return token === commonGamesRequestToken;
}

registerPage("commonGames", {
    enter: enterCommonGames,
    leave: leaveCommonGames,
});
