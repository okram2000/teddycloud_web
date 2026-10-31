/**
 * Minimaler Ersatz-Core fuer Tests: beantwortet genau die Endpunkte, die der
 * BFF anfasst, und laesst sich gezielt kaputtmachen (Reload schlaegt fehl,
 * Core ist weg). Damit sind die Rollback-Pfade ohne echten Stack testbar.
 */



export interface FakeCore {
    url: string;
    /** Wie oft /api/toniesJsonReload aufgerufen wurde. */
    reloadCount: number;
    /** Wenn true, antwortet der Reload mit 500. */
    failReload: boolean;
    /** Antwort auf /api/getTagIndex. */
    tags: { ruid: string; uid: string }[];
    /** Antwort auf /api/getBoxes. */
    boxes: { ID: string; commonName: string; boxName: string; boxModel: string }[];
    /** Werte fuer /api/settings/get/<key>?overlay=<id>, Schluessel "<key>|<overlay>". */
    settings: Map<string, string>;
    /** Simuliert "Tonie auf Box": setzt last_ruid und last_ruid_time des Overlays. */
    placeTonie: (boxId: string, ruid: string, unixTime?: number) => void;
    /** Offizieller Katalog fuer /api/toniesJsonSearch (Schluessel: model). */
    catalog: Map<string, { model: string; series: string; episode: string; picture: string; language: string; tracks: string[] }>;
    /** tonie_model je Tag fuer /content/json/get|set/<ruid>. */
    tonieModels: Map<string, string>;
    /** Wie oft /api/triggerWriteConfig aufgerufen wurde. */
    writeConfigCount: number;
    stop: () => void;
}

export const startFakeCore = (): FakeCore => {
    const state = {
        reloadCount: 0,
        failReload: false,
        tags: [] as { ruid: string; uid: string }[],
        boxes: [] as FakeCore["boxes"],
        settings: new Map<string, string>(),
        clock: 1_700_000_000,
        catalog: new Map() as FakeCore["catalog"],
        tonieModels: new Map<string, string>(),
        writeConfigCount: 0,
    };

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
                return Response.json({ tags: state.tags });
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
                const model = new URLSearchParams(await request.text()).get("tonie_model");
                if (model !== null) state.tonieModels.set(ruid, model);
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
        set tags(value: { ruid: string; uid: string }[]) {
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
        placeTonie: (boxId: string, ruid: string, unixTime?: number) => {
            state.clock = unixTime ?? state.clock + 1;
            state.settings.set(`internal.last_ruid|${boxId}`, ruid);
            state.settings.set(`internal.last_ruid_time|${boxId}`, String(state.clock));
        },
        stop: () => server.stop(true),
    };
};
