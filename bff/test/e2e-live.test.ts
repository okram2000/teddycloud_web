/**
 * End-to-end tests against the running Compose stack (BFF + real C core).
 *
 * Only runs when BFF_E2E_URL is set; otherwise `bun test` would depend on a
 * running environment:
 *
 *   BFF_E2E_URL=http://localhost:3010 CORE_E2E_URL=http://localhost \
 *   E2E_USER=e2e-admin E2E_PASSWORD=... bun test test/e2e-live.test.ts
 *
 * Since ADR 0002 every /api/v2 route requires a login, so the suite logs in
 * once as admin (E2E_USER/E2E_PASSWORD).
 *
 * Prerequisite: a synthetic test tag (E2E_RUID, default e0040350c0ffee01)
 * exists under data/content/default/.
 */

import { describe, expect, test, beforeAll, afterAll } from "bun:test";

const BFF = Bun.env.BFF_E2E_URL ?? "";
const CORE = Bun.env.CORE_E2E_URL ?? "http://localhost";
const RUID = Bun.env.E2E_RUID ?? "e0040350c0ffee01";

/** Prefix for everything this run creates, which makes cleanup easier. */
const PREFIX = "E2E-";

let sessionCookie = "";

const bff = async (path: string, init?: RequestInit): Promise<Response> =>
    fetch(`${BFF}${path}`, { ...init, headers: { ...(init?.headers ?? {}), cookie: sessionCookie } });

const login = async (): Promise<void> => {
    const response = await fetch(`${BFF}/api/v2/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: Bun.env.E2E_USER ?? "e2e-admin", password: Bun.env.E2E_PASSWORD ?? "" }),
    });
    if (!response.ok) throw new Error(`Login for the E2E suite failed: ${response.status}`);
    sessionCookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
};

const bffJson = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const response = await bff(path, init);
    if (!response.ok) {
        throw new Error(`${init?.method ?? "GET"} ${path} -> ${response.status}: ${await response.text()}`);
    }
    return (await response.json()) as T;
};

const postJson = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
});

const putJson = (body: unknown): RequestInit => ({
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
});

/** Removes leftovers of earlier runs so the test is repeatable. */
const cleanup = async (): Promise<void> => {
    const { entries } = await bffJson<{ entries: { model: string }[] }>("/api/v2/custom-tonies");
    for (const entry of entries.filter((candidate) => candidate.model.startsWith(PREFIX))) {
        await bff(`/api/v2/custom-tonies/${entry.model}`, { method: "DELETE" });
    }

    const { categories } = await bffJson<{ categories: { id: number; name: string }[] }>("/api/v2/categories");
    for (const category of categories.filter((candidate) => candidate.name.startsWith(PREFIX))) {
        await bff(`/api/v2/categories/${category.id}`, { method: "DELETE" });
    }

    const { notes } = await bffJson<{ notes: { id: number; body: string }[] }>(`/api/v2/tonies/${RUID}/notes`);
    for (const note of notes.filter((candidate) => candidate.body.startsWith(PREFIX))) {
        await bff(`/api/v2/tonies/${RUID}/notes/${note.id}`, { method: "DELETE" });
    }

    const { images } = await bffJson<{ images: { name: string }[] }>("/api/v2/custom-images");
    for (const image of images.filter((candidate) => candidate.name.startsWith(PREFIX))) {
        await bff(`/api/v2/custom-images/${image.name}`, { method: "DELETE" });
    }
};

const describeLive = BFF === "" ? describe.skip : describe;

describeLive("E2E against the running stack", () => {
    beforeAll(async () => {
        await login();
        await cleanup();
    });
    afterAll(async () => {
        await cleanup();
    });

    test("stack is healthy and the core is reachable", async () => {
        const health = await bffJson<{ status: string; core: { reachable: boolean } }>("/health");
        expect(health.status).toBe("ok");
        expect(health.core.reachable).toBe(true);
    });

    test("the core knows the test figure", async () => {
        const response = await fetch(`${CORE}/api/getTagIndex`);
        const body = (await response.json()) as { tags: { ruid: string }[] };
        expect(body.tags.some((tag) => tag.ruid === RUID)).toBe(true);
    });

    test("note: create, update, delete", async () => {
        const created = await bffJson<{ id: number; body: string }>(
            `/api/v2/tonies/${RUID}/notes`,
            postJson({ body: `${PREFIX}first draft` })
        );
        expect(created.body).toBe(`${PREFIX}first draft`);

        const updated = await bffJson<{ body: string }>(`/api/v2/tonies/${RUID}/notes/${created.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ body: `${PREFIX}corrected` }),
        });
        expect(updated.body).toBe(`${PREFIX}corrected`);

        const deleted = await bff(`/api/v2/tonies/${RUID}/notes/${created.id}`, { method: "DELETE" });
        expect(deleted.status).toBe(204);
    });

    test("category: create, assign, filter, unassign, delete", async () => {
        const category = await bffJson<{ id: number }>("/api/v2/categories", postJson({ name: `${PREFIX}Bedtime` }));

        await bffJson(`/api/v2/tonies/${RUID}/categories`, putJson({ categoryIds: [category.id] }));

        const filter = await bffJson<{ tonieUids: string[] }>(`/api/v2/categories/${category.id}/tonies`);
        expect(filter.tonieUids).toContain(RUID);

        await bffJson(`/api/v2/tonies/${RUID}/categories`, putJson({ categoryIds: [] }));
        const empty = await bffJson<{ tonieUids: string[] }>(`/api/v2/categories/${category.id}/tonies`);
        expect(empty.tonieUids).toEqual([]);

        expect((await bff(`/api/v2/categories/${category.id}`, { method: "DELETE" })).status).toBe(204);
    });

    test("a custom tonie is really served by the core after the reload", async () => {
        const model = `${PREFIX}MODEL-1`;
        await bffJson("/api/v2/custom-tonies", postJson({ model, title: "E2E", series: "E2E-Series", language: "de-de" }));

        // The real test: the *core* must know the entry, not just the file.
        const search = await fetch(`${CORE}/api/toniesJsonSearch?searchModel=${encodeURIComponent(model)}`);
        const hits = (await search.json()) as { model: string }[];
        expect(hits.some((item) => item.model === model)).toBe(true);

        // And the core serves the file itself too.
        const served = (await (await fetch(`${CORE}/api/toniesCustomJson`)).json()) as { model: string }[];
        expect(served.some((item) => item.model === model)).toBe(true);

        expect((await bff(`/api/v2/custom-tonies/${model}`, { method: "DELETE" })).status).toBe(204);

        const after = (await (await fetch(`${CORE}/api/toniesCustomJson`)).json()) as { model: string }[];
        expect(after.some((item) => item.model === model)).toBe(false);
    });

    test("image upload lands (through the core's file API) in the directory served by the core", async () => {
        const png = new Uint8Array([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
            // IHDR width/height 64x64 - the BFF checks the pixel dimensions.
            0x00, 0x00, 0x00, 0x40, 0x00, 0x00, 0x00, 0x40,
        ]);
        const form = new FormData();
        form.append("file", new File([png.slice().buffer as ArrayBuffer], `${PREFIX}image.png`));

        const uploaded = await bffJson<{ url: string; name: string }>("/api/v2/custom-images", {
            method: "POST",
            body: form,
        });
        expect(uploaded.url).toBe(`/custom_img/${PREFIX}image.png`);

        // The core serves static files without a reload.
        const fetched = await fetch(`${CORE}${uploaded.url}`);
        expect(fetched.status).toBe(200);
        expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(png);

        expect((await bff(`/api/v2/custom-images/${uploaded.name}`, { method: "DELETE" })).status).toBe(204);
    });

    test("stress test: 20 parallel creates lose no entry", async () => {
        const models = Array.from({ length: 20 }, (_, index) => `${PREFIX}PAR-${index}`);

        const results = await Promise.all(
            models.map((model) => bff("/api/v2/custom-tonies", postJson({ model, series: "E2E" })).then((r) => r.status))
        );
        expect(results.every((status) => status === 201)).toBe(true);

        const { entries } = await bffJson<{ entries: { model: string }[] }>("/api/v2/custom-tonies");
        const created = entries.filter((entry) => entry.model.startsWith(`${PREFIX}PAR-`));
        expect(created).toHaveLength(20);

        // In the end the core must have the same state as the file.
        const inCore = (await (await fetch(`${CORE}/api/toniesCustomJson`)).json()) as { model: string }[];
        expect(inCore.filter((entry) => entry.model.startsWith(`${PREFIX}PAR-`))).toHaveLength(20);

        await Promise.all(models.map((model) => bff(`/api/v2/custom-tonies/${model}`, { method: "DELETE" })));
        // Reason: every write makes the core reload its catalog (~0.2 s, the
        // core re-parses the 6 MB tonies.json). 40 serialized writes therefore take
        // considerably longer than the default 5 s limit.
    }, 60_000);

    test("stress test: a duplicate create stays a conflict, not a duplicate", async () => {
        const model = `${PREFIX}DUPLICATE`;
        const [first, second] = await Promise.all([
            bff("/api/v2/custom-tonies", postJson({ model, series: "E2E" })),
            bff("/api/v2/custom-tonies", postJson({ model, series: "E2E" })),
        ]);

        const codes = [first.status, second.status].sort();
        expect(codes).toEqual([201, 409]);

        const { entries } = await bffJson<{ entries: { model: string }[] }>("/api/v2/custom-tonies");
        expect(entries.filter((entry) => entry.model === model)).toHaveLength(1);

        await bff(`/api/v2/custom-tonies/${model}`, { method: "DELETE" });
    }, 30_000);
});
