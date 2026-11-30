/**
 * Gallery of uploaded images (custom_img/) with delete (admin only).
 *
 * An image still needed by a model or a reset backup cannot be deleted -
 * the BFF then answers 409 and names the users of the image.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
    Button,
    Card,
    Empty,
    Image,
    Popconfirm,
    Space,
    Tag,
    Tooltip,
    Typography,
    message,
} from "antd";
import { DeleteOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../../bff/bffApi";
import type { BffImage } from "../../../types/bffTypes";

interface CustomImagesGalleryProps {
    /** Changes when the model list has changed something - then reload. */
    reloadKey?: number;
}

const kb = (size: number): string => `${Math.max(1, Math.round(size / 1024))} KB`;

export const CustomImagesGallery = ({ reloadKey = 0 }: CustomImagesGalleryProps) => {
    const { t } = useTranslation();
    const [images, setImages] = useState<BffImage[]>([]);
    const [showUnused, setShowUnused] = useState(false);

    const load = useCallback(() => {
        bffApi
            .listImages()
            .then(({ images: list }) => setImages(list))
            .catch((err) =>
                message.error(
                    err instanceof BffRequestError ? err.message : t("bff.errors.unknown"),
                ),
            );
    }, [t]);

    useEffect(load, [load, reloadKey]);

    const remove = async (name: string) => {
        try {
            await bffApi.deleteImage(name);
            message.success(t("bff.modelGallery.imageDeleted"));
            load();
        } catch (err) {
            message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown"));
        }
    };

    const shown = showUnused ? images.filter((image) => (image.usedBy ?? []).length === 0) : images;

    return (
        <>
            <Space style={{ marginBottom: 12 }}>
                <Button
                    size="small"
                    type={showUnused ? "primary" : "default"}
                    onClick={() => setShowUnused((v) => !v)}
                >
                    {t("bff.modelGallery.onlyUnused")}
                </Button>
                <Typography.Text type="secondary">
                    {t("bff.modelGallery.imageCount", { count: images.length })}
                </Typography.Text>
            </Space>
            {shown.length === 0 ? (
                <Empty />
            ) : (
                <Space wrap size={12} data-testid="custom-images">
                    {shown.map((image) => {
                        const usedBy = image.usedBy ?? [];
                        return (
                            <Card
                                key={image.name}
                                size="small"
                                style={{ width: 168 }}
                                data-testid={`custom-image-${image.name}`}
                            >
                                <Image
                                    src={image.url}
                                    width={144}
                                    height={144}
                                    style={{ objectFit: "contain" }}
                                />
                                <Typography.Text
                                    ellipsis
                                    style={{ display: "block", maxWidth: 144 }}
                                    title={image.name}
                                >
                                    {image.name}
                                </Typography.Text>
                                <Space size={4} wrap>
                                    <Typography.Text type="secondary" style={{ fontSize: "small" }}>
                                        {kb(image.size)}
                                    </Typography.Text>
                                    {usedBy.length > 0 ? (
                                        <Tooltip title={usedBy.join(", ")}>
                                            <Tag color="blue">
                                                {t("bff.modelGallery.inUse", {
                                                    count: usedBy.length,
                                                })}
                                            </Tag>
                                        </Tooltip>
                                    ) : (
                                        <Popconfirm
                                            title={t("bff.modelGallery.imageDeleteConfirm")}
                                            okText={t("bff.common.yes")}
                                            cancelText={t("bff.common.no")}
                                            onConfirm={() => void remove(image.name)}
                                        >
                                            <Button
                                                size="small"
                                                danger
                                                icon={<DeleteOutlined />}
                                                aria-label={t("bff.common.delete")}
                                            />
                                        </Popconfirm>
                                    )}
                                </Space>
                            </Card>
                        );
                    })}
                </Space>
            )}
        </>
    );
};

export default CustomImagesGallery;
