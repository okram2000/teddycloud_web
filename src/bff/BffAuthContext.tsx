/**
 * Login state against the BFF (bff/docs/adr/0002-user-login-and-auto-assignment.md).
 *
 * If the BFF reports the `auth` capability, the UI is only usable after login:
 * until then BffAuthGate shows only the login page. Without the sidecar, or with
 * an older BFF version without login, everything behaves as before.
 */

import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useState,
    type ReactNode,
} from "react";

import { bffApi, bffBaseUrl, BFF_UNAUTHORIZED_EVENT } from "./bffApi";
import { useBff } from "./BffContext";
import type { BffUser } from "../types/bffTypes";
import { setBffUserStorageScope } from "../utils/storage/userStorage";

/** Event of the core API client (src/config/defaultApiConfig.ts) on a login 401. */
const CORE_AUTH_REQUIRED_EVENT = "teddycloud-auth-required";

interface AuthContextValue {
    /** true if the BFF requires login. */
    authEnabled: boolean;
    /** While true, it is still unknown whether anyone is logged in. */
    loading: boolean;
    user: BffUser | null;
    isAdmin: boolean;
    login: (username: string, password: string) => Promise<void>;
    logout: () => Promise<void>;
    /** Reloads the own account (e.g. after a change by the admin). */
    refresh: () => Promise<void>;
}

const BffAuthContext = createContext<AuthContextValue>({
    authEnabled: false,
    loading: false,
    user: null,
    isAdmin: true,
    login: async () => undefined,
    logout: async () => undefined,
    refresh: async () => undefined,
});

export const BffAuthProvider = ({ children }: { children: ReactNode }) => {
    const { info, loading: bffLoading } = useBff();
    const authEnabled = info?.features.auth === true;

    const [user, setUserState] = useState<BffUser | null>(null);

    // Reason: GUI settings (theme, language, filters) are kept per user (upstream userStorage).
    // The scope must switch before the UI below re-renders and reads them, so it is set here
    // synchronously rather than in an effect, which would run after the children's effects.
    const setUser = useCallback((next: BffUser | null) => {
        setBffUserStorageScope(next?.username ?? "");
        setUserState(next);
    }, []);

    const [checking, setChecking] = useState<boolean>(() => bffBaseUrl() !== "");

    const refresh = useCallback(async () => {
        try {
            setUser((await bffApi.me()).user);
        } catch {
            setUser(null);
        }
    }, [setUser]);

    useEffect(() => {
        if (bffLoading) return;
        if (!authEnabled) {
            setChecking(false);
            return;
        }
        setChecking(true);
        void refresh().finally(() => setChecking(false));
    }, [authEnabled, bffLoading, refresh]);

    // Session expired or logged out elsewhere -> back to the login page.
    useEffect(() => {
        const onUnauthorized = () => setUser(null);
        window.addEventListener(BFF_UNAUTHORIZED_EVENT, onUnauthorized);
        return () => window.removeEventListener(BFF_UNAUTHORIZED_EVENT, onUnauthorized);
    }, [setUser]);

    // Reason: behind the BFF, a core request without a valid BFF session is answered
    // with 401 by the forward_auth gate. The core API client reports that as
    // "teddycloud-auth-required" (meant for the core's own web login). Re-check the BFF
    // session then: if it is gone, show the BFF login page; if it is still valid, the
    // 401 came from the core itself and upstream's login handling applies unchanged.
    useEffect(() => {
        if (!authEnabled) return;
        const onCoreAuthRequired = () => void refresh();
        window.addEventListener(CORE_AUTH_REQUIRED_EVENT, onCoreAuthRequired);
        return () => window.removeEventListener(CORE_AUTH_REQUIRED_EVENT, onCoreAuthRequired);
    }, [authEnabled, refresh]);

    const login = useCallback(async (username: string, password: string) => {
        setUser((await bffApi.login(username, password)).user);
    }, [setUser]);

    const logout = useCallback(async () => {
        try {
            await bffApi.logout();
        } finally {
            setUser(null);
        }
    }, [setUser]);

    const value = useMemo<AuthContextValue>(
        () => ({
            authEnabled,
            loading: bffLoading || checking,
            user,
            // Reason: without the login capability there are no roles - so the
            // UI may do everything it was allowed to do before ADR 0002.
            isAdmin: !authEnabled || user?.role === "admin",
            login,
            logout,
            refresh,
        }),
        [authEnabled, bffLoading, checking, user, login, logout, refresh],
    );

    return <BffAuthContext.Provider value={value}>{children}</BffAuthContext.Provider>;
};

export const useBffAuth = (): AuthContextValue => useContext(BffAuthContext);
