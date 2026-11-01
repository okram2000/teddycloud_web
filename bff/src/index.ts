/**
 * Einstiegspunkt des BFF-Sidecars.
 *
 * Siehe docs/adr/0001-bff-sidecar.md fuer Rolle und Leitplanken.
 */

import { createApp } from "./app.ts";
import { config } from "./config.ts";
import { initDb, schemaVersion, closeDb } from "./db/database.ts";
import { bootstrapAdminFromEnv } from "./auth/bootstrap.ts";
import { sessionsRepo } from "./db/sessions-repo.ts";
import { startBoxWatcher } from "./lib/box-watcher.ts";

initDb();

const bootstrap = await bootstrapAdminFromEnv();
console.log(`[bff] ${bootstrap.message}`);
// Abgelaufene Sessions einmal je Stunde wegraeumen.
sessionsRepo.purgeExpired();
setInterval(() => sessionsRepo.purgeExpired(), 3_600_000).unref();

const app = createApp();
const stopBoxWatcher = startBoxWatcher();

const server = Bun.serve({
    port: config.port,
    fetch: app.fetch,
    // Reason: Library-Uploads (ADR 0003) fliessen durch den BFF zum Core. Die
    // eigenen /api/v2-Routen begrenzt app.ts enger (Bild-Uploads + 1 MB).
    maxRequestBodySize: Math.max(config.maxImageBytes + 1024 * 1024, config.maxUploadBytes),
});

console.log(
    `[bff] teddycloud-bff ${config.version} auf :${server.port} ` +
        `(Core: ${config.coreUrl}, Schema: v${schemaVersion()})`
);

const shutdown = (signal: string): void => {
    console.log(`[bff] ${signal} empfangen, fahre herunter`);
    stopBoxWatcher();
    void server.stop(false).then(() => {
        closeDb();
        process.exit(0);
    });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
