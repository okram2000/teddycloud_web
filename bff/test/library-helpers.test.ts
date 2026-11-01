/**
 * Bausteine fuer eigene Library-Dateien (ADR 0003): Query wie der Core lesen,
 * Pfade normalisieren, Dateinamen aus multipart lesen, bevor der Core schreibt.
 */

import { describe, expect, test } from "bun:test";
import { coreQueryGet, coreQueryString } from "../src/lib/core-query.ts";
import { normalizeLibraryPath, parentDir, baseName, sourceToLibraryPath } from "../src/lib/library-path.ts";
import { boundaryOf, MultipartError, openSingleFilePart } from "../src/lib/multipart-guard.ts";

describe("coreQueryGet liest wie queryGet im Core", () => {
    test("einfacher Wert, %-Kodierung und + als Leerzeichen", () => {
        expect(coreQueryString("path=%2Fa%20b&name=Mein+Lied.taf", "name", 256)).toBe("Mein Lied.taf");
        expect(coreQueryString("path=%2Fa%20b", "path", 257)).toBe("/a b");
    });

    test("strstr: auch ein laengerer Schluessel mit gleichem Ende zaehlt (erstes Vorkommen)", () => {
        expect(coreQueryString("zspecial=content&special=library", "special", 16)).toBe("content");
        expect(coreQueryString("xname=fremd.taf&name=eigen.taf", "name", 256)).toBe("fremd.taf");
        // Schluessel ohne "=" dahinter wird uebersprungen
        expect(coreQueryString("specialx=1&special=library", "special", 16)).toBe("library");
    });

    test("ruid in der Altform ?ruid=X?overlay=Y: 16 Zeichen, overlay hinter dem zweiten ?", () => {
        const raw = "ruid=e0040350c0ffee01?overlay=AA11";
        expect(coreQueryGet(raw, "ruid", 17)).toEqual({ value: "e0040350c0ffee01", truncated: true });
        expect(coreQueryString(raw, "overlay", 16)).toBe("AA11");
    });

    test("nicht vorhanden -> null; abgeschnitten, NUL und kaputtes UTF-8 werden markiert", () => {
        expect(coreQueryGet("a=1", "special", 16)).toBeNull();
        expect(coreQueryGet(`name=${"x".repeat(300)}`, "name", 256)?.truncated).toBe(true);
        expect(coreQueryGet("name=a%00b.taf", "name", 256)).toEqual({ value: "a", truncated: true });
        expect(coreQueryGet("name=%C3", "name", 256)?.truncated).toBe(true);
        expect(coreQueryGet("name=%C3%A4.taf", "name", 256)).toEqual({ value: "ä.taf", truncated: false });
    });
});

describe("Library-Pfade", () => {
    test("normalisiert Slashes und lehnt Pfad-Tricks ab", () => {
        expect(normalizeLibraryPath("a//b/c.taf/")).toBe("/a/b/c.taf");
        expect(normalizeLibraryPath("/c.taf")).toBe("/c.taf");
        for (const bad of ["", "/", "../x.taf", "/a/../../x", "./x", "a\\b", "a\u0000b", "a/\u001fb"]) {
            expect(normalizeLibraryPath(bad)).toBeNull();
        }
    });

    test("Verzeichnis, Name und lib://-Quelle", () => {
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

/** Body in kleinen Stuecken, damit Kopf und Boundary ueber Chunk-Grenzen fallen. */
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

describe("multipart: Dateiname vor dem Weiterreichen", () => {
    test("Boundary aus dem Content-Type", () => {
        expect(boundaryOf("multipart/form-data; boundary=----abc")).toBe("----abc");
        expect(boundaryOf('multipart/form-data; boundary="x y"')).toBe("x y");
        expect(boundaryOf("application/json")).toBeNull();
    });

    test("eine Datei: Name stimmt, der Body kommt unveraendert durch", async () => {
        const body = multipart("B1", [{ name: "Lied.mp3", filename: "Lied ä.mp3", body: "x".repeat(500) }]);
        const part = await openSingleFilePart(chunked(body), "B1");
        expect(part.filename).toBe("Lied ä.mp3");
        expect(await new Response(part.stream).text()).toBe(body);
        expect(part.violation).toBeNull();
    });

    test("zweiter Teil bricht den Strom ab", async () => {
        const body = multipart("B2", [
            { name: "a", filename: "a.mp3", body: "a".repeat(100) },
            { name: "b", filename: "fremd.taf", body: "b" },
        ]);
        const part = await openSingleFilePart(chunked(body, 5), "B2");
        expect(part.filename).toBe("a.mp3");
        await expect(new Response(part.stream).text()).rejects.toThrow(MultipartError);
        await Bun.sleep(1);
        expect(part.violation).toBe("Nur eine Datei je Upload.");
    });

    test("ohne Dateinamen, ohne Boundary am Anfang oder zu langer Kopf: abgelehnt", async () => {
        const noName = `--B3\r\nContent-Disposition: form-data; name="x"\r\n\r\ndata\r\n--B3--\r\n`;
        await expect(openSingleFilePart(chunked(noName), "B3")).rejects.toThrow("ohne Dateinamen");
        const wrong = multipart("ANDERS", [{ name: "a", filename: "a", body: "1" }]);
        await expect(openSingleFilePart(chunked(wrong), "B3")).rejects.toThrow("Boundary");
        await expect(openSingleFilePart(chunked("x".repeat(20000), 1000), "B3")).rejects.toThrow("zu gross");
    });
});
