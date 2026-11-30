/**
 * Image for a custom model: pick from the gallery or upload a new one.
 *
 * Works as a form control (value/onChange = `pic`). New files get a
 * unique name, so that an image with the same name from another model is
 * never overwritten.
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Image, Select, Space, Upload, message } from "antd";
import { UploadOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../../bff/bffApi";
import type { BffImage } from "../../../types/bffTypes";
import { MAX_IMAGE_BYTES } from "../catalog/CatalogImageField";

const ALLOWED = ["image/png", "image/jpeg", "image/gif", "image/webp"];

interface CustomImagePickerProps {
    value?: string;
    onChange?: (url: string) => void;
}

/** "My Image.PNG" -> "my-image-<time>.png" */
const uniqueName = (file: File): string => {
    const dot = file.name.lastIndexOf(".");
    const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : "";
    const base = (dot >= 0 ? file.name.slice(0, dot) : file.name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40);
    return `${base || "image"}-${Date.now().toString(36)}${ext}`;
};

export const CustomImagePicker = ({ value, onChange }: CustomImagePickerProps) => {
    const { t } = useTranslation();
    const [images, setImages] = useState<BffImage[]>([]);
    const [uploading, setUploading] = useState(false);

    useEffect(() => {
        bffApi
            .listImages()
            .then(({ images: list }) => setImages(list))
            // Without the list only the upload remains.
            .catch(() => setImages([]));
    }, []);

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
            const stored = await bffApi.uploadImage(file, uniqueName(file));
            setImages((list) => [...list, stored]);
            onChange?.(stored.url);
        } catch (err) {
            message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown"));
        } finally {
            setUploading(false);
        }
        // Reason: already uploaded - antd must not send a second request.
        return Upload.LIST_IGNORE;
    };

    return (
        <Space align="start" wrap>
            {value ? (
                <Image
                    src={value}
                    width={96}
                    height={96}
                    style={{ objectFit: "contain" }}
                    data-testid="custom-model-image"
                />
            ) : (
                <div style={{ width: 96, height: 96, border: "1px dashed #ccc" }} />
            )}
            <Space direction="vertical" size={4}>
                <Select
                    showSearch
                    allowClear
                    style={{ minWidth: 260 }}
                    placeholder={t("bff.customModels.pickImage")}
                    value={value || undefined}
                    onChange={(url?: string) => onChange?.(url ?? "")}
                    options={images.map((image) => ({ value: image.url, label: image.name }))}
                    id="custom-model-pic"
                />
                <Upload
                    accept={ALLOWED.join(",")}
                    showUploadList={false}
                    beforeUpload={beforeUpload}
                >
                    <Button
                        icon={<UploadOutlined />}
                        loading={uploading}
                        data-testid="custom-model-upload"
                    >
                        {t("bff.catalog.uploadImage")}
                    </Button>
                </Upload>
            </Space>
        </Space>
    );
};

export default CustomImagePicker;
