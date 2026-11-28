/**
 * Das Schema muss genau das durchlassen, was der C-Parser in
 * src/src/toniesJson.c:317-390 versteht - nicht mehr und nicht weniger.
 */

import { describe, expect, test } from "bun:test";
import { customTonieSchema, modelSchema, orderFields, FIELD_ORDER } from "../src/lib/custom-tonies-schema.ts";

describe("customTonieSchema", () => {
    test("fuellt alle Felder mit Defaults, wenn nur das Modell kommt", () => {
        const parsed = customTonieSchema.parse({ model: "MEIN-TONIE" });

        expect(parsed).toEqual({
            model: "MEIN-TONIE",
            no: "0",
            audio_id: [],
            hash: [],
            title: "",
            series: "",
            episodes: "",
            tracks: [],
            release: "0",
            language: "",
            category: "",
            pic: "",
        });
    });

    test("akzeptiert einen vollstaendigen Eintrag im Katalogformat", () => {
        const parsed = customTonieSchema.parse({
            model: "EIGEN-01",
            no: "1",
            audio_id: ["1700000456"],
            hash: ["0123456789ABCDEF0123456789ABCDEF01234567"],
            title: "Example series - Panama",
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

    test("weist einen zu kurzen Hash ab", () => {
        // Reason: der Core bricht bei != 40 Zeichen die Hash-Schleife ab
        // (toniesJson.c:340) - der Eintrag verlöre still seine restlichen Hashes.
        const result = customTonieSchema.safeParse({ model: "X", hash: ["ABCDEF"] });
        expect(result.success).toBe(false);
    });

    test("weist einen Hash mit Nicht-Hex-Zeichen ab", () => {
        const result = customTonieSchema.safeParse({ model: "X", hash: ["Z".repeat(40)] });
        expect(result.success).toBe(false);
    });

    test("weist nicht-numerische audio_id und release ab", () => {
        expect(customTonieSchema.safeParse({ model: "X", audio_id: ["abc"] }).success).toBe(false);
        expect(customTonieSchema.safeParse({ model: "X", release: "gestern" }).success).toBe(false);
    });

    test("begrenzt audio_id und hash auf 255 Eintraege (uint8_t im Core)", () => {
        const zuViele = Array.from({ length: 256 }, () => "1");
        expect(customTonieSchema.safeParse({ model: "X", audio_id: zuViele }).success).toBe(false);
    });

    test("weist Zahlen ab, wo der Core Strings erwartet", () => {
        expect(customTonieSchema.safeParse({ model: "X", release: 1474934400 }).success).toBe(false);
        expect(customTonieSchema.safeParse({ model: "X", audio_id: [1700000456] }).success).toBe(false);
    });
});

describe("modelSchema", () => {
    test("nimmt uebliche Modellschluessel an", () => {
        for (const model of ["01-0001", "EIGEN_1", "mein.tonie", "ABC123"]) {
            expect(modelSchema.safeParse(model).success).toBe(true);
        }
    });

    test("weist leere und exotische Schluessel ab", () => {
        for (const model of ["", "  ", "mit leerzeichen", "../../etc/passwd", "slash/hier", "ü".repeat(3)]) {
            expect(modelSchema.safeParse(model).success).toBe(false);
        }
    });

    test("schneidet umgebende Leerzeichen weg", () => {
        expect(modelSchema.parse("  EIGEN-1  ")).toBe("EIGEN-1");
    });
});

describe("orderFields", () => {
    test("bringt die Felder in die Reihenfolge des offiziellen Katalogs", () => {
        const ordered = orderFields({ pic: "x", model: "M", no: "0" });
        expect(Object.keys(ordered)).toEqual(["no", "model", "pic"]);
    });

    test("behaelt unbekannte Felder am Ende", () => {
        // Reason: von Hand gepflegte Eintraege duerfen Zusatzfelder haben - der
        // BFF ist Verwalter, nicht Eigentuemer des Formats.
        const ordered = orderFields({ model: "M", eigenesFeld: 42 });
        expect(Object.keys(ordered)).toEqual(["model", "eigenesFeld"]);
        expect(ordered["eigenesFeld"]).toBe(42);
    });

    test("erfindet keine Felder", () => {
        expect(Object.keys(orderFields({ model: "M" }))).toEqual(["model"]);
        expect(FIELD_ORDER).toContain("pic");
    });
});
