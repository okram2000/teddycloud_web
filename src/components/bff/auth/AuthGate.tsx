/**
 * Zeigt die Oberflaeche erst nach dem Login (ADR 0002).
 *
 * Reason: steht bewusst *vor* dem TeddyCloudProvider - der fragt beim Start
 * schon Core-Endpunkte ab, die ohne Session nur 401 liefern wuerden.
 */

import type { ReactNode } from "react";

import { useAuth } from "../../../bff/AuthContext";
import LoadingSpinner from "../../common/elements/LoadingSpinner";
import { LoginPage } from "./LoginPage";

export const AuthGate = ({ children }: { children: ReactNode }) => {
    const { authEnabled, loading, user } = useAuth();

    if (loading) return <LoadingSpinner />;
    if (authEnabled && user === null) return <LoginPage />;
    return <>{children}</>;
};

export default AuthGate;
