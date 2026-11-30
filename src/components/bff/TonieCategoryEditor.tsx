/**
 * Edit the categories of a tonie - section in the edit dialog.
 *
 * New categories can be created right here (free text in the select); a
 * detour via the management dialog should not be needed for quick sorting.
 * Nothing is written until `save()`, see bffEditorTypes.ts.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Select, Spin, Tag } from "antd";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import type { BffCategory } from "../../types/bffTypes";
import { useTeddyCloud } from "../../provider/TeddyCloudProvider";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import type { BffEditorHandle } from "./bffEditorTypes";

interface TonieCategoryEditorProps {
    /** RUID of the tonie (16 hex characters). */
    tonieUid: string;
    /** Visibility of the dialog - the draft is reloaded when it opens. */
    open: boolean;
    /** Reports whether there are unsaved changes (controls the save button). */
    onDirtyChange?: (dirty: boolean) => void;
}

/** Free text in the select is a string, an existing category is an id. */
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
                const message =
                    err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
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
            const newNames = draft.filter((value) => typeof value === "string");
            if (newNames.length > 0) return true;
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
                        // Reason: check the name against the existing list first -
                        // otherwise the BFF answers an accidental duplicate with 409.
                        const existingCategory = all.find(
                            (category) =>
                                category.name.toLowerCase() === value.trim().toLowerCase(),
                        );
                        ids.push(
                            existingCategory
                                ? existingCategory.id
                                : (await bffApi.createCategory(value.trim())).id,
                        );
                    }

                    const result = await bffApi.setCategoriesOfTonie(tonieUid, ids);
                    const savedIds = result.categories.map((category) => category.id);
                    setInitialIds(savedIds);
                    setDraft(savedIds);
                    setAll((await bffApi.listCategories()).categories);
                },
            }),
            [available, tonieUid, dirty, draft, all],
        );

        const options = useMemo(
            () => all.map((category) => ({ label: category.name, value: category.id })),
            [all],
        );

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
    },
);

TonieCategoryEditor.displayName = "TonieCategoryEditor";

export default TonieCategoryEditor;
