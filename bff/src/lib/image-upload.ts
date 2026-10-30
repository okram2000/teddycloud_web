/**
 * Bilder fuer eigene Tonie-Modelle.
 *
 * Ziel ist data/www/custom_img/ - der Core liefert das Verzeichnis statisch
 * unter /custom_img/<datei> aus (server.c:529-556, wwwdir). Ein Reload-Trigger
 * ist hier nicht noetig: statische Dateien liest der Core bei jedem Request neu.
 */

import { readdir, unlink, stat, mkdir } from "node:fs/promises";
import { join, basename, extname } from "node:path";
import { config } from "../config.ts";
import { atomicWrite } from "./atomic-write.ts";
import { withLock } from "./locks.ts";
import { badRequest } from "./http-errors.ts";
import { imageDimensions } from "./image-dimensions.ts";

/** Erlaubte Endungen samt Magic Bytes, an denen der Inhalt gegengeprueft wird. */
const IMAGE_TYPES: { ext: string; mime: string; magic: number[][] }[] = [
    { ext: ".png", mime: "image/png", magic: [[0x89, 0x50, 0x4e, 0x47]] },
    { ext: ".jpg", mime: "image/jpeg", magic: [[0xff, 0xd8, 0xff]] },
    { ext: ".jpeg", mime: "image/jpeg", magic: [[0xff, 0xd8, 0xff]] },
    { ext: ".gif", mime: "image/gif", magic: [[0x47, 0x49, 0x46, 0x38]] },
    // WebP: "RIFF" .... "WEBP" - die zweite Signatur steht ab Byte 8.
    { ext: ".webp", mime: "image/webp", magic: [[0x52, 0x49, 0x46, 0x46]] },
];

/**
 * Macht aus einem beliebigen Upload-Namen einen sicheren Dateinamen.
 *
 * Wichtig gegen Path-Traversal: erst basename(), dann Whitelist. `../../x.png`
 * wird zu `x.png`, ein Name ohne erlaubtes Zeichen wird abgelehnt.
 *
 * @throws badRequest bei leerem Namen oder unerlaubter Endung.
 */
export const sanitizeImageName = (raw: string): string => {
    const base = basename(raw.trim()).replace(/[^A-Za-z0-9._-]/g, "_");
    const ext = extname(base).toLowerCase();

    if (base === "" || base.startsWith(".") || base.replace(ext, "") === "") {
        throw badRequest(`'${raw}' ergibt keinen brauchbaren Dateinamen.`);
    }
    if (!IMAGE_TYPES.some((type) => type.ext === ext)) {
        throw badRequest(`Endung '${ext}' ist nicht erlaubt (${IMAGE_TYPES.map((t) => t.ext).join(", ")}).`);
    }
    if (base.length > 128) {
        throw badRequest("Dateiname ist laenger als 128 Zeichen.");
    }
    return base;
};

/**
 * Prueft, ob der Inhalt zur Endung passt.
 *
 * @throws badRequest wenn die Magic Bytes nicht passen - sonst liessen sich
 *         beliebige Dateien als .png in ein statisch ausgeliefertes Verzeichnis
 *         schieben.
 */
export const assertLooksLikeImage = (name: string, bytes: Uint8Array): void => {
    const ext = extname(name).toLowerCase();
    const type = IMAGE_TYPES.find((candidate) => candidate.ext === ext);
    if (type === undefined) throw badRequest(`Endung '${ext}' ist nicht erlaubt.`);

    const matches = type.magic.some((signature) => signature.every((byte, index) => bytes[index] === byte));
    if (!matches) {
        throw badRequest(`Der Inhalt sieht nicht wie ${type.mime} aus.`);
    }
};

export interface StoredImage {
    name: string;
    /** Pfad, unter dem der Core das Bild ausliefert - direkt fuer `pic` verwendbar. */
    url: string;
    size: number;
}

export const imageStore = {
    /** Alle abgelegten Bilder. */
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
     * Legt ein Bild ab (atomar, damit der Core nie ein halbes Bild ausliefert).
     *
     * @param rawName Vom Client vorgeschlagener Name.
     * @param bytes Bildinhalt.
     */
    async save(rawName: string, bytes: Uint8Array): Promise<StoredImage> {
        const name = sanitizeImageName(rawName);
        assertLooksLikeImage(name, bytes);

        if (bytes.byteLength > config.maxImageBytes) {
            throw badRequest(`Bild ist groesser als ${config.maxImageBytes} Byte.`);
        }

        const target = join(config.paths.customImgDir, name);
        await withLock(target, async () => {
            // Reason: im Compose-Stack legt der Bind-Mount das Verzeichnis an,
            // beim Start ohne Stack (oder nach einem Mount-Wechsel) aber nicht.
            // Der BFF besitzt custom_img/, also darf er es auch anlegen.
            await mkdir(config.paths.customImgDir, { recursive: true });
            await atomicWrite(target, bytes);
        });
        return { name, url: `/custom_img/${name}`, size: bytes.byteLength };
    },

    /**
     * Legt ein Katalogbild unter neuem, eindeutigem Namen ab - nie ueberschreibend.
     *
     * Reason: ein ersetztes Bild bleibt so als Datei erhalten; "Zuruecksetzen"
     * muss nur den Katalogeintrag zurueckdrehen, nie eine Datei wiederherstellen.
     * Zusaetzlich zu Typ und Bytes werden die Pixelmasse geprueft.
     *
     * @param prefix Kennung des Ziels, z. B. "song-<hash>" oder "tonie-<ruid>".
     * @param originalName Name der hochgeladenen Datei (liefert die Endung).
     */
    async saveUnique(prefix: string, originalName: string, bytes: Uint8Array): Promise<StoredImage> {
        const ext = extname(sanitizeImageName(originalName)).toLowerCase().replace(".jpeg", ".jpg");
        const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
        const name = sanitizeImageName(`${prefix}-${stamp}-${crypto.randomUUID().slice(0, 8)}${ext}`);
        assertLooksLikeImage(name, bytes);
        const size = imageDimensions(bytes, ext);
        if (size === null) throw badRequest("Die Bildgroesse laesst sich nicht lesen - Datei beschaedigt?");
        const max = config.maxImagePixels;
        if (size.width < 16 || size.height < 16 || size.width > max || size.height > max) {
            throw badRequest(`Bild ist ${size.width}x${size.height} Pixel - erlaubt sind 16 bis ${max} je Seite.`);
        }
        return this.save(name, bytes);
    },

    /**
     * Loescht ein Bild.
     *
     * @returns false, wenn es die Datei nicht gab.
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
