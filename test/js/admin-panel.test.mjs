// Admin panel import-jobs list: status filtering, hidden count, no-match
// message, page reset, persistence across the 5-second refresh, and the
// dropdown's outside-click and Escape behaviour. This suite replaces the scratch
// harness that covered the filter feature.
import { test } from "node:test";
import assert from "node:assert/strict";

import { Response, boot, flushMicrotasks } from "./dom.mjs";

const signedIn = {
    authenticated: true,
    user: { id: 1, username: "testuser" },
    csrfToken: "csrf-token",
    mustCreateAccount: false,
};

const STATUSES = ["queued", "running", "succeeded", "failed"];

// Twelve jobs, three per status, newest first by createdAt so the sort is
// predictable: job 12 is the newest and job 1 the oldest.
function jobsPayload() {
    return {
        importJobs: Array.from({ length: 12 }, (_unused, index) => {
            const id = 12 - index;
            return {
                id,
                status: STATUSES[(id - 1) % 4],
                steamUserName: `Player${id}`,
                steamId: String(76561198000000000 + id),
                createdAt: new Date(Date.UTC(2026, 10, 1, 0, 0, id)).toISOString(),
                startedAt: id % 4 === 1 ? null : new Date(Date.UTC(2026, 10, 1, 0, 1, id)).toISOString(),
                finishedAt: id % 4 === 3 ? new Date(Date.UTC(2026, 10, 1, 0, 2, id)).toISOString() : null,
                totalApps: 20,
                processedApps: 20,
                skippedApps: 1,
                failedApps: 0,
                wishlistTotalApps: 5,
                wishlistProcessedApps: 5,
                wishlistSkippedApps: 0,
                wishlistFailedApps: 0,
                error: id % 4 === 4 ? "Steam API timed out" : null,
            };
        }),
    };
}

let loadCount = 0;

const { harness } = await boot({
    route: "/admin-panel",
    session: signedIn,
    stub: (fetcher) => {
        fetcher.route("/api/dashboard", () => {
            loadCount += 1;
            return { totalSteamUsers: 35, totalApps: 63, importJobs: { running: 3, queued: 3 } };
        });
        fetcher.route("/api/import-jobs", jobsPayload());
    },
});

const panel = harness.byId("import-jobs-status-panel");
const toggle = harness.byId("import-jobs-status-toggle");
const count = harness.byId("import-jobs-count");
const toolbar = harness.byId("import-jobs-toolbar");
const tablePanel = harness.byId("import-jobs-results-panel");
const pagination = harness.byId("import-jobs-pagination");
const boxes = () => harness.findAll('#import-jobs-status-panel input[type="checkbox"]');
const rows = () => harness.findAll("#import-jobs-results .app-row");
const jobRow = (id) =>
    rows().find((row) => row.querySelector(".app-cell__name")?.textContent === `Player${id}`);

async function setStatuses(checked) {
    for (const box of boxes()) {
        harness.check(box, checked.includes(box.value));
    }
    await flushMicrotasks();
}

function setPageSize(value) {
    harness.byId("import-jobs-page-size").value = String(value);
    harness.change(harness.byId("import-jobs-page-size"));
    return flushMicrotasks();
}

// The dropdown tests leave the panel in whatever state they finished, so each
// one starts from a known position.
function closePanel() {
    if (!panel.hidden) toggle.click();
}

function pageButtons() {
    return pagination.children.filter((node) => node.getAttribute("aria-label")?.startsWith("Page "));
}

// Statuses cycle with the id, so the succeeded jobs are 3, 7, and 11, and the
// default filter (queued, running, failed) leaves nine visible.
test("the list renders the newest jobs first", () => {
    assert.equal(loadCount >= 1, true, "the dashboard loaded once");
    assert.equal(toolbar.hidden, false);
    assert.equal(tablePanel.hidden, false);
    assert.equal(rows().length, 9);
    assert.equal(jobRow(12) === rows()[0], true, "job 12 is first");
    assert.equal(jobRow(3) === undefined, true, "a succeeded job is hidden");
    assert.equal(count.textContent, "Page 1 of 1 · 9 jobs · 3 hidden by filters");
    assert.equal(toggle.textContent, "Status: Queued, Running, Failed");
});

test("the default filter drops succeeded jobs", async () => {
    await setStatuses(STATUSES);
    assert.equal(rows().length, 10, "all twelve jobs span two pages");
    await setStatuses(["queued", "running", "failed"]);
    assert.equal(toggle.textContent, "Status: Queued, Running, Failed");
    assert.equal(rows().length, 9);
    assert.equal(jobRow(11) === undefined, true, "job 11 stayed hidden");
    assert.match(count.textContent, /9 jobs · 3 hidden by filters/);
});

test("ticking Succeeded widens the list and reports all statuses", async () => {
    await setStatuses(STATUSES);
    assert.equal(toggle.textContent, "Status: All statuses");
    assert.equal(rows().length, 10);
    assert.equal(count.textContent, "Page 1 of 2 · 12 jobs", count.textContent);
});

test("changing the filter resets the page", async () => {
    await setStatuses(STATUSES);
    const pageTwo = pageButtons().find((button) => button.textContent === "2");
    assert.ok(pageTwo, "pagination offers page 2");
    pageTwo.click();
    await flushMicrotasks();
    assert.match(count.textContent, /^Page 2 of 2/);
    assert.equal(jobRow(1) !== undefined, true, "the oldest jobs are on page 2");

    // Only Queued now: three jobs fit on one page, so the page resets to 1.
    await setStatuses(["queued"]);
    assert.match(count.textContent, /^Page 1 of 1/);
    assert.equal(rows().length, 3);
    assert.equal(pageButtons().length, 1, "one page button");
});

test("the rows-per-page select re-pages the filtered list", async () => {
    await setStatuses(STATUSES);
    await setPageSize(25);
    assert.equal(rows().length, 12);
    assert.equal(count.textContent, "Page 1 of 1 · 12 jobs");
    assert.equal(pageButtons().length, 1);

    await setPageSize(10);
    assert.equal(rows().length, 10);
    assert.equal(count.textContent, "Page 1 of 2 · 12 jobs");
    assert.equal(pageButtons().length, 2);
});

test("an empty selection reports the no-match message", async () => {
    await setStatuses([]);
    assert.equal(toggle.textContent, "Status: No statuses selected");
    assert.equal(count.textContent, "No import jobs match the current filters.");
    assert.equal(count.hidden, false);
    assert.equal(toolbar.hidden, false, "the toolbar stays so it can be widened");
    assert.equal(tablePanel.hidden, true);
    assert.equal(rows().length, 0);
    assert.equal(pagination.children.length, 0);
});

test("one job on its own uses the singular noun", async () => {
    await setPageSize(10);
    // Succeeded jobs are 3, 7, 11: two pages of work for one status.
    await setStatuses(["succeeded"]);
    assert.equal(rows().length, 3);
    assert.match(count.textContent, /3 jobs/);
    await setStatuses(STATUSES);
    assert.match(count.textContent, /12 jobs/);
    await setStatuses(["queued"]);
    assert.match(toggle.textContent, /^Status: Queued$/);
});

test("the opened row survives the five-second refresh", async () => {
    closePanel();
    await setStatuses(STATUSES);
    const expand = rows()[0].querySelector(".app-expand");
    expand.click();
    await flushMicrotasks();

    const details = rows()[0].nextSibling;
    assert.equal(details.hidden, false, "the details row opened");
    assert.equal(expand.getAttribute("aria-expanded"), "true");
    assert.match(details.textContent, /Job ID/);
    assert.match(details.textContent, /Counter|Player12|Steam ID/);

    const loadsBefore = loadCount;
    await harness.clock.tick(5000);
    assert.equal(loadCount > loadsBefore, true, "the timer reloaded the dashboard");
    assert.equal(rows().length, 10, "the same page is showing");
    assert.equal(
        rows()[0].querySelector(".app-expand").getAttribute("aria-expanded"),
        "true",
        "the opened row is still open after the refresh",
    );
    assert.equal(rows()[0].nextSibling.hidden, false);
    assert.equal(toggle.textContent, "Status: All statuses", "the filter survived the refresh");
});

test("closing the opened row is remembered too", async () => {
    closePanel();
    rows()[0].querySelector(".app-expand").click();
    await flushMicrotasks();
    assert.equal(rows()[0].nextSibling.hidden, true);

    await harness.clock.tick(5000);
    assert.equal(rows()[0].querySelector(".app-expand").getAttribute("aria-expanded"), "false");
});

test("the toggle opens and closes the panel", () => {
    closePanel();
    toggle.click();
    assert.equal(panel.hidden, false);
    assert.equal(toggle.getAttribute("aria-expanded"), "true");

    toggle.click();
    assert.equal(panel.hidden, true);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
});

test("a click outside the wrapper closes the panel", () => {
    closePanel();
    toggle.click();
    assert.equal(panel.hidden, false);

    harness.fire(harness.byId("dashboard-metrics"), "click");
    assert.equal(panel.hidden, true, "an outside click closed the panel");

    toggle.click();
    const box = boxes()[0];
    harness.fire(box, "click");
    assert.equal(panel.hidden, false, "a click on a box keeps the panel open");
});

test("Escape closes the panel and returns focus to the toggle", () => {
    closePanel();
    toggle.click();
    assert.equal(panel.hidden, false);

    harness.key("Escape");
    assert.equal(panel.hidden, true);
    assert.equal(harness.activeElement, toggle);

    // Escape with the panel already closed is a no-op.
    harness.key("Escape");
    assert.equal(panel.hidden, true);
});

test("leaving the route closes the panel but keeps the ticks", async () => {
    closePanel();
    await setPageSize(10);
    await setStatuses(["queued"]);
    toggle.click();
    harness.location.assign("/");
    const { renderRoute } = await harness.load("js/core/router.js");
    renderRoute();
    await flushMicrotasks();

    assert.equal(panel.hidden, true, "leaveDashboard closed the panel");
    assert.deepEqual(boxes().filter((box) => box.checked).map((box) => box.value), ["queued"]);

    harness.location.assign("/admin-panel");
    renderRoute();
    await flushMicrotasks();
    assert.equal(toggle.textContent, "Status: Queued");
    assert.equal(rows().length, 3);
});

test("a hidden tab stops the refresh and a visible one resumes it", async () => {
    closePanel();
    await setStatuses(STATUSES);
    harness.visibilityState = "hidden";
    harness.fire(harness.document, "visibilitychange");
    await flushMicrotasks();
    assert.deepEqual(harness.clock.pending(), [], "the timer stopped when the tab hid");

    const loadsBefore = loadCount;
    await harness.clock.tick(30000);
    assert.equal(loadCount, loadsBefore, "no refresh while hidden");

    harness.visibilityState = "visible";
    harness.fire(harness.document, "visibilitychange");
    await flushMicrotasks();
    assert.equal(loadCount > loadsBefore, true, "visible again reloads at once");
    assert.ok(harness.clock.pending().length > 0, "and re-arms the timer");
});

test("a failing reload keeps the rows and reports the retry", async () => {
    closePanel();
    await setStatuses(STATUSES);
    await setPageSize(10);
    harness.fetch.route("/api/import-jobs", new Response({ error: "boom" }, { status: 500 }));
    await harness.clock.tick(5000);

    assert.equal(rows().length, 10, "the previous rows stay on screen");
    assert.equal(
        harness.byId("import-jobs-status").textContent,
        "Could not load import jobs; retrying…",
    );
    assert.equal(harness.byId("import-jobs-status").dataset.state, "error");
});
