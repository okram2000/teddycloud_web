/**
 * Runtime configuration of the BFF. Everything comes from the environment, so the
 * same container build runs locally (bun run dev) and in the Compose stack.
 *
 * The path defaults are the container paths from docker/docker-compose.yml.
 */

const env = (key: string, fallback: string): string => {
    const value = Bun.env[key];
    return value === undefined || value === "" ? fallback : value;
};

const envInt = (key: string, fallback: number): number => {
    const raw = Bun.env[key];
    if (raw === undefined || raw === "") return fallback;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isNaN(parsed)) {
        throw new Error(`Environment variable ${key} is not a number: '${raw}'`);
    }
    return parsed;
};

export const config = {
    /** BFF version, served by /health and /api/info. */
    version: "0.2.0",

    port: envInt("BFF_PORT", 3001),

    /** Base URL of the C core for delegation and all writes to custom models and images. */
    get coreUrl(): string {
        return env("BFF_CORE_URL", "http://teddycloud:80").replace(/\/+$/, "");
    },

    /** Timeout for core calls. Otherwise a hanging core would never answer. */
    get coreTimeoutMs(): number {
        return envInt("BFF_CORE_TIMEOUT_MS", 10_000);
    },

    /**
     * Upper limit for passed-through library uploads (ADR 0003); default 2 GiB.
     * The browser encoder sends raw PCM - one hour is roughly 700 MB.
     */
    get maxUploadBytes(): number {
        return envInt("BFF_MAX_UPLOAD_BYTES", 2 * 1024 * 1024 * 1024);
    },

    /** Timeout for passed-through uploads/encodes (ADR 0003); default 30 min. */
    get uploadTimeoutMs(): number {
        return envInt("BFF_UPLOAD_TIMEOUT_MS", 30 * 60_000);
    },

    /**
     * Paths (ADR 0001, guardrail 1). The BFF writes only to dataDir; the core
     * is the single writer of tonies.custom.json and custom_img (amendment of
     * 2026-11-30), so configDir is only read and can be mounted read-only.
     *
     * Deliberately getters, not frozen values: tests point the environment
     * variables at a temporary directory after the module has already
     * been loaded.
     */
    paths: {
        /** Home of the SQLite database and the write backups. */
        get dataDir(): string {
            return env("BFF_DATA_DIR", "/data/bff");
        },
        /** The stack's data/config - tonies.custom.json is read from here (read-only). */
        get configDir(): string {
            return env("BFF_CONFIG_DIR", "/data/config");
        },
    },

    /** CORS. In the dev stack the browser talks to the BFF and the core directly. */
    get corsOrigin(): string {
        return env("BFF_CORS_ORIGIN", "*");
    },

    /* ---------- Login and sessions (ADR 0002) ---------- */

    auth: {
        cookieName: "teddy_session",
        /** Secure flag on the cookie. Set to false only in a dev stack without TLS. */
        get cookieSecure(): boolean {
            return env("BFF_COOKIE_SECURE", "true") !== "false";
        },
        get sessionTtlMs(): number {
            return envInt("BFF_SESSION_TTL_HOURS", 24 * 30) * 3_600_000;
        },
        /** Number of wrong passwords after which an account is locked. */
        get maxFailedLogins(): number {
            return envInt("BFF_LOGIN_MAX_FAILURES", 5);
        },
        get lockMs(): number {
            return envInt("BFF_LOGIN_LOCK_MINUTES", 15) * 60_000;
        },
        /** Failed attempts per client IP within the window; 429 after that. */
        get ipMaxFailures(): number {
            return envInt("BFF_LOGIN_IP_MAX_FAILURES", 30);
        },
        get ipWindowMs(): number {
            return envInt("BFF_LOGIN_IP_WINDOW_MINUTES", 15) * 60_000;
        },
    },

    /**
     * Sets the core setting `frontend.ignore_web_version_mismatch` at startup.
     * Needed when the web bundle of this fork is served separately (e.g. by Caddy):
     * the core's compiled-in web SHA is upstream's and can never match the fork's bundle.
     */
    get ignoreWebVersionMismatch(): boolean {
        return env("BFF_IGNORE_WEB_VERSION_MISMATCH", "false") === "true";
    },

    /** Polling interval for "Tonie on box" (ADR 0002, decision 3); 0 = off. */
    get boxPollMs(): number {
        return envInt("BFF_BOX_POLL_MS", 5_000);
    },

    /** Maximum size of an image upload for custom_img. */
    get maxImageBytes(): number {
        return envInt("BFF_MAX_IMAGE_BYTES", 5 * 1024 * 1024);
    },

    /** Largest allowed edge length (pixels) for song and Tonie images. */
    get maxImagePixels(): number {
        return envInt("BFF_MAX_IMAGE_PIXELS", 4096);
    },
} as const;

export type Config = typeof config;
