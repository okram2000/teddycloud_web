/**
 * Atomare Datei-Writes (ADR 0001, Leitplanke 3).
 *
 * Ablauf: tmp im Zielverzeichnis schreiben -> fsync(file) -> rename() -> fsync(dir).
 * Der rename() ist auf POSIX atomar; ein Leser (hier: der C-Core) sieht damit
 * entweder die alte oder die neue Datei, nie eine halbe.
 *
 * Warum tmp im *Ziel*verzeichnis: rename() ueber Dateisystemgrenzen ist kein
 * rename(), sondern copy+unlink - und damit nicht atomar.
 *
 * Warum das ueberhaupt noetig ist: der Core liest tonies.custom.json ohne jede
 * Sperre (src/src/toniesJson.c:272) und wuerde ein halb geschriebenes Array als
 * Parse-Fehler verwerfen - die Datei waere dann faktisch leer.
 */

import { open, rename, unlink, writeFile, readFile, mkdir, stat } from "node:fs/promises";
import { dirname, join, basename } from "node:path";

/** Ergebnis eines Backups, mit dem sich ein fehlgeschlagener Write zuruecknehmen laesst. */
export interface Backup {
    /** Zielpfad, auf den zurueckgerollt wird. */
    target: string;
    /** Pfad der Sicherungskopie, oder null wenn es die Datei vorher nicht gab. */
    copy: string | null;
}

const fsyncDir = async (dir: string): Promise<void> => {
    // Reason: ohne fsync auf das Verzeichnis kann der rename() bei einem
    // Stromausfall verloren gehen, obwohl die Datei schon fsynct war.
    let handle;
    try {
        handle = await open(dir, "r");
        await handle.sync();
    } catch {
        // Auf manchen Dateisystemen (u. a. einigen Bind-Mount-Konstellationen)
        // ist fsync auf ein Verzeichnis nicht erlaubt. Kein Grund, den Write
        // scheitern zu lassen - die Datei selbst ist bereits fsynct.
    } finally {
        await handle?.close();
    }
};

/**
 * Schreibt `content` atomar nach `target`.
 *
 * @param target Absoluter Zielpfad.
 * @param content Dateiinhalt.
 * @throws wenn das Zielverzeichnis nicht beschreibbar ist.
 */
export const atomicWrite = async (target: string, content: string | Uint8Array): Promise<void> => {
    const dir = dirname(target);
    // Reason: eindeutiger tmp-Name, damit zwei Writes auf verschiedene Dateien im
    // selben Verzeichnis sich nicht ueberschreiben. Praefix mit Punkt, damit der
    // Core den tmp nicht als Katalogdatei einsammelt.
    const tmp = join(dir, `.${basename(target)}.${process.pid}.${Bun.nanoseconds()}.tmp`);

    let handle;
    try {
        handle = await open(tmp, "w", 0o644);
        await handle.writeFile(content);
        await handle.sync();
    } catch (err) {
        await handle?.close().catch(() => undefined);
        await unlink(tmp).catch(() => undefined);
        throw err;
    }
    await handle.close();

    try {
        await rename(tmp, target);
    } catch (err) {
        await unlink(tmp).catch(() => undefined);
        throw err;
    }

    await fsyncDir(dir);
};

/** Schreibt ein Objekt als huebsch formatiertes JSON atomar nach `target`. */
export const atomicWriteJson = async (target: string, value: unknown): Promise<void> => {
    await atomicWrite(target, `${JSON.stringify(value, null, 2)}\n`);
};

/**
 * Legt eine Sicherungskopie von `target` in `backupDir` an.
 *
 * Wird vor jedem Write auf eine Ownership-Datei aufgerufen, damit ein
 * fehlgeschlagener Reload-Trigger zurueckgerollt werden kann (Leitplanke 4).
 *
 * @param target Datei, die gleich ueberschrieben wird.
 * @param backupDir Verzeichnis fuer die Kopie (BFF-eigenes Datenverzeichnis).
 */
export const backupFile = async (target: string, backupDir: string): Promise<Backup> => {
    await mkdir(backupDir, { recursive: true });

    const exists = await stat(target).then(
        () => true,
        () => false
    );
    if (!exists) {
        return { target, copy: null };
    }

    const copy = join(backupDir, `${basename(target)}.${Date.now()}.bak`);
    await writeFile(copy, await readFile(target));
    return { target, copy };
};

/**
 * Stellt den Zustand vor dem Write wieder her.
 *
 * @param backup Ergebnis von {@link backupFile}.
 */
export const restoreBackup = async (backup: Backup): Promise<void> => {
    if (backup.copy === null) {
        // Vorher gab es die Datei nicht - also wieder wegnehmen.
        await unlink(backup.target).catch(() => undefined);
        return;
    }
    await atomicWrite(backup.target, await readFile(backup.copy));
};

/** Raeumt eine nicht mehr benoetigte Sicherungskopie weg. */
export const discardBackup = async (backup: Backup): Promise<void> => {
    if (backup.copy !== null) {
        await unlink(backup.copy).catch(() => undefined);
    }
};
