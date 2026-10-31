/**
 * YAML fuer einen Beitrag an tonies-json herunterladen (Roadmap #7, nur Admin).
 *
 * Fragt die Artikelnummer ab (vorbelegt mit dem Modell des Katalogtreffers) und
 * laedt <artikel>.yaml herunter - die Datei gehoert upstream nach yaml/.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, Popover, Space, Typography, message } from "antd";
import { DownloadOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../../bff/bffApi";

interface ContribYamlButtonProps {
    audioId: number | string;
    hash: string;
    /** Nutzlastgroesse aus tafHeader.size (Datei minus 4096 Byte). */
    size?: number;
    tracks: number;
    /** Vorschlag fuer die Artikelnummer. */
    model?: string;
}

const download = (fileName: string, text: string) => {
    const url = URL.createObjectURL(new Blob([text], { type: "application/yaml" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
};

export const ContribYamlButton = ({ audioId, hash, size, tracks, model }: ContribYamlButtonProps) => {
    const { t } = useTranslation();
    const [article, setArticle] = useState(model && !model.startsWith("bff-") ? model : "");
    const [busy, setBusy] = useState(false);

    const run = async () => {
        setBusy(true);
        try {
            const result = await bffApi.contribYaml({
                article: article.trim(),
                audioId: String(audioId),
                hash,
                size: size ?? 0,
                tracks: Math.max(1, tracks),
            });
            download(result.fileName, result.yaml);
        } catch (err) {
            message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown"));
        } finally {
            setBusy(false);
        }
    };

    const content = (
        <Space direction="vertical" style={{ maxWidth: 320 }}>
            <Typography.Text type="secondary" style={{ fontSize: "small" }}>
                {t("bff.catalog.contrib.hint")}
            </Typography.Text>
            <Space.Compact style={{ width: "100%" }}>
                <Input
                    id="contrib-article"
                    placeholder={t("bff.catalog.contrib.article")}
                    value={article}
                    onChange={(e) => setArticle(e.target.value)}
                    onPressEnter={() => void run()}
                />
                <Button
                    type="primary"
                    icon={<DownloadOutlined />}
                    loading={busy}
                    disabled={article.trim() === "" || !size}
                    onClick={() => void run()}
                    data-testid="contrib-download"
                />
            </Space.Compact>
        </Space>
    );

    return (
        <Popover trigger="click" title={t("bff.catalog.contrib.title")} content={content}>
            <Button icon={<DownloadOutlined />} data-testid="contrib-yaml">
                {t("bff.catalog.contrib.button")}
            </Button>
        </Popover>
    );
};

export default ContribYamlButton;
