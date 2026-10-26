/**
 * Anmelde-Helfer fuer API-Tests: Konten anlegen, Session-Cookie holen und eine
 * App-Huelle, die das Cookie an jede Anfrage haengt.
 */

import type { Hono } from "hono";
import { usersRepo, type Role, type User } from "../../src/db/users-repo.ts";
import { ipLimiter } from "../../src/auth/login.ts";

export const TEST_PASSWORD = "test-passwort-123";

/**
 * Reason: mit den Produktionsparametern (19 MiB) kostet jeder Login ~80 ms -
 * bei der Rechte-Matrix ueber hundert Mal. Fuer Tests reicht argon2id mit
 * minimalem Aufwand; verify liest die Parameter aus dem Hash selbst.
 */
let cachedHash: Promise<string> | null = null;

export interface TestAccount {
    user: User;
    cookie: string;
}

/** Minimal-Schnittstelle, die Tests von der App brauchen. */
export interface RequestTarget {
    request: (input: string | Request, init?: RequestInit) => Promise<Response>;
}

/**
 * Legt ein Konto an und meldet es ueber die echte Login-Route an.
 *
 * @returns Konto und Cookie-Header-Wert ("teddy_session=...").
 */
export const createAccount = async (
    app: Hono<any>,
    username: string,
    role: Role = "user",
    extra: { ownerId?: number; libraryWrite?: boolean } = {}
): Promise<TestAccount> => {
    cachedHash ??= Bun.password.hash(TEST_PASSWORD, { algorithm: "argon2id", memoryCost: 1024, timeCost: 1 });
    const user = usersRepo.create({ username, passwordHash: await cachedHash, role, ...extra });
    ipLimiter.reset();
    const response = await app.request(
        new Request("http://bff/api/v2/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username, password: TEST_PASSWORD }),
        })
    );
    if (response.status !== 200) throw new Error(`Login fuer ${username} scheiterte: ${response.status}`);
    const setCookie = response.headers.get("set-cookie") ?? "";
    const cookie = setCookie.split(";")[0] ?? "";
    return { user, cookie };
};

/** Haengt das Cookie an jede Anfrage. Ohne Cookie: unveraendert durchreichen. */
export const asAccount = (app: Hono<any>, cookie: string | null): RequestTarget => ({
    request: (input, init) => {
        const request = typeof input === "string" ? new Request(`http://bff${input}`, init) : input;
        const headers = new Headers(request.headers);
        if (cookie !== null) headers.set("cookie", cookie);
        return Promise.resolve(app.request(new Request(request, { headers })));
    },
});
