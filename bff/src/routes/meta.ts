/**
 * Health and discovery endpoints.
 *
 * /health         - liveness for Compose and monitoring
 * /api/info       - feature discovery for the frontend: which BFF capabilities
 *                   are available? The frontend shows views based on this instead
 *                   of guessing from the BFF version.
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
            // Reason: an unreachable core does not make the BFF unhealthy -
            // notes/categories keep working. Only writes to
            // tonies.custom.json and images then deliberately fail.
            // The core URL is internal and /health is public: not shown.
            core: { reachable: coreReachable },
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
        /** What the BFF exclusively owns and writes itself - for documentation in the frontend. */
        ownership: ["bff.db"],
        /**
         * What the BFF changes, but only through the core API: the core is the
         * single writer of these files (ADR 0001, amendment of 2026-11-30).
         */
        writesThroughCore: ["tonies.custom.json", "custom_img/**"],
    })
);
