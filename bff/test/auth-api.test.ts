/**
 * Login, Sessions, Benutzerverwaltung und Bootstrap (ADR 0002).
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../src/app.ts";
import { usersRepo } from "../src/db/users-repo.ts";
import { ipLimiter } from "../src/auth/login.ts";
import { bootstrapAdminFromEnv } from "../src/auth/bootstrap.ts";
import { freshDb } from "./helpers/db.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";
import { asAccount, createAccount, TEST_PASSWORD } from "./helpers/auth.ts";

let app: Hono<any>;
let core: FakeCore;
let dir: string;

const jsonReq = (method: string, path: string, body: unknown, headers: Record<string, string> = {}): Request =>
    new Request(`http://bff${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
    });

const loginReq = (username: string, password: string, ip = "203.0.113.1"): Request =>
    jsonReq("POST", "/api/v2/auth/login", { username, password }, { "X-Forwarded-For": ip });

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-auth-"));
    core = startFakeCore();
    Bun.env.BFF_CORE_URL = core.url;
    Bun.env.BFF_DATA_DIR = join(dir, "bffdata");
    Bun.env.BFF_CORS_ORIGIN = "*";
    freshDb();
    ipLimiter.reset();
    app = createApp();
});

afterEach(async () => {
    core.stop();
    await rm(dir, { recursive: true, force: true });
});

describe("Login", () => {
    test("richtige Daten liefern HttpOnly-Secure-Cookie und /me", async () => {
        const { user } = await createAccount(app, "anna");
        const response = await app.request(loginReq("ANNA", TEST_PASSWORD));
        expect(response.status).toBe(200);

        const cookie = response.headers.get("set-cookie") ?? "";
        expect(cookie).toMatch(/^teddy_session=[A-Za-z0-9_-]{43};/);
        expect(cookie).toContain("HttpOnly");
        expect(cookie).toContain("Secure");
        expect(cookie).toContain("SameSite=Lax");

        const me = await asAccount(app, cookie.split(";")[0] ?? "").request("/api/v2/auth/me");
        expect((await me.json() as any).user.id).toBe(user.id);
    });

    test("falsches Passwort und unbekannter Name antworten gleich", async () => {
        await createAccount(app, "anna");
        const wrong = await app.request(loginReq("anna", "falsch-falsch"));
        const unknown = await app.request(loginReq("niemand", "falsch-falsch"));
        expect(wrong.status).toBe(401);
        expect(unknown.status).toBe(401);
        expect((await wrong.json() as any).error).toBe((await unknown.json() as any).error);
    });

    test("ohne Login: /me ist 401, Routen sind 401", async () => {
        expect((await app.request("/api/v2/auth/me")).status).toBe(401);
        expect((await app.request("/api/v2/owners")).status).toBe(401);
        expect((await app.request("/health")).status).toBe(200);
        expect((await app.request("/api/info")).status).toBe(200);
    });

    test("fuenf Fehlversuche sperren das Konto, auch fuer das richtige Passwort", async () => {
        await createAccount(app, "anna");
        for (let i = 0; i < 4; i++) {
            expect((await app.request(loginReq("anna", "falsch-falsch"))).status).toBe(401);
        }
        expect((await app.request(loginReq("anna", "falsch-falsch"))).status).toBe(423);
        expect((await app.request(loginReq("anna", TEST_PASSWORD))).status).toBe(423);
    });

    test("abgelaufene Sperre: Zaehler beginnt neu", async () => {
        const { user } = await createAccount(app, "anna");
        usersRepo.recordFailedLogin(user.id, 1, new Date(Date.now() - 1000).toISOString());
        expect((await app.request(loginReq("anna", "falsch-falsch"))).status).toBe(401);
        expect((await app.request(loginReq("anna", TEST_PASSWORD))).status).toBe(200);
    });

    test("IP-Limit greift ueber verschiedene Namen hinweg", async () => {
        Bun.env.BFF_LOGIN_IP_MAX_FAILURES = "3";
        try {
            for (const name of ["a1", "a2", "a3"]) {
                expect((await app.request(loginReq(name, "x", "203.0.113.99"))).status).toBe(401);
            }
            expect((await app.request(loginReq("a4", "x", "203.0.113.99"))).status).toBe(429);
            expect((await app.request(loginReq("a4", "x", "203.0.113.98"))).status).toBe(401);
        } finally {
            delete Bun.env.BFF_LOGIN_IP_MAX_FAILURES;
        }
    });

    test("deaktiviertes Konto kann sich nicht anmelden und verliert die Session", async () => {
        const anna = await createAccount(app, "anna");
        usersRepo.update(anna.user.id, { disabled: true });
        expect((await asAccount(app, anna.cookie).request("/api/v2/auth/me")).status).toBe(401);
        expect((await app.request(loginReq("anna", TEST_PASSWORD))).status).toBe(401);
    });

    test("Logout beendet die Session", async () => {
        const anna = await createAccount(app, "anna");
        const client = asAccount(app, anna.cookie);
        const out = await client.request(jsonReq("POST", "/api/v2/auth/logout", {}));
        expect(out.status).toBe(204);
        expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
        expect((await client.request("/api/v2/auth/me")).status).toBe(401);
    });

    test("gefaelschtes Cookie gilt nicht", async () => {
        const client = asAccount(app, "teddy_session=ausgedacht");
        expect((await client.request("/api/v2/auth/me")).status).toBe(401);
    });
});

describe("Passwort aendern", () => {
    test("beendet andere Sessions, die eigene bleibt", async () => {
        const anna = await createAccount(app, "anna");
        const other = await app.request(loginReq("anna", TEST_PASSWORD));
        const otherCookie = (other.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

        const client = asAccount(app, anna.cookie);
        const changed = await client.request(
            jsonReq("POST", "/api/v2/auth/password", { currentPassword: TEST_PASSWORD, newPassword: "neu-und-lang-1" })
        );
        expect(changed.status).toBe(204);
        expect((await client.request("/api/v2/auth/me")).status).toBe(200);
        expect((await asAccount(app, otherCookie).request("/api/v2/auth/me")).status).toBe(401);
        expect((await app.request(loginReq("anna", "neu-und-lang-1"))).status).toBe(200);
    });

    test("falsches aktuelles Passwort: 403, zu kurzes neues: 400", async () => {
        const client = asAccount(app, (await createAccount(app, "anna")).cookie);
        const wrong = await client.request(
            jsonReq("POST", "/api/v2/auth/password", { currentPassword: "falsch", newPassword: "neu-und-lang-1" })
        );
        expect(wrong.status).toBe(403);
        const short = await client.request(
            jsonReq("POST", "/api/v2/auth/password", { currentPassword: TEST_PASSWORD, newPassword: "kurz" })
        );
        expect(short.status).toBe(400);
    });
});

describe("Benutzerverwaltung", () => {
    test("Admin legt an, aendert, loescht", async () => {
        const admin = asAccount(app, (await createAccount(app, "chef", "admin")).cookie);
        const created = await admin.request(
            jsonReq("POST", "/api/v2/users", { username: "ben", password: "lang-genug-1", libraryWrite: true })
        );
        expect(created.status).toBe(201);
        const ben = await created.json() as any;
        expect(ben.role).toBe("user");
        expect(ben.libraryWrite).toBe(true);
        expect(ben.passwordHash).toBeUndefined();

        const list = await (await admin.request("/api/v2/users")).json() as any;
        expect(list.users.map((u: { username: string }) => u.username)).toEqual(["ben", "chef"]);

        const patched = await admin.request(jsonReq("PATCH", `/api/v2/users/${ben.id}`, { role: "admin" }));
        expect((await patched.json() as any).role).toBe("admin");

        expect((await admin.request(new Request(`http://bff/api/v2/users/${ben.id}`, { method: "DELETE" }))).status).toBe(
            204
        );
    });

    test("doppelter Name 409, schwaches Passwort 400, unbekannter Besitzer 404", async () => {
        const admin = asAccount(app, (await createAccount(app, "chef", "admin")).cookie);
        expect(
            (await admin.request(jsonReq("POST", "/api/v2/users", { username: "CHEF", password: "lang-genug-1" })))
                .status
        ).toBe(409);
        expect(
            (await admin.request(jsonReq("POST", "/api/v2/users", { username: "neu", password: "kurz" }))).status
        ).toBe(400);
        expect(
            (
                await admin.request(
                    jsonReq("POST", "/api/v2/users", { username: "neu", password: "lang-genug-1", ownerId: 999 })
                )
            ).status
        ).toBe(404);
        expect(
            (await admin.request(jsonReq("POST", "/api/v2/users", { username: "a b", password: "lang-genug-1" })))
                .status
        ).toBe(422);
    });

    test("letzter Admin kann sich weder herabstufen noch loeschen", async () => {
        const chef = await createAccount(app, "chef", "admin");
        const admin = asAccount(app, chef.cookie);
        expect((await admin.request(jsonReq("PATCH", `/api/v2/users/${chef.user.id}`, { role: "user" }))).status).toBe(
            409
        );
        expect(
            (await admin.request(jsonReq("PATCH", `/api/v2/users/${chef.user.id}`, { disabled: true }))).status
        ).toBe(409);
        expect(
            (await admin.request(new Request(`http://bff/api/v2/users/${chef.user.id}`, { method: "DELETE" }))).status
        ).toBe(409);
    });

    test("Passwort-Reset durch Admin beendet die Sessions des Kontos", async () => {
        const admin = asAccount(app, (await createAccount(app, "chef", "admin")).cookie);
        const ben = await createAccount(app, "ben");
        await admin.request(jsonReq("PATCH", `/api/v2/users/${ben.user.id}`, { password: "ganz-neu-123" }));
        expect((await asAccount(app, ben.cookie).request("/api/v2/auth/me")).status).toBe(401);
    });

    test("Admin benennt um und setzt Passwort, Login danach nur mit neuen Daten", async () => {
        const admin = asAccount(app, (await createAccount(app, "chef", "admin")).cookie);
        const ben = await createAccount(app, "ben");
        const patched = await admin.request(
            jsonReq("PATCH", `/api/v2/users/${ben.user.id}`, { username: "benjamin", password: "ganz-neu-123" })
        );
        expect(patched.status).toBe(200);
        const body = await patched.json() as any;
        expect(body.username).toBe("benjamin");
        expect(body.ownerName).toBe("benjamin");
        expect(body.passwordHash).toBeUndefined();

        expect((await app.request(loginReq("ben", TEST_PASSWORD))).status).toBe(401);
        expect((await app.request(loginReq("ben", "ganz-neu-123"))).status).toBe(401);
        expect((await app.request(loginReq("benjamin", TEST_PASSWORD))).status).toBe(401);
        const login = await app.request(loginReq("benjamin", "ganz-neu-123"));
        expect(login.status).toBe(200);
        expect((await login.json() as any).user.username).toBe("benjamin");
    });

    test("Umbenennen: belegter Name 409, ungueltiger Name 422, schwaches Passwort 400", async () => {
        const chef = await createAccount(app, "chef", "admin");
        const admin = asAccount(app, chef.cookie);
        const ben = await createAccount(app, "ben");
        const patch = (body: unknown) => admin.request(jsonReq("PATCH", `/api/v2/users/${ben.user.id}`, body));
        expect((await patch({ username: "CHEF" })).status).toBe(409);
        expect((await patch({ username: "a b" })).status).toBe(422);
        expect((await patch({ username: "benno", password: "kurz" })).status).toBe(400);
        // Nichts davon wurde teilweise uebernommen.
        expect(usersRepo.get(ben.user.id)?.username).toBe("ben");
        expect((await app.request(loginReq("ben", TEST_PASSWORD))).status).toBe(200);
    });

    test("Admin aendert eigenes Konto und bleibt angemeldet", async () => {
        const chef = await createAccount(app, "chef", "admin");
        const admin = asAccount(app, chef.cookie);
        const patched = await admin.request(
            jsonReq("PATCH", `/api/v2/users/${chef.user.id}`, { username: "boss", password: "ganz-neu-123" })
        );
        expect(patched.status).toBe(200);
        const me = await admin.request("/api/v2/auth/me");
        expect(me.status).toBe(200);
        expect((await me.json() as any).user.username).toBe("boss");
    });

    test("Admin entsperrt ein gesperrtes Konto", async () => {
        const admin = asAccount(app, (await createAccount(app, "chef", "admin")).cookie);
        const ben = await createAccount(app, "ben");
        usersRepo.recordFailedLogin(ben.user.id, 1, new Date(Date.now() + 60_000).toISOString());
        expect((await app.request(loginReq("ben", TEST_PASSWORD))).status).toBe(423);
        await admin.request(jsonReq("PATCH", `/api/v2/users/${ben.user.id}`, { unlock: true }));
        expect((await app.request(loginReq("ben", TEST_PASSWORD))).status).toBe(200);
    });
});

describe("CSRF / Origin", () => {
    test("schreibende Anfrage von fremdem Origin wird abgewiesen", async () => {
        Bun.env.BFF_CORS_ORIGIN = "https://admin.teddycloud.example.com";
        const anna = asAccount(app, (await createAccount(app, "anna")).cookie);
        const evil = await anna.request(
            jsonReq("POST", "/api/v2/categories", { name: "x" }, { Origin: "https://evil.example.com" })
        );
        expect(evil.status).toBe(403);
        const good = await anna.request(
            jsonReq("POST", "/api/v2/categories", { name: "x" }, { Origin: "https://admin.teddycloud.example.com" })
        );
        expect(good.status).toBe(201);
    });

    test("CORS spiegelt nur erlaubte Origins, mit credentials", async () => {
        Bun.env.BFF_CORS_ORIGIN = "https://admin.teddycloud.example.com";
        const ok = await app.request(
            new Request("http://bff/api/info", { headers: { Origin: "https://admin.teddycloud.example.com" } })
        );
        expect(ok.headers.get("access-control-allow-origin")).toBe("https://admin.teddycloud.example.com");
        expect(ok.headers.get("access-control-allow-credentials")).toBe("true");
        const bad = await app.request(new Request("http://bff/api/info", { headers: { Origin: "https://evil.example.net" } }));
        expect(bad.headers.get("access-control-allow-origin")).toBeNull();
    });
});

describe("Bootstrap", () => {
    test("legt ersten Admin aus der Umgebung an, danach nie wieder", async () => {
        const first = await bootstrapAdminFromEnv({
            BFF_BOOTSTRAP_ADMIN_USER: "root",
            BFF_BOOTSTRAP_ADMIN_PASSWORD: "sehr-geheim-1",
        });
        expect(first.created?.role).toBe("admin");

        const second = await bootstrapAdminFromEnv({
            BFF_BOOTSTRAP_ADMIN_USER: "jemand",
            BFF_BOOTSTRAP_ADMIN_PASSWORD: "sehr-geheim-2",
        });
        expect(second.created).toBeNull();
        expect(usersRepo.list()).toHaveLength(1);
    });

    test("Passwort aus Datei (Docker-Secret)", async () => {
        const file = join(dir, "pw");
        await writeFile(file, "aus-der-datei-1\n");
        const result = await bootstrapAdminFromEnv({
            BFF_BOOTSTRAP_ADMIN_USER: "root",
            BFF_BOOTSTRAP_ADMIN_PASSWORD_FILE: file,
        });
        expect(result.created).not.toBeNull();
        expect((await app.request(loginReq("root", "aus-der-datei-1"))).status).toBe(200);
    });

    test("ohne Passwort oder ohne Variablen passiert nichts; schwaches Passwort wirft", async () => {
        expect((await bootstrapAdminFromEnv({ BFF_BOOTSTRAP_ADMIN_USER: "root" })).created).toBeNull();
        expect((await bootstrapAdminFromEnv({})).created).toBeNull();
        expect(
            bootstrapAdminFromEnv({ BFF_BOOTSTRAP_ADMIN_USER: "root", BFF_BOOTSTRAP_ADMIN_PASSWORD: "kurz" })
        ).rejects.toThrow();
    });
});
