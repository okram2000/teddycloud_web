// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

type UserStorageModule = typeof import("./userStorage");

// The scope is module state, so every test gets a fresh module.
const load = async (): Promise<UserStorageModule> => {
    vi.resetModules();
    return import("./userStorage");
};

describe("userStorage scopes", () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it("keeps unscoped keys without any login", async () => {
        const { userStorage } = await load();
        userStorage.setItem("theme", "dark");
        expect(localStorage.getItem("theme")).toBe("dark");
    });

    it("stores settings per BFF user, seeded from the unscoped settings", async () => {
        const { userStorage, setBffUserStorageScope } = await load();
        localStorage.setItem("theme", "dark");

        setBffUserStorageScope("anna");
        expect(userStorage.getItem("theme")).toBe("dark");
        userStorage.setItem("theme", "light");

        expect(localStorage.getItem("user:bff%3Aanna:theme")).toBe("light");
        expect(localStorage.getItem("theme")).toBe("dark");

        setBffUserStorageScope("ben");
        expect(userStorage.getItem("theme")).toBe("dark");
    });

    it("lets the BFF scope win over the core web login and falls back after logout", async () => {
        const { userStorage, setUserStorageScope, setBffUserStorageScope } = await load();
        setUserStorageScope("admin");
        userStorage.setItem("language", "de");

        setBffUserStorageScope("admin");
        // Reason: a core status refresh must not take the scope away from the BFF user.
        setUserStorageScope("admin");
        userStorage.setItem("language", "fr");
        expect(localStorage.getItem("user:bff%3Aadmin:language")).toBe("fr");
        expect(localStorage.getItem("user:admin:language")).toBe("de");

        setBffUserStorageScope("");
        expect(userStorage.getItem("language")).toBe("de");
    });

    it("announces scope changes only when the effective scope changes", async () => {
        const { setBffUserStorageScope, USER_STORAGE_SCOPE_EVENT } = await load();
        const listener = vi.fn();
        window.addEventListener(USER_STORAGE_SCOPE_EVENT, listener);
        try {
            setBffUserStorageScope("anna");
            setBffUserStorageScope("anna");
            setBffUserStorageScope("");
            expect(listener).toHaveBeenCalledTimes(2);
        } finally {
            window.removeEventListener(USER_STORAGE_SCOPE_EVENT, listener);
        }
    });
});
