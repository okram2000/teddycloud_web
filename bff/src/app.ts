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
import { tonieNamesRoutes } from "./routes/tonie-names.ts";
import { boxSettingsRoutes } from "./routes/box-settings.ts";
import { categoriesRoutes } from "./routes/categories.ts";
import { ownersRoutes } from "./routes/owners.ts";
import { customToniesRoutes } from "./routes/custom-tonies.ts";
import { customImagesRoutes } from "./routes/custom-images.ts";
import { authRoutes } from "./routes/auth.ts";
import { usersRoutes } from "./routes/users.ts";
import { coreGateRoutes } from "./routes/core-gate.ts";
import { boxesRoutes } from "./routes/boxes.ts";
import { catalogRoutes } from "./routes/catalog.ts";
import { libraryUploadRoutes } from "./routes/library-uploads.ts";
import { libraryFilesRoutes } from "./routes/library-files.ts";
import { loadSession, type AppEnv } from "./auth/session.ts";
import { bffPolicy } from "./auth/bff-policy.ts";
import { originGuard, allowedOrigins } from "./auth/origin.ts";

export const createApp = (): Hono<AppEnv> => {
    const app = new Hono<AppEnv>();

    // Reason: in Tests wuerde das Request-Log die Ausgabe zumuellen.
    if (Bun.env.NODE_ENV !== "test") {
        app.use("*", logger());
    }
    app.use(
        "*",
        cors({
            // Reason: mit Cookies (credentials) ist "*" als Antwort verboten. Im
            // Dev-Stack ("*") wird deshalb der anfragende Origin gespiegelt; auf
            // in production this is exactly the admin domain.
            origin: (origin) => {
                const allowed = allowedOrigins();
                if (allowed === "*") return origin;
                return allowed.includes(origin) ? origin : null;
            },
            credentials: true,
            allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
            allowHeaders: ["Content-Type"],
        })
    );
    app.use("*", originGuard);
    app.use("*", loadSession);
    app.use("/api/v2/*", bffPolicy);
    // Reason: das globale Limit ist wegen der Library-Uploads gross; die eigenen
    // Routen lesen Bodies komplett ein und brauchen hoechstens ein Bild.
    app.use("/api/v2/*", async (c, next) => {
        if (Number(c.req.header("content-length") ?? 0) > config.maxImageBytes + 1024 * 1024) {
            return c.json({ error: "too_large", message: "Anfrage zu gross." }, 413);
        }
        await next();
    });

    app.onError(onError);
    app.notFound((c) => c.json({ error: "not_found", message: `Kein Handler fuer ${c.req.path}` }, 404));

    app.route("/", metaRoutes);
    app.route("/api/v2", authRoutes);
    app.route("/api/v2", usersRoutes);
    app.route("/api/v2", boxesRoutes);
    app.route("/", coreGateRoutes);
    app.route("/", libraryUploadRoutes);
    app.route("/api/v2", notesRoutes);
    app.route("/api/v2", tonieNamesRoutes);
    app.route("/api/v2", boxSettingsRoutes);
    app.route("/api/v2", categoriesRoutes);
    app.route("/api/v2", ownersRoutes);
    app.route("/api/v2", customToniesRoutes);
    app.route("/api/v2", customImagesRoutes);
    app.route("/api/v2", catalogRoutes);
    app.route("/api/v2", libraryFilesRoutes);

    return app;
};
