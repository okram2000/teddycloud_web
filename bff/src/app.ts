/**
 * Hono-App. Getrennt von index.ts, damit Tests die App ohne Listener bauen koennen.
 */

import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { config } from "./config.ts";
import { onError } from "./lib/http-errors.ts";
import { metaRoutes } from "./routes/meta.ts";
import { notesRoutes } from "./routes/notes.ts";
import { categoriesRoutes } from "./routes/categories.ts";
import { ownersRoutes } from "./routes/owners.ts";
import { customToniesRoutes } from "./routes/custom-tonies.ts";
import { customImagesRoutes } from "./routes/custom-images.ts";

export const createApp = (): Hono => {
    const app = new Hono();

    // Reason: in Tests wuerde das Request-Log die Ausgabe zumuellen.
    if (Bun.env.NODE_ENV !== "test") {
        app.use("*", logger());
    }
    app.use(
        "*",
        cors({
            origin: config.corsOrigin,
            allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
            allowHeaders: ["Content-Type"],
        })
    );

    app.onError(onError);
    app.notFound((c) => c.json({ error: "not_found", message: `Kein Handler fuer ${c.req.path}` }, 404));

    app.route("/", metaRoutes);
    app.route("/api/v2", notesRoutes);
    app.route("/api/v2", categoriesRoutes);
    app.route("/api/v2", ownersRoutes);
    app.route("/api/v2", customToniesRoutes);
    app.route("/api/v2", customImagesRoutes);

    return app;
};
