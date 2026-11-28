import { newElement } from "./dom.js";

export function renderPagination(container, current, totalPages, goToPage) {
    container.replaceChildren();

    const hasPages = totalPages > 0;
    container.append(
        paginationButton(
            "Previous",
            current - 1,
            current <= 1 || !hasPages,
            "Previous page",
            goToPage,
        ),
    );

    if (hasPages) {
        for (const item of paginationItems(current, totalPages)) {
            if (item === "ellipsis") {
                const ellipsis = newElement(
                    "span",
                    "pagination__ellipsis",
                    "…",
                );
                ellipsis.setAttribute("aria-hidden", "true");
                container.append(ellipsis);
                continue;
            }

            const button = paginationButton(
                String(item),
                item,
                false,
                `Page ${item}`,
                goToPage,
            );
            if (item === current) {
                button.setAttribute("aria-current", "page");
                button.disabled = true;
            }
            container.append(button);
        }
    }

    container.append(
        paginationButton(
            "Next",
            current + 1,
            !hasPages || current >= totalPages,
            "Next page",
            goToPage,
        ),
    );
}

export function paginationButton(text, page, disabled, label, goToPage) {
    const button = newElement("button", "pagination__button", text);
    button.type = "button";
    button.disabled = disabled;
    button.setAttribute("aria-label", label);
    button.addEventListener("click", () => goToPage(page));
    return button;
}

export function paginationItems(current, totalPages) {
    if (totalPages <= 7) {
        return Array.from({ length: totalPages }, (_, index) => index + 1);
    }

    const items = [1];
    const start = Math.max(2, current - 1);
    const end = Math.min(totalPages - 1, current + 1);

    if (start > 2) {
        items.push("ellipsis");
    }
    for (let page = start; page <= end; page += 1) {
        items.push(page);
    }
    if (end < totalPages - 1) {
        items.push("ellipsis");
    }
    items.push(totalPages);

    return items;
}

export function totalPageCount(itemCount, pageSize) {
    return itemCount === 0 ? 0 : Math.ceil(itemCount / pageSize);
}

export function clampPage(page, totalPages) {
    if (totalPages === 0) {
        return 1;
    }
    return Math.min(Math.max(page, 1), totalPages);
}
