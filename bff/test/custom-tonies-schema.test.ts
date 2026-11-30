/**
 * The schema must accept exactly what the C parser in
 * src/src/toniesJson.c:317-390 understands, no more and no less.
 */

import { describe, expect, test } from "bun:test";
import { customTonieSchema, modelSchema, orderFields, FIELD_ORDER } from "../src/lib/custom-tonies-schema.ts";

describe("customTonieSchema", () => {
    test("series is required and must not be empty (the core's write validation)", () => {
        expect(customTonieSchema.safeParse({ model: "X" }).success).toBe(false);
        expect(customTonieSchema.safeParse({ model: "X", series: "" }).success).toBe(false);
        expect(customTonieSchema.safeParse({ model: "X", series: "   " }).success).toBe(false);
        expect(customTonieSchema.safeParse({ model: "X", series: "S" }).success).toBe(true);
    });

    test("audio_id and hash are pairs: same length required", () => {
        const hash = "0123456789abcdef0123456789abcdef01234567";
        expect(customTonieSchema.safeParse({ model: "X", series: "S", audio_id: ["1"], hash: [hash] }).success).toBe(true);
        expect(customTonieSchema.safeParse({ model: "X", series: "S", audio_id: ["1", "2"], hash: [hash] }).success).toBe(false);
        expect(customTonieSchema.safeParse({ model: "X", series: "S", hash: [hash] }).success).toBe(false);
    });

    test("fills all other fields with defaults when model and series are given", () => {
        const parsed = customTonieSchema.parse({ model: "MY-TONIE", series: "My series" });

        expect(parsed).toEqual({
            model: "MY-TONIE",
            no: "0",
            audio_id: [],
            hash: [],
            title: "",
            series: "My series",
            episodes: "",
            tracks: [],
            release: "0",
            language: "",
            category: "",
            pic: "",
        });
    });

    test("accepts a complete entry in catalog format", () => {
        const parsed = customTonieSchema.parse({
            model: "CUSTOM-01",
            no: "1",
            audio_id: ["1700000456"],
            hash: ["0123456789ABCDEF0123456789ABCDEF01234567"],
            title: "Example series - Example episode",
            series: "Example series",
            episodes: "Example episode",
            tracks: ["Track 1", "Track 2"],
            release: "1474934400",
            language: "de-de",
            category: "audio-play",
            pic: "/custom_img/example.png",
        });

        expect(parsed.hash).toHaveLength(1);
        expect(parsed.tracks).toHaveLength(2);
    });

    test("rejects a hash that is too short", () => {
        // Reason: the core aborts the hash loop at != 40 characters
        // (toniesJson.c:340), so the entry would silently lose its remaining hashes.
        const result = customTonieSchema.safeParse({ model: "X", series: "S", hash: ["ABCDEF"] });
        expect(result.success).toBe(false);
    });

    test("rejects a hash with non-hex characters", () => {
        const result = customTonieSchema.safeParse({ model: "X", series: "S", hash: ["Z".repeat(40)] });
        expect(result.success).toBe(false);
    });

    test("rejects non-numeric audio_id and release", () => {
        expect(customTonieSchema.safeParse({ model: "X", series: "S", audio_id: ["abc"] }).success).toBe(false);
        expect(customTonieSchema.safeParse({ model: "X", series: "S", release: "yesterday" }).success).toBe(false);
    });

    test("limits audio_id and hash to 255 entries (uint8_t in the core)", () => {
        const tooMany = Array.from({ length: 256 }, () => "1");
        expect(customTonieSchema.safeParse({ model: "X", series: "S", audio_id: tooMany }).success).toBe(false);
    });

    test("rejects numbers where the core expects strings", () => {
        expect(customTonieSchema.safeParse({ model: "X", series: "S", release: 1474934400 }).success).toBe(false);
        expect(customTonieSchema.safeParse({ model: "X", series: "S", audio_id: [1700000456] }).success).toBe(false);
    });
});

describe("modelSchema", () => {
    test("accepts common model keys", () => {
        for (const model of ["01-0001", "CUSTOM_1", "my.tonie", "ABC123"]) {
            expect(modelSchema.safeParse(model).success).toBe(true);
        }
    });

    test("rejects empty and exotic keys", () => {
        for (const model of ["", "  ", "with spaces", "../../etc/passwd", "slash/here", "ü".repeat(3)]) {
            expect(modelSchema.safeParse(model).success).toBe(false);
        }
    });

    test("trims surrounding whitespace", () => {
        expect(modelSchema.parse("  CUSTOM-1  ")).toBe("CUSTOM-1");
    });
});

describe("orderFields", () => {
    test("puts the fields in the order of the official catalog", () => {
        const ordered = orderFields({ pic: "x", model: "M", no: "0" });
        expect(Object.keys(ordered)).toEqual(["no", "model", "pic"]);
    });

    test("keeps unknown fields at the end", () => {
        // Reason: hand-maintained entries may have extra fields; the BFF
        // manages the format but does not own it.
        const ordered = orderFields({ model: "M", customField: 42 });
        expect(Object.keys(ordered)).toEqual(["model", "customField"]);
        expect(ordered["customField"]).toBe(42);
    });

    test("does not invent fields", () => {
        expect(Object.keys(orderFields({ model: "M" }))).toEqual(["model"]);
        expect(FIELD_ORDER).toContain("pic");
    });
});
