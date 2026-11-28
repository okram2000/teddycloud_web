/**
 * Einstellungen der eigenen Box: Besitzer und Admin ja, fremde Box nein,
 * nur die freigegebenen Felder, Werte landen im Overlay der Box.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../src/app.ts";
import { boxesRepo } from "../src/db/boxes-repo.ts";
import { freshDb } from "./helpers/db.ts";
import { startFakeCore, type FakeCore } from "./helpers/fake-core.ts";
import { asAccount, createAccount, type RequestTarget } from "./helpers/auth.ts";

const ANNA_BOX = "AA11";
const BEN_BOX = "BB22";

let core: FakeCore;
let dir: string;
let app: Hono<any>;
let admin: RequestTarget;
let anna: RequestTarget;
let ben: RequestTarget;

const put = (client: RequestTarget, box: string, body: unknown) =>
    client.request(
        new Request(`http://bff/api/v2/boxes/${box}/settings`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        })
    );

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-box-settings-"));
    core = startFakeCore();
    core.boxes = [
        { ID: ANNA_BOX, commonName: "a", boxName: "Annas Box", boxModel: "" },
        { ID: BEN_BOX, commonName: "b", boxName: "Bens Box", boxModel: "" },
    ];
    for (const box of [ANNA_BOX, BEN_BOX]) {
        core.settings.set(`toniebox.max_vol_spk|${box}`, "3");
        core.settings.set(`toniebox.max_vol_hdp|${box}`, "3");
        core.settings.set(`toniebox.slap_enabled|${box}`, "true");
        core.settings.set(`toniebox.slap_back_left|${box}`, "false");
        core.settings.set(`toniebox.led|${box}`, "0");
    }
    Bun.env.BFF_CORE_URL = core.url;
    Bun.env.BFF_CONFIG_DIR = dir;
    Bun.env.BFF_DATA_DIR = join(dir, "bffdata");
    Bun.env.BFF_CORS_ORIGIN = "*";
    freshDb();
    app = createApp();
    admin = asAccount(app, (await createAccount(app, "chef", "admin")).cookie);
    const a = await createAccount(app, "anna");
    const b = await createAccount(app, "ben");
    boxesRepo.setOwner(ANNA_BOX, a.user.ownerId);
    boxesRepo.setOwner(BEN_BOX, b.user.ownerId);
    anna = asAccount(app, a.cookie);
    ben = asAccount(app, b.cookie);
});

afterEach(async () => {
    core.stop();
    await rm(dir, { recursive: true, force: true });
});

describe("Box-Einstellungen durch Benutzer", () => {
    test("Besitzer liest und aendert die eigene Box, Core speichert die Konfiguration", async () => {
        const read = (await (await anna.request(`/api/v2/boxes/${ANNA_BOX}/settings`)).json()) as any;
        expect(read.settings).toEqual({ maxVolSpeaker: 3, maxVolHeadphone: 3, slapEnabled: true, slapBackLeft: false, led: 0 });

        const response = await put(anna, ANNA_BOX, { maxVolSpeaker: 1, slapEnabled: false, led: 2 });
        expect(response.status).toBe(200);
        expect(((await response.json()) as any).settings).toMatchObject({ maxVolSpeaker: 1, slapEnabled: false, led: 2 });
        expect(core.settings.get(`toniebox.max_vol_spk|${ANNA_BOX}`)).toBe("1");
        expect(core.settings.get(`toniebox.slap_enabled|${ANNA_BOX}`)).toBe("false");
        expect(core.writeConfigCount).toBe(1);
        // Bens Box bleibt, wie sie war.
        expect(core.settings.get(`toniebox.max_vol_spk|${BEN_BOX}`)).toBe("3");
    });

    test("Box-ID in Kleinschreibung trifft die Box des Cores", async () => {
        expect((await put(anna, ANNA_BOX.toLowerCase(), { led: 1 })).status).toBe(200);
        expect(core.settings.get(`toniebox.led|${ANNA_BOX}`)).toBe("1");
    });

    test("fremde Box: lesen und aendern 403, Admin darf beide", async () => {
        expect((await anna.request(`/api/v2/boxes/${BEN_BOX}/settings`)).status).toBe(403);
        expect((await put(anna, BEN_BOX, { led: 1 })).status).toBe(403);
        expect(core.settings.get(`toniebox.led|${BEN_BOX}`)).toBe("0");
        expect((await put(admin, BEN_BOX, { led: 1 })).status).toBe(200);
        expect((await ben.request(`/api/v2/boxes/${BEN_BOX}/settings`)).status).toBe(200);
    });

    test("nur freigegebene Felder und gueltige Werte; ohne Aenderung kein Speichern", async () => {
        expect((await put(anna, ANNA_BOX, { maxVolSpeaker: 4 })).status).toBe(422);
        expect((await put(anna, ANNA_BOX, { led: "an" })).status).toBe(422);
        expect((await put(anna, ANNA_BOX, { apiAccess: false })).status).toBe(422);
        expect((await put(anna, ANNA_BOX, {})).status).toBe(200);
        expect(core.writeConfigCount).toBe(0);
    });

    test("unbekannte Box 404, kaputte ID 400, ohne Login 401", async () => {
        expect((await anna.request("/api/v2/boxes/CC33/settings")).status).toBe(404);
        expect((await anna.request("/api/v2/boxes/a..b/settings")).status).toBe(400);
        expect((await asAccount(app, null).request(`/api/v2/boxes/${ANNA_BOX}/settings`)).status).toBe(401);
    });

    test("andere Box-Routen bleiben Admin-Sache", async () => {
        const owner = await anna.request(
            new Request(`http://bff/api/v2/boxes/${ANNA_BOX}/owner`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ownerId: null }),
            })
        );
        expect(owner.status).toBe(403);
        expect((await anna.request(new Request("http://bff/api/v2/boxes/poll", { method: "POST" }))).status).toBe(403);
    });
});
