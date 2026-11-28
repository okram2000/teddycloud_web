/**
 * Deleting own uploads (ADR 0003): user uploads -> record; may delete own files,
 * not other users' files or pre-existing ones, admin may delete everything; an
 * assigned file only with confirmation, leaving no dangling reference
 * afterwards; no overwriting of other users' files.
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

/** multipart like UploadFilesModal: one file per request. */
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
        { ruid: ANNA_TONIE, uid: ANNA_TONIE, tonieInfo: { series: "Anna", episode: "Figure" } },
        { ruid: BEN_TONIE, uid: BEN_TONIE },
    ];
    core.library.set("/existing.taf", "old");
    core.library.set("/audiobooks/present.taf", "old");
    Bun.env.BFF_CORE_URL = core.url;
    Bun.env.BFF_CONFIG_DIR = dir;
    Bun.env.BFF_DATA_DIR = join(dir, "bffdata");
    Bun.env.BFF_CORS_ORIGIN = "*";
    freshDb();
    app = createApp();
    admin = asAccount(app, (await createAccount(app, "boss", "admin")).cookie);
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

describe("upload records the owner", () => {
    test("user uploads -> file in the core, record and audit in the BFF", async () => {
        const response = await upload(anna, "My Song.mp3", "path=%2Faudiobooks&special=library");
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("OK");
        expect(core.library.get("/audiobooks/My Song.mp3")).toBe("audio");
        expect(libraryFilesRepo.get("/audiobooks/My Song.mp3")).toMatchObject({ ownerId: annaOwner, via: "upload" });
        expect(auditRepo.list()[0]).toMatchObject({ username: "anna", action: "library.upload" });

        const list = (await (await anna.request("/api/v2/library/files?dir=/audiobooks")).json()) as any;
        expect(list.files).toEqual([expect.objectContaining({ name: "My Song.mp3", mine: true })]);
        // Ben does not see Anna's records, the admin does
        expect(((await (await ben.request("/api/v2/library/files?dir=/audiobooks")).json()) as any).files).toEqual([]);
        expect(((await (await admin.request("/api/v2/library/files?dir=/audiobooks")).json()) as any).files).toHaveLength(1);
    });

    test("encoder in the browser (pcm/taf) and on the server (fileEncode) are recorded as well", async () => {
        const form = new FormData();
        form.append("file", new File(["pcm"], "x.pcm"));
        const pcm = await anna.request(
            new Request("http://bff/api/pcmUpload?name=New.taf&audioId=1&path=%2F&special=library", { method: "POST", body: form })
        );
        expect(pcm.status).toBe(200);
        expect(libraryFilesRepo.ownerOf("/New.taf")).toBe(annaOwner);

        const encode = await anna.request(
            new Request("http://bff/api/fileEncode?special=library", {
                method: "POST",
                body: `source=${encodeURIComponent("/existing.taf")}&target=${encodeURIComponent("/audiobooks/Encoded.taf")}`,
            })
        );
        expect(encode.status).toBe(200);
        expect(libraryFilesRepo.get("/audiobooks/Encoded.taf")).toMatchObject({ ownerId: annaOwner, via: "encode" });
    });

    test("overwriting a foreign or pre-existing file: 409, correcting one's own: yes", async () => {
        expect((await upload(ben, "Bens.mp3")).status).toBe(200);
        const foreign = await upload(anna, "Bens.mp3");
        expect(foreign.status).toBe(409);
        expect(libraryFilesRepo.ownerOf("/Bens.mp3")).not.toBe(annaOwner);
        expect((await upload(anna, "existing.taf")).status).toBe(409);
        expect(core.library.get("/existing.taf")).toBe("old");

        expect((await upload(anna, "Annas.mp3")).status).toBe(200);
        expect((await upload(anna, "Annas.mp3")).status).toBe(200);
    });

    test("name via strstr ('xname=') counts like in the core, no foreign overwrite here either", async () => {
        const form = new FormData();
        form.append("file", new File(["taf"], "whatever.taf"));
        const response = await anna.request(
            new Request("http://bff/api/tafUpload?xname=existing.taf&name=harmless.taf&path=/&special=library", {
                method: "POST",
                body: form,
            })
        );
        expect(response.status).toBe(409);
        expect(core.uploads).toHaveLength(0);
    });

    test("two files in one request, without permission or outside the library: rejected", async () => {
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

describe("deleting own uploads", () => {
    test("own file: user deletes, record gone, audit entry", async () => {
        await upload(anna, "Wrong.mp3");
        expect((await usage(anna, "/Wrong.mp3")).canDelete).toBe(true);
        const response = await del(anna, "/Wrong.mp3");
        expect(response.status).toBe(200);
        expect(core.library.has("/Wrong.mp3")).toBe(false);
        expect(libraryFilesRepo.get("/Wrong.mp3")).toBeNull();
        expect(auditRepo.list()[0]).toMatchObject({ username: "anna", action: "library.delete", subject: "/Wrong.mp3" });
    });

    test("foreign and pre-existing file: 403 for users, even with path tricks; admin may", async () => {
        await upload(ben, "Bens.mp3");
        expect((await usage(anna, "/Bens.mp3")).canDelete).toBe(false);
        expect((await del(anna, "/Bens.mp3")).status).toBe(403);
        expect((await del(anna, "/existing.taf")).status).toBe(403);
        expect((await del(anna, "/x/../Bens.mp3")).status).toBe(403);
        expect((await del(anna, "//Bens.mp3")).status).toBe(403);
        expect(core.library.has("/Bens.mp3")).toBe(true);

        expect((await del(admin, "/Bens.mp3")).status).toBe(200);
        expect((await del(admin, "/existing.taf")).status).toBe(200);
        expect((await del(admin, "/../config/config.ini")).status).toBe(400);
    });

    test("assigned file: first a warning with tonies, with confirmation unassigned and deleted", async () => {
        await upload(anna, "Song.taf");
        core.tags[0]!.source = "lib://Song.taf";
        const info = await usage(anna, "/Song.taf");
        expect(info.tonies).toEqual([{ ruid: ANNA_TONIE, name: "Anna - Figure" }]);

        const refused = await del(anna, "/Song.taf");
        expect(refused.status).toBe(409);
        expect(((await refused.json()) as any).error).toBe("in_use");
        expect(core.library.has("/Song.taf")).toBe(true);

        const response = await del(anna, "/Song.taf", "&unassign=1");
        expect(response.status).toBe(200);
        expect(((await response.json()) as any).unassigned).toEqual([ANNA_TONIE]);
        expect(core.tags[0]!.source).toBe("");
        expect(core.library.has("/Song.taf")).toBe(false);
    });

    test("file is played by a foreign tonie: user no (409), admin with confirmation yes", async () => {
        await upload(anna, "Shared.taf");
        core.tags[1]!.source = "lib://Shared.taf";
        const info = await usage(anna, "/Shared.taf");
        expect(info).toMatchObject({ canDelete: false, reason: "used_by_foreign", foreignCount: 1, tonies: [] });
        expect((await del(anna, "/Shared.taf", "&unassign=1")).status).toBe(409);

        expect((await del(admin, "/Shared.taf", "&unassign=1")).status).toBe(200);
        expect(core.tags[1]!.source).toBe("");
    });

    test("a shared tonie counts as one's own", async () => {
        await upload(anna, "For Ben.taf");
        core.tags[1]!.source = "lib://For Ben.taf";
        ownersRepo.setSharesForTonie(BEN_TONIE, [annaOwner]);
        expect((await usage(anna, "/For Ben.taf")).canDelete).toBe(true);
        expect((await del(anna, "/For Ben.taf", "&unassign=1")).status).toBe(200);
    });
});

describe("admin tools", () => {
    test("assigning the owner and reading the audit log are admin-only", async () => {
        const assign = (client: RequestTarget, ownerId: number | null) =>
            client.request(
                new Request("http://bff/api/v2/library/file/owner?path=/existing.taf", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ ownerId }),
                })
            );
        expect((await assign(anna, annaOwner)).status).toBe(403);
        expect((await anna.request("/api/v2/audit")).status).toBe(403);

        expect((await assign(admin, annaOwner)).status).toBe(200);
        expect((await del(anna, "/existing.taf")).status).toBe(200);
        const audit = (await (await admin.request("/api/v2/audit")).json()) as any;
        expect(audit.entries.map((entry: any) => entry.action)).toEqual(["library.delete", "library.owner"]);
    });

    test("moving: admin only, the record moves along", async () => {
        await upload(anna, "Old.mp3");
        const move = (client: RequestTarget) =>
            client.request(
                new Request("http://bff/api/fileMove?special=library", {
                    method: "POST",
                    body: `source=${encodeURIComponent("/Old.mp3")}&target=${encodeURIComponent("/audiobooks/New.mp3")}`,
                })
            );
        expect((await move(anna)).status).toBe(403);
        expect((await move(admin)).status).toBe(200);
        expect(libraryFilesRepo.ownerOf("/audiobooks/New.mp3")).toBe(annaOwner);
        expect(libraryFilesRepo.ownerOf("/Old.mp3")).toBeNull();
    });
});
