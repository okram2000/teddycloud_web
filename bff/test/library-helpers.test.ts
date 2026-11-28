/**
 * Building blocks for own library files (ADR 0003): read the query like the core,
 * normalize paths, read the file name from multipart before the core writes.
 */

import { describe, expect, test } from "bun:test";
import { coreQueryGet, coreQueryString } from "../src/lib/core-query.ts";
import { normalizeLibraryPath, parentDir, baseName, sourceToLibraryPath } from "../src/lib/library-path.ts";
import { boundaryOf, MultipartError, openSingleFilePart } from "../src/lib/multipart-guard.ts";

describe("coreQueryGet reads like queryGet in the core", () => {
    test("simple value, %-encoding and + as space", () => {
        expect(coreQueryString("path=%2Fa%20b&name=My+Song.taf", "name", 256)).toBe("My Song.taf");
        expect(coreQueryString("path=%2Fa%20b", "path", 257)).toBe("/a b");
    });

    test("strstr: a longer key with the same ending also counts (first occurrence)", () => {
        expect(coreQueryString("zspecial=content&special=library", "special", 16)).toBe("content");
        expect(coreQueryString("xname=foreign.taf&name=own.taf", "name", 256)).toBe("foreign.taf");
        // a key without "=" after it is skipped
        expect(coreQueryString("specialx=1&special=library", "special", 16)).toBe("library");
    });

    test("ruid in the legacy form ?ruid=X?overlay=Y: 16 characters, overlay after the second ?", () => {
        const raw = "ruid=e0040350c0ffee01?overlay=AA11";
        expect(coreQueryGet(raw, "ruid", 17)).toEqual({ value: "e0040350c0ffee01", truncated: true });
        expect(coreQueryString(raw, "overlay", 16)).toBe("AA11");
    });

    test("missing -> null; truncated, NUL and broken UTF-8 are flagged", () => {
        expect(coreQueryGet("a=1", "special", 16)).toBeNull();
        expect(coreQueryGet(`name=${"x".repeat(300)}`, "name", 256)?.truncated).toBe(true);
        expect(coreQueryGet("name=a%00b.taf", "name", 256)).toEqual({ value: "a", truncated: true });
        expect(coreQueryGet("name=%C3", "name", 256)?.truncated).toBe(true);
        expect(coreQueryGet("name=%C3%A4.taf", "name", 256)).toEqual({ value: "ä.taf", truncated: false });
    });
});

describe("library paths", () => {
    test("normalizes slashes and rejects path tricks", () => {
        expect(normalizeLibraryPath("a//b/c.taf/")).toBe("/a/b/c.taf");
        expect(normalizeLibraryPath("/c.taf")).toBe("/c.taf");
        for (const bad of ["", "/", "../x.taf", "/a/../../x", "./x", "a\\b", "a\u0000b", "a/\u001fb"]) {
            expect(normalizeLibraryPath(bad)).toBeNull();
        }
    });

    test("directory, name and lib:// source", () => {
        expect(parentDir("/a/b.taf")).toBe("/a");
        expect(parentDir("/b.taf")).toBe("/");
        expect(baseName("/a/b.taf")).toBe("b.taf");
        expect(sourceToLibraryPath("lib://a/b.taf")).toBe("/a/b.taf");
        expect(sourceToLibraryPath("lib:///a//b.taf")).toBe("/a/b.taf");
        expect(sourceToLibraryPath("content://x")).toBeNull();
        expect(sourceToLibraryPath(undefined)).toBeNull();
    });
});

const multipart = (boundary: string, parts: { name: string; filename: string; body: string }[]): string =>
    parts
        .map(
            (part) =>
                `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n` +
                `Content-Type: application/octet-stream\r\n\r\n${part.body}\r\n`
        )
        .join("") + `--${boundary}--\r\n`;

/** Body in small pieces so that header and boundary straddle chunk borders. */
const chunked = (text: string, size = 7): ReadableStream<Uint8Array> => {
    const bytes = new TextEncoder().encode(text);
    let at = 0;
    return new ReadableStream({
        pull(controller) {
            if (at >= bytes.length) return controller.close();
            controller.enqueue(bytes.slice(at, at + size));
            at += size;
        },
    });
};

describe("multipart: file name before forwarding", () => {
    test("boundary from the Content-Type", () => {
        expect(boundaryOf("multipart/form-data; boundary=----abc")).toBe("----abc");
        expect(boundaryOf('multipart/form-data; boundary="x y"')).toBe("x y");
        expect(boundaryOf("application/json")).toBeNull();
    });

    test("one file: name matches, the body passes through unchanged", async () => {
        const body = multipart("B1", [{ name: "Song.mp3", filename: "Song ä.mp3", body: "x".repeat(500) }]);
        const part = await openSingleFilePart(chunked(body), "B1");
        expect(part.filename).toBe("Song ä.mp3");
        expect(await new Response(part.stream).text()).toBe(body);
        expect(part.violation).toBeNull();
    });

    test("a second part aborts the stream", async () => {
        const body = multipart("B2", [
            { name: "a", filename: "a.mp3", body: "a".repeat(100) },
            { name: "b", filename: "foreign.taf", body: "b" },
        ]);
        const part = await openSingleFilePart(chunked(body, 5), "B2");
        expect(part.filename).toBe("a.mp3");
        await expect(new Response(part.stream).text()).rejects.toThrow(MultipartError);
        await Bun.sleep(1);
        expect(part.violation).toBe("Only one file per upload.");
    });

    test("no file name, no boundary at the start, or header too long: rejected", async () => {
        const noName = `--B3\r\nContent-Disposition: form-data; name="x"\r\n\r\ndata\r\n--B3--\r\n`;
        await expect(openSingleFilePart(chunked(noName), "B3")).rejects.toThrow("without a file name");
        const wrong = multipart("OTHER", [{ name: "a", filename: "a", body: "1" }]);
        await expect(openSingleFilePart(chunked(wrong), "B3")).rejects.toThrow("boundary");
        await expect(openSingleFilePart(chunked("x".repeat(20000), 1000), "B3")).rejects.toThrow("too large");
    });
});
