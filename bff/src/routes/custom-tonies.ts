/**
 * CRUD fuer eigene Tonie-Modelle: /api/v2/custom-tonies
 *
 *   POST /api/v2/custom-tonies:batch  { entries: [...], upsert? } - n Eintraege, ein Reload (#9)
 *
 * Loest das Copy-Paste im bisherigen Frontend ab
 * (teddycloud_web/src/components/tonies/ToniesCustomJsonEditor.tsx:197).
 */

import { Hono } from "hono";
import { z } from "zod";
import {
    customToniesStore,
    DuplicateModelError,
    UnknownModelError,
    CorruptFileError,
} from "../lib/custom-tonies-store.ts";
import { customTonieSchema, customToniePatchSchema, modelSchema } from "../lib/custom-tonies-schema.ts";
import { coreClient } from "../lib/core-client.ts";
import { parseBody } from "../lib/validate.ts";
import { badRequest, conflict, notFound, httpError } from "../lib/http-errors.ts";

export const customToniesRoutes = new Hono();

const requireModelParam = (raw: string | undefined): string => {
    const result = modelSchema.safeParse(raw ?? "");
    if (!result.success) throw badRequest(`'${raw}' ist kein gueltiger Modellschluessel.`);
    return result.data;
};

/**
 * Uebersetzt Store-Fehler in HTTP.
 *
 * CoreError faengt zentral onError ab (lib/http-errors.ts) - hier nur das, was
 * ohne Kenntnis des Stores nicht zuzuordnen waere.
 */
const rethrow = (err: unknown): never => {
    if (err instanceof DuplicateModelError) throw conflict(err.message);
    if (err instanceof UnknownModelError) throw notFound(err.message);
    if (err instanceof CorruptFileError) throw httpError(500, "corrupt_state", err.message);
    throw err;
};

customToniesRoutes.get("/custom-tonies", async (c) => {
    try {
        return c.json({ entries: await customToniesStore.list() });
    } catch (err) {
        return rethrow(err);
    }
});

customToniesRoutes.get("/custom-tonies/:model", async (c) => {
    const model = requireModelParam(c.req.param("model"));
    try {
        const entry = await customToniesStore.get(model);
        if (entry === null) throw notFound(`Kein eigener Tonie mit model '${model}'.`);
        return c.json(entry);
    } catch (err) {
        return rethrow(err);
    }
});

customToniesRoutes.post("/custom-tonies", async (c) => {
    const input = await parseBody(c, customTonieSchema);
    try {
        return c.json(await customToniesStore.create(input), 201);
    } catch (err) {
        return rethrow(err);
    }
});

/** Obergrenze je Aufruf - ein Massenimport kommt in Paketen. */
const BATCH_MAX = 500;

const batchSchema = z
    .object({
        entries: z.array(customTonieSchema).min(1).max(BATCH_MAX),
        upsert: z.boolean().default(false),
    })
    .superRefine((input, ctx) => {
        const seen = new Set<string>();
        input.entries.forEach((entry, index) => {
            if (seen.has(entry.model)) {
                ctx.addIssue({ code: "custom", path: ["entries", index, "model"], message: `model '${entry.model}' doppelt im Paket` });
            }
            seen.add(entry.model);
        });
    });

/**
 * Sammel-Endpunkt (Roadmap #9): ein Reload kostet ~0,19 s, weil der Core den
 * ganzen offiziellen Katalog neu parst - n Einzel-POSTs waeren n Reloads.
 * Literal-Pfad mit ":" (kein Parameter), Rechte siehe bff-policy.ts.
 */
customToniesRoutes.post("/custom-tonies:batch", async (c) => {
    const input = await parseBody(c, batchSchema);
    try {
        return c.json(await customToniesStore.createMany(input.entries, input.upsert), 201);
    } catch (err) {
        return rethrow(err);
    }
});

customToniesRoutes.patch("/custom-tonies/:model", async (c) => {
    const model = requireModelParam(c.req.param("model"));
    const patch = await parseBody(c, customToniePatchSchema);
    try {
        return c.json(await customToniesStore.update(model, patch));
    } catch (err) {
        return rethrow(err);
    }
});

customToniesRoutes.delete("/custom-tonies/:model", async (c) => {
    const model = requireModelParam(c.req.param("model"));
    try {
        await customToniesStore.remove(model);
        return c.body(null, 204);
    } catch (err) {
        return rethrow(err);
    }
});

/**
 * Gegenprobe: sieht der Core den Eintrag nach dem Reload wirklich?
 *
 * Fragt /api/toniesJsonSearch, also den gemergten RAM-Cache des Cores - nicht
 * die Datei. Damit laesst sich von aussen belegen, dass die Ownership-Kette
 * (schreiben -> reload -> sichtbar) geschlossen ist.
 */
customToniesRoutes.get("/custom-tonies/:model/core-view", async (c) => {
    const model = requireModelParam(c.req.param("model"));
    try {
        const matches = await coreClient.searchTonies({ model });
        return c.json({ model, visibleInCore: matches.length > 0, matches });
    } catch (err) {
        return rethrow(err);
    }
});
