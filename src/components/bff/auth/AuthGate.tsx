/**
 * Shows the UI only after login (ADR 0002).
 *
 * Reason: deliberately sits *in front of* the TeddyCloudProvider - it already
 * queries core endpoints on startup, which would only return 401 without a session.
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
