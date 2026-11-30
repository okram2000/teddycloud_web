/**
 * Entry point of the BFF sidecar.
 *
 * See docs/adr/0001-bff-sidecar.md for its role and guardrails.
 */

import { createApp } from "./app.ts";
import { config } from "./config.ts";
import { initDb, schemaVersion, closeDb } from "./db/database.ts";
import { bootstrapAdminFromEnv } from "./auth/bootstrap.ts";
import { sessionsRepo } from "./db/sessions-repo.ts";
import { startBoxWatcher } from "./lib/box-watcher.ts";
import { applyWebVersionPolicy } from "./lib/web-version.ts";

initDb();

const bootstrap = await bootstrapAdminFromEnv();
console.log(`[bff] ${bootstrap.message}`);
// Clean up expired sessions once per hour.
sessionsRepo.purgeExpired();
setInterval(() => sessionsRepo.purgeExpired(), 3_600_000).unref();

const app = createApp();
const stopBoxWatcher = startBoxWatcher();
// Runs in the background: the core may still be starting.
void applyWebVersionPolicy();

const server = Bun.serve({
    port: config.port,
    fetch: app.fetch,
    // Reason: library uploads (ADR 0003) flow through the BFF to the core. app.ts
    // limits our own /api/v2 routes more tightly (image uploads + 1 MB).
    maxRequestBodySize: Math.max(config.maxImageBytes + 1024 * 1024, config.maxUploadBytes),
});

console.log(
    `[bff] teddycloud-bff ${config.version} on :${server.port} ` +
        `(Core: ${config.coreUrl}, Schema: v${schemaVersion()})`
);

const shutdown = (signal: string): void => {
    console.log(`[bff] ${signal} received, shutting down`);
    stopBoxWatcher();
    void server.stop(false).then(() => {
        closeDb();
        process.exit(0);
    });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
