// DOM helpers shared by every page.

const numberFormatter = new Intl.NumberFormat();

const importDateFormatter = new Intl.DateTimeFormat([], {
    dateStyle: "medium",
    timeStyle: "short",
});

export function newElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) {
        element.className = className;
    }
    if (text !== undefined) {
        element.textContent = text;
    }
    return element;
}

export function badge(text, status) {
    const node = newElement("span", "badge", text);
    node.dataset.status = status;
    return node;
}

export function formatCount(value) {
    const number = Number(value);
    return Number.isFinite(number) ? numberFormatter.format(number) : "—";
}

export function formatDateTime(value) {
    if (!value) {
        return "";
    }
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? String(value)
        : importDateFormatter.format(date);
}

export function detailRow(label, value) {
    const row = newElement("div", "details__row");
    row.append(newElement("dt", "", label), newElement("dd", "", value));
    return row;
}

export function detailRowNode(label, node) {
    const row = newElement("div", "details__row");
    const value = newElement("dd");
    value.append(node);
    row.append(newElement("dt", "", label), value);
    return row;
}

export function safeExternalURL(value) {
    if (typeof value !== "string" || value.trim() === "") {
        return "";
    }
    try {
        const url = new URL(value.trim());
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return "";
        }
        return url.href;
    } catch {
        return "";
    }
}
