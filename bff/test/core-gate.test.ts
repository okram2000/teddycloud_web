/**
 * Protection of the core API: forward_auth decisions for every core route
 * (admin, owner, foreign user, not logged in) and the ownership-filtered
 * pass-throughs getTagIndex/getBoxes. ADR 0002, decision 2.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../src/app.ts";
import { ownersRepo } from "../src/db/owners-repo.ts";
import { boxesRepo } from "../src/db/boxes-repo.ts";
import { coreDecision, parseForwardedUri } from "../src/auth/core-policy.ts";
import type { User } from "../src/db/users-repo.ts";
import { freshDb } from "./helpers/db.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";
import { asAccount, createAccount, type RequestTarget } from "./helpers/auth.ts";

const A_TONIE = "e0040350c0ffee01";
const B_TONIE = "e0040351c0ffee02";
const FREE_TONIE = "e0040352c0ffee03";

type Role = "admin" | "owner" | "foreign" | "uploader" | "anon";
let core: FakeCore;
let dir: string;
let app: Hono<any>;
let clients: Record<Role, RequestTarget>;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-gate-"));
    core = startFakeCore();
    core.tags = [A_TONIE, B_TONIE, FREE_TONIE].map((ruid) => ({ ruid, uid: ruid }));
    core.boxes = [
        { ID: "AA11", commonName: "aa11", boxName: "Anna's box", boxModel: "1" },
        { ID: "BB22", commonName: "bb22", boxName: "Ben's box", boxModel: "1" },
    ];
    Bun.env.BFF_CORE_URL = core.url;
    Bun.env.BFF_DATA_DIR = join(dir, "bffdata");
    Bun.env.BFF_CORS_ORIGIN = "https://admin.teddycloud.example.com";
    freshDb();
    app = createApp();
    const admin = await createAccount(app, "boss", "admin");
    const anna = await createAccount(app, "anna");
    const ben = await createAccount(app, "ben");
    const uploader = await createAccount(app, "uli", "user", { libraryWrite: true });
    ownersRepo.setForTonie(A_TONIE, anna.user.ownerId);
    ownersRepo.setForTonie(B_TONIE, ben.user.ownerId);
    boxesRepo.setOwner("AA11", anna.user.ownerId);
    boxesRepo.setOwner("BB22", ben.user.ownerId);
    clients = {
        admin: asAccount(app, admin.cookie),
        owner: asAccount(app, anna.cookie),
        foreign: asAccount(app, ben.cookie),
        uploader: asAccount(app, uploader.cookie),
        anon: asAccount(app, null),
    };
});

afterEach(async () => {
    core.stop();
    await rm(dir, { recursive: true, force: true });
});

const forward = (client: RequestTarget, method: string, uri: string, origin?: string): Promise<Response> =>
    client.request(
        new Request("http://bff/api/v2/auth/forward", {
            headers: {
                "X-Forwarded-Method": method,
                "X-Forwarded-Uri": uri,
                ...(origin === undefined ? {} : { Origin: origin }),
            },
        })
    );

/** Expected status codes per role; "owner" = anna, owner of A_TONIE. */
type Expect = Record<Role, number>;
const open: Expect = { admin: 200, owner: 200, foreign: 200, uploader: 200, anon: 200 };
const loggedIn: Expect = { admin: 200, owner: 200, foreign: 200, uploader: 200, anon: 401 };
const adminOnly: Expect = { admin: 200, owner: 403, foreign: 403, uploader: 403, anon: 401 };
const ownTonie: Expect = { admin: 200, owner: 200, foreign: 403, uploader: 403, anon: 401 };
const blocked: Expect = { admin: 403, owner: 403, foreign: 403, uploader: 403, anon: 403 };
const library: Expect = { admin: 200, owner: 403, foreign: 403, uploader: 200, anon: 401 };

const CORE_ROUTES: [string, string, Expect][] = [
    // static: anonymous only the UI (login page), everything else only after login
    ["GET", "/", open],
    ["GET", "/web", open],
    ["GET", "/web/", open],
    ["GET", "/web/assets/index-abc.js", open],
    ["HEAD", "/web/index.html", open],
    ["GET", "/custom_img/image.png", loggedIn],
    ["GET", "/plugins/x/index.html", loggedIn],
    ["GET", "/.git/config", loggedIn],
    ["GET", "/js/antibot-client.js", loggedIn],
    ["GET", "/webx/a.js", loggedIn],
    // /robots.txt locks the core until restart, never forward it
    ["GET", "/robots.txt", blocked],
    ["GET", "/ROBOTS.TXT", blocked],
    ["HEAD", "/robots.txt", blocked],
    ["POST", "/web/anything", adminOnly],
    // box API and cloud proxy over HTTP: never
    ["GET", "/v2/content/0123456789abcdef", blocked],
    ["POST", "/v3/freshness-check", blocked],
    ["GET", "/reverse/x", blocked],
    ["GET", "/V1/claim", blocked],
    // exception: status display in the header
    ["GET", "/v1/time", loggedIn],
    ["GET", "/reverse/v1/time", loggedIn],
    ["POST", "/v1/time", blocked],
    ["GET", "/reverseGeneric/teddycloud_develop", loggedIn],
    ["GET", "/reverseGeneric/macvendor/AA%3ABB%3ACC", loggedIn],
    ["POST", "/reverseGeneric/teddycloud_develop", blocked],
    ["GET", "/reverseGeneric/a/b/c", blocked],
    ["GET", "/api/plugins/getPlugins", loggedIn],
    ["GET", "/%76%31/claim", blocked],
    // read access for everyone logged in
    ["GET", "/api/toniesJson", loggedIn],
    ["GET", "/api/toniesCustomJson", loggedIn],
    ["GET", "/api/toniesJsonSearch?searchModel=10000", loggedIn],
    ["GET", "/api/tonieboxesJson", loggedIn],
    ["GET", "/api/fileIndexV2?path=/&special=library", loggedIn],
    ["GET", "/api/settings/getIndex", loggedIn],
    ["GET", "/api/settings/get/core.host_url", loggedIn],
    ["GET", "/api/sse", loggedIn],
    ["GET", "/api/stats", loggedIn],
    ["GET", "/content/download/library/Audiobook%20A/x.taf", loggedIn],
    // play in the library (upstream URL with double slash), root and subfolder
    ["GET", "/content//Blues%20Brothers.taf?ogg=true&special=library", loggedIn],
    ["GET", "/content//kids-songs/Song%201.taf?ogg=true&special=library", loggedIn],
    ["POST", "/api//triggerExit", adminOnly],
    ["GET", `/content//json/get/${FREE_TONIE}`, adminOnly],
    ["GET", `/content/default/E0040351/C0FFEE02?ogg=true`, loggedIn],
    ["GET", "/cache/abc.png", loggedIn],
    // restricted to one's own figures
    ["GET", `/content/json/get/${A_TONIE}`, ownTonie],
    ["GET", `/content/json/get/${A_TONIE.toUpperCase()}`, ownTonie],
    ["POST", `/content/json/set/${A_TONIE}`, ownTonie],
    ["GET", `/api/getTagInfo?ruid=${A_TONIE}`, ownTonie],
    // the tonie card reloads after saving, with one's own box as overlay,
    // also in the legacy upstream form with a second "?" (seen in production)
    ["GET", `/api/getTagInfo?ruid=${A_TONIE}&overlay=AA11`, ownTonie],
    ["GET", `/api/getTagInfo?ruid=${A_TONIE}?overlay=AA11`, ownTonie],
    ["GET", `/api/getTagInfo?ruid=${A_TONIE}?overlay=BB22`, adminOnly],
    ["GET", `/api/getTagInfo?ruid=${A_TONIE}&overlay=BB22`, adminOnly],
    // The core reads only the first 16 characters of ruid, and that is one's own figure.
    ["GET", `/api/getTagInfo?ruid=${A_TONIE}?x=1`, ownTonie],
    // figure without owner: admin only
    ["POST", `/content/json/set/${FREE_TONIE}`, adminOnly],
    // overlay = box selected on the tonie page: own box yes, foreign box admin only
    ["POST", `/content/json/set/${A_TONIE}?overlay=AA11`, ownTonie],
    ["POST", `/content/json/set/${A_TONIE}?overlay=aa11`, ownTonie],
    ["GET", `/content/json/get/${A_TONIE}?overlay=AA11`, ownTonie],
    ["POST", `/content/json/set/${A_TONIE}?overlay=BB22`, adminOnly],
    ["POST", `/content/json/set/${A_TONIE}?overlay=FOREIGN`, adminOnly],
    // library uploads: admin or library_write, special=library only
    ["POST", "/api/fileUpload?path=/new&special=library", library],
    ["POST", "/api/tafUpload?special=library&path=/", library],
    ["POST", "/api/dirCreate?special=library", library],
    ["POST", "/api/fileUpload?path=/new", adminOnly],
    // The core looks up parameters via strstr: to it "zspecial=content" is special
    // and "xoverlay=BB22" is overlay. Decisions use the same values (ADR 0003).
    ["POST", "/api/fileUpload?path=/new&zspecial=content&special=library", adminOnly],
    ["POST", "/api/fileUpload?path=/new&special=library&xoverlay=BB22", adminOnly],
    ["POST", "/api/fileUpload?special=libraryx&path=/", adminOnly],
    ["POST", `/content/json/set/${A_TONIE}?xoverlay=BB22`, adminOnly],
    ["POST", `/content/json/set/${A_TONIE}?xoverlay=AA11`, ownTonie],
    // admin only
    ["POST", "/api/fileDelete?special=library", adminOnly],
    ["POST", "/api/fileMove?special=library", adminOnly],
    ["POST", "/api/dirDelete?special=library", adminOnly],
    ["GET", "/api/triggerWriteConfig", adminOnly],
    ["GET", "/api/triggerRestart", adminOnly],
    ["GET", "/api/toniesJsonUpdate", adminOnly],
    ["GET", "/api/toniesJsonReload", adminOnly],
    ["POST", "/api/settings/set/core.host_url", adminOnly],
    ["POST", "/api/settings/reset/core.host_url", adminOnly],
    ["POST", "/api/settings/removeOverlay", adminOnly],
    ["POST", "/api/uploadCert", adminOnly],
    ["GET", "/api/getFile/ca.der", adminOnly],
    ["POST", "/api/esp32/uploadFirmware", adminOnly],
    ["POST", "/api/assignUnknown?path=x", adminOnly],
    ["POST", "/api/migrateContent2Lib", adminOnly],
    ["POST", "/api/cacheFlush", adminOnly],
    ["POST", "/api/auth/login", adminOnly],
    ["GET", "/api/somethingNew", adminOnly],
    // Routed to the BFF by Caddy; if they reach the core anyway: closed
    ["GET", "/api/getTagIndex", adminOnly],
    ["GET", "/api/getBoxes", adminOnly],
    // path tricks
    ["GET", "/content/json/get/../../config/x", blocked],
    ["GET", "/web/%2e%2e/api/triggerExit", blocked],
];

describe("forward_auth: every core route per role", () => {
    for (const [method, uri, expected] of CORE_ROUTES) {
        for (const role of ["admin", "owner", "foreign", "uploader", "anon"] as Role[]) {
            test(`${method} ${uri} as ${role} -> ${expected[role]}`, async () => {
                const response = await forward(clients[role], method, uri);
                expect(response.status).toBe(expected[role]);
            });
        }
    }
});

describe("security: user A cannot change tonies of user B", () => {
    test("neither via core routes ...", async () => {
        for (const uri of [
            `/content/json/set/${B_TONIE}`,
            `/content/json/set/${B_TONIE.toUpperCase()}`,
            `/content/json/set/%65${B_TONIE.slice(1)}`,
            `/content/json/set/${B_TONIE}?overlay=BB22`,
        ]) {
            expect((await forward(clients.owner, "POST", uri)).status).toBe(403);
        }
    });

    test("... nor via BFF routes", async () => {
        const json = (method: string, path: string, body: unknown) =>
            new Request(`http://bff${path}`, {
                method,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            });
        const attempts = [
            json("POST", `/api/v2/tonies/${B_TONIE}/notes`, { body: "x" }),
            json("PUT", `/api/v2/tonies/${B_TONIE}/categories`, { categoryIds: [] }),
            json("PUT", `/api/v2/tonies/${B_TONIE}/owner`, { ownerId: 2 }),
            json("PUT", `/api/v2/tonies/${A_TONIE}/owner`, { ownerId: null }),
            new Request(`http://bff/api/v2/tonies/${B_TONIE}/owner`, { method: "DELETE" }),
            json("PUT", "/api/v2/boxes/BB22/owner", { ownerId: 2 }),
        ];
        for (const attempt of attempts) {
            const response = await clients.owner.request(attempt);
            expect([403]).toContain(response.status);
        }
        expect(ownersRepo.getForTonie(B_TONIE)?.name).toBe("ben");
    });

    test("a foreign Origin on a writing core request is rejected", async () => {
        const evil = await forward(clients.admin, "POST", "/api/settings/set/x", "https://evil.example.com");
        expect(evil.status).toBe(403);
        const good = await forward(clients.admin, "POST", "/api/settings/set/x", "https://admin.teddycloud.example.com");
        expect(good.status).toBe(200);
    });

    test("forward without X-Forwarded headers is 400", async () => {
        expect((await clients.admin.request("/api/v2/auth/forward")).status).toBe(400);
    });

    test("an allowed request reports user and role to Caddy", async () => {
        const response = await forward(clients.owner, "GET", "/api/stats");
        expect(response.headers.get("x-teddy-user")).toBe("anna");
        expect(response.headers.get("x-teddy-role")).toBe("user");
    });
});

describe("filtered pass-throughs", () => {
    test("getTagIndex: user sees only own, admin sees all", async () => {
        const own = (await (await clients.owner.request("/api/getTagIndex")).json()) as { tags: { ruid: string }[] };
        expect(own.tags.map((t) => t.ruid)).toEqual([A_TONIE]);
        const all = (await (await clients.admin.request("/api/getTagIndex")).json()) as { tags: unknown[] };
        expect(all.tags).toHaveLength(3);
        expect((await clients.anon.request("/api/getTagIndex")).status).toBe(401);
    });

    test("getBoxes: user sees only own boxes", async () => {
        const own = (await (await clients.foreign.request("/api/getBoxes")).json()) as { boxes: { ID: string }[] };
        expect(own.boxes.map((b) => b.ID)).toEqual(["BB22"]);
        const none = (await (await clients.uploader.request("/api/getBoxes")).json()) as { boxes: unknown[] };
        expect(none.boxes).toEqual([]);
    });

    test("core gone: 502 instead of an empty list", async () => {
        core.stop();
        expect((await clients.owner.request("/api/getTagIndex")).status).toBe(502);
    });
});

describe("coreDecision / parseForwardedUri (pure)", () => {
    const user = { id: 1, role: "user", ownerId: 9, libraryWrite: false } as User;

    test("path tricks are rejected", () => {
        expect(parseForwardedUri("/a/../b")).toBeNull();
        expect(parseForwardedUri("/a/%2e%2e/b")).toBeNull();
        expect(parseForwardedUri("/a%5cb")).toBeNull();
        expect(parseForwardedUri("/%E0%A4%A")).toBeNull();
        expect(parseForwardedUri("//evil")).toBeNull();
        expect(parseForwardedUri("/%2F/evil")).toBeNull();
        expect(parseForwardedUri("/content//a///b.taf")?.path).toBe("/content/a/b.taf");
        expect(parseForwardedUri("relative")).toBeNull();
    });

    test("content/json/set allows only POST, get only GET", () => {
        const lookup = () => [9];
        expect(coreDecision("GET", `/content/json/set/${A_TONIE}`, user, lookup).allow).toBe(false);
        expect(coreDecision("POST", `/content/json/get/${A_TONIE}`, user, lookup).allow).toBe(false);
        expect(coreDecision("POST", `/content/json/set/${A_TONIE}`, user, lookup).allow).toBe(true);
    });

    test("a co-owner (shared tonie) has the same rights as the owner", () => {
        const shared = () => [4, 9];
        expect(coreDecision("POST", `/content/json/set/${A_TONIE}`, user, shared).allow).toBe(true);
        expect(coreDecision("GET", `/api/getTagInfo?ruid=${A_TONIE}`, user, shared).allow).toBe(true);
        expect(coreDecision("POST", `/content/json/set/${A_TONIE}`, user, () => [4]).allow).toBe(false);
    });

    test("a RUID with the wrong length does not fall under the owner rule", () => {
        expect(coreDecision("POST", `/content/json/set/${A_TONIE}0`, user, () => [9]).allow).toBe(false);
    });
});
