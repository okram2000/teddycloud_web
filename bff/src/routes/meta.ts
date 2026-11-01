/**
 * Health- und Discovery-Endpunkte.
 *
 * /health         - Liveness fuer Compose und Monitoring
 * /api/info       - Feature-Discovery fuers Frontend: welche BFF-Faehigkeiten
 *                   stehen bereit? Das Frontend blendet Views danach ein, statt
 *                   die BFF-Version zu raten.
 */

import { Hono } from "hono";
import { config } from "../config.ts";
import { coreClient } from "../lib/core-client.ts";
import { getDb, schemaVersion } from "../db/database.ts";

export const metaRoutes = new Hono();

metaRoutes.get("/health", async (c) => {
    const coreReachable = await coreClient.ping();
    let dbOk = true;
    try {
        getDb().query("SELECT 1").get();
    } catch {
        dbOk = false;
    }

    const healthy = dbOk;
    return c.json(
        {
            status: healthy ? "ok" : "degraded",
            version: config.version,
            schemaVersion: schemaVersion(),
            // Reason: ein nicht erreichbarer Core macht den BFF nicht ungesund -
            // Notizen/Kategorien funktionieren weiter. Nur Writes an
            // tonies.custom.json scheitern dann bewusst (Leitplanke 4).
            core: { url: config.coreUrl, reachable: coreReachable },
            db: { ok: dbOk },
        },
        healthy ? 200 : 503
    );
});

metaRoutes.get("/api/info", (c) =>
    c.json({
        name: "teddycloud-bff",
        version: config.version,
        apiVersion: "v2",
        basePath: "/api/v2",
        features: {
            notes: true,
            categories: true,
            owners: true,
            customTonies: true,
            customImages: true,
            auth: true,
            boxes: true,
            catalog: true,
            tonieNames: true,
            boxSettings: true,
            libraryOwnership: true,
        },
        /** Was der BFF exklusiv besitzt - zur Dokumentation im Frontend. */
        ownership: ["tonies.custom.json", "tonieboxes.custom.json", "custom_img/**", "bff.db"],
    })
);
