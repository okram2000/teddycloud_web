/**
 * Anmeldestatus gegenueber dem BFF (ADR 0002 im Projekt-Root).
 *
 * Meldet der BFF die Faehigkeit `auth`, ist die Oberflaeche erst nach dem Login
 * nutzbar: AuthGate zeigt bis dahin nur die Login-Seite. Ohne Sidecar oder mit
 * einer aelteren BFF-Version ohne Login bleibt alles wie vorher.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { bffApi, BFF_UNAUTHORIZED_EVENT } from "./bffApi";
import { useBff } from "./BffContext";
import type { BffUser } from "../types/bffTypes";

interface AuthContextValue {
    /** true, wenn der BFF Login verlangt. */
    authEnabled: boolean;
    /** Solange true, ist noch unklar, ob jemand angemeldet ist. */
    loading: boolean;
    user: BffUser | null;
    isAdmin: boolean;
    login: (username: string, password: string) => Promise<void>;
    logout: () => Promise<void>;
    /** Liest das eigene Konto neu (z. B. nach einer Aenderung durch den Admin). */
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

    // Session abgelaufen oder anderswo abgemeldet -> zurueck zur Login-Seite.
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
            // Reason: ohne Login-Faehigkeit gibt es keine Rollen - dann darf
            // die Oberflaeche alles, was sie vor ADR 0002 auch durfte.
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
