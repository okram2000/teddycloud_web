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
import { CORE_API_RULES, USER_SETTINGS, coreDecision, isUserSetting, parseForwardedUri, ruleFor } from "../src/auth/core-policy.ts";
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
    // settings: the index and arbitrary keys are admin only (secrets), users get an allowlist
    ["GET", "/api/settings/getIndex", adminOnly],
    ["GET", "/api/settings/getIndex?overlay=AA11&nolevel=true", adminOnly],
    ["GET", "/api/settings/get/core.host_url", adminOnly],
    ["GET", "/api/settings/get/mqtt.password", adminOnly],
    ["GET", "/api/settings/get/mqtt.username", adminOnly],
    ["GET", "/api/settings/get/core.server_cert.data.key", adminOnly],
    ["GET", "/api/settings/get/internal.server.key", adminOnly],
    ["GET", "/api/settings/get/toniebox.max_vol_spk?overlay=AA11", adminOnly],
    ["GET", "/api/settings/get/internal.version.v_long", loggedIn],
    ["GET", "/api/settings/get/internal.version_web.git_sha", loggedIn],
    ["GET", "/api/settings/get/frontend.ignore_web_version_mismatch", loggedIn],
    ["GET", "/api/settings/get/cloud.enabled", loggedIn],
    ["GET", "/api/settings/get/encode.bitrate", loggedIn],
    ["GET", "/api/settings/get/cloud.enabled?overlay=AA11", { ...loggedIn, foreign: 403, uploader: 403 }],
    // a box's last IP: only for one's own box
    ["GET", "/api/settings/get/internal.ip?overlay=AA11", { ...adminOnly, owner: 200 }],
    ["GET", "/api/settings/get/internal.ip?overlay=BB22", { ...adminOnly, foreign: 200 }],
    ["GET", "/api/settings/get/internal.ip", adminOnly],
    // box card status (develop web): own box only, never without overlay
    ...[
        "internal.online",
        "internal.last_connection",
        "internal.last_ruid",
        "internal.last_ruid_time",
        "internal.boxCertStatus",
        "internal.toniebox_firmware.boxIC",
        "boxVersion",
        "toniebox.api_access",
    ].flatMap((key): [string, string, Expect][] => [
        ["GET", `/api/settings/get/${key}?overlay=AA11`, { ...adminOnly, owner: 200 }],
        ["GET", `/api/settings/get/${key}?overlay=BB22`, { ...adminOnly, foreign: 200 }],
        ["GET", `/api/settings/get/${key}`, adminOnly],
    ]),
    ["GET", "/api/settings/get/internal.security_mit.incident", loggedIn],
    // content directory: default (no overlay) for everyone, per box only for its owner
    ["GET", "/api/settings/get/core.contentdir", loggedIn],
    ["GET", "/api/settings/get/core.contentdir?overlay=AA11", { ...loggedIn, foreign: 403, uploader: 403 }],
    // credential-like keys stay admin only, even with an own overlay
    ["GET", "/api/settings/get/mqtt.password?overlay=AA11", adminOnly],
    ["GET", "/api/settings/get/core.client_cert.data.key?overlay=AA11", adminOnly],
    ["GET", "/api/settings/get/cloud.token?overlay=AA11", adminOnly],
    ["POST", "/api/settings/get/cloud.enabled", adminOnly],
    // core web login: status/logout for every user, everything else admin only
    ["GET", "/api/auth/status", loggedIn],
    ["GET", "/api/auth/logout", loggedIn],
    ["POST", "/api/auth/status", adminOnly],
    ["POST", "/api/auth/refresh-token", adminOnly],
    ["GET", "/api/auth/users/get", adminOnly],
    ["POST", "/api/auth/users/create", adminOnly],
    ["POST", "/api/auth/users/delete", adminOnly],
    ["POST", "/api/auth/users/updatePassword", adminOnly],
    ["POST", "/api/auth/enabled", adminOnly],
    // custom models: raw writes admin only (users edit through the BFF)
    ["POST", "/api/toniesCustomJsonUpsert", adminOnly],
    ["POST", "/api/toniesCustomJsonDelete", adminOnly],
    ["POST", "/api/toniesCustomJsonRename", adminOnly],
    ["GET", "/api/toniesCustomJsonUpsert", adminOnly],
    ["GET", "/api/tonieboxesCustomJson", loggedIn],
    // images: listing for everyone, writing only for admins
    ["GET", "/api/fileIndexV2?special=custom_img&path=/", loggedIn],
    ["POST", "/api/fileUpload?special=custom_img&path=/", adminOnly],
    ["POST", "/api/fileDelete?special=custom_img", adminOnly],
    // listened mark: library files only
    ["POST", "/api/fileSetListened?special=library&path=/a.taf", loggedIn],
    ["POST", "/api/fileSetListened?path=/a.taf", adminOnly],
    ["POST", "/api/fileSetListened?special=library&path=/a.taf&overlay=AA11", adminOnly],
    ["GET", "/api/fileSetListened?special=library&path=/a.taf", adminOnly],
    ["GET", "/api/fileIndex", loggedIn],
    ["GET", "/api/cacheStats", loggedIn],
    ["GET", "/api/plugins/get", loggedIn],
    ["POST", "/api/plugins/upload", adminOnly],
    ["GET", "/api/getFile/c2.der", adminOnly],
    ["POST", "/api/esp32/extractCerts", adminOnly],
    ["GET", "/api/esp32/patchFirmware", adminOnly],
    ["GET", "/api/triggerExit", adminOnly],
    ["GET", "/api/triggerReloadConfig", adminOnly],
    // raw content files (any tag's sidecar JSON): admin only
    [`GET`, `/content/json/E0040350/C0FFEE01.json`, adminOnly],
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

/**
 * Route table of the core (src/server.c, develop abc91d5): every route must
 * have an explicit decision - a rule in CORE_API_RULES, or one of the fixed
 * non-API cases (box API, reverse proxy, robots.txt).
 */
const SERVER_C_ROUTES: [string, string][] = [
    ["ANY", "/reverseGeneric"], ["ANY", "/reverse"], ["GET", "/cache/"], ["GET", "/content/download/"],
    ["GET", "/content/json/get/"], ["POST", "/content/json/set/"], ["GET", "/content/json/"], ["GET", "/content/"],
    ["POST", "/api/auth/login"], ["GET", "/api/auth/logout"], ["POST", "/api/auth/refresh-token"], ["GET", "/api/auth/status"],
    ["GET", "/api/auth/users/get"], ["POST", "/api/auth/users/create"], ["POST", "/api/auth/users/delete"],
    ["POST", "/api/auth/users/updatePassword"], ["POST", "/api/auth/enabled"], ["GET", "/api/plugins/get"],
    ["POST", "/api/fileDelete"], ["POST", "/api/fileMove"], ["POST", "/api/dirDelete"], ["POST", "/api/dirCreate"],
    ["POST", "/api/uploadCert"], ["GET", "/api/getFile/ca.der"], ["GET", "/api/getFile/c2.der"],
    ["POST", "/api/esp32/uploadFirmware"], ["POST", "/api/esp32/extractCerts"], ["GET", "/api/esp32/patchFirmware"],
    ["POST", "/api/fileUpload"], ["POST", "/api/fileEncode"], ["POST", "/api/pcmUpload"], ["POST", "/api/tafUpload"],
    ["GET", "/api/fileIndexV2"], ["POST", "/api/fileSetListened"], ["GET", "/api/fileIndex"], ["GET", "/api/stats"],
    ["GET", "/api/toniesJsonSearch"], ["GET", "/api/toniesJsonUpdate"], ["GET", "/api/toniesJsonReload"],
    ["GET", "/api/toniesJson"], ["GET", "/api/toniesCustomJson"], ["POST", "/api/toniesCustomJsonUpsert"],
    ["POST", "/api/toniesCustomJsonDelete"], ["POST", "/api/toniesCustomJsonRename"], ["GET", "/api/tonieboxesJson"],
    ["GET", "/api/tonieboxesCustomJson"], ["GET", "/api/trigger"], ["GET", "/api/getTagIndex"], ["GET", "/api/getTagInfo"],
    ["GET", "/api/getBoxes"], ["POST", "/api/assignUnknown"], ["GET", "/api/settings/getIndex"], ["GET", "/api/settings/get/"],
    ["POST", "/api/settings/set/"], ["POST", "/api/settings/reset/"], ["POST", "/api/settings/removeOverlay"],
    ["POST", "/api/migrateContent2Lib"], ["POST", "/api/cacheFlush"], ["GET", "/api/cacheStats"], ["GET", "/api/sse"],
    ["GET", "/robots.txt"], ["GET", "/v1/time"], ["GET", "/v1/ota"], ["GET", "/v1/claim"], ["GET", "/v1/content"],
    ["GET", "/v2/content"], ["POST", "/v1/freshness-check"], ["POST", "/v1/log"], ["POST", "/v1/cloud-reset"],
    ["POST", "/v3/freshness-check"], ["POST", "/v3/check-ota"], ["GET", "/v3/ota"], ["POST", "/v3/setup-status"],
    ["GET", "/v3/chapter"], ["GET", "/v3/content-meta"],
];

describe("every route of the core has an explicit rule", () => {
    const admin = { id: 1, role: "admin", ownerId: 1, libraryWrite: false } as User;
    const user = { id: 2, role: "user", ownerId: 9, libraryWrite: false } as User;

    for (const [method, path] of SERVER_C_ROUTES) {
        test(`${method} ${path}`, () => {
            if (/^\/(api|content|cache)\//.test(path)) {
                const verb = method === "ANY" ? "GET" : method;
                expect(ruleFor(verb, path)).toBeDefined();
            } else {
                // Non-API routes are decided by fixed rules: never anonymous, box API blocked.
                expect(coreDecision(method === "ANY" ? "GET" : method, path, null, () => []).allow).toBe(false);
                if (path !== "/v1/time" && !path.startsWith("/reverse")) {
                    expect(coreDecision(method === "ANY" ? "GET" : method, path, admin, () => []).allow).toBe(false);
                }
            }
        });
    }

    test("no rule without a route in the core (except the UI's longer plugins form)", () => {
        const known = new Set(SERVER_C_ROUTES.map(([, path]) => path));
        const extra = CORE_API_RULES.map((rule) => rule.path).filter((path) => !known.has(path));
        expect(extra).toEqual(["/api/plugins/getPlugins"]);
    });

    // One case per rule: admin always passes, anonymous never, a plain user per access type.
    const sample = (path: string, prefix: boolean | undefined): string =>
        prefix === true ? `${path}${path.startsWith("/api/settings/get/") ? "cloud.enabled" : path.startsWith("/content/json/") ? A_TONIE : "x"}` : path;
    for (const rule of CORE_API_RULES) {
        test(`${rule.method} ${rule.path} -> ${rule.access}`, () => {
            const uri = sample(rule.path, rule.prefix) + (rule.path === "/api/getTagInfo" ? `?ruid=${A_TONIE}` : "");
            const lookup = () => [9];
            expect(coreDecision(rule.method, uri, admin, lookup).allow).toBe(true);
            const anon = coreDecision(rule.method, uri, null, lookup);
            expect(anon.allow ? 200 : anon.status).toBe(401);
            const plain = coreDecision(rule.method, uri, user, lookup).allow;
            const expected: Record<string, boolean> = {
                user: true,
                admin: false,
                ownTonie: true,
                libraryWrite: false,
                libraryRead: false,
                settingsRead: true,
            };
            expect(plain).toBe(expected[rule.access] as boolean);
        });
    }

    test("credential-like settings are never user settings, even if listed by mistake", () => {
        for (const key of USER_SETTINGS) expect(isUserSetting(key)).toBe(true);
        for (const key of ["mqtt.password", "core.server_cert.data.key", "internal.server.ca_key", "cloud.token", "x.secret", "frontend.web_auth_enabled"]) {
            expect(isUserSetting(key)).toBe(false);
        }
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
