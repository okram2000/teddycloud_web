/**
 * custom_img/ wird vom Core statisch ausgeliefert. Alles, was hier landet, ist
 * damit oeffentlich erreichbar - entsprechend eng die Pruefungen.
 */

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageStore, sanitizeImageName, assertLooksLikeImage } from "../src/lib/image-upload.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

let dir: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bff-img-"));
    Bun.env.BFF_CUSTOM_IMG_DIR = dir;
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe("sanitizeImageName", () => {
    test("laesst gewoehnliche Namen durch", () => {
        expect(sanitizeImageName("example.png")).toBe("example.png");
        expect(sanitizeImageName("mein-tonie_01.JPG")).toBe("mein-tonie_01.JPG");
    });

    test("entschaerft Path-Traversal", () => {
        // Reason: basename() zuerst - '../../etc/x.png' darf nicht ausserhalb
        // von custom_img landen.
        expect(sanitizeImageName("../../etc/passwd.png")).toBe("passwd.png");
        expect(sanitizeImageName("/absolut/pfad/bild.png")).toBe("bild.png");
    });

    test("ersetzt exotische Zeichen", () => {
        expect(sanitizeImageName("bild mit leerzeichen.png")).toBe("bild_mit_leerzeichen.png");
        expect(sanitizeImageName("bild;rm -rf.png")).toBe("bild_rm_-rf.png");
    });

    test("weist unerlaubte Endungen ab", () => {
        for (const name of ["skript.sh", "seite.html", "ohne-endung", "datei.svg"]) {
            expect(() => sanitizeImageName(name)).toThrow();
        }
    });

    test("weist versteckte Dateien und leere Namen ab", () => {
        expect(() => sanitizeImageName(".png")).toThrow();
        expect(() => sanitizeImageName("   ")).toThrow();
    });

    test("weist ueberlange Namen ab", () => {
        expect(() => sanitizeImageName(`${"a".repeat(200)}.png`)).toThrow();
    });
});

describe("assertLooksLikeImage", () => {
    test("laesst passende Magic Bytes durch", () => {
        expect(() => assertLooksLikeImage("x.png", PNG)).not.toThrow();
        expect(() => assertLooksLikeImage("x.jpg", JPEG)).not.toThrow();
    });

    test("faengt eine als .png getarnte Datei ab", () => {
        const html = new TextEncoder().encode("<html><script>alert(1)</script>");
        expect(() => assertLooksLikeImage("boese.png", html)).toThrow();
    });

    test("faengt ein JPEG mit .png-Endung ab", () => {
        expect(() => assertLooksLikeImage("falsch.png", JPEG)).toThrow();
    });
});

describe("imageStore", () => {
    test("legt ein Bild ab und liefert den Core-Pfad zurueck", async () => {
        const stored = await imageStore.save("example.png", PNG);

        expect(stored.name).toBe("example.png");
        expect(stored.url).toBe("/custom_img/example.png");
        expect(stored.size).toBe(PNG.byteLength);
        expect(new Uint8Array(await readFile(join(dir, "example.png")))).toEqual(PNG);
    });

    test("listet nur Bilddateien", async () => {
        await imageStore.save("a.png", PNG);
        await Bun.write(join(dir, "notizen.txt"), "kein bild");

        expect((await imageStore.list()).map((i) => i.name)).toEqual(["a.png"]);
    });

    test("ein fehlendes Verzeichnis ist eine leere Liste", async () => {
        Bun.env.BFF_CUSTOM_IMG_DIR = join(dir, "gibtsnicht");
        expect(await imageStore.list()).toEqual([]);
    });

    test("ueberschreibt ein gleichnamiges Bild atomar", async () => {
        await imageStore.save("bild.png", PNG);
        const groesser = new Uint8Array([...PNG, ...new Uint8Array(500)]);
        await imageStore.save("bild.png", groesser);

        expect((await readdir(dir)).sort()).toEqual(["bild.png"]);
        expect((await readFile(join(dir, "bild.png"))).byteLength).toBe(groesser.byteLength);
    });

    test("weist ein zu grosses Bild ab", async () => {
        Bun.env.BFF_MAX_IMAGE_BYTES = "10";
        await expect(imageStore.save("gross.png", new Uint8Array([...PNG, ...new Uint8Array(100)]))).rejects.toThrow();
        delete Bun.env.BFF_MAX_IMAGE_BYTES;
    });

    test("loescht ein Bild und meldet das zweite Mal false", async () => {
        await imageStore.save("weg.png", PNG);

        expect(await imageStore.remove("weg.png")).toBe(true);
        expect(await imageStore.remove("weg.png")).toBe(false);
    });

    test("kann per Traversal nichts ausserhalb loeschen", async () => {
        await imageStore.save("da.png", PNG);
        // '../da.png' wird zu 'da.png' - bleibt also im Verzeichnis.
        expect(await imageStore.remove("../da.png")).toBe(true);
    });
});
