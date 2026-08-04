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
    stop: () => void;
}

export const startFakeCore = (): FakeCore => {
    const state = {
        reloadCount: 0,
        failReload: false,
        tags: [] as { ruid: string; uid: string }[],
    };

    const server = Bun.serve({
        port: 0,
        fetch(request) {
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
            if (pathname === "/api/stats") {
                return Response.json({ ok: true });
            }
            if (pathname === "/api/toniesJsonSearch") {
                const model = searchParams.get("searchModel") ?? "";
                return Response.json(model === "" ? [] : [{ model, series: "", episode: "" }]);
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
        stop: () => server.stop(true),
    };
};
