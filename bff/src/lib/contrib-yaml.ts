/**
 * Katalog-Beitrag fuer tonies-json vorbereiten (Roadmap #7).
 *
 * Upstream erwartet je Artikelnummer eine Datei yaml/<artikel>.yaml
 * (Beispiel: tonies-json/yaml/01-0001.yaml). Fuer eine neue Inhaltsversion einer
 * bekannten Figur zaehlt nur der `ids:`-Eintrag (PROJEKT.md 3.x): audio-id, hash,
 * size (Nutzlast = Dateigroesse - 4096, so liefert der Core tafHeader.size),
 * tracks, confidence 0. Die uebrigen Felder fuellen wir aus dem Katalog vor,
 * damit die Datei fuer sich lesbar ist - beim PR uebernimmt man ggf. nur `ids`.
 *
 * Kein YAML-Paket: die Struktur ist fest und flach genug fuer einen kleinen
 * Emitter. Strings, die nicht eindeutig "plain" sind, werden JSON-quotiert -
 * das ist gueltiges YAML.
 */

export interface ContribInput {
    article: string;
    audioId: string;
    hash: string;
    size: number;
    tracks: number;
}

/** Vorbelegung aus dem Katalog (offiziell oder eigener Eintrag). */
export interface ContribInfo {
    series?: string;
    episode?: string;
    release?: number | null;
    language?: string;
    category?: string;
    image?: string;
    trackDesc?: string[];
    /** true = offizieller Artikel (origin stock), sonst custom. */
    official: boolean;
}

type Scalar = string | number | boolean | null;

const PLAIN = /^[A-Za-z0-9ÄÖÜäöüß][A-Za-z0-9ÄÖÜäöüß ,.()!'/_+-]*$/;
// Reason: sonst liest YAML "true", "null", "1.5" usw. als anderen Typ.
const RESERVED = /^(true|false|yes|no|on|off|null|~|[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?)$/i;

const scalar = (value: Scalar): string => {
    if (value === null) return "null";
    if (typeof value !== "string") return String(value);
    if (value !== "" && PLAIN.test(value) && !RESERVED.test(value) && !value.endsWith(" ")) return value;
    return JSON.stringify(value);
};

const list = (items: string[], indent: string): string =>
    items.length === 0 ? " []" : "\n" + items.map((item) => `${indent}- ${scalar(item)}`).join("\n");

/**
 * Baut die YAML-Datei.
 *
 * @returns Dateiname (<artikel>.yaml) und Inhalt.
 */
export const buildContribYaml = (input: ContribInput, info: ContribInfo): { fileName: string; yaml: string } => {
    const lines = [
        `article: ${scalar(input.article)}`,
        "lock-data: false",
        "data:",
        `- series: ${scalar(info.series || null)}`,
        "  series-id: null",
        `  episode: ${scalar(info.episode || null)}`,
        `  release: ${scalar(info.release ?? null)}`,
        `  language: ${scalar(info.language || "de-de")}`,
        `  category: ${scalar(info.category || "audio-play")}`,
        "  runtime: null",
        "  age: null",
        `  origin: ${info.official ? "stock" : "custom"}`,
        `  image: ${scalar(info.image || null)}`,
        "  sample: null",
        "  web: null",
        "  shop-id: null",
        `  track-desc:${list(info.trackDesc ?? [], "  ")}`,
        "  ids:",
        `  - audio-id: ${scalar(Number(input.audioId))}`,
        `    hash: ${input.hash.toLowerCase()}`,
        `    size: ${input.size}`,
        `    tracks: ${input.tracks}`,
        "    confidence: 0",
    ];
    return { fileName: `${input.article}.yaml`, yaml: lines.join("\n") + "\n" };
};
