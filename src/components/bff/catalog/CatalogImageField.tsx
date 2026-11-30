/**
 * Image field for song and tonie images (catalog overrides).
 *
 * Uploads immediately but only passes the URL to the form - the image is
 * applied only on save. The BFF stores every file under a new name,
 * so a replaced image is kept.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Image, Space, Typography, Upload, message } from "antd";
import { UploadOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../../bff/bffApi";

/** Mirrors the BFF's validation for quick feedback - the BFF remains authoritative. */
const ALLOWED = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

interface CatalogImageFieldProps {
    /** "song-<hash>" or "tonie-<ruid>" - file name prefix in the BFF. */
    target: string;
    /** Currently selected image (URL); empty = none. */
    value?: string;
    /** Image that applies without changes (official catalog), for comparison. */
    fallback?: string;
    onChange?: (url: string) => void;
}

export const CatalogImageField = ({
    target,
    value,
    fallback,
    onChange,
}: CatalogImageFieldProps) => {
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
        // Reason: already uploaded - antd must not send a second request.
        return Upload.LIST_IGNORE;
    };

    const shown = value || fallback;
    return (
        <Space align="start" wrap>
            {shown ? (
                <Image
                    src={shown}
                    width={96}
                    height={96}
                    style={{ objectFit: "contain" }}
                    data-testid="catalog-image"
                />
            ) : (
                <div style={{ width: 96, height: 96, border: "1px dashed #ccc" }} />
            )}
            <Space direction="vertical" size={4}>
                <Upload
                    accept={ALLOWED.join(",")}
                    showUploadList={false}
                    beforeUpload={beforeUpload}
                >
                    <Button
                        icon={<UploadOutlined />}
                        loading={uploading}
                        data-testid="catalog-image-upload"
                    >
                        {value && value !== fallback
                            ? t("bff.catalog.replaceImage")
                            : t("bff.catalog.uploadImage")}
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
