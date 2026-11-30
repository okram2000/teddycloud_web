/**
 * BFF_IGNORE_WEB_VERSION_MISMATCH: the BFF switches off the UI's version check in
 * the core (separately served bundle, see bff/README.md).
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { applyWebVersionPolicy, WEB_VERSION_SETTING } from "../src/lib/web-version.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";

describe("web version policy", () => {
    let core: FakeCore;
    const previous = { url: Bun.env.BFF_CORE_URL, flag: Bun.env.BFF_IGNORE_WEB_VERSION_MISMATCH };

    beforeEach(() => {
        core = startFakeCore();
        Bun.env.BFF_CORE_URL = core.url;
    });

    afterEach(() => {
        core.stop();
        Bun.env.BFF_CORE_URL = previous.url;
        Bun.env.BFF_IGNORE_WEB_VERSION_MISMATCH = previous.flag;
    });

    test("enabled: sets the global setting and saves the config", async () => {
        Bun.env.BFF_IGNORE_WEB_VERSION_MISMATCH = "true";
        expect(await applyWebVersionPolicy(0, 1)).toBe(true);
        expect(core.settings.get(`${WEB_VERSION_SETTING}|`)).toBe("true");
        expect(core.writeConfigCount).toBe(1);
    });

    test("disabled by default: touches nothing", async () => {
        delete Bun.env.BFF_IGNORE_WEB_VERSION_MISMATCH;
        expect(await applyWebVersionPolicy(0, 1)).toBe(false);
        expect(core.settings.has(`${WEB_VERSION_SETTING}|`)).toBe(false);
        expect(core.writeConfigCount).toBe(0);
    });

    test("core unreachable: gives up after the retries without throwing", async () => {
        Bun.env.BFF_IGNORE_WEB_VERSION_MISMATCH = "true";
        core.stop();
        Bun.env.BFF_CORE_URL = "http://127.0.0.1:9";
        expect(await applyWebVersionPolicy(2, 1)).toBe(false);
    });
});
