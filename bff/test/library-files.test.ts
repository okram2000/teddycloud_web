/**
 * Eigene Uploads loeschen (ADR 0003): Benutzer laedt hoch -> Eintrag; loescht
 * eigenes ja, fremdes und Bestand nein, Admin alles; zugeordnete Datei erst mit
 * Bestaetigung, danach ohne toten Verweis; kein Ueberschreiben fremder Dateien.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../src/app.ts";
import { ownersRepo } from "../src/db/owners-repo.ts";
import { libraryFilesRepo } from "../src/db/library-files-repo.ts";
import { auditRepo } from "../src/db/audit-repo.ts";
import { freshDb } from "./helpers/db.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";
import { asAccount, createAccount, type RequestTarget } from "./helpers/auth.ts";

const ANNA_TONIE = "e0040350c0ffee01";
const BEN_TONIE = "e0040351c0ffee02";

let core: FakeCore;
let dir: string;
let app: Hono<any>;
let admin: RequestTarget;
let anna: RequestTarget;
let ben: RequestTarget;
let reader: RequestTarget;
let annaOwner: number;

/** multipart wie UploadFilesModal: eine Datei je Anfrage. */
const upload = (client: RequestTarget, name: string, query = "path=/&special=library") => {
    const form = new FormData();
    form.append(name, new File(["audio"], name));
    return client.request(new Request(`http://bff/api/fileUpload?${query}`, { method: "POST", body: form }));
};

const del = (client: RequestTarget, path: string, extra = "") =>
    client.request(new Request(`http://bff/api/v2/library/file?path=${encodeURIComponent(path)}${extra}`, { method: "DELETE" }));

const usage = async (client: RequestTarget, path: string) =>
    (await (await client.request(`/api/v2/library/file/usage?path=${encodeURIComponent(path)}`)).json()) as any;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-library-"));
    core = startFakeCore();
    core.tags = [
        { ruid: ANNA_TONIE, uid: ANNA_TONIE, tonieInfo: { series: "Annas", episode: "Figur" } },
        { ruid: BEN_TONIE, uid: BEN_TONIE },
    ];
    core.library.set("/bestand.taf", "alt");
    core.library.set("/hoerspiele/vorhanden.taf", "alt");
    Bun.env.BFF_CORE_URL = core.url;
    Bun.env.BFF_CONFIG_DIR = dir;
    Bun.env.BFF_DATA_DIR = join(dir, "bffdata");
    Bun.env.BFF_CORS_ORIGIN = "*";
    freshDb();
    app = createApp();
    admin = asAccount(app, (await createAccount(app, "chef", "admin")).cookie);
    const a = await createAccount(app, "anna", "user", { libraryWrite: true });
    const b = await createAccount(app, "ben", "user", { libraryWrite: true });
    reader = asAccount(app, (await createAccount(app, "lea")).cookie);
    annaOwner = a.user.ownerId;
    ownersRepo.setForTonie(ANNA_TONIE, a.user.ownerId);
    ownersRepo.setForTonie(BEN_TONIE, b.user.ownerId);
    anna = asAccount(app, a.cookie);
    ben = asAccount(app, b.cookie);
});

afterEach(async () => {
    core.stop();
    await rm(dir, { recursive: true, force: true });
});

describe("Upload merkt sich den Eigentuemer", () => {
    test("Benutzer laedt hoch -> Datei beim Core, Eintrag und Audit im BFF", async () => {
        const response = await upload(anna, "Mein Lied.mp3", "path=%2Fhoerspiele&special=library");
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("OK");
        expect(core.library.get("/hoerspiele/Mein Lied.mp3")).toBe("audio");
        expect(libraryFilesRepo.get("/hoerspiele/Mein Lied.mp3")).toMatchObject({ ownerId: annaOwner, via: "upload" });
        expect(auditRepo.list()[0]).toMatchObject({ username: "anna", action: "library.upload" });

        const list = (await (await anna.request("/api/v2/library/files?dir=/hoerspiele")).json()) as any;
        expect(list.files).toEqual([expect.objectContaining({ name: "Mein Lied.mp3", mine: true })]);
        // Ben sieht Annas Eintraege nicht, der Admin schon
        expect(((await (await ben.request("/api/v2/library/files?dir=/hoerspiele")).json()) as any).files).toEqual([]);
        expect(((await (await admin.request("/api/v2/library/files?dir=/hoerspiele")).json()) as any).files).toHaveLength(1);
    });

    test("Encoder im Browser (pcm/taf) und auf dem Server (fileEncode) werden ebenso eingetragen", async () => {
        const form = new FormData();
        form.append("file", new File(["pcm"], "x.pcm"));
        const pcm = await anna.request(
            new Request("http://bff/api/pcmUpload?name=Neu.taf&audioId=1&path=%2F&special=library", { method: "POST", body: form })
        );
        expect(pcm.status).toBe(200);
        expect(libraryFilesRepo.ownerOf("/Neu.taf")).toBe(annaOwner);

        const encode = await anna.request(
            new Request("http://bff/api/fileEncode?special=library", {
                method: "POST",
                body: `source=${encodeURIComponent("/bestand.taf")}&target=${encodeURIComponent("/hoerspiele/Encodiert.taf")}`,
            })
        );
        expect(encode.status).toBe(200);
        expect(libraryFilesRepo.get("/hoerspiele/Encodiert.taf")).toMatchObject({ ownerId: annaOwner, via: "encode" });
    });

    test("fremde oder Bestandsdatei ueberschreiben: 409, eigene korrigieren: ja", async () => {
        expect((await upload(ben, "Bens.mp3")).status).toBe(200);
        const foreign = await upload(anna, "Bens.mp3");
        expect(foreign.status).toBe(409);
        expect(libraryFilesRepo.ownerOf("/Bens.mp3")).not.toBe(annaOwner);
        expect((await upload(anna, "bestand.taf")).status).toBe(409);
        expect(core.library.get("/bestand.taf")).toBe("alt");

        expect((await upload(anna, "Annas.mp3")).status).toBe(200);
        expect((await upload(anna, "Annas.mp3")).status).toBe(200);
    });

    test("Name per strstr ('xname=') zaehlt wie im Core - auch hier kein fremdes Ueberschreiben", async () => {
        const form = new FormData();
        form.append("file", new File(["taf"], "egal.taf"));
        const response = await anna.request(
            new Request("http://bff/api/tafUpload?xname=bestand.taf&name=harmlos.taf&path=/&special=library", {
                method: "POST",
                body: form,
            })
        );
        expect(response.status).toBe(409);
        expect(core.uploads).toHaveLength(0);
    });

    test("zwei Dateien in einer Anfrage, ohne Recht oder ausserhalb der Library: abgelehnt", async () => {
        const form = new FormData();
        form.append("a", new File(["1"], "a.mp3"));
        form.append("b", new File(["2"], "b.mp3"));
        const two = await anna.request(new Request("http://bff/api/fileUpload?path=/&special=library", { method: "POST", body: form }));
        expect(two.status).toBe(400);
        expect(libraryFilesRepo.ownerOf("/a.mp3")).toBeNull();
        expect(core.library.has("/a.mp3")).toBe(false);
        core.uploads.length = 0;

        expect((await upload(reader, "x.mp3")).status).toBe(403);
        expect((await upload(anna, "x.mp3", "path=/&special=content")).status).toBe(403);
        expect((await upload(anna, "x.mp3", "path=/&zspecial=content&special=library")).status).toBe(403);
        expect(core.uploads).toHaveLength(0);
    });
});

describe("Loeschen eigener Uploads", () => {
    test("eigene Datei: Benutzer loescht, Eintrag weg, Audit-Eintrag", async () => {
        await upload(anna, "Falsch.mp3");
        expect((await usage(anna, "/Falsch.mp3")).canDelete).toBe(true);
        const response = await del(anna, "/Falsch.mp3");
        expect(response.status).toBe(200);
        expect(core.library.has("/Falsch.mp3")).toBe(false);
        expect(libraryFilesRepo.get("/Falsch.mp3")).toBeNull();
        expect(auditRepo.list()[0]).toMatchObject({ username: "anna", action: "library.delete", subject: "/Falsch.mp3" });
    });

    test("fremde Datei und Bestand: 403 fuer Benutzer, auch mit Pfad-Tricks; Admin darf", async () => {
        await upload(ben, "Bens.mp3");
        expect((await usage(anna, "/Bens.mp3")).canDelete).toBe(false);
        expect((await del(anna, "/Bens.mp3")).status).toBe(403);
        expect((await del(anna, "/bestand.taf")).status).toBe(403);
        expect((await del(anna, "/x/../Bens.mp3")).status).toBe(403);
        expect((await del(anna, "//Bens.mp3")).status).toBe(403);
        expect(core.library.has("/Bens.mp3")).toBe(true);

        expect((await del(admin, "/Bens.mp3")).status).toBe(200);
        expect((await del(admin, "/bestand.taf")).status).toBe(200);
        expect((await del(admin, "/../config/config.ini")).status).toBe(400);
    });

    test("zugeordnete Datei: erst Warnung mit Tonies, mit Bestaetigung entkoppelt und geloescht", async () => {
        await upload(anna, "Lied.taf");
        core.tags[0]!.source = "lib://Lied.taf";
        const info = await usage(anna, "/Lied.taf");
        expect(info.tonies).toEqual([{ ruid: ANNA_TONIE, name: "Annas - Figur" }]);

        const refused = await del(anna, "/Lied.taf");
        expect(refused.status).toBe(409);
        expect(((await refused.json()) as any).error).toBe("in_use");
        expect(core.library.has("/Lied.taf")).toBe(true);

        const response = await del(anna, "/Lied.taf", "&unassign=1");
        expect(response.status).toBe(200);
        expect(((await response.json()) as any).unassigned).toEqual([ANNA_TONIE]);
        expect(core.tags[0]!.source).toBe("");
        expect(core.library.has("/Lied.taf")).toBe(false);
    });

    test("Datei spielt ein fremder Tonie: Benutzer nein (409), Admin mit Bestaetigung ja", async () => {
        await upload(anna, "Geteilt.taf");
        core.tags[1]!.source = "lib://Geteilt.taf";
        const info = await usage(anna, "/Geteilt.taf");
        expect(info).toMatchObject({ canDelete: false, reason: "used_by_foreign", foreignCount: 1, tonies: [] });
        expect((await del(anna, "/Geteilt.taf", "&unassign=1")).status).toBe(409);

        expect((await del(admin, "/Geteilt.taf", "&unassign=1")).status).toBe(200);
        expect(core.tags[1]!.source).toBe("");
    });

    test("geteilter Tonie zaehlt als eigener", async () => {
        await upload(anna, "Fuer Ben.taf");
        core.tags[1]!.source = "lib://Fuer Ben.taf";
        ownersRepo.setSharesForTonie(BEN_TONIE, [annaOwner]);
        expect((await usage(anna, "/Fuer Ben.taf")).canDelete).toBe(true);
        expect((await del(anna, "/Fuer Ben.taf", "&unassign=1")).status).toBe(200);
    });
});

describe("Admin-Werkzeuge", () => {
    test("Eigentuemer zuweisen und Audit lesen nur Admin", async () => {
        const assign = (client: RequestTarget, ownerId: number | null) =>
            client.request(
                new Request("http://bff/api/v2/library/file/owner?path=/bestand.taf", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ ownerId }),
                })
            );
        expect((await assign(anna, annaOwner)).status).toBe(403);
        expect((await anna.request("/api/v2/audit")).status).toBe(403);

        expect((await assign(admin, annaOwner)).status).toBe(200);
        expect((await del(anna, "/bestand.taf")).status).toBe(200);
        const audit = (await (await admin.request("/api/v2/audit")).json()) as any;
        expect(audit.entries.map((entry: any) => entry.action)).toEqual(["library.delete", "library.owner"]);
    });

    test("Verschieben: nur Admin, der Eintrag wandert mit", async () => {
        await upload(anna, "Alt.mp3");
        const move = (client: RequestTarget) =>
            client.request(
                new Request("http://bff/api/fileMove?special=library", {
                    method: "POST",
                    body: `source=${encodeURIComponent("/Alt.mp3")}&target=${encodeURIComponent("/hoerspiele/Neu.mp3")}`,
                })
            );
        expect((await move(anna)).status).toBe(403);
        expect((await move(admin)).status).toBe(200);
        expect(libraryFilesRepo.ownerOf("/hoerspiele/Neu.mp3")).toBe(annaOwner);
        expect(libraryFilesRepo.ownerOf("/Alt.mp3")).toBeNull();
    });
});
