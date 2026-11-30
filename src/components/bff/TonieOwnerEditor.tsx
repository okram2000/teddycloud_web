/**
 * Assign the owner of a tonie - section in the edit dialog.
 *
 * Exactly one owner per tonie (maxCount 1); "belongs to nobody" remains a
 * valid state: clear the field. As with categories, new owners can be
 * created right here via free text - the same interaction, just limited
 * to one entry. Nothing is written until `save()`, see
 * bffEditorTypes.ts.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Select, Spin, Tag } from "antd";
import { UserOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import { reloadOwnerAssignments } from "../../bff/ownerAssignments";
import type { BffOwner } from "../../types/bffTypes";
import { useTeddyCloud } from "../../provider/TeddyCloudProvider";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import type { BffEditorHandle } from "./bffEditorTypes";

interface TonieOwnerEditorProps {
    /** RUID of the tonie (16 hex characters). */
    tonieUid: string;
    /** Visibility of the dialog - the draft is reloaded when it opens. */
    open: boolean;
    /** Reports whether there are unsaved changes (controls the save button). */
    onDirtyChange?: (dirty: boolean) => void;
}

/** id of an existing owner, or free text for a new one. */
type Draft = number | string;

export const TonieOwnerEditor = forwardRef<BffEditorHandle, TonieOwnerEditorProps>(
    ({ tonieUid, open, onDirtyChange }, ref) => {
        const { t } = useTranslation();
        const { available } = useBff();
        const { addNotification } = useTeddyCloud();

        const [all, setAll] = useState<BffOwner[]>([]);
        const [initialId, setInitialId] = useState<number | null>(null);
        const [draft, setDraft] = useState<Draft[]>([]);
        const [loading, setLoading] = useState(true);

        const notify = useCallback(
            (err: unknown) => {
                const message =
                    err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
                addNotification(
                    NotificationTypeEnum.Error,
                    t("bff.owners.errorTitle"),
                    message,
                    "bff",
                );
            },
            [addNotification, t],
        );

        const reload = useCallback(async () => {
            setLoading(true);
            try {
                const [owners, mine] = await Promise.all([
                    bffApi.listOwners(),
                    bffApi.getOwnerOfTonie(tonieUid),
                ]);
                setAll(owners.owners);
                setInitialId(mine.owner?.id ?? null);
                setDraft(mine.owner === null ? [] : [mine.owner.id]);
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
            const selected = draft[0];
            if (typeof selected === "string") return selected.trim() !== "";
            return (selected ?? null) !== initialId;
        }, [draft, initialId]);

        useEffect(() => {
            onDirtyChange?.(dirty);
        }, [dirty, onDirtyChange]);

        useImperativeHandle(
            ref,
            () => ({
                save: async () => {
                    if (!available || !tonieUid || !dirty) return;

                    const selected = draft[0];
                    let ownerId: number | null = null;
                    if (typeof selected === "number") {
                        ownerId = selected;
                    } else if (typeof selected === "string" && selected.trim() !== "") {
                        // Reason: check the name against the existing list first -
                        // otherwise the BFF answers a duplicate with 409.
                        const existingOwner = all.find(
                            (owner) => owner.name.toLowerCase() === selected.trim().toLowerCase(),
                        );
                        ownerId = existingOwner
                            ? existingOwner.id
                            : (await bffApi.createOwner(selected.trim())).id;
                    }

                    const result = await bffApi.setOwnerOfTonie(tonieUid, ownerId);
                    setInitialId(result.owner?.id ?? null);
                    setDraft(result.owner === null ? [] : [result.owner.id]);
                    setAll((await bffApi.listOwners()).owners);
                    // Reason: the overview cards show the owner from the shared
                    // cache - it would otherwise know nothing about the change.
                    await reloadOwnerAssignments();
                },
            }),
            [available, tonieUid, dirty, draft, all],
        );

        const options = useMemo(
            () => all.map((owner) => ({ label: owner.name, value: owner.id })),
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
                        maxCount={1}
                        style={{ width: "100%" }}
                        placeholder={t("bff.owners.placeholder")}
                        value={draft}
                        options={options}
                        onChange={(values: Draft[]) => setDraft(values)}
                        tagRender={({ label, value, closable, onClose }) => {
                            const owner = all.find((candidate) => candidate.id === value);
                            return (
                                <Tag
                                    color={owner?.color ?? undefined}
                                    icon={<UserOutlined />}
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

TonieOwnerEditor.displayName = "TonieOwnerEditor";

export default TonieOwnerEditor;
