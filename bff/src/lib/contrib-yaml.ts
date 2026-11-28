/**
 * Prepares a catalog contribution for tonies-json.
 *
 * Upstream expects one file yaml/<article>.yaml per article number
 * (example: tonies-json/yaml/01-0001.yaml). For a new content version of a
 * known figure only the `ids:` entry matters: audio-id, hash,
 * size (payload = file size - 4096, which is what the core reports as
 * tafHeader.size), tracks, confidence 0. We prefill the remaining fields from
 * the catalog so the file is readable on its own - a PR may take only `ids`.
 *
 * No YAML package: the structure is fixed and flat enough for a small
 * emitter. Strings that are not unambiguously "plain" are JSON-quoted -
 * which is valid YAML.
 */

export interface ContribInput {
    article: string;
    audioId: string;
    hash: string;
    size: number;
    tracks: number;
}

/** Prefill from the catalog (official or own entry). */
export interface ContribInfo {
    series?: string;
    episode?: string;
    release?: number | null;
    language?: string;
    category?: string;
    image?: string;
    trackDesc?: string[];
    /** true = official article (origin stock), otherwise custom. */
    official: boolean;
}

type Scalar = string | number | boolean | null;

const PLAIN = /^[A-Za-z0-9ÄÖÜäöüß][A-Za-z0-9ÄÖÜäöüß ,.()!'/_+-]*$/;
// Reason: otherwise YAML reads "true", "null", "1.5" etc. as a different type.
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
 * Builds the YAML file.
 *
 * @returns File name (<article>.yaml) and content.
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
