/**
 * Replace a tonie's image or reset it to the original (admin only).
 *
 * Follows the contract of the edit dialog editors (bffEditorTypes.ts):
 * draft is local, nothing is written until save(). The image applies to all
 * tonies of the same model.
 */

import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Space, Tag, Typography } from "antd";
import { UndoOutlined } from "@ant-design/icons";

import { bffApi } from "../../../bff/bffApi";
import type { BffEditorHandle } from "../bffEditorTypes";
import { CatalogImageField } from "./CatalogImageField";

interface TonieImageEditorProps {
    tonieUid: string;
    open: boolean;
    /** Image the card currently shows. */
    currentPicture?: string;
    /** User: the image applies only to this tag, not to the whole model. */
    perTag?: boolean;
    onDirtyChange?: (dirty: boolean) => void;
}

export const TonieImageEditor = forwardRef<BffEditorHandle, TonieImageEditorProps>(
    ({ tonieUid, open, currentPicture, perTag = false, onDirtyChange }, ref) => {
        const { t } = useTranslation();
        const [draft, setDraft] = useState<string>("");
        const [resetRequested, setResetRequested] = useState(false);
        const [hasOverride, setHasOverride] = useState(false);

        useEffect(() => {
            if (!open) return;
            setDraft("");
            setResetRequested(false);
            bffApi
                .getTonieCatalog(tonieUid)
                .then((res) => setHasOverride(res.override !== null))
                // Without a BFF response simply offer no "Reset".
                .catch(() => setHasOverride(false));
        }, [open, tonieUid]);

        useEffect(() => {
            onDirtyChange?.(draft !== "" || resetRequested);
        }, [draft, resetRequested, onDirtyChange]);

        useImperativeHandle(
            ref,
            () => ({
                save: async () => {
                    if (resetRequested) await bffApi.resetTonieCatalog(tonieUid);
                    else if (draft !== "") await bffApi.saveTonieCatalog(tonieUid, { pic: draft });
                    setDraft("");
                    setResetRequested(false);
                },
            }),
            [draft, resetRequested, tonieUid],
        );

        return (
            <Space direction="vertical" style={{ width: "100%" }}>
                <CatalogImageField
                    target={`tonie-${tonieUid}`}
                    value={resetRequested ? "" : draft}
                    fallback={currentPicture}
                    onChange={(url) => {
                        setDraft(url);
                        setResetRequested(false);
                    }}
                />
                <Space wrap>
                    {draft !== "" && <Tag color="blue">{t("bff.catalog.pendingImage")}</Tag>}
                    {hasOverride && !resetRequested && (
                        <Button
                            size="small"
                            icon={<UndoOutlined />}
                            onClick={() => setResetRequested(true)}
                            data-testid="tonie-image-reset"
                        >
                            {t("bff.catalog.resetImage")}
                        </Button>
                    )}
                    {resetRequested && <Tag color="orange">{t("bff.catalog.pendingReset")}</Tag>}
                </Space>
                <Typography.Text type="secondary" style={{ fontSize: "small" }}>
                    {t(perTag ? "bff.catalog.tonieHintOwn" : "bff.catalog.tonieHint")}
                </Typography.Text>
            </Space>
        );
    },
);

TonieImageEditor.displayName = "TonieImageEditor";

export default TonieImageEditor;
