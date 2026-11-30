/**
 * Images for custom tonie models.
 *
 * Target is data/www/custom_img/ - the core serves that directory statically
 * under /custom_img/<file>. Since core develop abc91d5 the core is the single
 * writer there too: the BFF checks everything (name, extension, magic bytes,
 * size, pixel dimensions - the core checks none of it) and then uploads
 * through POST /api/fileUpload?special=custom_img. Listing and deleting also
 * go through the core (fileIndexV2 / fileDelete with special=custom_img), so
 * the BFF needs no mount of custom_img at all.
 */

import { basename, extname } from "node:path";
import { config } from "../config.ts";
import { coreClient } from "./core-client.ts";
import { withLock } from "./locks.ts";
import { badRequest } from "./http-errors.ts";
import { imageDimensions } from "./image-dimensions.ts";

/** Magic bytes; `null` = any byte at this position. */
type Signature = (number | null)[];

/** Allowed extensions with the magic bytes the content is checked against. */
const IMAGE_TYPES: { ext: string; mime: string; magic: Signature[] }[] = [
    { ext: ".png", mime: "image/png", magic: [[0x89, 0x50, 0x4e, 0x47]] },
    { ext: ".jpg", mime: "image/jpeg", magic: [[0xff, 0xd8, 0xff]] },
    { ext: ".jpeg", mime: "image/jpeg", magic: [[0xff, 0xd8, 0xff]] },
    { ext: ".gif", mime: "image/gif", magic: [[0x47, 0x49, 0x46, 0x38]] },
    // WebP: "RIFF" at 0, 4 bytes of length, "WEBP" at 8. Checking only "RIFF"
    // would also let WAV and AVI files through.
    {
        ext: ".webp",
        mime: "image/webp",
        magic: [[0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50]],
    },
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

    const matches = type.magic.some((signature) =>
        signature.every((byte, index) => byte === null || bytes[index] === byte)
    );
    if (!matches) {
        throw badRequest(`The content does not look like ${type.mime}.`);
    }
};

/**
 * Checks the pixel dimensions (16..BFF_MAX_IMAGE_PIXELS per side): a
 * 30000x30000 PNG is only a few KB but brings the browser to its knees.
 *
 * @throws badRequest if they cannot be read or are out of range.
 */
export const assertImageDimensions = (name: string, bytes: Uint8Array): void => {
    const ext = extname(name).toLowerCase().replace(".jpeg", ".jpg");
    const size = imageDimensions(bytes, ext);
    if (size === null) throw badRequest("Cannot read the image dimensions - is the file damaged?");
    const max = config.maxImagePixels;
    if (size.width < 16 || size.height < 16 || size.width > max || size.height > max) {
        throw badRequest(`Image is ${size.width}x${size.height} pixels - allowed is 16 to ${max} per side.`);
    }
};

export interface StoredImage {
    name: string;
    /** Path under which the core serves the image - usable directly for `pic`. */
    url: string;
    size: number;
}

const isImageName = (name: string): boolean => IMAGE_TYPES.some((type) => type.ext === extname(name).toLowerCase());

export const imageStore = {
    /** All stored images (as listed by the core). */
    async list(): Promise<StoredImage[]> {
        const files = await coreClient.listCustomImages();
        return files
            .filter((file) => isImageName(file.name))
            .map((file) => ({ name: file.name, url: `/custom_img/${file.name}`, size: file.size ?? 0 }))
            .sort((a, b) => a.name.localeCompare(b.name));
    },

    /**
     * Checks an image completely and stores it through the core.
     *
     * Order: name -> magic bytes -> size -> pixel dimensions. Only then does
     * anything reach the core, which itself accepts any file.
     * Note: the core writes in place (no tmp + rename), so while an existing
     * image is being replaced, a reader may briefly get a partial file.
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
        assertImageDimensions(name, bytes);

        await withLock(`custom_img/${name}`, () => coreClient.uploadCustomImage(name, bytes));
        return { name, url: `/custom_img/${name}`, size: bytes.byteLength };
    },

    /**
     * Stores a catalog image under a new, unique name - never overwriting.
     *
     * Reason: a replaced image thus remains as a file; "reset" only has to
     * revert the catalog entry, never restore a file.
     *
     * @param prefix Identifier of the target, e.g. "song-<hash>" or "tonie-<ruid>".
     * @param originalName Name of the uploaded file (provides the extension).
     */
    async saveUnique(prefix: string, originalName: string, bytes: Uint8Array): Promise<StoredImage> {
        const ext = extname(sanitizeImageName(originalName)).toLowerCase().replace(".jpeg", ".jpg");
        const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
        const name = sanitizeImageName(`${prefix}-${stamp}-${crypto.randomUUID().slice(0, 8)}${ext}`);
        return this.save(name, bytes);
    },

    /**
     * Deletes an image through the core.
     *
     * @returns false if the image did not exist.
     */
    async remove(rawName: string): Promise<boolean> {
        const name = sanitizeImageName(rawName);
        return withLock(`custom_img/${name}`, async () => {
            // Reason: the core answers a missing file with a generic 500 -
            // ask first so the client gets a clean 404.
            const exists = (await coreClient.listCustomImages()).some((file) => file.name === name);
            if (!exists) return false;
            await coreClient.deleteCustomImage(name);
            return true;
        });
    },
};
