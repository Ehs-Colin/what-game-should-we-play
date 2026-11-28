// Admin panel page: markup lives in web/public/pages/admin-panel.html.
import { apiFetch, isAbort, readError } from "../core/api.js";
import {
    badge,
    detailRow,
    formatCount,
    formatDateTime,
    newElement,
} from "../core/dom.js";
import {
    clampPage,
    renderPagination,
    totalPageCount,
} from "../core/pagination.js";
import { currentRoute, registerPage } from "../core/router.js";
import {
    buildExpandToggle,
    countValue,
    importStatus,
    searchPageSizeFromValue,
} from "../core/ui.js";

const DASHBOARD_REFRESH_MS = 5000;
const dashboardStatus = document.querySelector("#dashboard-status");
const dashboardMetrics = document.querySelector("#dashboard-metrics");
const dashboardUpdated = document.querySelector("#dashboard-updated");
const metricUsers = document.querySelector("#metric-users");
const metricApps = document.querySelector("#metric-apps");
const metricRunning = document.querySelector("#metric-running");
const metricQueued = document.querySelector("#metric-queued");

// Admin Panel import jobs list.
const importJobsStatus = document.querySelector("#import-jobs-status");
const importJobsToolbar = document.querySelector("#import-jobs-toolbar");
const importJobsCount = document.querySelector("#import-jobs-count");
const importJobsPageSize = document.querySelector("#import-jobs-page-size");

const importJobsResultsPanel = document.querySelector(
    "#import-jobs-results-panel",
);

const importJobsResults = document.querySelector("#import-jobs-results");

const importJobsPagination = document.querySelector(
    "#import-jobs-pagination",
);

// Status filter dropdown inside the toolbar. The four boxes cover every value
// import_jobs.status allows; the DOM holds the selection, so a reload returns
// to the queued/running/failed default.
const importJobsStatusFilter = document.querySelector(
    "#import-jobs-status-filter",
);

const importJobsStatusToggle = document.querySelector(
    "#import-jobs-status-toggle",
);

const importJobsStatusPanel = document.querySelector(
    "#import-jobs-status-panel",
);

const importJobsStatusBoxes = [
    ...importJobsStatusPanel.querySelectorAll('input[type="checkbox"]'),
];

let dashboardTimer = null;
let dashboardController = null;

// The job rows shown under the At a Glance metrics. expandedImportJobs keeps
// opened rows open across the 5-second refresh, keyed by String(job.id).
let importJobs = [];
let importJobsPage = 1;
let importJobsRowsPerPage = 10;
const expandedImportJobs = new Set();

// Every value import_jobs.status allows, in the order the filter lists them.
const IMPORT_JOB_STATUSES = ["queued", "running", "succeeded", "failed"];

importJobsPageSize.addEventListener("change", () => {
    importJobsRowsPerPage = searchPageSizeFromValue(importJobsPageSize.value);
    importJobsPage = 1;
    renderImportJobs();
});

for (const box of importJobsStatusBoxes) {
    box.addEventListener("change", () => {
        importJobsPage = 1;
        renderImportJobs();
    });
}

importJobsStatusToggle.addEventListener("click", () => {
    setImportJobsStatusFilterOpen(importJobsStatusPanel.hidden);
});

// An outside click closes the panel; a click on a box stays inside the wrapper,
// so ticking several statuses in a row keeps it open.
document.addEventListener("click", (event) => {
    if (
        !importJobsStatusPanel.hidden &&
        !importJobsStatusFilter.contains(event.target)
    ) {
        setImportJobsStatusFilterOpen(false);
    }
});

document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !importJobsStatusPanel.hidden) {
        setImportJobsStatusFilterOpen(false);
        importJobsStatusToggle.focus();
    }
});

function enterDashboard() {
    void loadDashboard();
}

function leaveDashboard() {
    stopDashboardRefresh();
    dashboardController?.abort();
    dashboardController = null;
    // The filter keeps its ticks, but an open panel should not wait there.
    setImportJobsStatusFilterOpen(false);
}

function onDashboardRoute() {
    return currentRoute === "dashboard";
}

function stopDashboardRefresh() {
    if (dashboardTimer !== null) {
        clearTimeout(dashboardTimer);
        dashboardTimer = null;
    }
}

function scheduleDashboardRefresh() {
    stopDashboardRefresh();
    if (!onDashboardRoute() || document.visibilityState !== "visible") {
        return;
    }
    dashboardTimer = setTimeout(() => {
        dashboardTimer = null;
        void loadDashboard();
    }, DASHBOARD_REFRESH_MS);
}

async function loadDashboard() {
    stopDashboardRefresh();
    dashboardController?.abort();
    const controller = new AbortController();
    dashboardController = controller;

    // Both boxes reload on the one timer, but each renders from its own
    // result, so a failing endpoint cannot blank the other.
    const [statsResult, jobsResult] = await Promise.allSettled([
        fetchDashboardStats(controller.signal),
        fetchImportJobs(controller.signal),
    ]);

    try {
        if (controller.signal.aborted) {
            return;
        }

        if (statsResult.status === "fulfilled") {
            renderDashboard(statsResult.value);
            dashboardMetrics.setAttribute("aria-busy", "false");
            setDashboardStatus("");
            dashboardUpdated.textContent = `Updated at ${formatClock(
                new Date(),
            )}`;
        } else if (!isAbort(statsResult.reason) && !controller.signal.aborted) {
            dashboardMetrics.setAttribute("aria-busy", "false");
            setDashboardStatus(
                "Could not refresh the dashboard; retrying…",
                "error",
            );
        }

        if (jobsResult.status === "fulfilled") {
            showImportJobs(jobsResult.value?.importJobs);
        } else if (!isAbort(jobsResult.reason) && !controller.signal.aborted) {
            // Keep the rows already on screen and say the reload failed.
            setImportJobsStatus(
                "Could not load import jobs; retrying…",
                "error",
            );
        }
    } finally {
        if (dashboardController === controller) {
            dashboardController = null;
        }
    }

    scheduleDashboardRefresh();
}

async function fetchDashboardStats(signal) {
    const response = await apiFetch("/api/dashboard", {
        headers: { Accept: "application/json" },
        signal,
    });
    if (!response.ok) {
        throw await readError(response);
    }
    return response.json();
}

async function fetchImportJobs(signal) {
    const response = await apiFetch("/api/import-jobs", {
        headers: { Accept: "application/json" },
        signal,
    });
    if (!response.ok) {
        throw await readError(response);
    }
    return response.json();
}

function renderDashboard(stats) {
    metricUsers.textContent = formatCount(stats?.totalSteamUsers);
    metricApps.textContent = formatCount(stats?.totalApps);
    metricRunning.textContent = formatCount(stats?.importJobs?.running);
    metricQueued.textContent = formatCount(stats?.importJobs?.queued);
}

function formatClock(date) {
    return date.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
    });
}

function setDashboardStatus(message, state) {
    dashboardStatus.textContent = message;
    if (state) {
        dashboardStatus.dataset.state = state;
    } else {
        delete dashboardStatus.dataset.state;
    }
}

// Stores a freshly loaded job list and shows either the empty state or the
// current page of rows.
function showImportJobs(jobs) {
    importJobs = sortImportJobs(Array.isArray(jobs) ? jobs : []);
    if (importJobs.length === 0) {
        clearImportJobs();
        setImportJobsStatus("No import jobs yet.");
        return;
    }
    setImportJobsStatus("");
    renderImportJobs();
}

function renderImportJobs() {
    updateImportJobsStatusLabel();
    if (importJobs.length === 0) {
        clearImportJobs();
        return;
    }

    importJobsPageSize.value = String(importJobsRowsPerPage);
    importJobsToolbar.hidden = false;
    importJobsCount.hidden = false;

    const visible = visibleImportJobs();
    if (visible.length === 0) {
        // The filter hid everything: keep the toolbar so it can be widened
        // again, and drop the table and pagination with it.
        importJobsResults.replaceChildren();
        importJobsResultsPanel.hidden = true;
        importJobsPagination.replaceChildren();
        importJobsCount.textContent =
            "No import jobs match the current filters.";
        return;
    }

    const totalPages = totalPageCount(visible.length, importJobsRowsPerPage);
    importJobsPage = clampPage(importJobsPage, totalPages);
    const start = (importJobsPage - 1) * importJobsRowsPerPage;
    const pageJobs = visible.slice(start, start + importJobsRowsPerPage);

    importJobsResults.replaceChildren(
        ...pageJobs.flatMap((job, index) => buildImportJobRows(job, index)),
    );
    importJobsResultsPanel.hidden = false;
    const hiddenCount = importJobs.length - visible.length;
    importJobsCount.textContent = `Page ${importJobsPage} of ${totalPages} · ${formatCount(
        visible.length,
    )} ${visible.length === 1 ? "job" : "jobs"}`;
    if (hiddenCount > 0) {
        importJobsCount.textContent += ` · ${formatCount(
            hiddenCount,
        )} hidden by filters`;
    }
    renderPagination(
        importJobsPagination,
        importJobsPage,
        totalPages,
        goToImportJobsPage,
    );
}

// The statuses ticked in the filter dropdown.
function selectedImportJobStatuses() {
    return new Set(
        importJobsStatusBoxes
            .filter((box) => box.checked)
            .map((box) => box.value),
    );
}

function visibleImportJobs() {
    const statuses = selectedImportJobStatuses();
    return importJobs.filter((job) => statuses.has(job.status));
}

// Mirrors the ticked boxes into the toggle's label so the toolbar reports the
// active filter without opening the panel.
function updateImportJobsStatusLabel() {
    const selected = selectedImportJobStatuses();
    let summary;
    if (selected.size === IMPORT_JOB_STATUSES.length) {
        summary = "All statuses";
    } else if (selected.size === 0) {
        summary = "No statuses selected";
    } else {
        summary = IMPORT_JOB_STATUSES.filter((status) => selected.has(status))
            .map((status) => importJobStatus(status).label)
            .join(", ");
    }
    importJobsStatusToggle.textContent = `Status: ${summary}`;
}

function setImportJobsStatusFilterOpen(open) {
    importJobsStatusPanel.hidden = !open;
    importJobsStatusToggle.setAttribute("aria-expanded", String(open));
}

// The server already returns rows newest first; this keeps that order even if
// a response arrives out of sequence, breaking ties on the job ID.
function sortImportJobs(jobs) {
    return [...jobs].sort((left, right) => {
        const byCreated =
            new Date(right.createdAt ?? 0) - new Date(left.createdAt ?? 0);
        if (byCreated !== 0) {
            return byCreated;
        }
        return countValue(right.id) - countValue(left.id);
    });
}

function goToImportJobsPage(page) {
    const totalPages = totalPageCount(
        visibleImportJobs().length,
        importJobsRowsPerPage,
    );
    if (
        !Number.isInteger(page) ||
        page < 1 ||
        page > totalPages ||
        page === importJobsPage
    ) {
        return;
    }
    importJobsPage = page;
    renderImportJobs();
}

function buildImportJobRows(job, index) {
    const jobID = String(job.id ?? "unknown");
    const row = document.createElement("tr");
    row.className = "app-row";

    const nameCell = newElement("td", "app-cell");
    const body = newElement("div", "app-cell__body");
    const info = newElement("div", "app-cell__info");

    const nameLink = newElement("a", "app-cell__name", job.steamUserName ?? "");
    nameLink.href = `/user?name=${encodeURIComponent(job.steamUserName ?? "")}`;
    nameLink.dataset.route = "/user";

    info.append(
        nameLink,
        newElement("p", "app-cell__meta", `Steam ID: ${job.steamId ?? ""}`),
    );
    body.append(info);
    nameCell.append(body);

    const countCell = newElement("td", "import-job-count");
    countCell.textContent = `${formatCount(importedAppCount(job))}/${formatCount(
        totalAppCount(job),
    )}`;

    const status = importJobStatus(job.status);
    const statusCell = newElement("td");
    statusCell.append(badge(status.label, status.tone));

    const detailsID = `import-job-details-${jobID}-${index}`;
    const detailsRow = document.createElement("tr");
    detailsRow.className = "app-details-row";
    detailsRow.hidden = true;

    const detailsCell = newElement("td", "app-details-cell");
    detailsCell.colSpan = 4;

    const details = newElement("div", "app-details");
    details.id = detailsID;
    details.append(buildImportJobDetails(job));
    detailsCell.append(details);
    detailsRow.append(detailsCell);

    const expandCell = buildExpandToggle(
        job.steamUserName ?? "import job",
        detailsID,
        detailsRow,
        {
            expanded: expandedImportJobs.has(jobID),
            onToggle: (expanded) => {
                if (expanded) {
                    expandedImportJobs.add(jobID);
                } else {
                    expandedImportJobs.delete(jobID);
                }
            },
        },
    );

    row.append(nameCell, countCell, statusCell, expandCell);
    return [row, detailsRow];
}

function buildImportJobDetails(job) {
    const details = newElement("dl", "details app-details__list");
    details.append(
        detailRow("Job ID", String(job.id ?? "")),
        detailRow("Steam user name", job.steamUserName ?? ""),
        detailRow("Steam ID", String(job.steamId ?? "")),
        detailRow("Status", importJobStatus(job.status).label),
        detailRow("Created", formatDateTime(job.createdAt) || "—"),
        detailRow("Started", formatDateTime(job.startedAt) || "—"),
        detailRow("Finished", formatDateTime(job.finishedAt) || "—"),
        detailRow("Owned apps total", formatCount(job.totalApps)),
        detailRow("Owned apps processed", formatCount(job.processedApps)),
        detailRow("Owned apps skipped", formatCount(job.skippedApps)),
        detailRow("Owned apps failed", formatCount(job.failedApps)),
        detailRow("Wishlist apps total", formatCount(job.wishlistTotalApps)),
        detailRow(
            "Wishlist apps processed",
            formatCount(job.wishlistProcessedApps),
        ),
        detailRow(
            "Wishlist apps skipped",
            formatCount(job.wishlistSkippedApps),
        ),
        detailRow("Wishlist apps failed", formatCount(job.wishlistFailedApps)),
    );
    if (job.error) {
        details.append(detailRow("Error", job.error));
    }
    return details;
}

// Job states keep their own wording: the list reports what the worker did,
// unlike importStatus, which tells a user whether their data is usable.
function importJobStatus(status) {
    switch (status) {
        case "queued":
            return { label: "Queued", tone: "queued" };
        case "running":
            return { label: "Running", tone: "running" };
        case "succeeded":
            return { label: "Succeeded", tone: "succeeded" };
        case "failed":
            return { label: "Failed", tone: "failed" };
        default:
            return { label: "Unknown", tone: "unknown" };
    }
}

// A queued job reports 0/0 until the worker records the totals.
function importedAppCount(job) {
    return (
        countValue(job.processedApps) + countValue(job.wishlistProcessedApps)
    );
}

function totalAppCount(job) {
    return countValue(job.totalApps) + countValue(job.wishlistTotalApps);
}

function clearImportJobs() {
    importJobs = [];
    importJobsResults.replaceChildren();
    importJobsResultsPanel.hidden = true;
    importJobsToolbar.hidden = true;
    importJobsCount.textContent = "";
    importJobsCount.hidden = true;
    importJobsPagination.replaceChildren();
}

function setImportJobsStatus(message, state) {
    importJobsStatus.textContent = message;
    if (state) {
        importJobsStatus.dataset.state = state;
    } else {
        delete importJobsStatus.dataset.state;
    }
}

document.addEventListener("visibilitychange", () => {
    if (!onDashboardRoute()) {
        return;
    }
    if (document.visibilityState === "visible") {
        void loadDashboard();
    } else {
        stopDashboardRefresh();
        dashboardController?.abort();
        dashboardController = null;
    }
});

registerPage("dashboard", { enter: enterDashboard, leave: leaveDashboard });
