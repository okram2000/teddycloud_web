/**
 * Minimal stand-in core for tests: answers exactly the endpoints the BFF
 * touches and can be broken on purpose (write fails, core is gone). This
 * makes the error paths testable without a real stack.
 *
 * Like the real core (develop abc91d5), it is the single writer of
 * tonies.custom.json and custom_img: it writes them into the directories the
 * test points BFF_CONFIG_DIR / BFF_CUSTOM_IMG_DIR at (the "shared volume"),
 * with the same validation and normalization as handler_api.c.
 */

import { mkdirSync, mkdtempSync, existsSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeCore {
    url: string;
    /** Successful writes through toniesCustomJsonUpsert/Delete (each one reloads the catalog in the core). */
    customJsonWrites: number;
    /** Calls of /api/toniesJsonReload - the BFF should not need it any more. */
    reloadTriggers: number;
    /** If true, toniesCustomJsonUpsert/Delete respond with 500 and write nothing. */
    failCustomJsonWrites: boolean;
    /** Bodies of the toniesCustomJson* calls, parsed (for asserting what the BFF sends). */
    customJsonRequests: { path: string; body: unknown }[];
    /** Response for /api/getTagIndex (source = source from the sidecar JSON, e.g. "lib://a.taf"). */
    tags: FakeTag[];
    /** Response for /api/getBoxes. */
    boxes: { ID: string; commonName: string; boxName: string; boxModel: string }[];
    /** Values for /api/settings/get/<key>?overlay=<id>, keyed "<key>|<overlay>". */
    settings: Map<string, string>;
    /** Simulates "tonie placed on box": sets last_ruid and last_ruid_time of the overlay. */
    placeTonie: (boxId: string, ruid: string, unixTime?: number) => void;
    /** Official catalog for /api/toniesJsonSearch (key: model). */
    catalog: Map<string, { model: string; series: string; episode: string; picture: string; language: string; tracks: string[] }>;
    /** tonie_model per tag for /content/json/get|set/<ruid>. */
    tonieModels: Map<string, string>;
    /** How often /api/triggerWriteConfig was called. */
    writeConfigCount: number;
    /** Library files: path ("/folder/file.taf") -> content. Directories exist implicitly. */
    library: Map<string, string>;
    /** Recent requests to upload endpoints (path + query), for pass-through tests. */
    uploads: string[];
    stop: () => void;
}

export interface FakeTag {
    ruid: string;
    uid: string;
    source?: string;
    tonieInfo?: { series?: string; episode?: string };
}

const norm = (path: string): string => "/" + path.split("/").filter((part) => part !== "").join("/");

type Entry = Record<string, unknown>;

/** Same rules as validateToniesCustomJson in the core's handler_api.c. */
const validate = (root: Entry[]): string | null => {
    const models = new Map<string, number>();
    const pairs = new Map<string, number>();
    for (const [i, entry] of root.entries()) {
        if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return `Invalid entry at index ${i}: expected object`;
        const nonEmpty = (v: unknown) => typeof v === "string" && v.length > 0;
        if (!nonEmpty(entry["model"])) return `Invalid entry at index ${i}: 'model' is required`;
        if (!nonEmpty(entry["series"])) return `Invalid entry at index ${i}: 'series' is required`;
        for (const field of ["no", "title", "episodes", "language", "category", "pic"]) {
            if (field in entry && typeof entry[field] !== "string") return `Invalid entry at index ${i}: '${field}' must be string`;
        }
        if ("tracks" in entry && (!Array.isArray(entry["tracks"]) || entry["tracks"].some((t) => typeof t !== "string"))) {
            return `Invalid entry at index ${i}: 'tracks' must be array`;
        }
        const audio = entry["audio_id"];
        const hash = entry["hash"];
        if ((audio !== undefined && !Array.isArray(audio)) || (hash !== undefined && !Array.isArray(hash))) {
            return `Invalid entry at index ${i}: 'audio_id' and 'hash' must be arrays`;
        }
        const a = (audio as unknown[] | undefined) ?? [];
        const h = (hash as unknown[] | undefined) ?? [];
        if (a.length !== h.length) return `Invalid entry at index ${i}: 'audio_id' and 'hash' must have same length`;
        for (const [j, value] of a.entries()) {
            if (!/^\d+$/.test(String(value))) return `Invalid entry at index ${i}: 'audio_id[${j}]' must be numeric`;
            if (typeof h[j] !== "string" || !/^[0-9a-fA-F]{40}$/.test(h[j] as string)) return `Invalid entry at index ${i}: 'hash[${j}]' must be 40-char hex`;
            const pair = `${Number(value)}|${(h[j] as string).toUpperCase()}`;
            if (pairs.has(pair)) return `Duplicate audio_id+hash pair detected (audio_id=${Number(value)}) at indexes ${pairs.get(pair)} and ${i}`;
            pairs.set(pair, i);
        }
        const model = String(entry["model"]).toLowerCase();
        if (models.has(model)) return `Duplicate custom model '${entry["model"]}' at indexes ${models.get(model)} and ${i}`;
        models.set(model, i);
    }
    return null;
};

/** Same canonical shape as normalizeToniesCustomJsonForStorage: strings, arrays, upper-case hashes. */
const normalize = (entry: Entry): Entry => {
    const out: Entry = { ...entry };
    for (const field of ["no", "model", "title", "series", "episodes", "release", "language", "category", "pic"]) {
        const value = out[field];
        out[field] = typeof value === "string" ? value : typeof value === "number" ? String(Math.trunc(value)) : typeof value === "boolean" ? String(value) : "";
    }
    out["tracks"] = Array.isArray(out["tracks"]) ? (out["tracks"] as unknown[]).map(String) : [];
    out["audio_id"] = Array.isArray(out["audio_id"]) ? (out["audio_id"] as unknown[]).map((v) => String(Number(v))) : [];
    out["hash"] = Array.isArray(out["hash"]) ? (out["hash"] as unknown[]).map((v) => String(v).toUpperCase()) : [];
    return out;
};

export const startFakeCore = (): FakeCore => {
    const fallbackDir = mkdtempSync(join(tmpdir(), "fake-core-"));
    // Reason: read at request time - tests set the variables after starting the core.
    const configDir = (): string => Bun.env.BFF_CONFIG_DIR || join(fallbackDir, "config");
    const imageDir = (): string => Bun.env.BFF_CUSTOM_IMG_DIR || join(fallbackDir, "custom_img");
    const customJsonPath = (): string => join(configDir(), "tonies.custom.json");

    /** loadToniesCustomJsonRoot: missing = [], anything but an array = error. */
    const loadCustomJson = (): Entry[] | null => {
        if (!existsSync(customJsonPath())) return [];
        try {
            const parsed = JSON.parse(readFileSync(customJsonPath(), "utf8")) as unknown;
            return Array.isArray(parsed) ? (parsed as Entry[]) : null;
        } catch {
            return null;
        }
    };

    const state = {
        customJsonWrites: 0,
        reloadTriggers: 0,
        failCustomJsonWrites: false,
        customJsonRequests: [] as { path: string; body: unknown }[],
        tags: [] as FakeTag[],
        boxes: [] as FakeCore["boxes"],
        settings: new Map<string, string>(),
        clock: 1_700_000_000,
        catalog: new Map() as FakeCore["catalog"],
        tonieModels: new Map<string, string>(),
        writeConfigCount: 0,
        library: new Map<string, string>(),
        uploads: [] as string[],
    };
    const dirExists = (dir: string): boolean =>
        dir === "/" || [...state.library.keys()].some((path) => path.startsWith(`${dir}/`));

    const server = Bun.serve({
        port: 0,
        async fetch(request) {
            const { pathname, searchParams } = new URL(request.url);

            if (pathname === "/api/toniesJsonReload") {
                state.reloadTriggers += 1;
                return new Response("OK");
            }
            if ((pathname === "/api/toniesCustomJsonUpsert" || pathname === "/api/toniesCustomJsonDelete") && request.method === "POST") {
                const raw = await request.text();
                if (raw.length === 0 || raw.length > 1024 * 1024) return new Response("Invalid body size", { status: 400 });
                let body: unknown;
                try {
                    body = JSON.parse(raw);
                } catch {
                    return new Response("Invalid JSON payload", { status: 400 });
                }
                state.customJsonRequests.push({ path: pathname, body });
                if (state.failCustomJsonWrites) return new Response("Failed to save tonies.custom.json", { status: 500 });
                const root = loadCustomJson();
                if (root === null) return new Response("Failed to load tonies.custom.json", { status: 500 });

                if (pathname === "/api/toniesCustomJsonUpsert") {
                    const entries = Array.isArray(body) ? body : typeof body === "object" && body !== null ? [body] : null;
                    if (entries === null) return new Response("Invalid payload: expected object or array", { status: 400 });
                    for (const entry of entries as Entry[]) {
                        if (typeof entry?.["model"] !== "string" || entry["model"] === "") {
                            return new Response("Invalid payload: 'model' is required", { status: 400 });
                        }
                        const model = (entry["model"] as string).toLowerCase();
                        const index = root.findIndex((existing) => String(existing["model"]).toLowerCase() === model);
                        if (index >= 0) root[index] = entry;
                        else root.push(entry);
                    }
                } else {
                    const models = Array.isArray(body) ? body : (body as { models?: unknown })?.models;
                    if (!Array.isArray(models) || models.length === 0) {
                        return new Response("Invalid payload: 'models' array is required", { status: 400 });
                    }
                    const drop = new Set(models.map((m) => String(m).toLowerCase()));
                    for (let i = root.length - 1; i >= 0; i--) {
                        if (drop.has(String(root[i]?.["model"]).toLowerCase())) root.splice(i, 1);
                    }
                }

                const problem = validate(root);
                if (problem !== null) return new Response(problem, { status: 400 });
                mkdirSync(configDir(), { recursive: true });
                writeFileSync(customJsonPath(), JSON.stringify(root.map(normalize)));
                state.customJsonWrites += 1;
                return new Response("OK");
            }
            // special=custom_img: the core's generic file API on www/custom_img (created on demand).
            if (searchParams.get("special") === "custom_img") {
                mkdirSync(imageDir(), { recursive: true });
                if (pathname === "/api/fileIndexV2") {
                    const files = readdirSync(imageDir()).map((name) => {
                        const info = statSync(join(imageDir(), name));
                        return { name, date: Math.floor(info.mtimeMs / 1000), size: info.size, isDir: info.isDirectory() };
                    });
                    return Response.json({ files: [{ name: "..", date: 0, size: 0, isDir: true }, ...files] });
                }
                if (pathname === "/api/fileUpload" && request.method === "POST") {
                    const form = await request.formData();
                    for (const value of form.values()) {
                        const name = (value as File).name;
                        if (name.includes("/") || name.includes("\\")) return new Response("invalid name", { status: 500 });
                        writeFileSync(join(imageDir(), name), new Uint8Array(await (value as File).arrayBuffer()));
                    }
                    return new Response("OK");
                }
                if (pathname === "/api/fileDelete" && request.method === "POST") {
                    const name = norm(await request.text()).slice(1);
                    try {
                        unlinkSync(join(imageDir(), name));
                    } catch {
                        return new Response(`Error deleting file '${name}', error ERROR_FILE_NOT_FOUND`, { status: 500 });
                    }
                    return new Response("OK");
                }
            }
            if (pathname === "/api/getTagIndex") {
                return Response.json({ tags: state.tags.map((tag) => ({ source: "", ...tag })) });
            }
            if (pathname === "/api/fileIndexV2") {
                const dir = norm(searchParams.get("path") ?? "/");
                if (!dirExists(dir)) return new Response("not found", { status: 404 });
                const prefix = dir === "/" ? "/" : `${dir}/`;
                const names = new Map<string, boolean>();
                for (const path of state.library.keys()) {
                    if (!path.startsWith(prefix)) continue;
                    const [first = "", ...rest] = path.slice(prefix.length).split("/");
                    names.set(first, rest.length > 0 || names.get(first) === true);
                }
                return Response.json({ files: [...names].map(([name, isDir]) => ({ name, isDir, size: 1 })) });
            }
            if (pathname === "/api/fileDelete" && request.method === "POST") {
                const path = norm(await request.text());
                if (!state.library.delete(path)) return new Response(`Error deleting file '${path}'`, { status: 500 });
                return new Response("OK");
            }
            if (["/api/fileUpload", "/api/pcmUpload", "/api/tafUpload"].includes(pathname) && request.method === "POST") {
                state.uploads.push(pathname + new URL(request.url).search);
                const dir = norm(searchParams.get("path") ?? "/");
                if (!dirExists(dir)) return new Response("invalid path", { status: 500 });
                const form = await request.formData();
                for (const [field, value] of form.entries()) {
                    const name = pathname === "/api/fileUpload" ? (value as File).name : (searchParams.get("name") ?? field);
                    state.library.set(norm(`${dir}/${name}`), await (value as File).text());
                }
                return new Response("OK");
            }
            if (pathname === "/api/fileEncode" && request.method === "POST") {
                const form = new URLSearchParams(await request.text());
                const target = norm(form.get("target") ?? "");
                if (state.library.has(target)) return new Response("exists", { status: 500 });
                state.library.set(target, form.getAll("source").join("+"));
                return new Response("OK");
            }
            if (pathname === "/api/fileMove" && request.method === "POST") {
                const form = new URLSearchParams(await request.text());
                const from = norm(form.get("source") ?? "");
                const content = state.library.get(from);
                if (content === undefined) return new Response("missing", { status: 500 });
                state.library.delete(from);
                state.library.set(norm(form.get("target") ?? ""), content);
                return new Response("OK");
            }
            if (pathname === "/api/getBoxes") {
                return Response.json({ boxes: state.boxes });
            }
            if (pathname.startsWith("/api/settings/get/")) {
                const key = decodeURIComponent(pathname.slice("/api/settings/get/".length));
                const value = state.settings.get(`${key}|${searchParams.get("overlay") ?? ""}`);
                return value === undefined ? new Response("not found", { status: 404 }) : new Response(value);
            }
            if (pathname.startsWith("/api/settings/set/") && request.method === "POST") {
                const key = decodeURIComponent(pathname.slice("/api/settings/set/".length));
                state.settings.set(`${key}|${searchParams.get("overlay") ?? ""}`, (await request.text()).trim());
                return new Response("OK");
            }
            if (pathname === "/api/triggerWriteConfig") {
                state.writeConfigCount += 1;
                return new Response("OK");
            }
            if (pathname === "/api/stats") {
                return Response.json({ ok: true });
            }
            if (pathname === "/api/toniesJsonSearch") {
                const model = searchParams.get("searchModel") ?? "";
                const known = state.catalog.get(model);
                if (known !== undefined) return Response.json([known]);
                return Response.json(model === "" ? [] : [{ model, series: "", episode: "" }]);
            }
            if (pathname.startsWith("/content/json/get/")) {
                const ruid = pathname.slice("/content/json/get/".length);
                return Response.json({ tonie_model: state.tonieModels.get(ruid) ?? "", source: "" });
            }
            if (pathname.startsWith("/content/json/set/") && request.method === "POST") {
                const ruid = pathname.slice("/content/json/set/".length);
                const form = new URLSearchParams(await request.text());
                const model = form.get("tonie_model");
                if (model !== null) state.tonieModels.set(ruid, model);
                const source = form.get("source");
                const tag = state.tags.find((entry) => entry.ruid === ruid);
                if (source !== null && tag !== undefined) tag.source = source;
                return new Response("OK");
            }
            return new Response("not found", { status: 404 });
        },
    });

    return {
        url: `http://localhost:${server.port}`,
        get customJsonWrites() {
            return state.customJsonWrites;
        },
        get reloadTriggers() {
            return state.reloadTriggers;
        },
        get failCustomJsonWrites() {
            return state.failCustomJsonWrites;
        },
        set failCustomJsonWrites(value: boolean) {
            state.failCustomJsonWrites = value;
        },
        customJsonRequests: state.customJsonRequests,
        get tags() {
            return state.tags;
        },
        set tags(value: FakeTag[]) {
            state.tags = value;
        },
        get boxes() {
            return state.boxes;
        },
        set boxes(value: FakeCore["boxes"]) {
            state.boxes = value;
        },
        settings: state.settings,
        get writeConfigCount() {
            return state.writeConfigCount;
        },
        catalog: state.catalog,
        tonieModels: state.tonieModels,
        library: state.library,
        uploads: state.uploads,
        placeTonie: (boxId: string, ruid: string, unixTime?: number) => {
            state.clock = unixTime ?? state.clock + 1;
            state.settings.set(`internal.last_ruid|${boxId}`, ruid);
            state.settings.set(`internal.last_ruid_time|${boxId}`, String(state.clock));
        },
        stop: () => {
            server.stop(true);
            rmSync(fallbackDir, { recursive: true, force: true });
        },
    };
};
