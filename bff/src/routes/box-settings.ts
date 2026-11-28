/**
 * Einstellungen der eigenen Box fuer Benutzer (Roadmap "Box-Einstellungen durch Benutzer").
 *
 *   GET /api/v2/boxes/:id/settings   { boxId, settings }
 *   PUT /api/v2/boxes/:id/settings   { maxVolSpeaker?, maxVolHeadphone?, slapEnabled?, slapBackLeft?, led? }
 *
 * Bewusst nur die Bedienung der Box (Lautstaerke, Slap, LED). Cloud, Content-
 * Verzeichnis, API-Zugriff und alles Globale bleiben beim Admin auf der
 * Einstellungsseite des Cores - die rohen /api/settings/set-Routen bleiben fuer
 * Benutzer gesperrt (core-policy.ts). Rechte: Admin oder Besitzer der Box.
 */

import { Hono, type Context } from "hono";
import { z } from "zod";
import { boxesRepo } from "../db/boxes-repo.ts";
import { coreClient } from "../lib/core-client.ts";
import { parseBody } from "../lib/validate.ts";
import { badRequest, notFound } from "../lib/http-errors.ts";
import { currentUser, forbidden, isAdmin, type AppEnv } from "../auth/session.ts";

/** Feld in der API -> Schluessel im Core (src/src/settings.c, toniebox.*). */
const FIELDS = {
    maxVolSpeaker: { key: "toniebox.max_vol_spk", kind: "level" },
    maxVolHeadphone: { key: "toniebox.max_vol_hdp", kind: "level" },
    slapEnabled: { key: "toniebox.slap_enabled", kind: "bool" },
    slapBackLeft: { key: "toniebox.slap_back_left", kind: "bool" },
    led: { key: "toniebox.led", kind: "led" },
} as const;

type Field = keyof typeof FIELDS;

const settingsSchema = z
    .object({
        // 0=25 %, 1=50 %, 2=75 %, 3=100 % (wie im Core).
        maxVolSpeaker: z.number().int().min(0).max(3),
        maxVolHeadphone: z.number().int().min(0).max(3),
        slapEnabled: z.boolean(),
        slapBackLeft: z.boolean(),
        // 0=an, 1=aus, 2=gedimmt.
        led: z.number().int().min(0).max(2),
    })
    .partial()
    .strict();

const parse = (kind: "level" | "bool" | "led", raw: string): number | boolean =>
    kind === "bool" ? raw === "true" || raw === "1" : Number.parseInt(raw, 10) || 0;

export const boxSettingsRoutes = new Hono<AppEnv>();

/** Prueft Format, Existenz und Recht; liefert die Box-ID, wie der Core sie fuehrt. */
const resolveBox = async (c: Context<AppEnv>, raw: string): Promise<string> => {
    if (!/^[A-Za-z0-9]{1,32}$/.test(raw)) throw badRequest(`'${raw}' ist keine Box-ID.`);
    const box = (await coreClient.getBoxes()).find((entry) => entry.ID.toUpperCase() === raw.toUpperCase());
    if (box === undefined) throw notFound(`Keine Box ${raw}.`);
    const user = currentUser(c);
    if (!isAdmin(user) && boxesRepo.getOwner(box.ID)?.ownerId !== user.ownerId) {
        throw forbidden("Diese Box gehoert dir nicht.");
    }
    return box.ID;
};

const readSettings = async (boxId: string): Promise<Record<Field, number | boolean>> => {
    const entries = await Promise.all(
        (Object.keys(FIELDS) as Field[]).map(async (field) => {
            const { key, kind } = FIELDS[field];
            return [field, parse(kind, await coreClient.getBoxSetting(key, boxId))] as const;
        })
    );
    return Object.fromEntries(entries) as Record<Field, number | boolean>;
};

boxSettingsRoutes.get("/boxes/:id/settings", async (c) => {
    const boxId = await resolveBox(c, c.req.param("id"));
    return c.json({ boxId, settings: await readSettings(boxId) });
});

boxSettingsRoutes.put("/boxes/:id/settings", async (c) => {
    const boxId = await resolveBox(c, c.req.param("id"));
    const input = await parseBody(c, settingsSchema);
    const changes = Object.entries(input) as [Field, number | boolean][];
    for (const [field, value] of changes) {
        await coreClient.setBoxSetting(FIELDS[field].key, String(value), boxId);
    }
    if (changes.length > 0) await coreClient.writeConfig();
    return c.json({ boxId, settings: await readSettings(boxId) });
});
