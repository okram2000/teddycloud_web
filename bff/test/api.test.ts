/**
 * API-Tests gegen die Hono-App (ohne echten Listener, mit Ersatz-Core).
 * Deckt Statuscodes, Validierung und die Kopplung an den Core ab.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { asAccount, createAccount, type RequestTarget } from "./helpers/auth.ts";
import { expectedSchemaVersion } from "../src/db/database.ts";
import { freshDb } from "./helpers/db.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";

const RUID = "e0040350c0ffee01";
const UNBEKANNT = "e0040350deadbeef";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

// Reason: seit ADR 0002 braucht jede /api/v2-Route ein Login. Diese Datei
// prueft die fachlichen Ablaeufe als Admin; Rechte stehen in auth-api.test.ts.
let app: RequestTarget;
let core: FakeCore;
let dir: string;

const json = async (response: Response): Promise<any> => response.json();

const post = (path: string, body: unknown): Request =>
    new Request(`http://bff${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });

const patch = (path: string, body: unknown): Request =>
    new Request(`http://bff${path}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });

const put = (path: string, body: unknown): Request =>
    new Request(`http://bff${path}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });

const del = (path: string): Request => new Request(`http://bff${path}`, { method: "DELETE" });

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-api-"));
    core = startFakeCore();
    core.tags = [{ ruid: RUID, uid: "01:EE:FF:C0:50:03:04:E0" }];

    Bun.env.BFF_CONFIG_DIR = dir;
    Bun.env.BFF_DATA_DIR = join(dir, "bffdata");
    Bun.env.BFF_CUSTOM_IMG_DIR = join(dir, "custom_img");
    Bun.env.BFF_CORE_URL = core.url;

    freshDb();
    const raw = createApp();
    const admin = await createAccount(raw, "admin", "admin");
    app = asAccount(raw, admin.cookie);
});

afterEach(async () => {
    core.stop();
    await rm(dir, { recursive: true, force: true });
});

describe("Meta", () => {
    test("/health meldet ok mit Schemaversion und Core-Status", async () => {
        const response = await app.request("/health");
        expect(response.status).toBe(200);

        const body = await json(response);
        expect(body.status).toBe("ok");
        expect(body.schemaVersion).toBe(expectedSchemaVersion());
        expect(body.core.reachable).toBe(true);
        expect(body.db.ok).toBe(true);
    });

    test("/health bleibt ok, wenn der Core weg ist", async () => {
        core.stop();
        const body = await json(await app.request("/health"));

        // Reason: Notizen und Kategorien funktionieren ohne Core weiter -
        // nur Writes an tonies.custom.json scheitern dann bewusst.
        expect(body.status).toBe("ok");
        expect(body.core.reachable).toBe(false);
    });

    test("/api/info nennt die Faehigkeiten fuer die Feature-Discovery", async () => {
        const body = await json(await app.request("/api/info"));
        expect(body.basePath).toBe("/api/v2");
        expect(body.features).toEqual({
            notes: true,
            categories: true,
            owners: true,
            customTonies: true,
            customImages: true,
            auth: true,
            boxes: true,
            catalog: true,
            tonieNames: true,
            boxSettings: true,
            libraryOwnership: true,
        });
    });

    test("unbekannte Pfade liefern 404 im BFF-Fehlerformat", async () => {
        const response = await app.request("/gibtsnicht");
        expect(response.status).toBe(404);
        expect((await json(response)).error).toBe("not_found");
    });
});

describe("Notizen", () => {
    test("Vollzyklus anlegen, lesen, aendern, loeschen", async () => {
        const created = await json(await app.request(post(`/api/v2/tonies/${RUID}/notes`, { body: "Erste Notiz" })));
        expect(created.id).toBeGreaterThan(0);

        const list = await json(await app.request(`/api/v2/tonies/${RUID}/notes`));
        expect(list.notes).toHaveLength(1);

        const updated = await json(
            await app.request(patch(`/api/v2/tonies/${RUID}/notes/${created.id}`, { body: "Korrigiert" }))
        );
        expect(updated.body).toBe("Korrigiert");

        expect((await app.request(del(`/api/v2/tonies/${RUID}/notes/${created.id}`))).status).toBe(204);
        expect((await json(await app.request(`/api/v2/tonies/${RUID}/notes`))).notes).toEqual([]);
    });

    test("weist eine Figur ab, die der Core nicht kennt", async () => {
        const response = await app.request(post(`/api/v2/tonies/${UNBEKANNT}/notes`, { body: "x" }));
        expect(response.status).toBe(404);
    });

    test("weist eine ungueltige RUID mit 400 ab", async () => {
        const response = await app.request(post("/api/v2/tonies/keine-ruid/notes", { body: "x" }));
        expect(response.status).toBe(400);
    });

    test("weist eine leere Notiz mit 422 ab", async () => {
        const response = await app.request(post(`/api/v2/tonies/${RUID}/notes`, { body: "   " }));
        expect(response.status).toBe(422);

        const body = await json(response);
        expect(body.error).toBe("validation_failed");
        expect(body.details[0].path).toBe("body");
    });

    test("weist kaputtes JSON mit 400 ab", async () => {
        const response = await app.request(
            new Request(`http://bff/api/v2/tonies/${RUID}/notes`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{kaputt",
            })
        );
        expect(response.status).toBe(400);
    });

    test("aendert keine Notiz einer anderen Figur", async () => {
        const created = await json(await app.request(post(`/api/v2/tonies/${RUID}/notes`, { body: "meins" })));
        const response = await app.request(patch(`/api/v2/tonies/${UNBEKANNT}/notes/${created.id}`, { body: "fremd" }));
        expect(response.status).toBe(404);
    });

    test("meldet 502, wenn der Core beim Anlegen nicht erreichbar ist", async () => {
        core.stop();
        const response = await app.request(post(`/api/v2/tonies/${RUID}/notes`, { body: "x" }));
        expect(response.status).toBe(502);
    });
});

describe("Kategorien", () => {
    test("Vollzyklus anlegen, umbenennen, loeschen", async () => {
        const created = await json(await app.request(post("/api/v2/categories", { name: "Einschlafen", color: "#3366ff" })));
        expect(created.name).toBe("Einschlafen");

        const renamed = await json(await app.request(patch(`/api/v2/categories/${created.id}`, { name: "Gute Nacht" })));
        expect(renamed.name).toBe("Gute Nacht");
        expect(renamed.color).toBe("#3366ff");

        expect((await app.request(del(`/api/v2/categories/${created.id}`))).status).toBe(204);
        expect((await json(await app.request("/api/v2/categories"))).categories).toEqual([]);
    });

    test("weist einen doppelten Namen mit 409 ab", async () => {
        await app.request(post("/api/v2/categories", { name: "Musik" }));
        const response = await app.request(post("/api/v2/categories", { name: "musik" }));

        expect(response.status).toBe(409);
        expect((await json(response)).error).toBe("conflict");
    });

    test("weist eine ungueltige Farbe mit 422 ab", async () => {
        const response = await app.request(post("/api/v2/categories", { name: "Bunt", color: "rot" }));
        expect(response.status).toBe(422);
    });

    test("weist ein leeres PATCH mit 422 ab", async () => {
        const created = await json(await app.request(post("/api/v2/categories", { name: "Da" })));
        expect((await app.request(patch(`/api/v2/categories/${created.id}`, {}))).status).toBe(422);
    });

    test("liefert 404 fuer eine unbekannte Kategorie", async () => {
        expect((await app.request(del("/api/v2/categories/999"))).status).toBe(404);
        expect((await app.request("/api/v2/categories/999/tonies")).status).toBe(404);
    });

    test("weist eine unsinnige Kategorie-ID mit 400 ab", async () => {
        expect((await app.request(del("/api/v2/categories/abc"))).status).toBe(400);
    });
});

describe("Zuordnung Figur zu Kategorie", () => {
    const anlegen = async (name: string): Promise<number> =>
        (await json(await app.request(post("/api/v2/categories", { name })))).id;

    test("ordnet zu, listet und loest wieder", async () => {
        const id = await anlegen("Musik");

        const assigned = await json(await app.request(post(`/api/v2/tonies/${RUID}/categories/${id}`, {})));
        expect(assigned.categories).toHaveLength(1);

        const list = await json(await app.request(`/api/v2/tonies/${RUID}/categories`));
        expect(list.categories[0].name).toBe("Musik");

        expect((await app.request(del(`/api/v2/tonies/${RUID}/categories/${id}`))).status).toBe(204);
        expect((await json(await app.request(`/api/v2/tonies/${RUID}/categories`))).categories).toEqual([]);
    });

    test("PUT setzt den kompletten Zustand", async () => {
        const a = await anlegen("A");
        const b = await anlegen("B");

        const gesetzt = await json(await app.request(put(`/api/v2/tonies/${RUID}/categories`, { categoryIds: [a, b] })));
        expect(gesetzt.categories.map((k: { name: string }) => k.name)).toEqual(["A", "B"]);

        const reduziert = await json(await app.request(put(`/api/v2/tonies/${RUID}/categories`, { categoryIds: [b] })));
        expect(reduziert.categories.map((k: { name: string }) => k.name)).toEqual(["B"]);
    });

    test("PUT meldet unbekannte Kategorie-IDs als 400", async () => {
        const response = await app.request(put(`/api/v2/tonies/${RUID}/categories`, { categoryIds: [4711] }));
        expect(response.status).toBe(400);
        expect((await json(response)).message).toContain("4711");
    });

    test("Filter liefert die Figuren einer Kategorie", async () => {
        const id = await anlegen("Filter");
        await app.request(post(`/api/v2/tonies/${RUID}/categories/${id}`, {}));

        const body = await json(await app.request(`/api/v2/categories/${id}/tonies`));
        expect(body.tonieUids).toEqual([RUID]);
    });

    test("Zuordnung an eine unbekannte Figur wird abgewiesen", async () => {
        const id = await anlegen("Musik");
        expect((await app.request(post(`/api/v2/tonies/${UNBEKANNT}/categories/${id}`, {}))).status).toBe(404);
    });
});

describe("Eigene Tonies", () => {
    const beispiel = { model: "EIGEN-1", title: "Selbst gemacht", series: "Haus", language: "de-de" };

    test("Vollzyklus anlegen, lesen, aendern, loeschen", async () => {
        const created = await json(await app.request(post("/api/v2/custom-tonies", beispiel)));
        expect(created.model).toBe("EIGEN-1");
        expect(created.pic).toBe("");

        const list = await json(await app.request("/api/v2/custom-tonies"));
        expect(list.entries).toHaveLength(1);

        const updated = await json(await app.request(patch("/api/v2/custom-tonies/EIGEN-1", { title: "Neuer Titel" })));
        expect(updated.title).toBe("Neuer Titel");
        expect(updated.series).toBe("Haus");

        expect((await app.request(del("/api/v2/custom-tonies/EIGEN-1"))).status).toBe(204);
        expect((await json(await app.request("/api/v2/custom-tonies"))).entries).toEqual([]);
    });

    test("weist ein doppeltes Modell mit 409 ab", async () => {
        await app.request(post("/api/v2/custom-tonies", beispiel));
        expect((await app.request(post("/api/v2/custom-tonies", beispiel))).status).toBe(409);
    });

    test("weist einen ungueltigen Hash mit 422 ab", async () => {
        const response = await app.request(post("/api/v2/custom-tonies", { model: "X", hash: ["zu-kurz"] }));
        expect(response.status).toBe(422);
        expect((await json(response)).details[0].path).toBe("hash.0");
    });

    test("weist einen Modellschluessel mit Pfadanteil ab", async () => {
        expect((await app.request(post("/api/v2/custom-tonies", { model: "../../boese" }))).status).toBe(422);
        expect((await app.request("/api/v2/custom-tonies/..%2F..%2Fboese")).status).toBe(400);
    });

    test("liefert 404 fuer ein unbekanntes Modell", async () => {
        expect((await app.request("/api/v2/custom-tonies/GIBTSNICHT")).status).toBe(404);
        expect((await app.request(del("/api/v2/custom-tonies/GIBTSNICHT"))).status).toBe(404);
    });

    test("meldet 502 und rollt zurueck, wenn der Reload scheitert", async () => {
        core.failReload = true;

        const response = await app.request(post("/api/v2/custom-tonies", beispiel));
        expect(response.status).toBe(502);
        expect((await json(response)).error).toBe("core_unavailable");

        // Nichts darf uebrig geblieben sein.
        expect((await json(await app.request("/api/v2/custom-tonies"))).entries).toEqual([]);
    });

    test("core-view belegt die Sichtbarkeit im Core", async () => {
        await app.request(post("/api/v2/custom-tonies", beispiel));
        const body = await json(await app.request("/api/v2/custom-tonies/EIGEN-1/core-view"));
        expect(body.visibleInCore).toBe(true);
    });
});

describe("Sammel-Endpunkt custom-tonies:batch (#9)", () => {
    const BATCH = "/api/v2/custom-tonies:batch";
    const many = (n: number, prefix = "PAKET") =>
        Array.from({ length: n }, (_, i) => ({ model: `${prefix}-${i + 1}`, series: `Serie ${i + 1}` }));

    test("n Eintraege, ein Schreibvorgang, ein Reload", async () => {
        const before = core.reloadCount;
        const response = await app.request(post(BATCH, { entries: many(50) }));
        expect(response.status).toBe(201);
        expect(await json(response)).toEqual({ created: 50, updated: 0 });
        expect(core.reloadCount - before).toBe(1);
        expect((await json(await app.request("/api/v2/custom-tonies"))).entries).toHaveLength(50);
    });

    test("vorhandenes Modell: 409 und nichts geschrieben; mit upsert ersetzt (bekannte Felder komplett, wie ein neuer Eintrag)", async () => {
        await app.request(post("/api/v2/custom-tonies", { model: "PAKET-2", series: "alt", title: "bleibt" }));
        expect((await app.request(post(BATCH, { entries: many(3) }))).status).toBe(409);
        expect((await json(await app.request("/api/v2/custom-tonies"))).entries).toHaveLength(1);

        const response = await app.request(post(BATCH, { entries: many(3), upsert: true }));
        expect(await json(response)).toEqual({ created: 2, updated: 1 });
        const entry = await json(await app.request("/api/v2/custom-tonies/PAKET-2"));
        expect(entry).toMatchObject({ series: "Serie 2", title: "" });
    });

    test("doppeltes Modell im Paket, leeres und zu grosses Paket: 422", async () => {
        const doppelt = await app.request(post(BATCH, { entries: [...many(2), { model: "PAKET-1" }] }));
        expect(doppelt.status).toBe(422);
        expect((await json(doppelt)).details[0].path).toBe("entries.2.model");
        expect((await app.request(post(BATCH, { entries: [] }))).status).toBe(422);
        expect((await app.request(post(BATCH, { entries: many(501) }))).status).toBe(422);
        expect((await app.request(post(BATCH, { entries: [{ model: "X", hash: ["kurz"] }] }))).status).toBe(422);
    });

    test("Reload scheitert: 502, Datei unveraendert", async () => {
        core.failReload = true;
        expect((await app.request(post(BATCH, { entries: many(5) }))).status).toBe(502);
        expect((await json(await app.request("/api/v2/custom-tonies"))).entries).toEqual([]);
    });
});

describe("Bilder", () => {
    const upload = (name: string, bytes: Uint8Array): Request => {
        const form = new FormData();
        form.append("file", new File([bytes.slice().buffer as ArrayBuffer], name));
        return new Request("http://bff/api/v2/custom-images", { method: "POST", body: form });
    };

    test("laedt ein PNG hoch und liefert den Core-Pfad", async () => {
        const response = await app.request(upload("example.png", PNG));
        expect(response.status).toBe(201);

        const body = await json(response);
        expect(body.url).toBe("/custom_img/example.png");

        const list = await json(await app.request("/api/v2/custom-images"));
        expect(list.images).toHaveLength(1);
    });

    test("weist eine getarnte Datei mit 400 ab", async () => {
        const html = new TextEncoder().encode("<html>");
        expect((await app.request(upload("boese.png", html))).status).toBe(400);
    });

    test("weist eine unerlaubte Endung mit 400 ab", async () => {
        expect((await app.request(upload("skript.sh", PNG))).status).toBe(400);
    });

    test("weist einen Request ohne Datei mit 400 ab", async () => {
        const form = new FormData();
        form.append("name", "ohne datei");
        const response = await app.request(
            new Request("http://bff/api/v2/custom-images", { method: "POST", body: form })
        );
        expect(response.status).toBe(400);
    });

    test("verwendetes Bild: Liste nennt das Modell, Loeschen 409 bis es frei ist", async () => {
        await app.request(upload("figur.png", PNG));
        await app.request(post("/api/v2/custom-tonies", { model: "BILD-1", series: "x", pic: "/custom_img/figur.png" }));
        const list = await json(await app.request("/api/v2/custom-images"));
        expect(list.images.find((image: any) => image.name === "figur.png").usedBy).toEqual(["BILD-1"]);
        expect((await app.request(del("/api/v2/custom-images/figur.png"))).status).toBe(409);

        await app.request(del("/api/v2/custom-tonies/BILD-1"));
        expect((await app.request(del("/api/v2/custom-images/figur.png"))).status).toBe(204);
    });

    test("loescht ein Bild und meldet danach 404", async () => {
        await app.request(upload("weg.png", PNG));
        expect((await app.request(del("/api/v2/custom-images/weg.png"))).status).toBe(204);
        expect((await app.request(del("/api/v2/custom-images/weg.png"))).status).toBe(404);
    });
});

describe("Besitzer", () => {
    test("Vollzyklus anlegen, umbenennen, loeschen", async () => {
        const created = await json(await app.request(post("/api/v2/owners", { name: "Alicia", color: "#f5222d" })));
        expect(created.name).toBe("Alicia");

        const renamed = await json(await app.request(patch(`/api/v2/owners/${created.id}`, { name: "Alice" })));
        expect(renamed.name).toBe("Alice");
        expect(renamed.color).toBe("#f5222d");

        expect((await app.request(del(`/api/v2/owners/${created.id}`))).status).toBe(204);
        // Uebrig bleibt nur der Besitzer des Admin-Kontos, mit dem der Test laeuft.
        const rest = (await json(await app.request("/api/v2/owners"))).owners;
        expect(rest.map((owner: { name: string }) => owner.name)).toEqual(["admin"]);
    });

    test("weist einen doppelten Namen mit 409 ab", async () => {
        await app.request(post("/api/v2/owners", { name: "Papa" }));
        const response = await app.request(post("/api/v2/owners", { name: "papa" }));

        expect(response.status).toBe(409);
        expect((await json(response)).error).toBe("conflict");
    });

    test("weist eine ungueltige Farbe mit 422 ab", async () => {
        expect((await app.request(post("/api/v2/owners", { name: "Bunt", color: "rot" }))).status).toBe(422);
    });

    test("weist ein leeres PATCH mit 422 ab", async () => {
        const created = await json(await app.request(post("/api/v2/owners", { name: "Da" })));
        expect((await app.request(patch(`/api/v2/owners/${created.id}`, {}))).status).toBe(422);
    });

    test("liefert 404 fuer einen unbekannten Besitzer", async () => {
        expect((await app.request(del("/api/v2/owners/999"))).status).toBe(404);
        expect((await app.request("/api/v2/owners/999/tonies")).status).toBe(404);
    });

    test("weist eine unsinnige Besitzer-ID mit 400 ab", async () => {
        expect((await app.request(del("/api/v2/owners/abc"))).status).toBe(400);
    });

    test("/api/info meldet das Feature", async () => {
        expect((await json(await app.request("/api/info"))).features.owners).toBe(true);
    });
});

describe("Zuordnung Figur zu Besitzer", () => {
    const anlegen = async (name: string): Promise<number> =>
        (await json(await app.request(post("/api/v2/owners", { name })))).id;

    test("weist zu, liest und loest wieder", async () => {
        const id = await anlegen("Alice");

        const zugewiesen = await json(await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: id })));
        expect(zugewiesen.owner.name).toBe("Alice");

        expect((await json(await app.request(`/api/v2/tonies/${RUID}/owner`))).owner.id).toBe(id);

        expect((await app.request(del(`/api/v2/tonies/${RUID}/owner`))).status).toBe(204);
        expect((await json(await app.request(`/api/v2/tonies/${RUID}/owner`))).owner).toBeNull();
        expect((await app.request(del(`/api/v2/tonies/${RUID}/owner`))).status).toBe(404);
    });

    test("ein zweiter Besitzer ersetzt den ersten", async () => {
        const alice = await anlegen("Alice");
        const papa = await anlegen("Papa");

        await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: alice }));
        await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: papa }));

        expect((await json(await app.request(`/api/v2/tonies/${RUID}/owner`))).owner.name).toBe("Papa");
        expect((await json(await app.request(`/api/v2/owners/${alice}/tonies`))).tonieUids).toEqual([]);
    });

    test("ownerId null loest die Zuordnung", async () => {
        const id = await anlegen("Oma");
        await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: id }));

        const geloest = await json(await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: null })));
        expect(geloest.owner).toBeNull();
    });

    test("meldet einen unbekannten Besitzer als 404", async () => {
        expect((await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: 4711 }))).status).toBe(404);
    });

    test("weist ein fehlendes ownerId-Feld mit 422 ab", async () => {
        expect((await app.request(put(`/api/v2/tonies/${RUID}/owner`, {}))).status).toBe(422);
    });

    test("Zuordnung an eine unbekannte Figur wird abgewiesen", async () => {
        const id = await anlegen("Alice");
        expect((await app.request(put(`/api/v2/tonies/${UNBEKANNT}/owner`, { ownerId: id }))).status).toBe(404);
    });

    test("Filter liefert die Figuren eines Besitzers", async () => {
        const id = await anlegen("Alice");
        await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: id }));

        expect((await json(await app.request(`/api/v2/owners/${id}/tonies`))).tonieUids).toEqual([RUID]);
    });

    test("assignments liefert alle Zuordnungen auf einmal", async () => {
        const id = await anlegen("Alice");
        await app.request(put(`/api/v2/tonies/${RUID}/owner`, { ownerId: id }));

        const body = await json(await app.request("/api/v2/owners/assignments"));
        expect(body.assignments).toEqual([{ tonieUid: RUID, ownerId: id, ownerName: "Alice", color: null, sharedWith: [] }]);
    });
});
