/**
 * Notizen an einer Figur - reine Anzeige fuer die Info-/Detailansicht.
 *
 * Die Daten liegen im BFF-Sidecar, nicht im C-Core; ohne laufenden Sidecar
 * rendert die Komponente nichts. Geschrieben wird nur im Edit-Dialog
 * (components/bff/TonieNotesEditor.tsx).
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Flex, List, Spin, Typography } from "antd";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import type { BffNote } from "../../types/bffTypes";
import { useTeddyCloud } from "../../contexts/TeddyCloudContext";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";

const { Text } = Typography;

interface TonieNotesProps {
    /** RUID der Figur (16 Hex-Zeichen). */
    tonieUid: string;
}

export const TonieNotes = ({ tonieUid }: TonieNotesProps) => {
    const { t } = useTranslation();
    const { available } = useBff();
    const { addNotification } = useTeddyCloud();

    const [notes, setNotes] = useState<BffNote[]>([]);
    const [loading, setLoading] = useState(true);

    const notify = useCallback(
        (err: unknown) => {
            const message = err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
            addNotification(NotificationTypeEnum.Error, t("bff.notes.errorTitle"), message, "bff");
        },
        [addNotification, t]
    );

    const reload = useCallback(async () => {
        setLoading(true);
        try {
            setNotes((await bffApi.listNotes(tonieUid)).notes);
        } catch (err) {
            notify(err);
        } finally {
            setLoading(false);
        }
    }, [tonieUid, notify]);

    useEffect(() => {
        if (!available || !tonieUid) return;
        void reload();
    }, [available, tonieUid, reload]);

    if (!available || !tonieUid) return null;

    return (
        <div style={{ marginTop: 16 }}>
            <strong>{t("bff.notes.title")}</strong>
            {loading ? (
                <div style={{ padding: 8 }}>
                    <Spin size="small" />
                </div>
            ) : (
                <List
                    size="small"
                    locale={{ emptyText: <Text type="secondary">{t("bff.notes.empty")}</Text> }}
                    dataSource={notes}
                    renderItem={(note) => (
                        <List.Item>
                            <Flex vertical style={{ width: "100%" }}>
                                <Text style={{ whiteSpace: "pre-wrap" }}>{note.body}</Text>
                                <Text type="secondary" style={{ fontSize: 12 }}>
                                    {new Date(note.updatedAt).toLocaleString()}
                                </Text>
                            </Flex>
                        </List.Item>
                    )}
                />
            )}
        </div>
    );
};

export default TonieNotes;
