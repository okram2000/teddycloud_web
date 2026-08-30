/**
 * Kategorien einer Figur bearbeiten - Abschnitt im Edit-Dialog.
 *
 * Neue Kategorien lassen sich direkt hier anlegen (Freitext im Select), der
 * Umweg ueber die Verwaltung soll zum schnellen Sortieren nicht noetig sein.
 * Geschrieben wird erst in `save()`, siehe bffEditorTypes.ts.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Select, Spin, Tag } from "antd";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import type { BffCategory } from "../../types/bffTypes";
import { useTeddyCloud } from "../../contexts/TeddyCloudContext";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import type { BffEditorHandle } from "./bffEditorTypes";

interface TonieCategoryEditorProps {
    /** RUID der Figur (16 Hex-Zeichen). */
    tonieUid: string;
    /** Sichtbarkeit des Dialogs - beim Oeffnen wird der Entwurf neu geladen. */
    open: boolean;
    /** Meldet, ob es ungespeicherte Aenderungen gibt (steuert den Speichern-Knopf). */
    onDirtyChange?: (dirty: boolean) => void;
}

/** Freitext im Select ist ein String, eine bestehende Kategorie eine id. */
type Draft = number | string;

const sameSet = (a: number[], b: number[]): boolean => {
    if (a.length !== b.length) return false;
    const sortedA = [...a].sort((x, y) => x - y);
    const sortedB = [...b].sort((x, y) => x - y);
    return sortedA.every((value, index) => value === sortedB[index]);
};

export const TonieCategoryEditor = forwardRef<BffEditorHandle, TonieCategoryEditorProps>(
    ({ tonieUid, open, onDirtyChange }, ref) => {
        const { t } = useTranslation();
        const { available } = useBff();
        const { addNotification } = useTeddyCloud();

        const [all, setAll] = useState<BffCategory[]>([]);
        const [initialIds, setInitialIds] = useState<number[]>([]);
        const [draft, setDraft] = useState<Draft[]>([]);
        const [loading, setLoading] = useState(true);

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
                const ids = mine.categories.map((category) => category.id);
                setAll(categories.categories);
                setInitialIds(ids);
                setDraft(ids);
            } catch (err) {
                notify(err);
            } finally {
                setLoading(false);
            }
        }, [tonieUid, notify]);

        useEffect(() => {
            if (!available || !tonieUid || !open) return;
            void reload();
        }, [available, tonieUid, open, reload]);

        const dirty = useMemo(() => {
            const neu = draft.filter((value) => typeof value === "string");
            if (neu.length > 0) return true;
            return !sameSet(draft as number[], initialIds);
        }, [draft, initialIds]);

        useEffect(() => {
            onDirtyChange?.(dirty);
        }, [dirty, onDirtyChange]);

        useImperativeHandle(
            ref,
            () => ({
                save: async () => {
                    if (!available || !tonieUid || !dirty) return;

                    const ids: number[] = [];
                    for (const value of draft) {
                        if (typeof value === "number") {
                            ids.push(value);
                            continue;
                        }
                        // Reason: den Namen erst gegen die bestehende Liste halten -
                        // sonst quittiert der BFF ein versehentliches Duplikat mit 409.
                        const bekannt = all.find(
                            (category) => category.name.toLowerCase() === value.trim().toLowerCase()
                        );
                        ids.push(bekannt ? bekannt.id : (await bffApi.createCategory(value.trim())).id);
                    }

                    const result = await bffApi.setCategoriesOfTonie(tonieUid, ids);
                    const gespeichert = result.categories.map((category) => category.id);
                    setInitialIds(gespeichert);
                    setDraft(gespeichert);
                    setAll((await bffApi.listCategories()).categories);
                },
            }),
            [available, tonieUid, dirty, draft, all]
        );

        const options = useMemo(() => all.map((category) => ({ label: category.name, value: category.id })), [all]);

        if (!available || !tonieUid) return null;

        return (
            <div>
                {loading ? (
                    <div style={{ padding: 8 }}>
                        <Spin size="small" />
                    </div>
                ) : (
                    <Select
                        mode="tags"
                        style={{ width: "100%" }}
                        placeholder={t("bff.categories.placeholder")}
                        value={draft}
                        options={options}
                        onChange={(values: Draft[]) => setDraft(values)}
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
    }
);

TonieCategoryEditor.displayName = "TonieCategoryEditor";

export default TonieCategoryEditor;
