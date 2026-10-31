/**
 * Bild einer Figur ersetzen oder auf das Original zuruecksetzen (nur Admin).
 *
 * Haelt sich an den Vertrag der Edit-Dialog-Editoren (bffEditorTypes.ts):
 * Entwurf lokal, geschrieben wird erst bei save(). Das Bild gilt fuer alle
 * Figuren desselben Modells.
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
    /** Bild, das die Karte gerade zeigt. */
    currentPicture?: string;
    /** Benutzer: das Bild gilt nur fuer diesen Tag, nicht fuer das ganze Modell. */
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
                // Ohne BFF-Antwort einfach kein "Zuruecksetzen" anbieten.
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
            [draft, resetRequested, tonieUid]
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
                        <Button size="small" icon={<UndoOutlined />} onClick={() => setResetRequested(true)} data-testid="tonie-image-reset">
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
    }
);

TonieImageEditor.displayName = "TonieImageEditor";

export default TonieImageEditor;
