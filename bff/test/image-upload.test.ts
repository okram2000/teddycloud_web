/**
 * custom_img/ is served statically by the core. Everything that lands here is
 * therefore publicly reachable, hence the strict checks.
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
    test("lets ordinary names through", () => {
        expect(sanitizeImageName("example.png")).toBe("example.png");
        expect(sanitizeImageName("my-tonie_01.JPG")).toBe("my-tonie_01.JPG");
    });

    test("defuses path traversal", () => {
        // Reason: basename() first, so '../../etc/x.png' must not land outside
        // of custom_img.
        expect(sanitizeImageName("../../etc/passwd.png")).toBe("passwd.png");
        expect(sanitizeImageName("/absolute/path/image.png")).toBe("image.png");
    });

    test("replaces exotic characters", () => {
        expect(sanitizeImageName("image with spaces.png")).toBe("image_with_spaces.png");
        expect(sanitizeImageName("image;rm -rf.png")).toBe("image_rm_-rf.png");
    });

    test("rejects disallowed extensions", () => {
        for (const name of ["script.sh", "page.html", "no-extension", "file.svg"]) {
            expect(() => sanitizeImageName(name)).toThrow();
        }
    });

    test("rejects hidden files and empty names", () => {
        expect(() => sanitizeImageName(".png")).toThrow();
        expect(() => sanitizeImageName("   ")).toThrow();
    });

    test("rejects overly long names", () => {
        expect(() => sanitizeImageName(`${"a".repeat(200)}.png`)).toThrow();
    });
});

describe("assertLooksLikeImage", () => {
    test("lets matching magic bytes through", () => {
        expect(() => assertLooksLikeImage("x.png", PNG)).not.toThrow();
        expect(() => assertLooksLikeImage("x.jpg", JPEG)).not.toThrow();
    });

    test("catches a file disguised as .png", () => {
        const html = new TextEncoder().encode("<html><script>alert(1)</script>");
        expect(() => assertLooksLikeImage("evil.png", html)).toThrow();
    });

    test("catches a JPEG with a .png extension", () => {
        expect(() => assertLooksLikeImage("wrong.png", JPEG)).toThrow();
    });
});

describe("imageStore", () => {
    test("stores an image and returns the core path", async () => {
        const stored = await imageStore.save("example.png", PNG);

        expect(stored.name).toBe("example.png");
        expect(stored.url).toBe("/custom_img/example.png");
        expect(stored.size).toBe(PNG.byteLength);
        expect(new Uint8Array(await readFile(join(dir, "example.png")))).toEqual(PNG);
    });

    test("lists only image files", async () => {
        await imageStore.save("a.png", PNG);
        await Bun.write(join(dir, "notes.txt"), "not an image");

        expect((await imageStore.list()).map((i) => i.name)).toEqual(["a.png"]);
    });

    test("a missing directory is an empty list", async () => {
        Bun.env.BFF_CUSTOM_IMG_DIR = join(dir, "does-not-exist");
        expect(await imageStore.list()).toEqual([]);
    });

    test("overwrites an image of the same name atomically", async () => {
        await imageStore.save("image.png", PNG);
        const larger = new Uint8Array([...PNG, ...new Uint8Array(500)]);
        await imageStore.save("image.png", larger);

        expect((await readdir(dir)).sort()).toEqual(["image.png"]);
        expect((await readFile(join(dir, "image.png"))).byteLength).toBe(larger.byteLength);
    });

    test("rejects an image that is too large", async () => {
        Bun.env.BFF_MAX_IMAGE_BYTES = "10";
        await expect(imageStore.save("large.png", new Uint8Array([...PNG, ...new Uint8Array(100)]))).rejects.toThrow();
        delete Bun.env.BFF_MAX_IMAGE_BYTES;
    });

    test("deletes an image and reports false the second time", async () => {
        await imageStore.save("gone.png", PNG);

        expect(await imageStore.remove("gone.png")).toBe(true);
        expect(await imageStore.remove("gone.png")).toBe(false);
    });

    test("cannot delete anything outside via traversal", async () => {
        await imageStore.save("here.png", PNG);
        // '../here.png' becomes 'here.png', so it stays inside the directory.
        expect(await imageStore.remove("../here.png")).toBe(true);
    });
});
