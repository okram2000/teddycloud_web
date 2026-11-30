/**
 * Notes on a tonie - display only, for the info/detail view.
 *
 * The data lives in the BFF sidecar, not in the C core; without a running
 * sidecar the component renders nothing. Writing only happens in the edit
 * dialog (components/bff/TonieNotesEditor.tsx).
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Flex, List, Spin, Typography } from "antd";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import type { BffNote } from "../../types/bffTypes";
import { useTeddyCloud } from "../../provider/TeddyCloudProvider";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";

const { Text } = Typography;

interface TonieNotesProps {
    /** RUID of the tonie (16 hex characters). */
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
        [addNotification, t],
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
