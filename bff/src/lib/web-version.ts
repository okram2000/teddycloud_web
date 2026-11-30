/**
 * Optional: switch off the web UI's version check in the core.
 *
 * The upstream core compiles in the git SHA of upstream's web UI. A bundle of this
 * fork that is served separately (Caddy, see bff/examples) always has a different
 * SHA, so the UI would show "The GUI is not in the expected state". The core has a
 * setting for exactly this case; with BFF_IGNORE_WEB_VERSION_MISMATCH=true the BFF
 * sets it at startup, so no manual step is needed.
 */

import { config } from "../config.ts";
import { coreClient } from "./core-client.ts";

export const WEB_VERSION_SETTING = "frontend.ignore_web_version_mismatch";

/**
 * Sets the setting once; retries while the core is not reachable yet.
 *
 * @param retries How many further attempts after a failure.
 * @param delayMs Pause between attempts.
 * @returns true when the core accepted the setting.
 */
export const applyWebVersionPolicy = async (retries = 30, delayMs = 10_000): Promise<boolean> => {
    if (!config.ignoreWebVersionMismatch) return false;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            await coreClient.setGlobalSetting(WEB_VERSION_SETTING, "true");
            console.log(`[bff] Core setting ${WEB_VERSION_SETTING} = true`);
            return true;
        } catch (error) {
            if (attempt === retries) {
                console.error(`[bff] Could not set ${WEB_VERSION_SETTING}: ${(error as Error).message}`);
                return false;
            }
            await Bun.sleep(delayMs);
        }
    }
    return false;
};
