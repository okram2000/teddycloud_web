/**
 * Kategorien einer Figur als Chips, mit Auswahl zum Aendern.
 *
 * Neue Kategorien lassen sich direkt hier anlegen (Freitext im Select) - der
 * Umweg ueber die Verwaltung soll nicht noetig sein, um schnell zu sortieren.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Select, Spin, Tag, Typography } from "antd";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import type { BffCategory } from "../../types/bffTypes";
import { useTeddyCloud } from "../../contexts/TeddyCloudContext";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";

const { Text } = Typography;

interface TonieCategoryChipsProps {
    tonieUid: string;
    readOnly?: boolean;
    /** Wird nach jeder Aenderung gerufen, damit Filterlisten neu laden koennen. */
    onChanged?: () => void;
}

export const TonieCategoryChips = ({ tonieUid, readOnly = false, onChanged }: TonieCategoryChipsProps) => {
    const { t } = useTranslation();
    const { available } = useBff();
    const { addNotification } = useTeddyCloud();

    const [all, setAll] = useState<BffCategory[]>([]);
    const [assigned, setAssigned] = useState<BffCategory[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

    const notify = useCallback(
        (err: unknown) => {
            const message = err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
            addNotification(NotificationTypeEnum.Error, t("bff.categories.errorTitle"), message, "bff");
        },
        [addNotification, t]
    );

    const reload = useCallback(async () => {
        setLoading(true);
        try {
            const [categories, mine] = await Promise.all([
                bffApi.listCategories(),
                bffApi.listCategoriesOfTonie(tonieUid),
            ]);
            setAll(categories.categories);
            setAssigned(mine.categories);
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

    const options = useMemo(
        () => all.map((category) => ({ label: category.name, value: category.id })),
        [all]
    );

    if (!available || !tonieUid) return null;

    const handleChange = async (ids: number[]) => {
        setSaving(true);
        try {
            const result = await bffApi.setCategoriesOfTonie(tonieUid, ids);
            setAssigned(result.categories);
            onChanged?.();
        } catch (err) {
            notify(err);
        } finally {
            setSaving(false);
        }
    };

    /** Freitext im Select: erst Kategorie anlegen, dann zuordnen. */
    const handleCreate = async (name: string) => {
        setSaving(true);
        try {
            const created = await bffApi.createCategory(name);
            const ids = [...assigned.map((category) => category.id), created.id];
            const result = await bffApi.setCategoriesOfTonie(tonieUid, ids);
            setAll((await bffApi.listCategories()).categories);
            setAssigned(result.categories);
            onChanged?.();
        } catch (err) {
            notify(err);
        } finally {
            setSaving(false);
        }
    };

    if (readOnly) {
        return (
            <div style={{ marginTop: 16 }}>
                <strong>{t("bff.categories.title")}</strong>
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
            </div>
        );
    }

    return (
        <div style={{ marginTop: 16 }}>
            <strong>{t("bff.categories.title")}</strong>
            {loading ? (
                <div style={{ padding: 8 }}>
                    <Spin size="small" />
                </div>
            ) : (
                <Select
                    mode="tags"
                    style={{ width: "100%", marginTop: 4 }}
                    placeholder={t("bff.categories.placeholder")}
                    loading={saving}
                    value={assigned.map((category) => category.id)}
                    options={options}
                    // Reason: mode="tags" liefert bei Freitext einen String statt
                    // einer id - genau daran erkennen wir "neu anlegen".
                    onChange={(values: (number | string)[]) => {
                        const neu = values.find((value) => typeof value === "string") as string | undefined;
                        if (neu !== undefined) {
                            void handleCreate(neu);
                            return;
                        }
                        void handleChange(values as number[]);
                    }}
                    tagRender={({ label, value, closable, onClose }) => {
                        const category = all.find((candidate) => candidate.id === value);
                        return (
                            <Tag
                                color={category?.color ?? undefined}
                                closable={closable}
                                onClose={onClose}
                                style={{ marginInlineEnd: 4 }}
                            >
                                {label}
                            </Tag>
                        );
                    }}
                />
            )}
        </div>
    );
};

export default TonieCategoryChips;
