/**
 * Eigene Library-Dateien loeschen (ADR 0003): Nutzung durch Tonies finden,
 * Zuordnungen entkoppeln, Datei ueber den Core loeschen, protokollieren.
 *
 * Reihenfolge mit Absicht: erst die Quellen der Tonies leeren, dann loeschen.
 * Scheitert das Loeschen, spielen die Tonies wieder ihren Originalinhalt - es
 * bleibt nie ein Verweis auf eine Datei, die es nicht mehr gibt.
 */

import type { User } from "../db/users-repo.ts";
import { ownersRepo } from "../db/owners-repo.ts";
import { tonieNamesRepo } from "../db/tonie-names-repo.ts";
import { libraryFilesRepo } from "../db/library-files-repo.ts";
import { auditRepo } from "../db/audit-repo.ts";
import { coreClient, type CoreTag } from "./core-client.ts";
import { baseName, parentDir, sourceToLibraryPath } from "./library-path.ts";
import { conflict, httpError, notFound } from "./http-errors.ts";

/** Ein Tonie, dessen Quelle auf die Datei zeigt. */
export interface FileUsage {
    ruid: string;
    /** Box-Sicht, in der die Zuordnung gefunden wurde ("" = Standard). */
    overlay: string;
    /** Anzeigename (eigener Name, sonst Serie/Folge, sonst RUID). */
    name: string;
    /** Haupt- und Mitbesitzer. */
    ownerIds: number[];
}

const displayName = (tag: CoreTag): string => {
    const custom = tonieNamesRepo.get(tag.ruid)?.name;
    if (custom) return custom;
    const info = (tag.tonieInfo ?? {}) as { series?: string; episode?: string };
    const label = [info.series, info.episode].filter((part) => part !== undefined && part !== "").join(" - ");
    return label === "" ? tag.ruid : label;
};

/**
 * Alle Tonies, deren Quelle die Datei ist - ueber die Standardsicht und die
 * Sicht jeder Box (eine Box kann ein eigenes Content-Verzeichnis haben).
 */
export const findUsages = async (path: string): Promise<FileUsage[]> => {
    const views = ["", ...(await coreClient.getBoxes()).map((box) => box.ID)];
    const found = new Map<string, FileUsage>();
    for (const overlay of views) {
        for (const tag of await coreClient.getTagIndexFor(overlay)) {
            const ruid = String(tag.ruid ?? "").toLowerCase();
            if (ruid === "" || found.has(ruid) || sourceToLibraryPath(tag.source) !== path) continue;
            found.set(ruid, { ruid, overlay, name: displayName(tag), ownerIds: ownersRepo.ownerIdsForTonie(ruid) });
        }
    }
    return [...found.values()];
};

/** Gibt es die Datei (und ist sie keine Verzeichnis)? */
export const fileExists = async (path: string): Promise<boolean> =>
    (await coreClient.listLibraryDir(parentDir(path))).some((entry) => entry.name === baseName(path) && !entry.isDir);

/** Darf der Benutzer die Datei loeschen? Admin immer, sonst nur der Eigentuemer. */
export const ownsFile = (user: User, path: string): boolean =>
    user.role === "admin" || libraryFilesRepo.ownerOf(path) === user.ownerId;

/** Nutzungen durch Tonies, die dem Benutzer weder gehoeren noch mit ihm geteilt sind. */
export const foreignUsages = (user: User, usages: FileUsage[]): FileUsage[] =>
    user.role === "admin" ? [] : usages.filter((usage) => !usage.ownerIds.includes(user.ownerId));

/**
 * Loescht eine Library-Datei. Die Rechte (Eigentuemer) prueft der Aufrufer.
 *
 * @param unassign Zuordnungen zu Tonies entfernen; ohne das ist eine genutzte Datei 409.
 * @returns RUIDs der entkoppelten Tonies.
 */
export const deleteLibraryFile = async (user: User, path: string, unassign: boolean): Promise<string[]> => {
    if (!(await fileExists(path))) throw notFound(`Keine Datei ${path} in der Library.`);

    const usages = await findUsages(path);
    if (foreignUsages(user, usages).length > 0) {
        throw httpError(409, "used_by_foreign", "Ein fremder Tonie spielt diese Datei - loeschen kann sie nur der Admin.");
    }
    if (usages.length > 0 && !unassign) {
        throw httpError(409, "in_use", "Die Datei ist Tonies zugeordnet.", {
            tonies: usages.map(({ ruid, name }) => ({ ruid, name })),
        });
    }

    for (const usage of usages) {
        await coreClient.setTonieSource(usage.ruid, "", usage.overlay);
    }
    const owner = libraryFilesRepo.get(path);
    try {
        await coreClient.deleteLibraryFile(path);
    } catch (err) {
        auditRepo.log(user, "library.delete_failed", path, {
            unassigned: usages.map((usage) => usage.ruid),
            error: (err as Error).message,
        });
        throw err;
    }
    libraryFilesRepo.remove(path);
    auditRepo.log(user, "library.delete", path, {
        owner: owner?.ownerName ?? null,
        unassigned: usages.map((usage) => usage.ruid),
    });
    return usages.map((usage) => usage.ruid);
};

/** 409, wenn eine Datei schon existiert und nicht dem Benutzer gehoert (Uploads). */
export const assertMayWrite = async (user: User, path: string): Promise<void> => {
    if (user.role === "admin") return;
    if ((await fileExists(path)) && libraryFilesRepo.ownerOf(path) !== user.ownerId) {
        throw conflict(`'${baseName(path)}' gibt es dort schon und gehoert dir nicht - bitte einen anderen Namen waehlen.`);
    }
};
