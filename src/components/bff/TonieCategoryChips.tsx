/**
 * Categories of a tonie - display only, for the info/detail view.
 *
 * Editing happens exclusively in the tonie's edit dialog
 * (components/bff/TonieCategoryEditor.tsx). This separation is deliberate: the
 * info view is also opened where there is no edit dialog at all
 * (file browser, player footer), and should show the same everywhere.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Spin, Tag, Typography } from "antd";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import type { BffCategory } from "../../types/bffTypes";
import { useTeddyCloud } from "../../provider/TeddyCloudProvider";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";

const { Text } = Typography;

interface TonieCategoryChipsProps {
    /** RUID of the tonie (16 hex characters). */
    tonieUid: string;
}

export const TonieCategoryChips = ({ tonieUid }: TonieCategoryChipsProps) => {
    const { t } = useTranslation();
    const { available } = useBff();
    const { addNotification } = useTeddyCloud();

    const [assigned, setAssigned] = useState<BffCategory[]>([]);
    const [loading, setLoading] = useState(true);

    const notify = useCallback(
        (err: unknown) => {
            const message = err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
            addNotification(
                NotificationTypeEnum.Error,
                t("bff.categories.errorTitle"),
                message,
                "bff",
            );
        },
        [addNotification, t],
    );

    const reload = useCallback(async () => {
        setLoading(true);
        try {
            setAssigned((await bffApi.listCategoriesOfTonie(tonieUid)).categories);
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
            <strong>{t("bff.categories.title")}</strong>
            {loading ? (
                <div style={{ padding: 8 }}>
                    <Spin size="small" />
                </div>
            ) : (
                <div style={{ marginTop: 4 }}>
                    {assigned.length === 0 ? (
                        <Text type="secondary">{t("bff.categories.empty")}</Text>
                    ) : (
                        assigned.map((category) => (
                            <Tag key={category.id} color={category.color ?? undefined}>
                                {category.name}
                            </Tag>
                        ))
                    )}
                </div>
            )}
        </div>
    );
};

export default TonieCategoryChips;
