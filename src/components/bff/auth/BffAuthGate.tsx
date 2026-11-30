/**
 * Shows the UI only after login (ADR 0002).
 *
 * Reason: deliberately sits *in front of* the TeddyCloudProvider - it already
 * queries core endpoints on startup, which would only return 401 without a session.
 */

import type { ReactNode } from "react";

import { useBffAuth } from "../../../bff/BffAuthContext";
import LoadingSpinner from "../../common/elements/LoadingSpinner";
import { BffLoginPage } from "./BffLoginPage";

export const BffAuthGate = ({ children }: { children: ReactNode }) => {
    const { authEnabled, loading, user } = useBffAuth();

    if (loading) return <LoadingSpinner />;
    if (authEnabled && user === null) return <BffLoginPage />;
    return <>{children}</>;
};

export default BffAuthGate;
