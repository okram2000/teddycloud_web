/**
 * Bildfeld fuer Song- und Tonie-Bilder (Katalog-Overrides).
 *
 * Laedt sofort hoch, liefert aber nur die URL an das Formular - uebernommen wird
 * das Bild erst beim Speichern. Der BFF legt jede Datei unter neuem Namen ab,
 * ein ersetztes Bild bleibt also erhalten.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Image, Space, Typography, Upload, message } from "antd";
import { UploadOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../../bff/bffApi";

/** Spiegelt die Pruefung im BFF fuer schnelle Rueckmeldung - massgeblich bleibt der BFF. */
const ALLOWED = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

interface CatalogImageFieldProps {
    /** "song-<hash>" oder "tonie-<ruid>" - Praefix des Dateinamens im BFF. */
    target: string;
    /** Aktuell gewaehltes Bild (URL); leer = keines. */
    value?: string;
    /** Bild, das ohne Aenderung gilt (offizieller Katalog), als Vergleich. */
    fallback?: string;
    onChange?: (url: string) => void;
}

export const CatalogImageField = ({ target, value, fallback, onChange }: CatalogImageFieldProps) => {
    const { t } = useTranslation();
    const [uploading, setUploading] = useState(false);

    const beforeUpload = async (file: File) => {
        if (!ALLOWED.includes(file.type)) {
            message.error(t("bff.catalog.imageType"));
            return Upload.LIST_IGNORE;
        }
        if (file.size > MAX_IMAGE_BYTES) {
            message.error(t("bff.catalog.imageTooLarge"));
            return Upload.LIST_IGNORE;
        }
        setUploading(true);
        try {
            const stored = await bffApi.uploadCatalogImage(file, target);
            onChange?.(stored.url);
        } catch (err) {
            message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown"));
        } finally {
            setUploading(false);
        }
        // Reason: hochgeladen ist schon - antd soll keinen zweiten Request schicken.
        return Upload.LIST_IGNORE;
    };

    const shown = value || fallback;
    return (
        <Space align="start" wrap>
            {shown ? (
                <Image src={shown} width={96} height={96} style={{ objectFit: "contain" }} data-testid="catalog-image" />
            ) : (
                <div style={{ width: 96, height: 96, border: "1px dashed #ccc" }} />
            )}
            <Space direction="vertical" size={4}>
                <Upload accept={ALLOWED.join(",")} showUploadList={false} beforeUpload={beforeUpload}>
                    <Button icon={<UploadOutlined />} loading={uploading} data-testid="catalog-image-upload">
                        {value && value !== fallback ? t("bff.catalog.replaceImage") : t("bff.catalog.uploadImage")}
                    </Button>
                </Upload>
                <Typography.Text type="secondary" style={{ fontSize: "small" }}>
                    {t("bff.catalog.imageHint")}
                </Typography.Text>
            </Space>
        </Space>
    );
};

export default CatalogImageField;
