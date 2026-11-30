/**
 * Co-owners of a tonie (shared tonies) - section in the edit dialog, admin only.
 *
 * Co-owners may do the same with the tonie as the primary owner (BFF schema v6).
 * Only tonies that have an owner can be shared. Nothing is written until `save()`
 * - after the owner editor, so that a newly set owner already applies.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Select, Typography } from "antd";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { reloadOwnerAssignments } from "../../bff/ownerAssignments";
import type { BffOwner } from "../../types/bffTypes";
import { useTeddyCloud } from "../../provider/TeddyCloudProvider";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import type { BffEditorHandle } from "./bffEditorTypes";

interface TonieSharesEditorProps {
    tonieUid: string;
    open: boolean;
    onDirtyChange?: (dirty: boolean) => void;
}

const same = (a: number[], b: number[]): boolean =>
    a.length === b.length && a.every((id) => b.includes(id));

export const TonieSharesEditor = forwardRef<BffEditorHandle, TonieSharesEditorProps>(
    ({ tonieUid, open, onDirtyChange }, ref) => {
        const { t } = useTranslation();
        const { addNotification } = useTeddyCloud();
        const [all, setAll] = useState<BffOwner[]>([]);
        const [primaryId, setPrimaryId] = useState<number | null>(null);
        const [initial, setInitial] = useState<number[]>([]);
        const [draft, setDraft] = useState<number[]>([]);

        const load = useCallback(async () => {
            try {
                const [owners, shares] = await Promise.all([
                    bffApi.listOwners(),
                    bffApi.getTonieShares(tonieUid),
                ]);
                const ids = shares.shares.map((owner) => owner.id);
                setAll(owners.owners);
                setPrimaryId(shares.owner?.id ?? null);
                setInitial(ids);
                setDraft(ids);
            } catch (err) {
                addNotification(
                    NotificationTypeEnum.Error,
                    t("bff.owners.errorTitle"),
                    err instanceof BffRequestError ? err.message : t("bff.errors.unknown"),
                    "bff",
                );
            }
        }, [tonieUid, addNotification, t]);

        useEffect(() => {
            if (open && tonieUid) void load();
        }, [open, tonieUid, load]);

        const dirty = !same(draft, initial);
        useEffect(() => {
            onDirtyChange?.(dirty);
        }, [dirty, onDirtyChange]);

        useImperativeHandle(
            ref,
            () => ({
                save: async () => {
                    if (!dirty) return;
                    const result = await bffApi.setTonieShares(tonieUid, draft);
                    const ids = result.shares.map((owner) => owner.id);
                    setInitial(ids);
                    setDraft(ids);
                    await reloadOwnerAssignments();
                },
            }),
            [dirty, draft, tonieUid],
        );

        const options = useMemo(
            () =>
                all
                    .filter((owner) => owner.id !== primaryId)
                    .map((owner) => ({ label: owner.name, value: owner.id })),
            [all, primaryId],
        );

        return (
            <>
                <Select
                    mode="multiple"
                    id="tonie-shares"
                    style={{ width: "100%" }}
                    placeholder={t("bff.shares.placeholder")}
                    value={draft}
                    options={options}
                    disabled={primaryId === null}
                    onChange={(values: number[]) => setDraft(values)}
                />
                <Typography.Text type="secondary" style={{ fontSize: "small" }}>
                    {primaryId === null ? t("bff.shares.needsOwner") : t("bff.shares.hint")}
                </Typography.Text>
            </>
        );
    },
);

TonieSharesEditor.displayName = "TonieSharesEditor";

export default TonieSharesEditor;
