/**
 * Deleting own library files (ADR 0003): find usage by tonies, detach
 * assignments, delete the file via the core, write an audit log entry.
 *
 * The order is deliberate: clear the tonies' sources first, then delete.
 * If the delete fails, the tonies play their original content again - there
 * is never a reference left to a file that no longer exists.
 */

import type { User } from "../db/users-repo.ts";
import { ownersRepo } from "../db/owners-repo.ts";
import { tonieNamesRepo } from "../db/tonie-names-repo.ts";
import { libraryFilesRepo } from "../db/library-files-repo.ts";
import { auditRepo } from "../db/audit-repo.ts";
import { coreClient, type CoreTag } from "./core-client.ts";
import { baseName, parentDir, sourceToLibraryPath } from "./library-path.ts";
import { conflict, httpError, notFound } from "./http-errors.ts";

/** A tonie whose source points to the file. */
export interface FileUsage {
    ruid: string;
    /** Box view in which the assignment was found ("" = default). */
    overlay: string;
    /** Display name (custom name, otherwise series/episode, otherwise RUID). */
    name: string;
    /** Primary owner and co-owners. */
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
 * All tonies whose source is the file - across the default view and the view
 * of every box (a box can have its own content directory).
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

/** Does the file exist (and is it not a directory)? */
export const fileExists = async (path: string): Promise<boolean> =>
    (await coreClient.listLibraryDir(parentDir(path))).some((entry) => entry.name === baseName(path) && !entry.isDir);

/** May the user delete the file? Admins always, otherwise only the owner. */
export const ownsFile = (user: User, path: string): boolean =>
    user.role === "admin" || libraryFilesRepo.ownerOf(path) === user.ownerId;

/** Usages by tonies that the user neither owns nor has shared with them. */
export const foreignUsages = (user: User, usages: FileUsage[]): FileUsage[] =>
    user.role === "admin" ? [] : usages.filter((usage) => !usage.ownerIds.includes(user.ownerId));

/**
 * Deletes a library file. The caller checks permissions (ownership).
 *
 * @param unassign Remove assignments to tonies; without it, a file in use yields 409.
 * @returns RUIDs of the detached tonies.
 */
export const deleteLibraryFile = async (user: User, path: string, unassign: boolean): Promise<string[]> => {
    if (!(await fileExists(path))) throw notFound(`No file ${path} in the library.`);

    const usages = await findUsages(path);
    if (foreignUsages(user, usages).length > 0) {
        throw httpError(409, "used_by_foreign", "A tonie owned by someone else plays this file - only an admin can delete it.");
    }
    if (usages.length > 0 && !unassign) {
        throw httpError(409, "in_use", "The file is assigned to tonies.", {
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

/** 409 if a file already exists and does not belong to the user (uploads). */
export const assertMayWrite = async (user: User, path: string): Promise<void> => {
    if (user.role === "admin") return;
    if ((await fileExists(path)) && libraryFilesRepo.ownerOf(path) !== user.ownerId) {
        throw conflict(`'${baseName(path)}' already exists there and does not belong to you - please choose a different name.`);
    }
};
