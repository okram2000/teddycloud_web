/**
 * Hinweise zur automatischen Zuordnung (ADR 0002): "Tonie X wurde Anna
 * zugeordnet", "Tonie von Ben stand auf Box von Anna". Offen, bis jemand der
 * Beteiligten (oder ein Admin) sie bestaetigt.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, Space } from "antd";

import { bffApi } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import type { BffOwnershipEvent } from "../../types/bffTypes";

export interface OwnershipHintsHandle {
    reload: () => void;
}

/** Anzeigename einer Figur, wenn die Uebersicht ihn kennt; sonst die RUID. */
type TonieName = (ruid: string) => string | undefined;

export const OwnershipHints = forwardRef<OwnershipHintsHandle, { tonieName?: TonieName }>(
    ({ tonieName }, ref) => {
        const { t } = useTranslation();
        const { info } = useBff();
        const [events, setEvents] = useState<BffOwnershipEvent[]>([]);
        const enabled = info?.features.boxes === true;

        const reload = useCallback(() => {
            if (!enabled) return;
            bffApi
                .listOwnershipEvents(true)
                .then((res) => setEvents(res.events))
                // Hinweise sind Beiwerk - ohne sie bleibt die Seite benutzbar.
                .catch(() => setEvents([]));
        }, [enabled]);

        useImperativeHandle(ref, () => ({ reload }), [reload]);

        useEffect(() => {
            reload();
            // Reason: der BFF prueft die Boxen alle paar Sekunden; ohne eigenes
            // Nachladen saehe man einen frisch zugeordneten Tonie erst nach F5.
            const timer = window.setInterval(reload, 15_000);
            return () => window.clearInterval(timer);
        }, [reload]);

        if (!enabled || events.length === 0) return null;

        const text = (event: BffOwnershipEvent): string => {
            const tonie = tonieName?.(event.tonieUid) ?? event.tonieUid;
            const vars = {
                tonie,
                tonieOwner: event.tonieOwnerName ?? "?",
                boxOwner: event.boxOwnerName ?? "?",
                box: event.boxId ?? "",
                count: event.occurrences,
            };
            if (event.kind === "auto_assigned") return t("bff.hints.autoAssigned", vars);
            if (event.kind === "reassigned") return t("bff.hints.reassigned", vars);
            return event.occurrences > 1 ? t("bff.hints.foreignRepeated", vars) : t("bff.hints.foreign", vars);
        };

        const acknowledge = async (id: number) => {
            try {
                await bffApi.acknowledgeOwnershipEvent(id);
            } finally {
                reload();
            }
        };

        return (
            <Space direction="vertical" style={{ width: "100%", margin: "8px 0" }} data-testid="ownership-hints">
                {events.map((event) => (
                    <Alert
                        key={event.id}
                        type={event.kind === "foreign_tonie" ? "warning" : "info"}
                        showIcon
                        message={text(event)}
                        description={new Date(event.lastAt).toLocaleString()}
                        action={
                            <Button size="small" onClick={() => void acknowledge(event.id)}>
                                {t("bff.hints.acknowledge")}
                            </Button>
                        }
                    />
                ))}
            </Space>
        );
    }
);

OwnershipHints.displayName = "OwnershipHints";

export default OwnershipHints;
