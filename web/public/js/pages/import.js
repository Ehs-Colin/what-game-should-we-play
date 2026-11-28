// Import Steam user page: markup lives in web/public/pages/import.html.
import { apiFetch, errorMessage, isAbort, readError } from "../core/api.js";
import { badge, formatCount, formatDateTime } from "../core/dom.js";
import { currentRoute, registerPage } from "../core/router.js";
import { PROFILE_ID_PREFIX, PROFILE_PREFIX } from "../core/ui.js";

const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_CUSTOM_USERNAME_LENGTH = 255; // mirrors the server's name limit
const form = document.querySelector("#lookup-form");
const input = document.querySelector("#steam-name");
const button = document.querySelector("#lookup-button");
const status = document.querySelector("#status");
const result = document.querySelector("#result");
const resultName = document.querySelector("#result-name");
const steamID = document.querySelector("#steam-id");
const resultSource = document.querySelector("#result-source");
const customUsernameRow = document.querySelector("#custom-username-row");
const customUsernameInput = document.querySelector("#custom-username");
const resultStatusBadge = document.querySelector("#result-status-badge");
const resultAvatarRow = document.querySelector("#result-avatar-row");
const resultAvatar = document.querySelector("#result-avatar");
const resultPersona = document.querySelector("#result-persona");
const resultOwned = document.querySelector("#result-owned");
const resultWishlist = document.querySelector("#result-wishlist");
const resultLastImport = document.querySelector("#result-last-import");
const resultImportError = document.querySelector("#result-import-error");
const resultActions = document.querySelector("#result-actions");
const importButton = document.querySelector("#import-button");
const updateButton = document.querySelector("#update-button");
const jobSection = document.querySelector("#job");
const jobStatus = document.querySelector("#job-status");
const jobProgress = document.querySelector("#job-progress");
const jobSkipped = document.querySelector("#job-skipped");
const jobFailed = document.querySelector("#job-failed");
const jobError = document.querySelector("#job-error");
let importToken = 0;
let lookupController = null;
let lookupBusy = false;
let pollTimer = null;
let pollController = null;
let lastJob = null;
let pollDeadline = 0;

// The last lookup payload plus the normalized name that produced it. Import
// and Update send both so the server can reject a stale preview with a 409.
let currentLookup = null;
let currentLookupName = "";

// "id" when the lookup input was a SteamID64; "vanity" otherwise. Import
// requests built in ID mode skip vanityUrl entirely.
let currentLookupMode = "vanity";

form.addEventListener("submit", (event) => {
    event.preventDefault();
    void search();
});

importButton.addEventListener("click", () => void startImport(false));

updateButton.addEventListener("click", () => void startImport(true));

// The custom-username field belongs to the ID path only: show it while the
// current input reads as a SteamID64 and clear it on every switch back.
input.addEventListener("input", () => {
    const isSteamID = detectSteamID(normalizeName(input.value));
    customUsernameRow.hidden = !isSteamID;
    if (!isSteamID) {
        customUsernameInput.value = "";
    }
});

// search performs the read-only lookup. A 200 renders the state the server
// computed; a 404 means neither the database nor Steam knows the name. A
// lookup never posts, so it can never write a row or queue a job.
async function search() {
    const token = ++importToken;
    lookupController?.abort();
    stopPolling();
    lastJob = null;

    const controller = new AbortController();
    lookupController = controller;

    const name = normalizeName(input.value);
    resetView();

    if (!name) {
        setStatus("Enter a Steam name.", "error");
        input.focus();
        return;
    }

    // Remember how this lookup was entered so Import/Update build the right
    // request body; keep the label field in step with the detected mode.
    currentLookupMode = detectSteamID(name) ? "id" : "vanity";
    customUsernameRow.hidden = currentLookupMode !== "id";

    setBusy(true);
    setStatus(`Looking up “${name}”…`);

    try {
        const response = await apiFetch(lookupURL(name), {
            headers: { Accept: "application/json" },
            signal: controller.signal,
        });
        if (!isCurrent(token)) {
            return;
        }

        if (response.status === 200) {
            const body = await response.json();
            if (!isCurrent(token)) {
                return;
            }
            currentLookupName = name;
            applyLookup(body, token);
            prefillCustomUsername(body);
            return;
        }

        if (response.status === 404) {
            setStatus(
                "Steam user not found. Check the name and try again.",
                "error",
            );
            return;
        }

        throw await readError(response);
    } catch (error) {
        if (isAbort(error) || !isCurrent(token)) {
            return;
        }
        setStatus(errorMessage(error), "error");
    } finally {
        if (isCurrent(token)) {
            setBusy(false);
            lookupController = null;
        }
    }
}

function startPolling(job, token) {
    lastJob = job;
    pollDeadline = Date.now() + POLL_TIMEOUT_MS;
    renderJob(job);

    if (onImportRoute()) {
        void pollOnce(token);
    }
}

async function pollOnce(token) {
    if (token !== importToken || !onImportRoute() || !lastJob) {
        return;
    }
    if (Date.now() > pollDeadline) {
        setStatus(
            "The import is taking longer than expected. Look up the user again to see its status.",
            "error",
        );
        return;
    }

    pollController?.abort();
    const controller = new AbortController();
    pollController = controller;
    let shouldContinue = true;

    try {
        const response = await apiFetch(jobURL(lastJob.id), {
            headers: { Accept: "application/json" },
            signal: controller.signal,
        });
        if (token !== importToken || !onImportRoute()) {
            return;
        }

        if (response.status === 200) {
            const currentJob = await response.json();
            if (token !== importToken || !onImportRoute()) {
                return;
            }
            lastJob = currentJob;
            renderJob(currentJob);
            if (
                currentJob.status === "succeeded" ||
                currentJob.status === "failed"
            ) {
                shouldContinue = false;
                handleJobTerminal(currentJob, token);
            } else {
                updateLatestImport(currentJob);
            }
        } else if (response.status === 404) {
            jobStatus.textContent = "Import job not found.";
            setStatus("Import job not found.", "error");
            lastJob = null;
            shouldContinue = false;
        } else {
            jobStatus.textContent = "Could not read import status; retrying…";
        }
    } catch (error) {
        if (isAbort(error) || token !== importToken || !onImportRoute()) {
            return;
        }
        jobStatus.textContent = "Could not read import status; retrying…";
    } finally {
        if (pollController === controller) {
            pollController = null;
        }
    }

    if (shouldContinue && token === importToken && onImportRoute()) {
        pollTimer = setTimeout(() => {
            pollTimer = null;
            void pollOnce(token);
        }, POLL_INTERVAL_MS);
    }
}

function stopPolling() {
    if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
    }
    pollController?.abort();
    pollController = null;
}

function enterImport() {
    if (
        lastJob &&
        (lastJob.status === "queued" || lastJob.status === "running")
    ) {
        void pollOnce(importToken);
    }
}

function leaveImport() {
    lookupController?.abort();
    if (lookupBusy) {
        setBusy(false);
        setStatus("");
    }
    stopPolling();
}

function onImportRoute() {
    return currentRoute === "import";
}

function renderJob(job) {
    if (!job) {
        return;
    }

    jobSection.hidden = false;
    jobStatus.textContent = jobStatusMessage(job);
    jobProgress.textContent = `${job.processedApps ?? 0} / ${job.totalApps ?? 0}`;
    jobSkipped.textContent = String(job.skippedApps ?? 0);
    jobFailed.textContent = String(job.failedApps ?? 0);

    if (job.error) {
        jobError.textContent = job.error;
        jobError.hidden = false;
    } else {
        jobError.textContent = "";
        jobError.hidden = true;
    }
}

function jobStatusMessage(job) {
    switch (job.status) {
        case "queued":
            return "Queued for import.";
        case "running":
            return "Importing your library…";
        case "succeeded":
            return "Import complete.";
        case "failed":
            return "Import failed.";
        default:
            return `Import status: ${job.status ?? "unknown"}.`;
    }
}

// UI copy per import state from GET /api/steamusers. The tones reuse the
// shared .badge styles.
const IMPORT_STATE_META = {
    not_imported: { label: "Not imported", tone: "none" },
    queued: { label: "Queued", tone: "queued" },
    running: { label: "Importing", tone: "running" },
    up_to_date: { label: "Up to date", tone: "succeeded" },
    out_of_date: { label: "Out of date", tone: "out-of-date" },
};

// applyLookup renders a lookup payload: the summary, the badge, the action
// buttons, and polling for an in-flight job. options.keepJob leaves a visible
// completed job panel alone; options.status overrides the state message.
function applyLookup(body, token, options = {}) {
    currentLookup = body;
    renderResultSummary(body);
    applyImportState(body, token, options);
}

function renderResultSummary(body) {
    const user = body.steamUser ?? {};
    const latest = body.latestImport ?? null;

    resultName.textContent = user.name ?? "";
    // Steam IDs exceed JavaScript's safe integer range, so keep the value as
    // text and never convert it to a number.
    steamID.textContent =
        user.steamId === null || user.steamId === undefined
            ? ""
            : String(user.steamId);
    resultPersona.textContent = user.personaName || "—";
    if (body.source === "database") {
        resultSource.textContent = user.customUsername
            ? "Stored in the database (custom username)"
            : "Stored in the database";
    } else {
        resultSource.textContent = "Resolved with Steam";
    }
    resultOwned.textContent =
        body.ownedAppCount === null || body.ownedAppCount === undefined
            ? "—"
            : formatCount(body.ownedAppCount);
    resultWishlist.textContent =
        body.wishlistAppCount === null || body.wishlistAppCount === undefined
            ? "—"
            : formatCount(body.wishlistAppCount);
    resultLastImport.textContent = lastImportText(latest);

    // Users without profile data have no avatar, matching View User.
    const avatar = user.avatarMedium || user.avatarFull || user.avatar;
    if (avatar) {
        resultAvatar.src = avatar;
        resultAvatarRow.hidden = false;
    } else {
        resultAvatar.removeAttribute("src");
        resultAvatarRow.hidden = true;
    }

    if (latest?.error) {
        resultImportError.textContent = latest.error;
        resultImportError.hidden = false;
    } else {
        resultImportError.textContent = "";
        resultImportError.hidden = true;
    }

    const meta = IMPORT_STATE_META[body.importState] ?? {
        label: String(body.importState ?? "Unknown"),
        tone: "unknown",
    };
    resultStatusBadge.textContent = meta.label;
    resultStatusBadge.dataset.status = meta.tone;

    result.hidden = false;
}

// applyImportState shows exactly the action the server state allows: an
// active job polls with both buttons hidden, a never-imported user offers
// Import, and a stale or failed one offers Update.
function applyImportState(body, token, options = {}) {
    const state = body.importState;
    const latest = body.latestImport ?? null;

    const showImport = state === "not_imported";
    const showUpdate = state === "out_of_date";
    importButton.hidden = !showImport;
    updateButton.hidden = !showUpdate;
    resultActions.hidden = !showImport && !showUpdate;

    if ((state === "queued" || state === "running") && latest) {
        startPolling(latest, token);
    } else if (!options.keepJob) {
        jobSection.hidden = true;
    }

    if (options.status !== undefined) {
        setStatus(options.status, options.statusState);
    } else {
        setStatus(stateMessage(state, latest));
    }
}

function stateMessage(state, latest) {
    switch (state) {
        case "not_imported":
            return "Not in the database yet. Check the Steam profile, then choose Import User.";
        case "queued":
            return "Import queued.";
        case "running":
            return "Import in progress…";
        case "up_to_date":
            return "Up to date.";
        case "out_of_date":
            return latest?.status === "failed"
                ? "The last import failed. Choose Update user to try again."
                : "The last successful import is out of date. Choose Update user to refresh it.";
        default:
            return "";
    }
}

// startImport posts the name and Steam ID from the last lookup. force is the
// Update user path: the server always starts a fresh job unless one is
// already active. A 409 means the name no longer matches the previewed ID.
async function startImport(force) {
    if (!currentLookup?.steamUser) {
        return;
    }

    const token = ++importToken;
    lookupController?.abort();
    stopPolling();
    lastJob = null;

    const controller = new AbortController();
    lookupController = controller;

    // ID mode imports skip vanity resolution entirely: the previewed (or
    // entered) Steam ID is the identifier and the optional label rides
    // along. Vanity mode keeps today's body.
    const steamIDValue = String(currentLookup.steamUser.steamId ?? "");
    const request =
        currentLookupMode === "id"
            ? {
                  steamId: steamIDValue,
                  customUsername: customUsernameInput.value.trim(),
                  force,
              }
            : {
                  vanityUrl: currentLookupName,
                  steamId: steamIDValue,
                  force,
              };

    setBusy(true);
    setActionsBusy(true);
    setStatus(force ? "Starting update…" : "Starting import…");

    try {
        const response = await apiFetch("/api/steamuser", {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
            },
            body: JSON.stringify(request),
            signal: controller.signal,
        });
        if (!isCurrent(token)) {
            return;
        }

        if (response.status === 404 || response.status === 409) {
            const error = await readError(response);
            setStatus(error.message, "error");
            // In ID mode a 409 is the taken-username guidance: keep the
            // label focused for the retry.
            if (response.status === 409 && currentLookupMode === "id") {
                customUsernameInput.focus();
            }
            return;
        }
        if (!response.ok) {
            throw await readError(response);
        }

        const body = await response.json();
        if (!isCurrent(token)) {
            return;
        }

        const job = body.importJob ?? null;
        const payload = {
            ...currentLookup,
            steamUser: body.steamUser ?? currentLookup.steamUser,
            source: "database",
            latestImport: job,
            hasActiveJob: isJobActive(job),
        };
        const state = stateFromJob(job);
        if (state) {
            payload.importState = state;
        }
        // An active state starts polling from applyImportState; only a
        // terminal job needs the completion handler directly.
        applyLookup(payload, token, { keepJob: true });
        if (job && isJobTerminal(job)) {
            handleJobTerminal(job, token);
        }
    } catch (error) {
        if (isAbort(error) || !isCurrent(token)) {
            return;
        }
        setStatus(errorMessage(error), "error");
    } finally {
        if (isCurrent(token)) {
            setBusy(false);
            setActionsBusy(false);
            lookupController = null;
        }
    }
}

// handleJobTerminal folds a finished job into the rendered state. A success
// keeps the completed job panel visible and re-reads the lookup for fresh
// counts; a failure offers Update user for a retry.
function handleJobTerminal(job, token) {
    if (!currentLookup) {
        return;
    }
    const succeeded = job.status === "succeeded";
    const payload = {
        ...currentLookup,
        latestImport: job,
        hasActiveJob: false,
        importState: succeeded ? "up_to_date" : "out_of_date",
    };
    if (succeeded) {
        applyLookup(payload, token, {
            keepJob: true,
            status: "Import complete.",
        });
        void refreshCounts(token);
    } else {
        applyLookup(payload, token, {
            keepJob: true,
            status: "Import failed. Choose Update user to retry.",
            statusState: "error",
        });
    }
}

// refreshCounts silently re-reads the lookup after a successful import so
// the owned and wishlist counts come from the database, keeping the
// completed job panel on screen.
async function refreshCounts(token) {
    if (!currentLookupName) {
        return;
    }

    const controller = new AbortController();
    try {
        const response = await apiFetch(lookupURL(currentLookupName), {
            headers: { Accept: "application/json" },
            signal: controller.signal,
        });
        if (!isCurrent(token) || !onImportRoute()) {
            return;
        }
        if (response.status !== 200) {
            return;
        }
        const body = await response.json();
        if (!isCurrent(token)) {
            return;
        }
        applyLookup(body, token, {
            keepJob: true,
            status: "Import complete.",
        });
    } catch {
        // The pre-import counts stay; the next lookup refreshes them.
    }
}

// updateLatestImport keeps the lookup payload and the summary's last-import
// row in step with an active job while polling.
function updateLatestImport(job) {
    if (!currentLookup) {
        return;
    }
    currentLookup = {
        ...currentLookup,
        latestImport: job,
        hasActiveJob: isJobActive(job),
    };
    resultLastImport.textContent = lastImportText(job);
}

// stateFromJob maps a job status to the import state it implies right now.
function stateFromJob(job) {
    switch (job?.status) {
        case "queued":
            return "queued";
        case "running":
            return "running";
        case "succeeded":
            return "up_to_date";
        case "failed":
            return "out_of_date";
        default:
            return null;
    }
}

function isJobActive(job) {
    return Boolean(
        job && (job.status === "queued" || job.status === "running"),
    );
}

function isJobTerminal(job) {
    return Boolean(
        job && (job.status === "succeeded" || job.status === "failed"),
    );
}

function lastImportText(job) {
    if (!job) {
        return "—";
    }
    const labels = {
        queued: "Queued",
        running: "Started",
        succeeded: "Succeeded",
        failed: "Failed",
    };
    const label = labels[job.status] ?? String(job.status ?? "Unknown");
    const when = job.finishedAt || job.startedAt || job.createdAt;
    return when ? `${label} ${formatDateTime(when)}` : label;
}

function resetView() {
    currentLookup = null;
    currentLookupName = "";
    currentLookupMode = "vanity";

    result.hidden = true;
    jobSection.hidden = true;

    resultStatusBadge.textContent = "";
    resultStatusBadge.dataset.status = "none";
    resultName.textContent = "";
    steamID.textContent = "";
    resultPersona.textContent = "";
    resultSource.textContent = "";
    resultOwned.textContent = "";
    resultWishlist.textContent = "";
    resultLastImport.textContent = "";

    resultAvatar.removeAttribute("src");
    resultAvatarRow.hidden = true;

    resultImportError.textContent = "";
    resultImportError.hidden = true;

    importButton.hidden = true;
    updateButton.hidden = true;
    resultActions.hidden = true;
    setActionsBusy(false);

    jobStatus.textContent = "";
    jobProgress.textContent = "";
    jobSkipped.textContent = "";
    jobFailed.textContent = "";
    jobError.textContent = "";
    jobError.hidden = true;

    setStatus("");
}

function setStatus(message, state) {
    status.textContent = message;
    if (state) {
        status.dataset.state = state;
    } else {
        delete status.dataset.state;
    }
}

function setBusy(busy) {
    lookupBusy = busy;
    input.disabled = busy;
    button.disabled = busy;
}

function setActionsBusy(busy) {
    importButton.disabled = busy;
    updateButton.disabled = busy;
    customUsernameInput.disabled = busy;
}

function normalizeName(rawValue) {
    let name = rawValue.trim();
    if (name.toLowerCase().startsWith(PROFILE_PREFIX)) {
        name = name.slice(PROFILE_PREFIX.length);
    } else if (name.toLowerCase().startsWith(PROFILE_ID_PREFIX)) {
        name = name.slice(PROFILE_ID_PREFIX.length);
    }
    return name.replace(/\/+$/, "").trim();
}

// detectSteamID reads normalized input as a SteamID64 when it is pure
// digits. The comparison stays on the string — IDs exceed JavaScript's safe
// integer range — and the server does the authoritative validation.
function detectSteamID(value) {
    return /^\d{1,19}$/.test(value);
}

// prefillCustomUsername seeds the label with the looked-up persona name
// after a first-import ID search — a read-only Steam preview of an
// unstored user — when the field is still blank, so the stored name starts
// as the person's real display name instead of the bare ID. Stored rows are
// left alone: a blank label there means "keep the existing name", and
// prefilling would silently rename the user on the next Update click.
// Anything the user already typed always wins.
function prefillCustomUsername(body) {
    if (currentLookupMode !== "id" || body?.source !== "steam") {
        return;
    }
    if (customUsernameInput.value.trim() !== "") {
        return;
    }
    const persona = body?.steamUser?.personaName;
    if (!persona) {
        return;
    }
    customUsernameInput.value = [...persona]
        .slice(0, MAX_CUSTOM_USERNAME_LENGTH)
        .join("");
}

function lookupURL(name) {
    return `/api/steamusers?name=${encodeURIComponent(name)}`;
}

function jobURL(id) {
    return `/api/import-jobs/${encodeURIComponent(id)}`;
}

function isCurrent(token) {
    return token === importToken;
}

registerPage("import", { enter: enterImport, leave: leaveImport });
