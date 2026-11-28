import {
    badge,
    detailRow,
    detailRowNode,
    formatCount,
    newElement,
    safeExternalURL,
} from "./dom.js";

export const PROFILE_PREFIX = "https://steamcommunity.com/id/";
export const PROFILE_ID_PREFIX = "https://steamcommunity.com/profiles/";

export const SEARCH_PAGE_SIZES = [10, 25, 50];

export const SEARCH_SORT_DEFAULT_DIRECTIONS = {
    name: "asc",
    updated: "desc",
    owned: "desc",
    wishlist: "desc",
};

export function searchPageSizeFromValue(value) {
    const number = Number(value);
    return SEARCH_PAGE_SIZES.includes(number) ? number : 10;
}

export function importStatus(latestStatus) {
    switch (latestStatus) {
        case "queued":
            return { label: "Pending", tone: "queued" };
        case "running":
            return { label: "Processing", tone: "running" };
        case "succeeded":
            return { label: "Available", tone: "succeeded" };
        default:
            return { label: "Out-of-Date", tone: "out-of-date" };
    }
}

export function sortSteamUsers(users, sort, direction) {
    const multiplier = direction === "desc" ? -1 : 1;

    return [...users].sort((left, right) => {
        const primary = compareSearchField(left, right, sort);
        if (primary !== 0) {
            return primary * multiplier;
        }
        const byName = compareSearchNames(left, right);
        if (byName !== 0) {
            return byName;
        }
        return String(left.steamId).localeCompare(String(right.steamId));
    });
}

export function compareSearchField(left, right, field) {
    switch (field) {
        case "updated":
            return compareSearchDates(left, right);
        case "owned":
            return (
                countValue(left.ownedAppCount) - countValue(right.ownedAppCount)
            );
        case "wishlist":
            return (
                countValue(left.wishlistAppCount) -
                countValue(right.wishlistAppCount)
            );
        case "name":
        default:
            return compareSearchNames(left, right);
    }
}

export function compareSearchNames(left, right) {
    return String(left.name ?? "").localeCompare(
        String(right.name ?? ""),
        undefined,
        {
            sensitivity: "base",
        },
    );
}

export function compareSearchDates(left, right) {
    const leftTime = Date.parse(left.updatedAt ?? "");
    const rightTime = Date.parse(right.updatedAt ?? "");
    return (
        (Number.isNaN(leftTime) ? 0 : leftTime) -
        (Number.isNaN(rightTime) ? 0 : rightTime)
    );
}

export function countValue(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
}

export function buildSteamUserRows(user, index, options = {}) {
    const idPrefix = options.idPrefix ?? "search-user-details";
    const row = document.createElement("tr");
    row.className = "app-row";

    const nameCell = newElement("td", "app-cell");
    const body = newElement("div", "app-cell__body");
    const avatar = user.avatarMedium || user.avatarFull || user.avatar;
    if (avatar) {
        const image = newElement(
            "img",
            "app-cell__image app-cell__image--avatar",
        );
        image.src = avatar;
        image.alt = "";
        image.loading = "lazy";
        body.append(image);
    }

    const info = newElement("div", "app-cell__info");
    const nameLink = newElement("a", "app-cell__name", user.name ?? "");
    nameLink.href = `/user?name=${encodeURIComponent(user.name ?? "")}`;
    nameLink.dataset.route = "/user";
    // Custom-labeled users (imported by Steam ID) get a quiet badge beside
    // the name so the handle is not mistaken for a real vanity. Group member
    // rows reuse this builder and get it for free.
    const nameRow = newElement("div", "app-cell__name-row");
    nameRow.append(nameLink);
    if (user.customUsername) {
        nameRow.append(badge("Custom name", "none"));
    }
    info.append(nameRow);

    // Match View User's Wishlist privacy line: the privacy state is a badge,
    // not plain text, so Public stays green and Private stays red.
    const counts = newElement("p", "app-cell__meta");
    counts.append(
        document.createTextNode(
            `Owned: ${formatCount(user.ownedAppCount)} / Wishlist: ${formatCount(
                user.wishlistAppCount,
            )} `,
        ),
        badge(
            user.wishlistPrivate ? "Private" : "Public",
            user.wishlistPrivate ? "private" : "public",
        ),
    );
    info.append(counts);

    body.append(info);
    nameCell.append(body);

    const status = importStatus(user.latestImportStatus ?? null);
    const statusCell = newElement("td");
    statusCell.append(badge(status.label, status.tone));

    const detailsID = `${idPrefix}-${user.steamId ?? "unknown"}-${index}`;
    const actionCell = options.actionCell ? options.actionCell(user) : null;

    const detailsRow = document.createElement("tr");
    detailsRow.className = "app-details-row";
    detailsRow.hidden = true;

    const detailsCell = newElement("td", "app-details-cell");
    detailsCell.colSpan = actionCell ? 4 : 3;

    const details = newElement("div", "app-details");
    details.id = detailsID;
    details.append(
        buildSearchResultDetails(user, {
            includeGroups: options.includeGroups === true,
        }),
    );
    detailsCell.append(details);
    detailsRow.append(detailsCell);

    const expandCell = buildExpandToggle(
        user.name ?? "user",
        detailsID,
        detailsRow,
    );

    row.append(nameCell, statusCell);
    if (actionCell) {
        row.append(actionCell);
    }
    row.append(expandCell);

    return [row, detailsRow];
}

export function buildExpandToggle(label, detailsID, detailsRow, options = {}) {
    const toggle = newElement("button", "button--secondary app-expand");
    toggle.type = "button";

    const expanded = options.expanded === true;
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.setAttribute("aria-controls", detailsID);
    toggle.setAttribute(
        "aria-label",
        expanded ? `Hide details for ${label}` : `Show details for ${label}`,
    );
    detailsRow.hidden = !expanded;

    const chevron = newElement("span", "app-expand__chevron");
    chevron.setAttribute("aria-hidden", "true");
    toggle.append(chevron);

    toggle.addEventListener("click", () => {
        const nextExpanded = toggle.getAttribute("aria-expanded") !== "true";
        toggle.setAttribute("aria-expanded", String(nextExpanded));
        toggle.setAttribute(
            "aria-label",
            nextExpanded
                ? `Hide details for ${label}`
                : `Show details for ${label}`,
        );
        detailsRow.hidden = !nextExpanded;
        options.onToggle?.(nextExpanded);
    });

    const expandCell = newElement("td", "app-expand-cell");
    expandCell.append(toggle);
    return expandCell;
}

export function buildSearchResultDetails(user, options = {}) {
    const details = newElement("dl", "details app-details__list");
    // Steam IDs exceed JavaScript's safe integer range, so keep them as text.
    details.append(
        detailRow("Steam user name", user.name ?? ""),
        detailRow("Steam ID", String(user.steamId ?? "")),
        detailRow("Personaname", user.personaName || "—"),
        buildProfileURLRow(user.profileUrl),
    );
    if (options.includeGroups) {
        details.append(buildUserGroupsDetailRow(user.groups));
    }
    return details;
}

export function buildUserGroupsDetailRow(groups) {
    const visibleGroups = Array.isArray(groups) ? groups : [];
    if (visibleGroups.length === 0) {
        return detailRow("Groups", "—");
    }

    const row = newElement("div", "details__row details__row--chips");
    const value = newElement("dd", "details__chips");
    value.append(...visibleGroups.map(buildGroupChip));
    row.append(newElement("dt", "", "Groups"), value);
    return row;
}

export function buildGroupChip(group) {
    const chip = newElement("span", "query-users__chip");
    const link = newElement("a", "query-users__name", group.name ?? "");
    link.href = buildGroupURL(group.name);
    link.dataset.route = "/group";
    chip.append(link);
    return chip;
}

export function buildProfileURLRow(profileUrl) {
    const href = safeExternalURL(profileUrl);
    if (!href) {
        return detailRow("Profile URL", "—");
    }

    const link = newElement("a", "app-details__website", href);
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return detailRowNode("Profile URL", link);
}

export function searchStat(label, value) {
    const row = newElement("div", "result__stat");
    row.append(newElement("dt", "", label), newElement("dd", "", value));
    return row;
}

export function buildGroupURL(name) {
    return `/group?name=${encodeURIComponent(name ?? "")}`;
}

export function groupStatus(group) {
    if (countValue(group.memberCount) === 0) {
        return { label: "Empty", tone: "none" };
    }
    if (countValue(group.unavailableMemberCount) > 0) {
        return { label: "Unavailable", tone: "failed" };
    }
    return { label: "Available", tone: "succeeded" };
}

export function setGroupFormStatus(element, message, state) {
    element.textContent = message;
    if (state) {
        element.dataset.state = state;
    } else {
        delete element.dataset.state;
    }
}

export function appPriceLabel(app) {
    const formatted =
        typeof app.priceFinalFormatted === "string"
            ? app.priceFinalFormatted.trim()
            : "";
    const discount = countValue(app.priceDiscountPercent);
    const initial = formatAppPrice(app.priceInitial, app.priceCurrency);

    if (formatted && discount > 0) {
        return initial
            ? `${formatted}, ${discount}% off from ${initial}`
            : `${formatted}, ${discount}% off`;
    }
    return formatted || "View on Steam";
}

export function buildAppPriceContent(app) {
    const formatted =
        typeof app.priceFinalFormatted === "string"
            ? app.priceFinalFormatted.trim()
            : "";
    const discount = countValue(app.priceDiscountPercent);
    const initial = formatAppPrice(app.priceInitial, app.priceCurrency);

    if (discount <= 0 || (!formatted && !initial)) {
        return document.createTextNode(formatted || "View on Steam");
    }

    const price = newElement("span", "app-store__price");
    price.append(newElement("span", "app-store__discount", `-${discount}%`));

    const amounts = newElement("span", "app-store__amounts");
    if (initial) {
        amounts.append(newElement("s", "app-store__original", initial));
    }
    if (formatted) {
        amounts.append(newElement("span", "app-store__final", formatted));
    }
    price.append(amounts);

    return price;
}

export function appReleaseLabel(app) {
    const releaseDate =
        typeof app.releaseDate === "string" ? app.releaseDate.trim() : "";
    if (releaseDate) {
        return app.releaseComingSoon === true
            ? `${releaseDate} (coming soon)`
            : releaseDate;
    }
    return app.releaseComingSoon === true ? "Coming soon" : "—";
}

export function appPriceDetail(app) {
    const formatted =
        typeof app.priceFinalFormatted === "string"
            ? app.priceFinalFormatted.trim()
            : "";
    const discount = countValue(app.priceDiscountPercent);
    const initial = formatAppPrice(app.priceInitial, app.priceCurrency);

    if (formatted && discount > 0) {
        return initial
            ? `${formatted} (${discount}% off from ${initial})`
            : `${formatted} (${discount}% off)`;
    }
    return formatted || "—";
}

export function formatAppPrice(cents, currency) {
    if (
        !Number.isInteger(cents) ||
        typeof currency !== "string" ||
        !/^[A-Za-z]{3}$/.test(currency)
    ) {
        return "";
    }
    try {
        return new Intl.NumberFormat(undefined, {
            style: "currency",
            currency: currency.toUpperCase(),
        }).format(cents / 100);
    } catch {
        return "";
    }
}

export function appPlatformsLabel(app) {
    const platforms = [];
    if (app.platformWindows === true) {
        platforms.push("Windows");
    }
    if (app.platformMac === true) {
        platforms.push("macOS");
    }
    if (app.platformLinux === true) {
        platforms.push("Linux");
    }
    return platforms.length > 0 ? platforms.join(", ") : "—";
}

export function buildAppWebsiteRow(website) {
    const href = safeExternalURL(website);
    if (!href) {
        return detailRow("Website", "—");
    }

    const link = newElement("a", "app-details__website", href);
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return detailRowNode("Website", link);
}
