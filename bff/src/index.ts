/**
 * Einstiegspunkt des BFF-Sidecars.
 *
 * Siehe docs/adr/0001-bff-sidecar.md fuer Rolle und Leitplanken.
 */

import { createApp } from "./app.ts";
import { config } from "./config.ts";
import { initDb, schemaVersion, closeDb } from "./db/database.ts";

initDb();

const app = createApp();

const server = Bun.serve({
    port: config.port,
    fetch: app.fetch,
    // Reason: Bild-Uploads gehen als multipart durch; Default waere zu knapp.
    maxRequestBodySize: config.maxImageBytes + 1024 * 1024,
});

console.log(
    `[bff] teddycloud-bff ${config.version} auf :${server.port} ` +
        `(Core: ${config.coreUrl}, Schema: v${schemaVersion()})`
);

const shutdown = (signal: string): void => {
    console.log(`[bff] ${signal} empfangen, fahre herunter`);
    void server.stop(false).then(() => {
        closeDb();
        process.exit(0);
    });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
