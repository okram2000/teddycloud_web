/**
 * Minimal stand-in core for tests: answers exactly the endpoints the BFF
 * touches and can be broken on purpose (reload fails, core is gone). This
 * makes the rollback paths testable without a real stack.
 */



export interface FakeCore {
    url: string;
    /** How often /api/toniesJsonReload was called. */
    reloadCount: number;
    /** If true, the reload responds with 500. */
    failReload: boolean;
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

export const startFakeCore = (): FakeCore => {
    const state = {
        reloadCount: 0,
        failReload: false,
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
                state.reloadCount += 1;
                if (state.failReload) {
                    return new Response("FAILED", { status: 500 });
                }
                return new Response("OK");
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
        get reloadCount() {
            return state.reloadCount;
        },
        get failReload() {
            return state.failReload;
        },
        set failReload(value: boolean) {
            state.failReload = value;
        },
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
        stop: () => server.stop(true),
    };
};
