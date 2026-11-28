/**
 * Login helpers for API tests: create accounts, obtain a session cookie, and an
 * app wrapper that attaches the cookie to every request.
 */

import type { Hono } from "hono";
import { usersRepo, type Role, type User } from "../../src/db/users-repo.ts";
import { ipLimiter } from "../../src/auth/login.ts";

export const TEST_PASSWORD = "test-password-123";

/**
 * Reason: with the production parameters (19 MiB) every login costs ~80 ms,
 * and the permission matrix logs in more than a hundred times. For tests,
 * argon2id with minimal cost is enough; verify reads the parameters from the hash itself.
 */
let cachedHash: Promise<string> | null = null;

export interface TestAccount {
    user: User;
    cookie: string;
}

/** Minimal interface the tests need from the app. */
export interface RequestTarget {
    request: (input: string | Request, init?: RequestInit) => Promise<Response>;
}

/**
 * Creates an account and logs it in through the real login route.
 *
 * @returns Account and cookie header value ("teddy_session=...").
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
    if (response.status !== 200) throw new Error(`Login for ${username} failed: ${response.status}`);
    const setCookie = response.headers.get("set-cookie") ?? "";
    const cookie = setCookie.split(";")[0] ?? "";
    return { user, cookie };
};

/** Attaches the cookie to every request. Without a cookie: pass through unchanged. */
export const asAccount = (app: Hono<any>, cookie: string | null): RequestTarget => ({
    request: (input, init) => {
        const request = typeof input === "string" ? new Request(`http://bff${input}`, init) : input;
        const headers = new Headers(request.headers);
        if (cookie !== null) headers.set("cookie", cookie);
        return Promise.resolve(app.request(new Request(request, { headers })));
    },
});
