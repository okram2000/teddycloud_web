/**
 * Laufzeit-Konfiguration des BFF. Alles kommt aus der Umgebung, damit derselbe
 * Container-Build lokal (bun run dev) und im Compose-Stack laeuft.
 *
 * Die Pfad-Defaults sind die Container-Pfade aus docker/docker-compose.yml.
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
        throw new Error(`Umgebungsvariable ${key} ist keine Zahl: '${raw}'`);
    }
    return parsed;
};

export const config = {
    /** Version des BFF, wird von /health und /api/info ausgeliefert. */
    version: "0.2.0",

    port: envInt("BFF_PORT", 3001),

    /** Basis-URL des C-Cores fuer Delegation und Reload-Trigger. */
    get coreUrl(): string {
        return env("BFF_CORE_URL", "http://teddycloud:80").replace(/\/+$/, "");
    },

    /** Timeout fuer Core-Aufrufe. Der Core antwortet sonst nie. */
    get coreTimeoutMs(): number {
        return envInt("BFF_CORE_TIMEOUT_MS", 10_000);
    },

    /**
     * Obergrenze fuer durchgereichte Library-Uploads (ADR 0003); Standard 2 GiB.
     * Der Browser-Encoder schickt rohes PCM - eine Stunde sind rund 700 MB.
     */
    get maxUploadBytes(): number {
        return envInt("BFF_MAX_UPLOAD_BYTES", 2 * 1024 * 1024 * 1024);
    },

    /** Timeout fuer durchgereichte Uploads/Encodes (ADR 0003); Standard 30 min. */
    get uploadTimeoutMs(): number {
        return envInt("BFF_UPLOAD_TIMEOUT_MS", 30 * 60_000);
    },

    /**
     * Ownership-Pfade (ADR 0001, Leitplanke 1). Nur hier schreibt der BFF.
     *
     * Bewusst als Getter, nicht als eingefrorene Werte: Tests setzen die
     * Umgebungsvariablen auf ein temporaeres Verzeichnis, nachdem das Modul
     * schon geladen ist.
     */
    paths: {
        /** Heimat der SQLite-Datenbank und der Write-Backups. */
        get dataDir(): string {
            return env("BFF_DATA_DIR", "/data/bff");
        },
        /** data/config des Stacks - hier liegt tonies.custom.json. */
        get configDir(): string {
            return env("BFF_CONFIG_DIR", "/data/config");
        },
        /** data/www/custom_img des Stacks - Bilder eigener Modelle. */
        get customImgDir(): string {
            return env("BFF_CUSTOM_IMG_DIR", "/data/custom_img");
        },
    },

    /** CORS. Im Dev-Stack spricht der Browser BFF und Core direkt an. */
    get corsOrigin(): string {
        return env("BFF_CORS_ORIGIN", "*");
    },

    /* ---------- Login und Sessions (ADR 0002) ---------- */

    auth: {
        cookieName: "teddy_session",
        /** Secure-Flag am Cookie. Nur im Dev-Stack ohne TLS auf false setzen. */
        get cookieSecure(): boolean {
            return env("BFF_COOKIE_SECURE", "true") !== "false";
        },
        get sessionTtlMs(): number {
            return envInt("BFF_SESSION_TTL_HOURS", 24 * 30) * 3_600_000;
        },
        /** Falsche Passwoerter, ab denen ein Konto gesperrt wird. */
        get maxFailedLogins(): number {
            return envInt("BFF_LOGIN_MAX_FAILURES", 5);
        },
        get lockMs(): number {
            return envInt("BFF_LOGIN_LOCK_MINUTES", 15) * 60_000;
        },
        /** Fehlversuche je Client-IP im Fenster, danach 429. */
        get ipMaxFailures(): number {
            return envInt("BFF_LOGIN_IP_MAX_FAILURES", 30);
        },
        get ipWindowMs(): number {
            return envInt("BFF_LOGIN_IP_WINDOW_MINUTES", 15) * 60_000;
        },
    },

    /** Abfrageintervall fuer "Tonie auf Box" (ADR 0002, Entscheidung 3); 0 = aus. */
    get boxPollMs(): number {
        return envInt("BFF_BOX_POLL_MS", 5_000);
    },

    /** Maximale Groesse eines Bild-Uploads fuer custom_img. */
    get maxImageBytes(): number {
        return envInt("BFF_MAX_IMAGE_BYTES", 5 * 1024 * 1024);
    },

    /** Groesste erlaubte Kantenlaenge (Pixel) fuer Song- und Tonie-Bilder. */
    get maxImagePixels(): number {
        return envInt("BFF_MAX_IMAGE_PIXELS", 4096);
    },
} as const;

export type Config = typeof config;
