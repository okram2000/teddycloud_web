/**
 * Login, sessions, user management and bootstrap (ADR 0002).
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
    test("correct credentials yield an HttpOnly Secure cookie and /me", async () => {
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

    test("wrong password and unknown name respond identically", async () => {
        await createAccount(app, "anna");
        const wrong = await app.request(loginReq("anna", "wrong-wrong"));
        const unknown = await app.request(loginReq("nobody", "wrong-wrong"));
        expect(wrong.status).toBe(401);
        expect(unknown.status).toBe(401);
        expect((await wrong.json() as any).error).toBe((await unknown.json() as any).error);
    });

    test("without login: /me is 401, routes are 401", async () => {
        expect((await app.request("/api/v2/auth/me")).status).toBe(401);
        expect((await app.request("/api/v2/owners")).status).toBe(401);
        expect((await app.request("/health")).status).toBe(200);
        expect((await app.request("/api/info")).status).toBe(200);
    });

    test("five failed attempts lock the account, even for the correct password", async () => {
        await createAccount(app, "anna");
        for (let i = 0; i < 4; i++) {
            expect((await app.request(loginReq("anna", "wrong-wrong"))).status).toBe(401);
        }
        expect((await app.request(loginReq("anna", "wrong-wrong"))).status).toBe(423);
        expect((await app.request(loginReq("anna", TEST_PASSWORD))).status).toBe(423);
    });

    test("expired lock: the counter starts over", async () => {
        const { user } = await createAccount(app, "anna");
        usersRepo.recordFailedLogin(user.id, 1, new Date(Date.now() - 1000).toISOString());
        expect((await app.request(loginReq("anna", "wrong-wrong"))).status).toBe(401);
        expect((await app.request(loginReq("anna", TEST_PASSWORD))).status).toBe(200);
    });

    test("the IP limit applies across different names", async () => {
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

    test("a disabled account cannot log in and loses its session", async () => {
        const anna = await createAccount(app, "anna");
        usersRepo.update(anna.user.id, { disabled: true });
        expect((await asAccount(app, anna.cookie).request("/api/v2/auth/me")).status).toBe(401);
        expect((await app.request(loginReq("anna", TEST_PASSWORD))).status).toBe(401);
    });

    test("logout ends the session", async () => {
        const anna = await createAccount(app, "anna");
        const client = asAccount(app, anna.cookie);
        const out = await client.request(jsonReq("POST", "/api/v2/auth/logout", {}));
        expect(out.status).toBe(204);
        expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
        expect((await client.request("/api/v2/auth/me")).status).toBe(401);
    });

    test("a forged cookie is not valid", async () => {
        const client = asAccount(app, "teddy_session=made-up");
        expect((await client.request("/api/v2/auth/me")).status).toBe(401);
    });
});

describe("changing the password", () => {
    test("ends other sessions, the current one stays", async () => {
        const anna = await createAccount(app, "anna");
        const other = await app.request(loginReq("anna", TEST_PASSWORD));
        const otherCookie = (other.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

        const client = asAccount(app, anna.cookie);
        const changed = await client.request(
            jsonReq("POST", "/api/v2/auth/password", { currentPassword: TEST_PASSWORD, newPassword: "new-and-long-1" })
        );
        expect(changed.status).toBe(204);
        expect((await client.request("/api/v2/auth/me")).status).toBe(200);
        expect((await asAccount(app, otherCookie).request("/api/v2/auth/me")).status).toBe(401);
        expect((await app.request(loginReq("anna", "new-and-long-1"))).status).toBe(200);
    });

    test("wrong current password: 403, new one too short: 400", async () => {
        const client = asAccount(app, (await createAccount(app, "anna")).cookie);
        const wrong = await client.request(
            jsonReq("POST", "/api/v2/auth/password", { currentPassword: "wrong", newPassword: "new-and-long-1" })
        );
        expect(wrong.status).toBe(403);
        const short = await client.request(
            jsonReq("POST", "/api/v2/auth/password", { currentPassword: TEST_PASSWORD, newPassword: "short" })
        );
        expect(short.status).toBe(400);
    });
});

describe("user management", () => {
    test("admin creates, updates, deletes", async () => {
        const admin = asAccount(app, (await createAccount(app, "admin", "admin")).cookie);
        const created = await admin.request(
            jsonReq("POST", "/api/v2/users", { username: "ben", password: "long-enough-1", libraryWrite: true })
        );
        expect(created.status).toBe(201);
        const ben = await created.json() as any;
        expect(ben.role).toBe("user");
        expect(ben.libraryWrite).toBe(true);
        expect(ben.passwordHash).toBeUndefined();

        const list = await (await admin.request("/api/v2/users")).json() as any;
        expect(list.users.map((u: { username: string }) => u.username)).toEqual(["admin", "ben"]);

        const patched = await admin.request(jsonReq("PATCH", `/api/v2/users/${ben.id}`, { role: "admin" }));
        expect((await patched.json() as any).role).toBe("admin");

        expect((await admin.request(new Request(`http://bff/api/v2/users/${ben.id}`, { method: "DELETE" }))).status).toBe(
            204
        );
    });

    test("duplicate name 409, weak password 400, unknown owner 404", async () => {
        const admin = asAccount(app, (await createAccount(app, "admin", "admin")).cookie);
        expect(
            (await admin.request(jsonReq("POST", "/api/v2/users", { username: "ADMIN", password: "long-enough-1" })))
                .status
        ).toBe(409);
        expect(
            (await admin.request(jsonReq("POST", "/api/v2/users", { username: "newuser", password: "short" }))).status
        ).toBe(400);
        expect(
            (
                await admin.request(
                    jsonReq("POST", "/api/v2/users", { username: "newuser", password: "long-enough-1", ownerId: 999 })
                )
            ).status
        ).toBe(404);
        expect(
            (await admin.request(jsonReq("POST", "/api/v2/users", { username: "a b", password: "long-enough-1" })))
                .status
        ).toBe(422);
    });

    test("the last admin can neither demote nor delete themselves", async () => {
        const adminAccount = await createAccount(app, "admin", "admin");
        const admin = asAccount(app, adminAccount.cookie);
        expect((await admin.request(jsonReq("PATCH", `/api/v2/users/${adminAccount.user.id}`, { role: "user" }))).status).toBe(
            409
        );
        expect(
            (await admin.request(jsonReq("PATCH", `/api/v2/users/${adminAccount.user.id}`, { disabled: true }))).status
        ).toBe(409);
        expect(
            (await admin.request(new Request(`http://bff/api/v2/users/${adminAccount.user.id}`, { method: "DELETE" }))).status
        ).toBe(409);
    });

    test("a password reset by the admin ends the account's sessions", async () => {
        const admin = asAccount(app, (await createAccount(app, "admin", "admin")).cookie);
        const ben = await createAccount(app, "ben");
        await admin.request(jsonReq("PATCH", `/api/v2/users/${ben.user.id}`, { password: "brand-new-123" }));
        expect((await asAccount(app, ben.cookie).request("/api/v2/auth/me")).status).toBe(401);
    });

    test("admin renames and sets the password, afterwards login only with the new credentials", async () => {
        const admin = asAccount(app, (await createAccount(app, "admin", "admin")).cookie);
        const ben = await createAccount(app, "ben");
        const patched = await admin.request(
            jsonReq("PATCH", `/api/v2/users/${ben.user.id}`, { username: "benjamin", password: "brand-new-123" })
        );
        expect(patched.status).toBe(200);
        const body = await patched.json() as any;
        expect(body.username).toBe("benjamin");
        expect(body.ownerName).toBe("benjamin");
        expect(body.passwordHash).toBeUndefined();

        expect((await app.request(loginReq("ben", TEST_PASSWORD))).status).toBe(401);
        expect((await app.request(loginReq("ben", "brand-new-123"))).status).toBe(401);
        expect((await app.request(loginReq("benjamin", TEST_PASSWORD))).status).toBe(401);
        const login = await app.request(loginReq("benjamin", "brand-new-123"));
        expect(login.status).toBe(200);
        expect((await login.json() as any).user.username).toBe("benjamin");
    });

    test("renaming: taken name 409, invalid name 422, weak password 400", async () => {
        const adminAccount = await createAccount(app, "admin", "admin");
        const admin = asAccount(app, adminAccount.cookie);
        const ben = await createAccount(app, "ben");
        const patch = (body: unknown) => admin.request(jsonReq("PATCH", `/api/v2/users/${ben.user.id}`, body));
        expect((await patch({ username: "ADMIN" })).status).toBe(409);
        expect((await patch({ username: "a b" })).status).toBe(422);
        expect((await patch({ username: "benno", password: "short" })).status).toBe(400);
        // None of it was partially applied.
        expect(usersRepo.get(ben.user.id)?.username).toBe("ben");
        expect((await app.request(loginReq("ben", TEST_PASSWORD))).status).toBe(200);
    });

    test("admin changes their own account and stays logged in", async () => {
        const adminAccount = await createAccount(app, "admin", "admin");
        const admin = asAccount(app, adminAccount.cookie);
        const patched = await admin.request(
            jsonReq("PATCH", `/api/v2/users/${adminAccount.user.id}`, { username: "boss", password: "brand-new-123" })
        );
        expect(patched.status).toBe(200);
        const me = await admin.request("/api/v2/auth/me");
        expect(me.status).toBe(200);
        expect((await me.json() as any).user.username).toBe("boss");
    });

    test("admin unlocks a locked account", async () => {
        const admin = asAccount(app, (await createAccount(app, "admin", "admin")).cookie);
        const ben = await createAccount(app, "ben");
        usersRepo.recordFailedLogin(ben.user.id, 1, new Date(Date.now() + 60_000).toISOString());
        expect((await app.request(loginReq("ben", TEST_PASSWORD))).status).toBe(423);
        await admin.request(jsonReq("PATCH", `/api/v2/users/${ben.user.id}`, { unlock: true }));
        expect((await app.request(loginReq("ben", TEST_PASSWORD))).status).toBe(200);
    });
});

describe("CSRF / Origin", () => {
    test("a writing request from a foreign Origin is rejected", async () => {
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

    test("CORS reflects only allowed origins, with credentials", async () => {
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
    test("creates the first admin from the environment, never again afterwards", async () => {
        const first = await bootstrapAdminFromEnv({
            BFF_BOOTSTRAP_ADMIN_USER: "root",
            BFF_BOOTSTRAP_ADMIN_PASSWORD: "very-secret-1",
        });
        expect(first.created?.role).toBe("admin");

        const second = await bootstrapAdminFromEnv({
            BFF_BOOTSTRAP_ADMIN_USER: "someone",
            BFF_BOOTSTRAP_ADMIN_PASSWORD: "very-secret-2",
        });
        expect(second.created).toBeNull();
        expect(usersRepo.list()).toHaveLength(1);
    });

    test("password from file (Docker secret)", async () => {
        const file = join(dir, "pw");
        await writeFile(file, "from-the-file-1\n");
        const result = await bootstrapAdminFromEnv({
            BFF_BOOTSTRAP_ADMIN_USER: "root",
            BFF_BOOTSTRAP_ADMIN_PASSWORD_FILE: file,
        });
        expect(result.created).not.toBeNull();
        expect((await app.request(loginReq("root", "from-the-file-1"))).status).toBe(200);
    });

    test("without password or without variables nothing happens; a weak password throws", async () => {
        expect((await bootstrapAdminFromEnv({ BFF_BOOTSTRAP_ADMIN_USER: "root" })).created).toBeNull();
        expect((await bootstrapAdminFromEnv({})).created).toBeNull();
        expect(
            bootstrapAdminFromEnv({ BFF_BOOTSTRAP_ADMIN_USER: "root", BFF_BOOTSTRAP_ADMIN_PASSWORD: "short" })
        ).rejects.toThrow();
    });
});
