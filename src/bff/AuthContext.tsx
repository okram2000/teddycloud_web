/**
 * Login state against the BFF (ADR 0002 in the project root).
 *
 * If the BFF reports the `auth` capability, the UI is only usable after login:
 * until then AuthGate shows only the login page. Without the sidecar, or with
 * an older BFF version without login, everything behaves as before.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { bffApi, BFF_UNAUTHORIZED_EVENT } from "./bffApi";
import { useBff } from "./BffContext";
import type { BffUser } from "../types/bffTypes";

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

const AuthContext = createContext<AuthContextValue>({
    authEnabled: false,
    loading: false,
    user: null,
    isAdmin: true,
    login: async () => undefined,
    logout: async () => undefined,
    refresh: async () => undefined,
});

export const AuthProvider = ({ children }: { children: ReactNode }) => {
    const { info, loading: bffLoading } = useBff();
    const authEnabled = info?.features.auth === true;

    const [user, setUser] = useState<BffUser | null>(null);
    const [checking, setChecking] = useState<boolean>(true);

    const refresh = useCallback(async () => {
        try {
            setUser((await bffApi.me()).user);
        } catch {
            setUser(null);
        }
    }, []);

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
    }, []);

    const login = useCallback(async (username: string, password: string) => {
        setUser((await bffApi.login(username, password)).user);
    }, []);

    const logout = useCallback(async () => {
        try {
            await bffApi.logout();
        } finally {
            setUser(null);
        }
    }, []);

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
        [authEnabled, bffLoading, checking, user, login, logout, refresh]
    );

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextValue => useContext(AuthContext);
