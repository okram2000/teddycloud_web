/**
 * End-to-End gegen den laufenden Compose-Stack (BFF + echter C-Core).
 *
 * Wird nur ausgefuehrt, wenn BFF_E2E_URL gesetzt ist - sonst bliebe `bun test`
 * von einer laufenden Umgebung abhaengig:
 *
 *   BFF_E2E_URL=http://localhost:3010 CORE_E2E_URL=http://localhost \
 *   E2E_USER=e2e-admin E2E_PASSWORD=... bun test test/e2e-live.test.ts
 *
 * Seit ADR 0002 braucht jede /api/v2-Route ein Login; die Suite meldet sich
 * deshalb einmal als Admin an (E2E_USER/E2E_PASSWORD).
 *
 * Voraussetzung: die beiden synthetischen Tags aus docs/TESTBERICHT-bff.md
 * liegen unter data/content/default/.
 */

import { describe, expect, test, beforeAll, afterAll } from "bun:test";

const BFF = Bun.env.BFF_E2E_URL ?? "";
const CORE = Bun.env.CORE_E2E_URL ?? "http://localhost";
const RUID = Bun.env.E2E_RUID ?? "e0040350c0ffee01";

/** Praefix fuer alles, was dieser Lauf anlegt - erleichtert das Aufraeumen. */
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
    if (!response.ok) throw new Error(`Login fuer die E2E-Suite scheiterte: ${response.status}`);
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

/** Raeumt Reste frueherer Laeufe weg, damit der Test wiederholbar ist. */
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

describeLive("E2E gegen den laufenden Stack", () => {
    beforeAll(async () => {
        await login();
        await cleanup();
    });
    afterAll(async () => {
        await cleanup();
    });

    test("Stack ist gesund und der Core erreichbar", async () => {
        const health = await bffJson<{ status: string; core: { reachable: boolean } }>("/health");
        expect(health.status).toBe("ok");
        expect(health.core.reachable).toBe(true);
    });

    test("der Core kennt die Testfigur", async () => {
        const response = await fetch(`${CORE}/api/getTagIndex`);
        const body = (await response.json()) as { tags: { ruid: string }[] };
        expect(body.tags.some((tag) => tag.ruid === RUID)).toBe(true);
    });

    test("Notiz: anlegen, aendern, loeschen", async () => {
        const created = await bffJson<{ id: number; body: string }>(
            `/api/v2/tonies/${RUID}/notes`,
            postJson({ body: `${PREFIX}erste Fassung` })
        );
        expect(created.body).toBe(`${PREFIX}erste Fassung`);

        const updated = await bffJson<{ body: string }>(`/api/v2/tonies/${RUID}/notes/${created.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ body: `${PREFIX}korrigiert` }),
        });
        expect(updated.body).toBe(`${PREFIX}korrigiert`);

        const geloescht = await bff(`/api/v2/tonies/${RUID}/notes/${created.id}`, { method: "DELETE" });
        expect(geloescht.status).toBe(204);
    });

    test("Kategorie: anlegen, zuordnen, filtern, loesen, loeschen", async () => {
        const category = await bffJson<{ id: number }>("/api/v2/categories", postJson({ name: `${PREFIX}Einschlafen` }));

        await bffJson(`/api/v2/tonies/${RUID}/categories`, putJson({ categoryIds: [category.id] }));

        const filter = await bffJson<{ tonieUids: string[] }>(`/api/v2/categories/${category.id}/tonies`);
        expect(filter.tonieUids).toContain(RUID);

        await bffJson(`/api/v2/tonies/${RUID}/categories`, putJson({ categoryIds: [] }));
        const leer = await bffJson<{ tonieUids: string[] }>(`/api/v2/categories/${category.id}/tonies`);
        expect(leer.tonieUids).toEqual([]);

        expect((await bff(`/api/v2/categories/${category.id}`, { method: "DELETE" })).status).toBe(204);
    });

    test("eigener Tonie wird nach dem Reload wirklich vom Core ausgeliefert", async () => {
        const model = `${PREFIX}MODELL-1`;
        await bffJson("/api/v2/custom-tonies", postJson({ model, title: "E2E", series: "E2E-Serie", language: "de-de" }));

        // Die harte Probe: der *Core* muss den Eintrag kennen, nicht nur die Datei.
        const suche = await fetch(`${CORE}/api/toniesJsonSearch?searchModel=${encodeURIComponent(model)}`);
        const treffer = (await suche.json()) as { model: string }[];
        expect(treffer.some((eintrag) => eintrag.model === model)).toBe(true);

        // Und der Core liefert die Datei auch selbst aus.
        const datei = (await (await fetch(`${CORE}/api/toniesCustomJson`)).json()) as { model: string }[];
        expect(datei.some((eintrag) => eintrag.model === model)).toBe(true);

        expect((await bff(`/api/v2/custom-tonies/${model}`, { method: "DELETE" })).status).toBe(204);

        const nachher = (await (await fetch(`${CORE}/api/toniesCustomJson`)).json()) as { model: string }[];
        expect(nachher.some((eintrag) => eintrag.model === model)).toBe(false);
    });

    test("Bild-Upload landet im vom Core ausgelieferten Verzeichnis", async () => {
        const png = new Uint8Array([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        ]);
        const form = new FormData();
        form.append("file", new File([png.slice().buffer as ArrayBuffer], `${PREFIX}bild.png`));

        const hochgeladen = await bffJson<{ url: string; name: string }>("/api/v2/custom-images", {
            method: "POST",
            body: form,
        });
        expect(hochgeladen.url).toBe(`/custom_img/${PREFIX}bild.png`);

        // Der Core liefert statische Dateien ohne Reload aus.
        const abruf = await fetch(`${CORE}${hochgeladen.url}`);
        expect(abruf.status).toBe(200);
        expect(new Uint8Array(await abruf.arrayBuffer())).toEqual(png);

        expect((await bff(`/api/v2/custom-images/${hochgeladen.name}`, { method: "DELETE" })).status).toBe(204);
    });

    test("Haertetest: 20 parallele Anlagen verlieren keinen Eintrag", async () => {
        const modelle = Array.from({ length: 20 }, (_, index) => `${PREFIX}PAR-${index}`);

        const ergebnisse = await Promise.all(
            modelle.map((model) => bff("/api/v2/custom-tonies", postJson({ model })).then((r) => r.status))
        );
        expect(ergebnisse.every((status) => status === 201)).toBe(true);

        const { entries } = await bffJson<{ entries: { model: string }[] }>("/api/v2/custom-tonies");
        const angelegt = entries.filter((entry) => entry.model.startsWith(`${PREFIX}PAR-`));
        expect(angelegt).toHaveLength(20);

        // Der Core muss am Ende denselben Stand haben wie die Datei.
        const imCore = (await (await fetch(`${CORE}/api/toniesCustomJson`)).json()) as { model: string }[];
        expect(imCore.filter((entry) => entry.model.startsWith(`${PREFIX}PAR-`))).toHaveLength(20);

        await Promise.all(modelle.map((model) => bff(`/api/v2/custom-tonies/${model}`, { method: "DELETE" })));
        // Reason: jeder Write triggert einen vollen Core-Reload (~0,2 s, der Core
        // parst dabei die 6 MB grosse tonies.json neu). 40 serialisierte Schreib-
        // vorgaenge brauchen deshalb deutlich mehr als die 5 s Standardgrenze.
    }, 60_000);

    test("Haertetest: doppelte Anlage bleibt ein Konflikt, kein Duplikat", async () => {
        const model = `${PREFIX}DOPPELT`;
        const [erste, zweite] = await Promise.all([
            bff("/api/v2/custom-tonies", postJson({ model })),
            bff("/api/v2/custom-tonies", postJson({ model })),
        ]);

        const codes = [erste.status, zweite.status].sort();
        expect(codes).toEqual([201, 409]);

        const { entries } = await bffJson<{ entries: { model: string }[] }>("/api/v2/custom-tonies");
        expect(entries.filter((entry) => entry.model === model)).toHaveLength(1);

        await bff(`/api/v2/custom-tonies/${model}`, { method: "DELETE" });
    }, 30_000);
});
