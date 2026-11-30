/**
 * Display name of a tonie - section in the edit dialog (owner and admin).
 *
 * Independent of the model; empty = the model name applies. Draft is local,
 * nothing is written until save() (contract in bffEditorTypes.ts).
 */

import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input, Typography } from "antd";

import { bffApi } from "../../bff/bffApi";
import { reloadTonieNames } from "../../bff/tonieNames";
import type { BffEditorHandle } from "./bffEditorTypes";

interface TonieNameEditorProps {
    tonieUid: string;
    open: boolean;
    /** Model name - placeholder and fallback. */
    modelName?: string;
    onDirtyChange?: (dirty: boolean) => void;
}

export const TonieNameEditor = forwardRef<BffEditorHandle, TonieNameEditorProps>(
    ({ tonieUid, open, modelName, onDirtyChange }, ref) => {
        const { t } = useTranslation();
        const [saved, setSaved] = useState("");
        const [draft, setDraft] = useState("");

        useEffect(() => {
            if (!open) return;
            bffApi
                .listTonieNames()
                .then(({ names }) => {
                    const name =
                        names.find(
                            (entry) => entry.tonieUid.toLowerCase() === tonieUid.toLowerCase(),
                        )?.name ?? "";
                    setSaved(name);
                    setDraft(name);
                })
                // Without a BFF response just start empty; saving reports the error.
                .catch(() => {
                    setSaved("");
                    setDraft("");
                });
        }, [open, tonieUid]);

        useEffect(() => {
            onDirtyChange?.(draft.trim() !== saved);
        }, [draft, saved, onDirtyChange]);

        useImperativeHandle(
            ref,
            () => ({
                save: async () => {
                    if (draft.trim() === saved) return;
                    const result = await bffApi.setTonieName(tonieUid, draft.trim());
                    setSaved(result.name ?? "");
                    setDraft(result.name ?? "");
                    await reloadTonieNames();
                },
            }),
            [draft, saved, tonieUid],
        );

        return (
            <>
                <Input
                    id="tonie-name"
                    value={draft}
                    maxLength={80}
                    allowClear
                    placeholder={modelName || t("bff.names.placeholder")}
                    onChange={(event) => setDraft(event.target.value)}
                />
                <Typography.Text type="secondary" style={{ fontSize: "small" }}>
                    {t("bff.names.hint")}
                </Typography.Text>
            </>
        );
    },
);

TonieNameEditor.displayName = "TonieNameEditor";

export default TonieNameEditor;
