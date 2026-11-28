/**
 * Atomic file writes (ADR 0001, guardrail 3).
 *
 * Sequence: write tmp in the target directory -> fsync(file) -> rename() -> fsync(dir).
 * rename() is atomic on POSIX, so a reader (here: the C core) sees either the
 * old or the new file, never a half-written one.
 *
 * Why tmp lives in the *target* directory: rename() across filesystems is not a
 * rename() but copy+unlink - and therefore not atomic.
 *
 * Why this is needed at all: the core reads tonies.custom.json without any
 * lock (src/src/toniesJson.c:272) and would discard a half-written array as a
 * parse error - the file would then effectively be empty.
 */

import { open, rename, unlink, writeFile, readFile, mkdir, stat } from "node:fs/promises";
import { dirname, join, basename } from "node:path";

/** Result of a backup, used to roll back a failed write. */
export interface Backup {
    /** Target path to roll back to. */
    target: string;
    /** Path of the backup copy, or null if the file did not exist before. */
    copy: string | null;
}

const fsyncDir = async (dir: string): Promise<void> => {
    // Reason: without fsync on the directory, the rename() can be lost on a
    // power failure even though the file itself was already fsynced.
    let handle;
    try {
        handle = await open(dir, "r");
        await handle.sync();
    } catch {
        // Some filesystems (including some bind-mount setups) do not allow
        // fsync on a directory. No reason to fail the write - the file itself
        // is already fsynced.
    } finally {
        await handle?.close();
    }
};

/**
 * Atomically writes `content` to `target`.
 *
 * @param target Absolute target path.
 * @param content File content.
 * @throws if the target directory is not writable.
 */
export const atomicWrite = async (target: string, content: string | Uint8Array): Promise<void> => {
    const dir = dirname(target);
    // Reason: unique tmp name so that two writes to different files in the
    // same directory do not overwrite each other. Dot prefix so the core does
    // not pick up the tmp as a catalog file.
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

/** Atomically writes an object as pretty-printed JSON to `target`. */
export const atomicWriteJson = async (target: string, value: unknown): Promise<void> => {
    await atomicWrite(target, `${JSON.stringify(value, null, 2)}\n`);
};

/**
 * Creates a backup copy of `target` in `backupDir`.
 *
 * Called before every write to an ownership file so that a failed reload
 * trigger can be rolled back (guardrail 4).
 *
 * @param target File that is about to be overwritten.
 * @param backupDir Directory for the copy (the BFF's own data directory).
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
 * Restores the state from before the write.
 *
 * @param backup Result of {@link backupFile}.
 */
export const restoreBackup = async (backup: Backup): Promise<void> => {
    if (backup.copy === null) {
        // The file did not exist before - so remove it again.
        await unlink(backup.target).catch(() => undefined);
        return;
    }
    await atomicWrite(backup.target, await readFile(backup.copy));
};

/** Removes a backup copy that is no longer needed. */
export const discardBackup = async (backup: Backup): Promise<void> => {
    if (backup.copy !== null) {
        await unlink(backup.copy).catch(() => undefined);
    }
};
