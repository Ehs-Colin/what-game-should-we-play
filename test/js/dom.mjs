// Dependency-free DOM stub for the front-end suites in test/js.
//
// It parses the real shell (web/public/index.html with its page partials
// inlined), so selectors and the initial hidden/checked state come from the
// markup the server actually renders. Everything the page modules touch is
// implemented: querySelector(All), closest, dataset, classList, events with
// bubbling, history/location, virtual timers, and a scriptable fetch.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PUBLIC_DIR = join(REPO_ROOT, "web", "public");

const VOID_TAGS = new Set([
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
    "param", "source", "track", "wbr",
]);

// ---------------------------------------------------------------- nodes

export class ElementCSSStyle {
    constructor() {
        this.properties = new Map();
    }

    setProperty(name, value) {
        this.properties.set(name, String(value));
    }

    getPropertyValue(name) {
        return this.properties.get(name) ?? "";
    }

    removeProperty(name) {
        this.properties.delete(name);
    }
}

export class Node {
    constructor(nodeType, owner) {
        this.nodeType = nodeType;
        this.childNodes = [];
        this.parentNode = null;
        this.owner = owner;
    }

    get children() {
        return this.childNodes.filter((child) => child instanceof Element);
    }

    get nextSibling() {
        if (!this.parentNode) return null;
        const siblings = this.parentNode.childNodes;
        return siblings[siblings.indexOf(this) + 1] ?? null;
    }

    get previousSibling() {
        if (!this.parentNode) return null;
        const siblings = this.parentNode.childNodes;
        return siblings[siblings.indexOf(this) - 1] ?? null;
    }

    append(...nodes) {
        for (const node of nodes) {
            if (typeof node === "string") {
                this.appendChild(new TextNode(node, this.owner));
            } else if (node instanceof DocumentFragment) {
                this.append(...[...node.childNodes]);
                node.childNodes = [];
            } else {
                this.appendChild(node);
            }
        }
    }

    appendChild(node) {
        node.parentNode?.removeChild(node);
        node.parentNode = this;
        this.childNodes.push(node);
        return node;
    }

    removeChild(node) {
        const index = this.childNodes.indexOf(node);
        if (index !== -1) {
            this.childNodes.splice(index, 1);
            node.parentNode = null;
        }
        return node;
    }

    remove() {
        this.parentNode?.removeChild(this);
    }

    replaceChildren(...nodes) {
        for (const child of this.childNodes) child.parentNode = null;
        this.childNodes = [];
        this.append(...nodes);
    }

    get textContent() {
        return this.childNodes.map((child) => child.textContent ?? "").join("");
    }

    set textContent(value) {
        for (const child of this.childNodes) child.parentNode = null;
        this.childNodes = [];
        if (value !== "" && value !== null && value !== undefined) {
            this.appendChild(new TextNode(String(value), this.owner));
        }
    }

    descendants() {
        const out = [];
        const walk = (node) => {
            for (const child of node.childNodes) {
                out.push(child);
                walk(child);
            }
        };
        walk(this);
        return out;
    }

    querySelectorAll(selector) {
        const matcher = compileSelector(selector, this.owner);
        const matches = this.descendants().filter((node) => node instanceof Element && matcher(node));
        this.owner?.recordLookup(selector, matches.length);
        return matches;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
    }

    closest(selector) {
        const matcher = compileSelector(selector, this.owner);
        let node = this;
        while (node instanceof Element) {
            if (matcher(node)) return node;
            node = node.parentNode;
        }
        return null;
    }

    contains(other) {
        if (other === this) return true;
        return this.descendants().includes(other);
    }
}

export class TextNode extends Node {
    constructor(text, owner) {
        super(3, owner);
        this.data = text;
    }

    get textContent() {
        return this.data;
    }

    set textContent(value) {
        this.data = String(value);
    }

    get outerHTML() {
        return this.data;
    }
}

export class DocumentFragment extends Node {
    constructor(owner) {
        super(11, owner);
    }
}

export class Element extends Node {
    constructor(tag, owner) {
        super(1, owner);
        this.tagName = tag.toUpperCase();
        this.localName = tag.toLowerCase();
        this.attributes = new Map();
        this.listeners = new Map();
        this.style = new ElementCSSStyle();
        this._focused = false;
    }

    // ---- attributes

    getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    setAttribute(name, value) {
        this.attributes.set(name, String(value));
    }

    removeAttribute(name) {
        this.attributes.delete(name);
    }

    hasAttribute(name) {
        return this.attributes.has(name);
    }

    get id() {
        return this.getAttribute("id") ?? "";
    }

    set id(value) {
        this.setAttribute("id", value);
    }

    get className() {
        return this.getAttribute("class") ?? "";
    }

    set className(value) {
        this.setAttribute("class", value);
    }

    get classList() {
        const element = this;
        return {
            add(...names) {
                element.className = [...element.classList._list(), ...names].join(" ");
            },
            remove(...names) {
                element.className = element
                    .classList._list()
                    .filter((name) => !names.includes(name))
                    .join(" ");
            },
            contains(name) {
                return element.classList._list().includes(name);
            },
            _list() {
                return element.className.split(/\s+/).filter(Boolean);
            },
        };
    }

    get dataset() {
        const element = this;
        const toAttribute = (key) => `data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
        return new Proxy(
            {},
            {
                get(_target, key) {
                    if (typeof key !== "string") return undefined;
                    const value = element.getAttribute(toAttribute(key));
                    return value === null ? undefined : value;
                },
                set(_target, key, value) {
                    element.setAttribute(toAttribute(key), value);
                    return true;
                },
                deleteProperty(_target, key) {
                    element.removeAttribute(toAttribute(String(key)));
                    return true;
                },
                has(_target, key) {
                    return element.hasAttribute(toAttribute(String(key)));
                },
                ownKeys() {
                    return [...element.attributes.keys()]
                        .filter((name) => name.startsWith("data-"))
                        .map((name) => name.slice(5).replace(/-(\w)/g, (_m, c) => c.toUpperCase()));
                },
                getOwnPropertyDescriptor() {
                    return { enumerable: true, configurable: true };
                },
            },
        );
    }

    // ---- reflected properties used by the app

    _reflect(name, fallback = "") {
        const value = this.getAttribute(name);
        return value === null ? fallback : value;
    }

    get hidden() {
        return this.hasAttribute("hidden");
    }

    set hidden(value) {
        if (value) this.setAttribute("hidden", "");
        else this.removeAttribute("hidden");
    }

    get disabled() {
        return this.hasAttribute("disabled");
    }

    set disabled(value) {
        if (value) this.setAttribute("disabled", "");
        else this.removeAttribute("disabled");
    }

    get checked() {
        return this.hasAttribute("checked");
    }

    set checked(value) {
        if (value) this.setAttribute("checked", "");
        else this.removeAttribute("checked");
    }

    get open() {
        return this.hasAttribute("open");
    }

    set open(value) {
        if (value) this.setAttribute("open", "");
        else this.removeAttribute("open");
    }

    get value() {
        return this._reflect("value", this.localName === "select" || this.localName === "input" ? "" : undefined);
    }

    set value(next) {
        this.setAttribute("value", next === null || next === undefined ? "" : String(next));
    }

    get type() {
        return this._reflect("type", "text");
    }

    set type(value) {
        this.setAttribute("type", value);
    }

    get href() {
        return this._reflect("href");
    }

    set href(value) {
        this.setAttribute("href", value);
    }

    get src() {
        return this._reflect("src");
    }

    set src(value) {
        this.setAttribute("src", value);
    }

    get alt() {
        return this._reflect("alt");
    }

    set alt(value) {
        this.setAttribute("alt", value);
    }

    get title() {
        return this._reflect("title");
    }

    set title(value) {
        this.setAttribute("title", value);
    }

    get target() {
        return this._reflect("target");
    }

    set target(value) {
        this.setAttribute("target", value);
    }

    get rel() {
        return this._reflect("rel");
    }

    set rel(value) {
        this.setAttribute("rel", value);
    }

    get loading() {
        return this._reflect("loading");
    }

    set loading(value) {
        this.setAttribute("loading", value);
    }

    get name() {
        return this._reflect("name");
    }

    set name(value) {
        this.setAttribute("name", value);
    }

    get colSpan() {
        return Number(this._reflect("colspan", "1"));
    }

    set colSpan(value) {
        this.setAttribute("colspan", String(value));
    }

    // ---- layout helpers

    get scrollWidth() {
        return 360;
    }

    get offsetTop() {
        return 0;
    }

    scrollIntoView() {}

    focus() {
        this.owner?.setActiveElement(this);
    }

    blur() {
        if (this.owner?.activeElement === this) this.owner.setActiveElement(null);
    }

    click() {
        this.dispatchEvent(new DOMEventStub("click", { bubbles: true, button: 0 }));
    }

    reset() {
        for (const node of this.descendants()) {
            if (!(node instanceof Element)) continue;
            if (node.localName === "input" || node.localName === "select" || node.localName === "textarea") {
                if (node.hasAttribute("value")) node.value = node.getAttribute("value");
                else node.value = "";
                if (node.localName === "input" && (node.type === "checkbox" || node.type === "radio")) {
                    node.checked = node.hasAttribute("checked");
                }
            }
        }
    }

    showModal() {
        this.open = true;
    }

    show() {
        this.open = true;
    }

    close() {
        this.open = false;
        this.dispatchEvent(new DOMEventStub("close", { bubbles: false }));
    }

    // ---- events

    addEventListener(type, handler) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(handler);
    }

    removeEventListener(type, handler) {
        const list = this.listeners.get(type);
        if (!list) return;
        const index = list.indexOf(handler);
        if (index !== -1) list.splice(index, 1);
    }

    dispatchEvent(event) {
        event.target ??= this;
        let node = this;
        while (node) {
            event.currentTarget = node;
            for (const handler of [...(node.listeners?.get(event.type) ?? [])]) {
                handler.call(node, event);
            }
            if (!event.bubbles || event.stopPropagationFlag) break;
            node = node.parentNode;
        }
        // document.addEventListener targets the harness, not the tree node.
        if (event.bubbles && !event.stopPropagationFlag && this.owner) {
            event.currentTarget = this.owner;
            for (const handler of [...(this.owner.listenersFor(event.type) ?? [])]) {
                handler.call(this.owner, event);
            }
        }
        return !event.defaultPrevented;
    }
}

export class DOMEventStub {
    constructor(type, init = {}) {
        this.type = type;
        this.bubbles = init.bubbles ?? false;
        this.cancelable = init.cancelable ?? true;
        this.defaultPrevented = false;
        this.target = init.target ?? null;
        this.currentTarget = null;
        this.button = init.button ?? 0;
        this.key = init.key ?? "";
        this.ctrlKey = init.ctrlKey ?? false;
        this.metaKey = init.metaKey ?? false;
        this.shiftKey = init.shiftKey ?? false;
        this.altKey = init.altKey ?? false;
        this.detail = init.detail ?? null;
    }

    preventDefault() {
        this.defaultPrevented = true;
    }

    stopPropagation() {
        this.stopPropagationFlag = true;
    }
}

// ---------------------------------------------------------------- selectors

const selectorCache = new Map();

function compileSelector(selector, owner) {
    const cached = selectorCache.get(selector);
    if (cached) return cached;

    const groups = selector.trim().split(/\s+/).map(parseCompound);
    const matcher = (element) => {
        let groupIndex = groups.length - 1;
        if (!matchesCompound(element, groups[groupIndex])) return false;
        groupIndex -= 1;
        let node = element.parentNode;
        while (groupIndex >= 0 && node) {
            if (node instanceof Element && matchesCompound(node, groups[groupIndex])) {
                groupIndex -= 1;
            }
            node = node.parentNode;
        }
        return groupIndex < 0;
    };
    selectorCache.set(selector, matcher);
    return matcher;
}

function parseCompound(text) {
    const compound = { tag: null, id: null, classes: [], attrs: [] };
    const pattern = /\[([A-Za-z0-9_-]+)(?:\s*([^=]*)=\s*"([^"]*)")?\]|([.#]?[A-Za-z0-9_-]+)/g;
    let match;
    while ((match = pattern.exec(text))) {
        if (match[1]) {
            compound.attrs.push({
                name: match[1],
                operator: match[2]?.trim() || (match[2] === "" ? "=" : null),
                value: match[3] ?? null,
            });
            continue;
        }
        const part = match[4];
        if (part.startsWith("#")) compound.id = part.slice(1);
        else if (part.startsWith(".")) compound.classes.push(part.slice(1));
        else compound.tag = part.toLowerCase();
    }
    return compound;
}

function matchesCompound(element, compound) {
    if (compound.tag && element.localName !== compound.tag) return false;
    if (compound.id && element.id !== compound.id) return false;
    for (const name of compound.classes) {
        if (!element.classList.contains(name)) return false;
    }
    for (const attr of compound.attrs) {
        const value = element.getAttribute(attr.name);
        if (value === null) return false;
        if (attr.operator === null) continue;
        switch (attr.operator) {
            case "^":
                if (!value.startsWith(attr.value)) return false;
                break;
            case "$":
                if (!value.endsWith(attr.value)) return false;
                break;
            case "*":
                if (!value.includes(attr.value)) return false;
                break;
            default:
                if (value !== attr.value) return false;
        }
    }
    return true;
}

// ---------------------------------------------------------------- parser

const TAG_PATTERN = /<(\/?)([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)(\/?)>/g;
const ATTR_PATTERN = /([a-zA-Z0-9_:.-]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

export function parseHTML(html, owner) {
    const root = new Element("html", owner);
    const stack = [root];
    let cursor = 0;
    TAG_PATTERN.lastIndex = 0;
    let match;
    while ((match = TAG_PATTERN.exec(html))) {
        const text = html.slice(cursor, match.index);
        if (text.trim() !== "") {
            stack[stack.length - 1].appendChild(new TextNode(decodeEntities(text.trim()), owner));
        }
        cursor = match.index + match[0].length;

        const [, closing, rawTag, rawAttrs, selfClosing] = match;
        const tag = rawTag.toLowerCase();
        if (closing) {
            for (let index = stack.length - 1; index > 0; index -= 1) {
                if (stack[index].localName === tag) {
                    stack.length = index;
                    break;
                }
            }
            continue;
        }
        const element = new Element(tag, owner);
        ATTR_PATTERN.lastIndex = 0;
        let attribute;
        while ((attribute = ATTR_PATTERN.exec(rawAttrs ?? ""))) {
            const name = attribute[1].toLowerCase();
            const value = attribute[3] ?? attribute[4] ?? attribute[5] ?? "";
            element.setAttribute(name, decodeEntities(value));
        }
        stack[stack.length - 1].appendChild(element);
        if (!selfClosing && !VOID_TAGS.has(tag)) stack.push(element);
    }
    const trailing = html.slice(cursor);
    if (trailing.trim() !== "") {
        stack[stack.length - 1].appendChild(new TextNode(decodeEntities(trailing.trim()), owner));
    }
    return root;
}

function decodeEntities(text) {
    return text
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/&middot;/g, "·")
        .replace(/&rsquo;/g, "’")
        .replace(/&lsquo;/g, "‘")
        .replace(/&ldquo;/g, "“")
        .replace(/&rdquo;/g, "”")
        .replace(/&hellip;/g, "…")
        .replace(/&times;/g, "×")
        .replace(/&divide;/g, "÷")
        .replace(/&ndash;/g, "–")
        .replace(/&mdash;/g, "—");
}

// ---------------------------------------------------------------- shell

// Reads web/public/index.html and inlines {{template "x" .}} from the partials,
// mirroring what html/template renders on the server.
export function loadShell() {
    const shell = readFileSync(join(PUBLIC_DIR, "index.html"), "utf8");
    return shell.replace(/\{\{template "([^"]+)" \.\}\}/g, (_all, name) => {
        const partial = readFileSync(join(PUBLIC_DIR, "pages", `${name}.html`), "utf8");
        const define = new RegExp(`^\\{\\{define "${name}"\\}\\}\\n`, "m");
        const end = /\{\{end\}\}\s*$/;
        return partial.replace(define, "").replace(end, "");
    });
}

// ---------------------------------------------------------------- harness

export class Response {
    constructor(body, init = {}) {
        this.body = body;
        this.status = init.status ?? 200;
        this.statusText = init.statusText ?? "OK";
        this.headers = new Map(Object.entries(init.headers ?? { "content-type": "application/json" }));
    }

    get ok() {
        return this.status >= 200 && this.status < 300;
    }

    async json() {
        if (typeof this.body === "string") return JSON.parse(this.body);
        return this.body;
    }

    async text() {
        return typeof this.body === "string" ? this.body : JSON.stringify(this.body);
    }

    clone() {
        return new Response(this.body, { status: this.status, statusText: this.statusText });
    }
}

export class FetchRecorder {
    constructor() {
        this.requests = [];
        this.routes = [];
        this.failure = null;
    }

    // Registers a canned response for a URL prefix or pattern.
    route(match, response) {
        this.routes.push({ match, response });
        return this;
    }

    // The most recent response for a URL prefix.
    last(match) {
        for (let index = this.requests.length - 1; index >= 0; index -= 1) {
            if (this.matches(this.requests[index].url, match)) return this.requests[index];
        }
        return null;
    }

    matches(url, match) {
        if (match instanceof RegExp) return match.test(url);
        return url.startsWith(match);
    }

    failWith(error) {
        this.failure = error;
    }

    reset() {
        this.requests = [];
        this.routes = [];
        this.failure = null;
    }

    async call(url, init = {}) {
        const request = { url, init, headers: init.headers, method: (init.method ?? "GET").toUpperCase() };
        this.requests.push(request);
        if (init.signal?.aborted) {
            throw abortError();
        }
        if (this.failure) {
            const failure = this.failure;
            this.failure = null;
            throw failure;
        }
        for (const entry of [...this.routes].reverse()) {
            if (!this.matches(url, entry.match)) continue;
            const value = typeof entry.response === "function" ? await entry.response(url, init) : entry.response;
            if (value && value.pending === true) {
                // Stands in for a request the page aborts before it settles.
                return new Promise((_resolve, reject) => {
                    init.signal?.addEventListener("abort", () => reject(abortError()), { once: true });
                });
            }
            if (init.signal) {
                // Yield once so an abort() issued right after the call wins.
                await Promise.resolve();
                if (init.signal.aborted) throw abortError();
            }
            return value instanceof Response ? value : new Response(value);
        }
        throw new Error(`unrouted fetch: ${request.method} ${url}`);
    }
}

export function abortError() {
    const error = new Error("The operation was aborted");
    error.name = "AbortError";
    return error;
}

export class Clock {
    constructor() {
        this.now = 0;
        this.nextId = 1;
        this.timers = new Map();
    }

    setTimeout(callback, delay = 0) {
        const id = this.nextId++;
        this.timers.set(id, { callback, at: this.now + Math.max(0, Number(delay) || 0), interval: null });
        return id;
    }

    setInterval(callback, delay = 0) {
        const id = this.nextId++;
        this.timers.set(id, { callback, at: this.now + Math.max(0, Number(delay) || 0), interval: Math.max(1, Number(delay) || 1) });
        return id;
    }

    clear(id) {
        this.timers.delete(id);
    }

    // Runs every callback whose deadline falls inside the window.
    async tick(ms, flush = flushMicrotasks) {
        const target = this.now + ms;
        for (;;) {
            const due = [...this.timers.entries()]
                .filter(([, timer]) => timer.at <= target)
                .sort((left, right) => left[1].at - right[1].at);
            if (due.length === 0) break;
            const [id, timer] = due[0];
            this.now = timer.at;
            if (timer.interval === null) this.timers.delete(id);
            else timer.at = this.now + timer.interval;
            timer.callback();
            await flush();
        }
        this.now = target;
        await flush();
    }

    pending() {
        return [...this.timers.values()].map((timer) => timer.at - this.now);
    }
}

// Lets queued promise continuations run between virtual timer callbacks.
export function flushMicrotasks(rounds = 8) {
    let chain = Promise.resolve();
    for (let index = 0; index < rounds; index += 1) {
        chain = chain.then(() => new Promise((resolve) => setImmediate(resolve)));
    }
    return chain;
}

export class DomHarness {
    constructor(options = {}) {
        this.origin = options.origin ?? "http://localhost:3999";
        this.missingSelectors = new Set();
        this.activeElement = null;
        this.visibilityState = options.visibilityState ?? "visible";
        this.listeners = new Map();
        this.document = new Document(this);
        this.document.appendChild(parseHTML(options.html ?? loadShell(), this));
        this.clock = new Clock();
        this.fetch = new FetchRecorder();
        const url = new URL(options.route ?? "/", this.origin);
        this.location = new Location(url, this);
        this.history = new History(this);
        this.window = new WindowStub(this);
        this.title = "";
        this._installed = null;
    }

    recordLookup(selector, count) {
        if (count === 0) this.missingSelectors.add(selector);
    }

    setActiveElement(element) {
        this.activeElement = element;
    }

    listenersFor(type) {
        return this.listeners.get(type) ?? [];
    }

    addEventListener(type, handler) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(handler);
    }

    removeEventListener(type, handler) {
        const list = this.listeners.get(type);
        if (!list) return;
        const index = list.indexOf(handler);
        if (index !== -1) list.splice(index, 1);
    }

    // Installs the stub on globalThis and returns a restore() function.
    install() {
        const previous = new Map();
        const globals = {
            window: this.window,
            document: this.document,
            location: this.location,
            history: this.history,
            fetch: (url, init) => this.fetch.call(url, init),
            setTimeout: (callback, delay) => this.clock.setTimeout(callback, delay),
            setInterval: (callback, delay) => this.clock.setInterval(callback, delay),
            clearTimeout: (id) => this.clock.clear(id),
            clearInterval: (id) => this.clock.clear(id),
            DOMException: globalThis.DOMException,
        };
        for (const [name, value] of Object.entries(globals)) {
            previous.set(name, globalThis[name]);
            globalThis[name] = value;
        }
        this._installed = previous;
        return () => {
            for (const [name, value] of previous) globalThis[name] = value;
        };
    }

    // ---- queries

    get documentElement() {
        return this.document.documentElement;
    }

    byId(id) {
        return this.document.querySelector(`#${id}`);
    }

    find(selector) {
        return this.document.querySelector(selector);
    }

    findAll(selector) {
        return this.document.querySelectorAll(selector);
    }

    get shownViews() {
        return this.findAll("[data-view]").filter((section) => !section.hidden).map((section) => section.id);
    }

    async render(route) {
        this.location.assign(route);
        const { renderRoute } = await loadModule("js/core/router.js");
        renderRoute();
        await flushMicrotasks();
    }

    // Imports a front-end module against this harness. Each call gets a fresh
    // module instance so a test can load a page in isolation. The module's own
    // imports resolve normally, so core singletons stay shared.
    import(modulePath, nonce = String(Math.random())) {
        return import(`${this.moduleUrl(modulePath)}?${nonce}`);
    }

    // Imports a module with its canonical URL, i.e. the exact instance the app
    // graph is using.
    load(modulePath) {
        return import(this.moduleUrl(modulePath));
    }

    moduleUrl(modulePath) {
        const absolute = modulePath.startsWith("/") ? modulePath : join(PUBLIC_DIR, modulePath);
        return pathToFileURL(absolute).href;
    }

    // Overrides the canned GET /api/auth/session payload.
    session(body) {
        this.fetch.route("/api/auth/session", body);
        return this;
    }

    // Dispatches a bubbling event, the way a user interaction would.
    fire(target, type, init = {}) {
        const event = new DOMEventStub(type, { bubbles: true, ...init });
        target.dispatchEvent(event);
        return event;
    }

    change(target) {
        return this.fire(target, "change");
    }

    input(target) {
        return this.fire(target, "input");
    }

    submit(target) {
        return this.fire(target, "submit");
    }

    key(type) {
        return this.fire(this.document, "keydown", { key: type });
    }

    // Ticks a checkbox in the markup and reports the change to the page.
    check(target, value) {
        target.checked = value;
        return this.change(target);
    }
}

// Boots the real entry point (js/main.js) against a fresh harness: the router
// starts, pages register, and the session bootstrap runs.
export async function boot(options = {}) {
    const instance = new DomHarness(options);
    const restore = instance.install();
    instance.session(options.session ?? { authenticated: false });
    options.stub?.(instance.fetch, instance);
    await instance.import("js/main.js", options.nonce ?? `boot-${Math.random()}`);
    await flushMicrotasks();
    return {
        harness: instance,
        restore,
        router: await instance.load("js/core/router.js"),
        auth: await instance.load("js/core/auth.js"),
        api: await instance.load("js/core/api.js"),
    };
}

export class Document extends Element {
    constructor(owner) {
        super("#document", owner);
        this.ownerDocument = owner;
        this._title = "";
    }

    get documentElement() {
        return this.children.find((child) => child.localName === "html") ?? this;
    }

    get body() {
        return this.querySelectorAll("body")[0] ?? this;
    }

    get head() {
        return this.querySelectorAll("head")[0] ?? this;
    }

    get title() {
        const element = this.querySelectorAll("title")[0];
        return element ? element.textContent : this._title;
    }

    set title(value) {
        this._title = value;
        const element = this.querySelectorAll("title")[0];
        if (element) element.textContent = value;
    }

    get activeElement() {
        return this.owner.activeElement ?? this.body;
    }

    get visibilityState() {
        return this.owner.visibilityState;
    }

    createElement(tag) {
        return new Element(tag, this.owner);
    }

    createTextNode(text) {
        return new TextNode(String(text), this.owner);
    }

    createDocumentFragment() {
        return new DocumentFragment(this.owner);
    }

    addEventListener(type, handler) {
        this.owner.addEventListener(type, handler);
    }

    removeEventListener(type, handler) {
        this.owner.removeEventListener(type, handler);
    }

    dispatchEvent(event) {
        event.target ??= this;
        for (const handler of [...(this.owner.listenersFor(event.type) ?? [])]) {
            handler.call(this, event);
        }
        return !event.defaultPrevented;
    }
}

export class Location {
    constructor(url, owner) {
        this._url = url;
        this.owner = owner;
    }

    get href() {
        return this._url.href;
    }

    get origin() {
        return this._url.origin;
    }

    get protocol() {
        return this._url.protocol;
    }

    get host() {
        return this._url.host;
    }

    get pathname() {
        return this._url.pathname;
    }

    get search() {
        return this._url.search;
    }

    get hash() {
        return this._url.hash;
    }

    get pathnameAndSearch() {
        return this._url.pathname + this._url.search;
    }

    assign(target) {
        this._url = new URL(target, this.owner.origin);
    }

    toString() {
        return this.href;
    }
}

export class History {
    constructor(owner) {
        this.owner = owner;
        this.stack = [{ url: owner.location.href, state: null }];
        this.index = 0;
        this.entries = () => this.stack.map((entry) => entry.url);
    }

    get state() {
        return this.stack[this.index].state;
    }

    pushState(state, _title, url) {
        this.stack = this.stack.slice(0, this.index + 1);
        this.stack.push({ url: this.#resolve(url), state });
        this.index = this.stack.length - 1;
    }

    replaceState(state, _title, url) {
        const href = this.#resolve(url);
        this.stack[this.index] = { url: href, state };
        this.owner.location.assign(href);
    }

    #resolve(url) {
        const href = new URL(url ?? this.owner.location.href, this.owner.origin).href;
        this.owner.location.assign(href);
        return href;
    }

    #jump(index) {
        if (index < 0 || index >= this.stack.length || index === this.index) return;
        this.index = index;
        this.owner.location.assign(this.stack[index].url);
        this.owner.window.dispatchEvent(new DOMEventStub("popstate", { state: this.state }));
    }

    back() {
        this.#jump(this.index - 1);
    }

    forward() {
        this.#jump(this.index + 1);
    }
}

export class WindowStub {
    constructor(owner) {
        this.owner = owner;
        this.listeners = new Map();
        this.innerWidth = 1280;
        this.innerHeight = 900;
    }

    addEventListener(type, handler) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(handler);
    }

    removeEventListener(type, handler) {
        const list = this.listeners.get(type);
        if (!list) return;
        const index = list.indexOf(handler);
        if (index !== -1) list.splice(index, 1);
    }

    dispatchEvent(event) {
        for (const handler of [...(this.listeners.get(event.type) ?? [])]) {
            handler.call(this, event);
        }
        return !event.defaultPrevented;
    }

    get location() {
        return this.owner.location;
    }

    matchMedia() {
        return { matches: false, addEventListener() {}, removeEventListener() {} };
    }
}

// Loads a front-end module fresh against the currently installed globals.
export async function loadModule(relativePath, nonce = String(Math.random())) {
    const absolute = join(PUBLIC_DIR, relativePath);
    return import(`${pathToFileURL(absolute).href}?${nonce}`);
}

