/**
 * Images for custom tonie models.
 *
 * Target is data/www/custom_img/ - the core serves that directory statically
 * under /custom_img/<file> (server.c:529-556, wwwdir). No reload trigger is
 * needed here: the core re-reads static files on every request.
 */

import { readdir, unlink, stat, mkdir } from "node:fs/promises";
import { join, basename, extname } from "node:path";
import { config } from "../config.ts";
import { atomicWrite } from "./atomic-write.ts";
import { withLock } from "./locks.ts";
import { badRequest } from "./http-errors.ts";
import { imageDimensions } from "./image-dimensions.ts";

/** Allowed extensions with the magic bytes the content is checked against. */
const IMAGE_TYPES: { ext: string; mime: string; magic: number[][] }[] = [
    { ext: ".png", mime: "image/png", magic: [[0x89, 0x50, 0x4e, 0x47]] },
    { ext: ".jpg", mime: "image/jpeg", magic: [[0xff, 0xd8, 0xff]] },
    { ext: ".jpeg", mime: "image/jpeg", magic: [[0xff, 0xd8, 0xff]] },
    { ext: ".gif", mime: "image/gif", magic: [[0x47, 0x49, 0x46, 0x38]] },
    // WebP: "RIFF" .... "WEBP" - the second signature starts at byte 8.
    { ext: ".webp", mime: "image/webp", magic: [[0x52, 0x49, 0x46, 0x46]] },
];

/**
 * Turns an arbitrary upload name into a safe file name.
 *
 * Important against path traversal: basename() first, then the allowlist.
 * `../../x.png` becomes `x.png`; a name without any allowed character is rejected.
 *
 * @throws badRequest on an empty name or a disallowed extension.
 */
export const sanitizeImageName = (raw: string): string => {
    const base = basename(raw.trim()).replace(/[^A-Za-z0-9._-]/g, "_");
    const ext = extname(base).toLowerCase();

    if (base === "" || base.startsWith(".") || base.replace(ext, "") === "") {
        throw badRequest(`'${raw}' does not yield a usable file name.`);
    }
    if (!IMAGE_TYPES.some((type) => type.ext === ext)) {
        throw badRequest(`Extension '${ext}' is not allowed (${IMAGE_TYPES.map((t) => t.ext).join(", ")}).`);
    }
    if (base.length > 128) {
        throw badRequest("File name is longer than 128 characters.");
    }
    return base;
};

/**
 * Checks whether the content matches the extension.
 *
 * @throws badRequest if the magic bytes do not match - otherwise arbitrary
 *         files could be pushed as .png into a statically served directory.
 */
export const assertLooksLikeImage = (name: string, bytes: Uint8Array): void => {
    const ext = extname(name).toLowerCase();
    const type = IMAGE_TYPES.find((candidate) => candidate.ext === ext);
    if (type === undefined) throw badRequest(`Extension '${ext}' is not allowed.`);

    const matches = type.magic.some((signature) => signature.every((byte, index) => bytes[index] === byte));
    if (!matches) {
        throw badRequest(`The content does not look like ${type.mime}.`);
    }
};

export interface StoredImage {
    name: string;
    /** Path under which the core serves the image - usable directly for `pic`. */
    url: string;
    size: number;
}

export const imageStore = {
    /** All stored images. */
    async list(): Promise<StoredImage[]> {
        let names: string[];
        try {
            names = await readdir(config.paths.customImgDir);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
            throw err;
        }

        const images: StoredImage[] = [];
        for (const name of names) {
            const ext = extname(name).toLowerCase();
            if (!IMAGE_TYPES.some((type) => type.ext === ext)) continue;
            const info = await stat(join(config.paths.customImgDir, name));
            if (!info.isFile()) continue;
            images.push({ name, url: `/custom_img/${name}`, size: info.size });
        }
        return images.sort((a, b) => a.name.localeCompare(b.name));
    },

    /**
     * Stores an image (atomically, so the core never serves a half-written image).
     *
     * @param rawName Name suggested by the client.
     * @param bytes Image content.
     */
    async save(rawName: string, bytes: Uint8Array): Promise<StoredImage> {
        const name = sanitizeImageName(rawName);
        assertLooksLikeImage(name, bytes);

        if (bytes.byteLength > config.maxImageBytes) {
            throw badRequest(`Image is larger than ${config.maxImageBytes} bytes.`);
        }

        const target = join(config.paths.customImgDir, name);
        await withLock(target, async () => {
            // Reason: in the Compose stack the bind mount creates the directory,
            // but not when starting without the stack (or after a mount change).
            // The BFF owns custom_img/, so it may create it as well.
            await mkdir(config.paths.customImgDir, { recursive: true });
            await atomicWrite(target, bytes);
        });
        return { name, url: `/custom_img/${name}`, size: bytes.byteLength };
    },

    /**
     * Stores a catalog image under a new, unique name - never overwriting.
     *
     * Reason: a replaced image thus remains as a file; "reset" only has to
     * revert the catalog entry, never restore a file.
     * In addition to type and bytes, the pixel dimensions are checked.
     *
     * @param prefix Identifier of the target, e.g. "song-<hash>" or "tonie-<ruid>".
     * @param originalName Name of the uploaded file (provides the extension).
     */
    async saveUnique(prefix: string, originalName: string, bytes: Uint8Array): Promise<StoredImage> {
        const ext = extname(sanitizeImageName(originalName)).toLowerCase().replace(".jpeg", ".jpg");
        const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
        const name = sanitizeImageName(`${prefix}-${stamp}-${crypto.randomUUID().slice(0, 8)}${ext}`);
        assertLooksLikeImage(name, bytes);
        const size = imageDimensions(bytes, ext);
        if (size === null) throw badRequest("Cannot read the image dimensions - is the file damaged?");
        const max = config.maxImagePixels;
        if (size.width < 16 || size.height < 16 || size.width > max || size.height > max) {
            throw badRequest(`Image is ${size.width}x${size.height} pixels - allowed is 16 to ${max} per side.`);
        }
        return this.save(name, bytes);
    },

    /**
     * Deletes an image.
     *
     * @returns false if the file did not exist.
     */
    async remove(rawName: string): Promise<boolean> {
        const name = sanitizeImageName(rawName);
        const target = join(config.paths.customImgDir, name);
        return withLock(target, async () => {
            try {
                await unlink(target);
                return true;
            } catch (err) {
                if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
                throw err;
            }
        });
    },
};
