// Groups page: markup lives in web/public/pages/group.html.
import { apiFetch, errorMessage, isAbort, readError } from "../core/api.js";
import { badge, detailRow, formatCount, newElement } from "../core/dom.js";
import {
    clampPage,
    renderPagination,
    totalPageCount,
} from "../core/pagination.js";
import { registerPage, setCurrentHref } from "../core/router.js";
import {
    SEARCH_SORT_DEFAULT_DIRECTIONS,
    buildExpandToggle,
    buildGroupURL,
    buildSteamUserRows,
    compareSearchNames,
    countValue,
    groupStatus,
    importStatus,
    searchPageSizeFromValue,
    setGroupFormStatus,
    sortSteamUsers,
} from "../core/ui.js";

const searchGroupsControls = document.querySelector("#search-groups-controls");
const searchGroupsSort = document.querySelector("#search-groups-sort");

const searchGroupsDirection = document.querySelector(
    "#search-groups-direction",
);

const searchGroupsReset = document.querySelector("#search-groups-reset");
const searchGroupsStatus = document.querySelector("#search-groups-status");
const searchGroupsToolbar = document.querySelector("#search-groups-toolbar");
const searchGroupsCount = document.querySelector("#search-groups-count");
const searchGroupsPageSize = document.querySelector("#search-groups-page-size");

const searchGroupsResultsPanel = document.querySelector(
    "#search-groups-results-panel",
);

const searchGroupsResults = document.querySelector("#search-groups-results");

const searchGroupsPagination = document.querySelector(
    "#search-groups-pagination",
);

const groupForm = document.querySelector("#group-form");
const groupInput = document.querySelector("#group-name");
const groupSubmit = document.querySelector("#group-submit");
const groupStatusLine = document.querySelector("#group-status");
const groupSummary = document.querySelector("#group-summary");
const groupStatusBadge = document.querySelector("#group-status-badge");
const groupSummaryDetails = document.querySelector("#group-summary-details");
const groupMembers = document.querySelector("#group-members");
const groupMembersControls = document.querySelector("#group-members-controls");
const groupMembersSort = document.querySelector("#group-members-sort");

const groupMembersDirection = document.querySelector(
    "#group-members-direction",
);

const groupMembersCount = document.querySelector("#group-members-count");
const groupMembersPanel = document.querySelector("#group-members-panel");
const groupMemberRows = document.querySelector("#group-member-rows");
const createGroupButton = document.querySelector("#create-group-button");
const createGroupDialog = document.querySelector("#create-group-dialog");
const groupCreateForm = document.querySelector("#group-create-form");
const groupCreateInput = document.querySelector("#group-create-name");
const groupCreateButton = document.querySelector("#group-create-button");
const groupCreateCancel = document.querySelector("#group-create-cancel");
const groupCreateStatus = document.querySelector("#group-create-status");
const groupRenameButton = document.querySelector("#group-rename-button");
const groupDeleteButton = document.querySelector("#group-delete-button");
const groupRenameForm = document.querySelector("#group-rename-form");
const groupRenameInput = document.querySelector("#group-rename-name");
const groupRenameSave = document.querySelector("#group-rename-save");
const groupRenameCancel = document.querySelector("#group-rename-cancel");
const groupRenameStatus = document.querySelector("#group-rename-status");
const groupAddMembers = document.querySelector("#group-add-members");
const groupAddForm = document.querySelector("#group-add-form");
const groupAddInput = document.querySelector("#group-add-name");
const groupAddButton = document.querySelector("#group-add-button");
const groupAddStatus = document.querySelector("#group-add-status");
const groupAddResults = document.querySelector("#group-add-results");
let searchGroupsToken = 0;
let searchGroupsController = null;
let searchGroupsBusy = false;
let searchGroups = [];
let searchGroupsPage = 1;
let searchGroupsRowsPerPage = 10;

const GROUP_SORT_DEFAULT_DIRECTIONS = {
    name: "asc",
    members: "desc",
};

let groupToken = 0;
let groupController = null;

const groupState = {
    name: "",
    data: null,
};

// One flag for every group mutation (create, rename, delete, add, remove) so
// only one runs at a time.
let groupMutationBusy = false;
let groupAddToken = 0;
let groupAddController = null;
let groupAddUsers = [];

searchGroupsSort.addEventListener("change", () => {
    searchGroupsDirection.value =
        GROUP_SORT_DEFAULT_DIRECTIONS[searchGroupsSort.value] ?? "asc";
    searchGroupsPage = 1;
    renderGroupSearchResults();
});

searchGroupsDirection.addEventListener("change", () => {
    searchGroupsPage = 1;
    renderGroupSearchResults();
});

searchGroupsPageSize.addEventListener("change", () => {
    searchGroupsRowsPerPage = searchPageSizeFromValue(
        searchGroupsPageSize.value,
    );
    searchGroupsPage = 1;
    renderGroupSearchResults();
});

searchGroupsReset.addEventListener("click", () => {
    resetGroupSearchControls();
    renderGroupSearchResults();
});

groupForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = groupInput.value.trim();
    if (!name) {
        setGroupStatus("Enter a group name.", "error");
        groupInput.focus();
        return;
    }
    pushGroupURL(name);
});

createGroupButton.addEventListener("click", () => {
    openCreateGroupDialog();
});

groupCreateForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void createGroup();
});

groupCreateCancel.addEventListener("click", () => {
    createGroupDialog.close();
});

// A click whose target is the dialog itself came from the backdrop.
createGroupDialog.addEventListener("click", (event) => {
    if (event.target === createGroupDialog) {
        createGroupDialog.close();
    }
});

createGroupDialog.addEventListener("close", () => {
    createGroupButton.focus();
});

groupMembersSort.addEventListener("change", () => {
    groupMembersDirection.value =
        SEARCH_SORT_DEFAULT_DIRECTIONS[groupMembersSort.value] ?? "asc";
    renderGroupMembers();
});

groupMembersDirection.addEventListener("change", renderGroupMembers);

groupRenameButton.addEventListener("click", () => {
    setRenameFormOpen(groupRenameForm.hidden);
});

groupRenameCancel.addEventListener("click", () => {
    setRenameFormOpen(false);
    groupRenameButton.focus();
});

groupRenameForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void renameGroup();
});

groupDeleteButton.addEventListener("click", () => {
    void deleteGroup();
});

groupAddForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void performGroupAddSearch();
});

groupAddResults.addEventListener("click", (event) => {
    const target = event.target.closest("button[data-group-add-steam-id]");
    if (target) {
        void addGroupMember(target.dataset.groupAddSteamId ?? "");
    }
});

groupMemberRows.addEventListener("click", (event) => {
    const target = event.target.closest("button[data-group-remove-steam-id]");
    if (target) {
        void removeGroupMember(target.dataset.groupRemoveSteamId ?? "");
    }
});

// Shows the combined Groups page's search state for the given term. The term
// also arrives from loadGroup when the exact by-name lookup misses.
async function performGroupSearch(term) {
    const token = ++searchGroupsToken;
    searchGroupsController?.abort();
    const controller = new AbortController();
    searchGroupsController = controller;

    const name = String(term ?? "").trim();
    if (!name) {
        clearGroupSearchResults();
        setGroupSearchStatus("Enter a group name.", "error");
        groupInput.focus();
        return;
    }

    setGroupSearchBusy(true);
    setGroupSearchStatus(`Searching for “${name}”…`);

    try {
        const response = await apiFetch(
            `/api/groups/search?name=${encodeURIComponent(name)}`,
            {
                headers: { Accept: "application/json" },
                signal: controller.signal,
            },
        );
        if (!isGroupSearchCurrent(token)) {
            return;
        }
        if (!response.ok) {
            throw await readError(response);
        }

        const body = await response.json();
        if (!isGroupSearchCurrent(token)) {
            return;
        }

        searchGroups = Array.isArray(body.groups) ? body.groups : [];
        resetGroupSearchControls();

        if (searchGroups.length === 0) {
            clearGroupSearchResults();
            setGroupSearchStatus(`No groups match “${name}”.`);
            return;
        }

        setGroupSearchStatus("");
        renderGroupSearchResults();
    } catch (error) {
        if (isAbort(error) || !isGroupSearchCurrent(token)) {
            return;
        }
        clearGroupSearchResults();
        setGroupSearchStatus(errorMessage(error), "error");
    } finally {
        if (isGroupSearchCurrent(token)) {
            setGroupSearchBusy(false);
            searchGroupsController = null;
        }
    }
}

function clearGroupSearchResults() {
    searchGroups = [];
    searchGroupsResults.replaceChildren();
    searchGroupsResultsPanel.hidden = true;
    searchGroupsControls.hidden = true;
    searchGroupsToolbar.hidden = true;
    searchGroupsCount.textContent = "";
    searchGroupsCount.hidden = true;
    searchGroupsPagination.replaceChildren();
}

function renderGroupSearchResults() {
    if (searchGroups.length === 0) {
        clearGroupSearchResults();
        return;
    }

    const visible = sortGroups(
        searchGroups,
        searchGroupsSort.value,
        searchGroupsDirection.value,
    );
    searchGroupsPageSize.value = String(searchGroupsRowsPerPage);
    const totalPages = totalPageCount(visible.length, searchGroupsRowsPerPage);
    searchGroupsPage = clampPage(searchGroupsPage, totalPages);
    const start = (searchGroupsPage - 1) * searchGroupsRowsPerPage;
    const pageGroups = visible.slice(start, start + searchGroupsRowsPerPage);

    searchGroupsResults.replaceChildren(
        ...pageGroups.flatMap((group, index) => buildGroupRows(group, index)),
    );
    searchGroupsControls.hidden = false;
    searchGroupsToolbar.hidden = false;
    searchGroupsResultsPanel.hidden = false;
    searchGroupsCount.hidden = false;
    searchGroupsCount.textContent = `Page ${searchGroupsPage} of ${totalPages} · ${formatCount(
        visible.length,
    )} ${visible.length === 1 ? "group" : "groups"}`;
    renderPagination(
        searchGroupsPagination,
        searchGroupsPage,
        totalPages,
        goToSearchGroupsPage,
    );
}

function goToSearchGroupsPage(page) {
    const totalPages = totalPageCount(
        sortGroups(
            searchGroups,
            searchGroupsSort.value,
            searchGroupsDirection.value,
        ).length,
        searchGroupsRowsPerPage,
    );
    if (
        !Number.isInteger(page) ||
        page < 1 ||
        page > totalPages ||
        page === searchGroupsPage
    ) {
        return;
    }
    searchGroupsPage = page;
    renderGroupSearchResults();
}

// Returns a sorted copy. Ties fall back to name ascending, then group ID.
function sortGroups(groups, sort, direction) {
    const multiplier = direction === "desc" ? -1 : 1;

    return [...groups].sort((left, right) => {
        const primary =
            sort === "members"
                ? countValue(left.memberCount) - countValue(right.memberCount)
                : compareSearchNames(left, right);
        if (primary !== 0) {
            return primary * multiplier;
        }
        const byName = compareSearchNames(left, right);
        if (byName !== 0) {
            return byName;
        }
        return countValue(left.groupId) - countValue(right.groupId);
    });
}

function resetGroupSearchControls() {
    searchGroupsSort.value = "name";
    searchGroupsDirection.value = GROUP_SORT_DEFAULT_DIRECTIONS.name;
    searchGroupsPage = 1;
}

function buildGroupRows(group, index) {
    const row = document.createElement("tr");
    row.className = "app-row";

    const nameCell = newElement("td", "app-cell");
    const body = newElement("div", "app-cell__body");
    const info = newElement("div", "app-cell__info");
    const nameLink = newElement("a", "app-cell__name", group.name ?? "");
    nameLink.href = buildGroupURL(group.name);
    nameLink.dataset.route = "/group";
    info.append(
        nameLink,
        newElement(
            "p",
            "app-cell__meta",
            `Members: ${formatCount(group.memberCount)}`,
        ),
    );
    body.append(info);
    nameCell.append(body);

    const status = groupStatus(group);
    const statusCell = newElement("td");
    statusCell.append(badge(status.label, status.tone));

    const detailsID = `search-group-details-${group.groupId ?? "unknown"}-${index}`;
    const detailsRow = document.createElement("tr");
    detailsRow.className = "app-details-row";
    detailsRow.hidden = true;

    const detailsCell = newElement("td", "app-details-cell");
    detailsCell.colSpan = 3;

    const details = newElement("div", "app-details");
    details.id = detailsID;
    const list = newElement("dl", "details app-details__list");
    list.append(
        detailRow("Group name", group.name ?? ""),
        detailRow("Group ID", String(group.groupId ?? "")),
        detailRow("Member count", formatCount(group.memberCount)),
    );
    details.append(list);
    detailsCell.append(details);
    detailsRow.append(detailsCell);

    const expandCell = buildExpandToggle(
        group.name ?? "group",
        detailsID,
        detailsRow,
    );

    row.append(nameCell, statusCell, expandCell);
    return [row, detailsRow];
}

function setGroupSearchStatus(message, state) {
    searchGroupsStatus.textContent = message;
    if (state) {
        searchGroupsStatus.dataset.state = state;
    } else {
        delete searchGroupsStatus.dataset.state;
    }
}

function setGroupSearchBusy(busy) {
    searchGroupsBusy = busy;
    groupInput.disabled = busy;
    groupSubmit.disabled = busy;
}

function isGroupSearchCurrent(token) {
    return token === searchGroupsToken;
}

function enterGroup() {
    const parsed = parseGroupQuery(location.search);

    groupState.name = parsed.name;
    groupState.data = null;

    groupController?.abort();
    groupController = null;
    groupToken += 1;
    searchGroupsController?.abort();
    searchGroupsController = null;
    searchGroupsToken += 1;
    if (searchGroupsBusy) {
        setGroupSearchBusy(false);
    }

    groupInput.value = parsed.name;
    resetGroupMemberControls();
    resetGroupManagement();
    setGroupLoading(false);
    clearGroupPage();

    if (!parsed.name) {
        setGroupStatus("");
        return;
    }

    syncGroupURL();
    void loadGroup();
}

function leaveGroup() {
    groupController?.abort();
    groupController = null;
    groupToken += 1;
    groupAddController?.abort();
    groupAddController = null;
    groupAddToken += 1;
    // The combined page may also have a Search Groups request in flight.
    searchGroupsController?.abort();
    searchGroupsToken += 1;
    if (searchGroupsBusy) {
        setGroupSearchBusy(false);
        setGroupSearchStatus("");
    }
}

function parseGroupQuery(search) {
    const params = new URLSearchParams(search);
    return { name: (params.get("name") ?? "").trim() };
}

function pushGroupURL(name) {
    const url = buildGroupURL(name);
    if (url !== location.pathname + location.search + location.hash) {
        history.pushState({}, "", url);
        setCurrentHref(url);
    }

    if (name !== groupState.name) {
        // A new term: hide the previous view or search results until the
        // combined lookup decides which mode to render.
        clearGroupPage();
    }

    groupState.name = name;
    groupInput.value = name;
    resetGroupMemberControls();
    resetGroupManagement();
    void loadGroup();
}

// Rewrites the URL in place, e.g. to the stored casing of the group name.
function syncGroupURL() {
    if (!groupState.name) {
        return;
    }

    const url = buildGroupURL(groupState.name);
    if (url !== location.pathname + location.search + location.hash) {
        history.replaceState({}, "", url);
        setCurrentHref(url);
    }
}

async function loadGroup() {
    const token = ++groupToken;
    groupController?.abort();
    const controller = new AbortController();
    groupController = controller;

    if (!groupState.name) {
        setGroupLoading(false);
        clearGroupView();
        setGroupStatus("");
        groupController = null;
        return;
    }

    // Pin the term for this request so a late 404 can search for exactly
    // what was looked up.
    const name = groupState.name;

    setGroupLoading(true);
    setGroupStatus(`Loading “${name}”…`);

    try {
        const response = await apiFetch(
            `/api/groups/by-name?name=${encodeURIComponent(name)}`,
            {
                headers: { Accept: "application/json" },
                signal: controller.signal,
            },
        );
        if (!isGroupCurrent(token)) {
            return;
        }

        if (response.status === 404) {
            // Not an exact match: show search results for the same term.
            clearGroupView();
            setGroupStatus("");
            setGroupLoading(false);
            void performGroupSearch(name);
            return;
        }
        if (!response.ok) {
            throw await readError(response);
        }

        const body = await response.json();
        if (!isGroupCurrent(token)) {
            return;
        }

        applyGroupResponse(body);
        setGroupStatus("");
    } catch (error) {
        if (isAbort(error) || !isGroupCurrent(token)) {
            return;
        }
        setGroupStatus(errorMessage(error), "error");
    } finally {
        if (isGroupCurrent(token)) {
            setGroupLoading(false);
            groupController = null;
        }
    }
}

function applyGroupResponse(body) {
    const group = body?.group;
    if (!group) {
        throw new Error("The server did not return a group.");
    }

    // View mode: never leave search results showing alongside the group.
    clearGroupSearchResults();
    setGroupSearchStatus("");

    groupState.data = {
        group,
        members: Array.isArray(body.members) ? body.members : [],
    };

    if (typeof group.name === "string" && group.name !== "") {
        groupState.name = group.name;
        groupInput.value = group.name;
    }

    renderGroupSummary(group);
    renderGroupMembers();
    groupAddMembers.hidden = false;
    renderGroupAddResults();
    syncGroupURL();
}

function renderGroupSummary(group) {
    groupSummary.hidden = false;
    const status = groupStatus(group);
    groupStatusBadge.textContent = status.label;
    groupStatusBadge.dataset.status = status.tone;

    groupSummaryDetails.replaceChildren(
        detailRow("Group name", group.name ?? ""),
        detailRow("Group ID", String(group.groupId ?? "")),
        detailRow("Members", formatCount(group.memberCount ?? 0)),
    );
}

// Re-renders the member table from groupState without refetching, so sort
// changes are instant.
function renderGroupMembers() {
    const data = groupState.data;
    if (!data) {
        return;
    }

    groupMembers.hidden = false;
    const members = data.members;
    if (members.length === 0) {
        groupMembersControls.hidden = true;
        groupMembersPanel.hidden = true;
        groupMemberRows.replaceChildren();
        groupMembersCount.textContent = "No members yet.";
        return;
    }

    groupMembersControls.hidden = false;
    groupMembersPanel.hidden = false;
    groupMembersCount.textContent =
        members.length === 1
            ? "1 member"
            : `${formatCount(members.length)} members`;

    const sorted = sortSteamUsers(
        members,
        groupMembersSort.value,
        groupMembersDirection.value,
    );
    groupMemberRows.replaceChildren(
        ...sorted.flatMap((user, index) =>
            buildSteamUserRows(user, index, {
                idPrefix: "group-member-details",
                actionCell: buildGroupMemberActionCell,
            }),
        ),
    );
}

function buildGroupMemberActionCell(user) {
    const cell = newElement("td");
    const button = newElement("button", "button--secondary", "Remove");
    button.type = "button";
    button.dataset.groupRemoveSteamId = String(user.steamId ?? "");
    button.disabled = groupMutationBusy;
    button.setAttribute(
        "aria-label",
        `Remove ${user.name ?? "user"} from ${groupState.data?.group?.name ?? "group"}`,
    );
    cell.append(button);
    return cell;
}

function resetGroupMemberControls() {
    groupMembersSort.value = "name";
    groupMembersDirection.value = SEARCH_SORT_DEFAULT_DIRECTIONS.name;
}

function clearGroupView() {
    groupState.data = null;
    groupSummary.hidden = true;
    groupMembers.hidden = true;
    groupAddMembers.hidden = true;
    groupSummaryDetails.replaceChildren();
    groupMembersCount.textContent = "";
    groupMemberRows.replaceChildren();
}

function setGroupLoading(loading) {
    groupSummary.setAttribute("aria-busy", String(loading));
    groupMembers.setAttribute("aria-busy", String(loading));
}

// The combined page shows either the group view or search results, never
// both. This hides both states while a new lookup is pending.
function clearGroupPage() {
    clearGroupView();
    clearGroupSearchResults();
    setGroupStatus("");
    setGroupSearchStatus("");
}

function setGroupStatus(message, state) {
    groupStatusLine.replaceChildren();
    groupStatusLine.textContent = message;
    if (state) {
        groupStatusLine.dataset.state = state;
    } else {
        delete groupStatusLine.dataset.state;
    }
}

function isGroupCurrent(token) {
    return token === groupToken;
}

// Clears per-group management UI: the rename form and the add-member search.
function resetGroupManagement() {
    setRenameFormOpen(false);
    groupAddController?.abort();
    groupAddController = null;
    groupAddToken += 1;
    groupAddUsers = [];
    groupAddInput.value = "";
    groupAddInput.disabled = false;
    groupAddButton.disabled = false;
    groupAddResults.replaceChildren();
    setGroupFormStatus(groupAddStatus, "");
}

function setGroupMutationBusy(busy) {
    groupMutationBusy = busy;
    createGroupButton.disabled = busy;
    groupCreateButton.disabled = busy;
    groupCreateCancel.disabled = busy;
    groupRenameButton.disabled = busy;
    groupDeleteButton.disabled = busy;
    groupRenameSave.disabled = busy;
    for (const button of groupMemberRows.querySelectorAll(
        "button[data-group-remove-steam-id]",
    )) {
        button.disabled = busy;
    }
    // Add buttons also depend on membership, so rebuild them.
    renderGroupAddResults();
}

function currentGroup() {
    return groupState.data?.group ?? null;
}

function openCreateGroupDialog() {
    groupCreateInput.value = "";
    setGroupFormStatus(groupCreateStatus, "");
    createGroupDialog.showModal();
    groupCreateInput.focus();
}

async function createGroup() {
    if (groupMutationBusy) {
        return;
    }
    const name = groupCreateInput.value.trim();
    if (!name) {
        setGroupFormStatus(groupCreateStatus, "Enter a group name.", "error");
        groupCreateInput.focus();
        return;
    }

    setGroupMutationBusy(true);
    setGroupFormStatus(groupCreateStatus, `Creating “${name}”…`);
    try {
        const response = await apiFetch("/api/groups", {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ name }),
        });
        if (!response.ok) {
            throw await readError(response);
        }
        const body = await response.json();
        const createdName = body?.group?.name ?? name;

        createGroupDialog.close();
        groupCreateInput.value = "";
        setGroupFormStatus(groupCreateStatus, "");
        pushGroupURL(createdName);
    } catch (error) {
        setGroupFormStatus(groupCreateStatus, errorMessage(error), "error");
    } finally {
        setGroupMutationBusy(false);
    }
}

function setRenameFormOpen(open) {
    groupRenameForm.hidden = !open;
    groupRenameButton.setAttribute("aria-expanded", String(open));
    setGroupFormStatus(groupRenameStatus, "");
    if (open) {
        groupRenameInput.value = currentGroup()?.name ?? "";
        groupRenameInput.focus();
        groupRenameInput.select();
    }
}

async function renameGroup() {
    const group = currentGroup();
    if (groupMutationBusy || !group) {
        return;
    }
    const name = groupRenameInput.value.trim();
    if (!name) {
        setGroupFormStatus(groupRenameStatus, "Enter a group name.", "error");
        groupRenameInput.focus();
        return;
    }

    setGroupMutationBusy(true);
    setGroupFormStatus(groupRenameStatus, "Saving…");
    try {
        const response = await apiFetch(
            `/api/groups/${encodeURIComponent(group.groupId)}`,
            {
                method: "PATCH",
                headers: {
                    Accept: "application/json",
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ name }),
            },
        );
        if (!response.ok) {
            throw await readError(response);
        }
        const body = await response.json();
        const renamed = body?.group;
        if (!renamed || !groupState.data) {
            throw new Error("The server did not return a group.");
        }

        groupState.data.group = renamed;
        groupState.name = renamed.name;
        groupInput.value = renamed.name;
        syncGroupURL();
        renderGroupSummary(renamed);
        setRenameFormOpen(false);
        setGroupStatus(`Renamed group to “${renamed.name}”.`);
        groupRenameButton.focus();
    } catch (error) {
        setGroupFormStatus(groupRenameStatus, errorMessage(error), "error");
    } finally {
        setGroupMutationBusy(false);
        // The member Remove labels include the group name.
        renderGroupMembers();
    }
}

async function deleteGroup() {
    const group = currentGroup();
    if (groupMutationBusy || !group) {
        return;
    }
    if (!confirm(`Delete group “${group.name}”? This can't be undone.`)) {
        return;
    }

    setGroupMutationBusy(true);
    const deletedName = group.name ?? groupState.name;
    setGroupStatus(`Deleting “${deletedName}”…`);
    try {
        const response = await apiFetch(
            `/api/groups/${encodeURIComponent(group.groupId)}`,
            { method: "DELETE" },
        );
        if (!response.ok) {
            throw await readError(response);
        }

        // Stay on /group?name=<term>: the exact match is gone, so the
        // combined lookup lands in search mode and lists what remains.
        clearGroupView();
        setGroupStatus("");
        await performGroupSearch(deletedName);
        // Earlier results may still list the deleted group.
        setGroupSearchStatus(`Deleted group “${deletedName}”.`);
    } catch (error) {
        setGroupStatus(errorMessage(error), "error");
    } finally {
        setGroupMutationBusy(false);
    }
}

async function performGroupAddSearch() {
    const token = ++groupAddToken;
    groupAddController?.abort();
    const controller = new AbortController();
    groupAddController = controller;

    const name = groupAddInput.value.trim();
    if (!name) {
        groupAddUsers = [];
        renderGroupAddResults();
        setGroupFormStatus(groupAddStatus, "Enter a Steam name.", "error");
        groupAddInput.focus();
        return;
    }

    groupAddInput.disabled = true;
    groupAddButton.disabled = true;
    setGroupFormStatus(groupAddStatus, `Searching for “${name}”…`);

    try {
        const response = await apiFetch(
            `/api/steamusers/search?name=${encodeURIComponent(name)}`,
            {
                headers: { Accept: "application/json" },
                signal: controller.signal,
            },
        );
        if (token !== groupAddToken) {
            return;
        }
        if (!response.ok) {
            throw await readError(response);
        }
        const body = await response.json();
        if (token !== groupAddToken) {
            return;
        }

        groupAddUsers = Array.isArray(body.steamUsers) ? body.steamUsers : [];
        renderGroupAddResults();
        setGroupFormStatus(
            groupAddStatus,
            groupAddUsers.length === 0 ? `No users match “${name}”.` : "",
        );
    } catch (error) {
        if (isAbort(error) || token !== groupAddToken) {
            return;
        }
        groupAddUsers = [];
        renderGroupAddResults();
        setGroupFormStatus(groupAddStatus, errorMessage(error), "error");
    } finally {
        if (token === groupAddToken) {
            groupAddInput.disabled = false;
            groupAddButton.disabled = false;
            groupAddController = null;
        }
    }
}

function groupMemberIDs() {
    return new Set(
        (groupState.data?.members ?? []).map((member) =>
            String(member.steamId ?? ""),
        ),
    );
}

function renderGroupAddResults() {
    const memberIDs = groupMemberIDs();
    groupAddResults.replaceChildren(
        ...groupAddUsers.map((user) => buildGroupAddResult(user, memberIDs)),
    );
}

function buildGroupAddResult(user, memberIDs) {
    const item = newElement("li", "result");
    const main = newElement("div", "result__main");
    const status = importStatus(user.latestImportStatus ?? null);

    const heading = newElement("div", "result__heading");
    heading.append(
        newElement("p", "result__name", user.name ?? ""),
        badge(status.label, status.tone),
    );
    main.append(
        heading,
        newElement("p", "result__id", `Steam ID ${user.steamId ?? ""}`),
    );

    const steamID = String(user.steamId ?? "");
    const member = memberIDs.has(steamID);
    const action = newElement(
        "button",
        "result__link",
        member ? "Added" : "Add",
    );
    action.type = "button";
    action.dataset.groupAddSteamId = steamID;
    action.disabled = member || groupMutationBusy;
    if (!member) {
        action.setAttribute(
            "aria-label",
            `Add ${user.name ?? "user"} to ${currentGroup()?.name ?? "group"}`,
        );
    }

    item.append(main, action);
    return item;
}

async function addGroupMember(steamID) {
    const group = currentGroup();
    const user = groupAddUsers.find(
        (candidate) => String(candidate.steamId ?? "") === steamID,
    );
    if (groupMutationBusy || !group || !user || groupMemberIDs().has(steamID)) {
        return;
    }

    setGroupMutationBusy(true);
    setGroupFormStatus(groupAddStatus, `Adding “${user.name}”…`);
    try {
        const response = await apiFetch(
            `/api/groups/${encodeURIComponent(group.groupId)}/members/${encodeURIComponent(steamID)}`,
            { method: "PUT" },
        );
        if (!response.ok) {
            throw await readError(response);
        }
        await loadGroup();
        setGroupFormStatus(
            groupAddStatus,
            `Added “${user.name}” to “${currentGroup()?.name ?? group.name}”.`,
        );
    } catch (error) {
        setGroupFormStatus(groupAddStatus, errorMessage(error), "error");
    } finally {
        setGroupMutationBusy(false);
    }
}

async function removeGroupMember(steamID) {
    const group = currentGroup();
    const member = (groupState.data?.members ?? []).find(
        (candidate) => String(candidate.steamId ?? "") === steamID,
    );
    if (groupMutationBusy || !group || !member) {
        return;
    }

    setGroupMutationBusy(true);
    setGroupStatus(`Removing “${member.name}”…`);
    try {
        const response = await apiFetch(
            `/api/groups/${encodeURIComponent(group.groupId)}/members/${encodeURIComponent(steamID)}`,
            { method: "DELETE" },
        );
        if (!response.ok) {
            throw await readError(response);
        }
        await loadGroup();
        setGroupStatus(
            `Removed “${member.name}” from “${currentGroup()?.name ?? group.name}”.`,
        );
    } catch (error) {
        setGroupStatus(errorMessage(error), "error");
    } finally {
        setGroupMutationBusy(false);
    }
}

registerPage("group", { enter: enterGroup, leave: leaveGroup });
