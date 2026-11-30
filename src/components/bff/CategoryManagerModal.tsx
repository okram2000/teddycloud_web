/**
 * Category management: create, rename, color, delete.
 *
 * Deleting also removes all assignments (ON DELETE CASCADE in the BFF) - hence
 * the confirmation showing the number of affected tonies.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
    Button,
    ColorPicker,
    Flex,
    Input,
    List,
    Modal,
    Popconfirm,
    Spin,
    Tag,
    Typography,
} from "antd";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import type { BffCategory } from "../../types/bffTypes";
import { useTeddyCloud } from "../../provider/TeddyCloudProvider";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";

const { Text } = Typography;

interface CategoryManagerModalProps {
    open: boolean;
    onClose: () => void;
    /** Called after every change so the filter can reload. */
    onChanged?: () => void;
}

export const CategoryManagerModal = ({ open, onClose, onChanged }: CategoryManagerModalProps) => {
    const { t } = useTranslation();
    const { addNotification } = useTeddyCloud();

    const [categories, setCategories] = useState<BffCategory[]>([]);
    const [loading, setLoading] = useState(false);
    const [newName, setNewName] = useState("");
    const [newColor, setNewColor] = useState<string>("#1677ff");
    const [busy, setBusy] = useState(false);

    const notify = useCallback(
        (err: unknown) => {
            const message = err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
            addNotification(
                NotificationTypeEnum.Error,
                t("bff.categories.errorTitle"),
                message,
                "bff",
            );
        },
        [addNotification, t],
    );

    const reload = useCallback(async () => {
        setLoading(true);
        try {
            setCategories((await bffApi.listCategories()).categories);
        } catch (err) {
            notify(err);
        } finally {
            setLoading(false);
        }
    }, [notify]);

    useEffect(() => {
        if (open) void reload();
    }, [open, reload]);

    const afterChange = async () => {
        await reload();
        onChanged?.();
    };

    const handleCreate = async () => {
        if (newName.trim() === "") return;
        setBusy(true);
        try {
            await bffApi.createCategory(newName.trim(), newColor);
            setNewName("");
            await afterChange();
        } catch (err) {
            notify(err);
        } finally {
            setBusy(false);
        }
    };

    const handleRename = async (category: BffCategory, name: string) => {
        if (name.trim() === "" || name === category.name) return;
        try {
            await bffApi.updateCategory(category.id, { name: name.trim() });
            await afterChange();
        } catch (err) {
            notify(err);
        }
    };

    const handleRecolor = async (category: BffCategory, color: string) => {
        try {
            await bffApi.updateCategory(category.id, { color });
            await afterChange();
        } catch (err) {
            notify(err);
        }
    };

    const handleDelete = async (category: BffCategory) => {
        try {
            await bffApi.deleteCategory(category.id);
            await afterChange();
        } catch (err) {
            notify(err);
        }
    };

    return (
        <Modal
            title={t("bff.categories.manageTitle")}
            open={open}
            onCancel={onClose}
            footer={
                <Button type="primary" onClick={onClose}>
                    {t("bff.common.close")}
                </Button>
            }
        >
            <Flex gap={8} style={{ marginBottom: 16 }}>
                <Input
                    value={newName}
                    placeholder={t("bff.categories.newPlaceholder")}
                    onChange={(event) => setNewName(event.target.value)}
                    onPressEnter={handleCreate}
                />
                <ColorPicker
                    value={newColor}
                    onChangeComplete={(color) => setNewColor(color.toHexString())}
                />
                <Button
                    icon={<PlusOutlined />}
                    loading={busy}
                    disabled={newName.trim() === ""}
                    onClick={handleCreate}
                >
                    {t("bff.categories.create")}
                </Button>
            </Flex>

            {loading ? (
                <Spin />
            ) : (
                <List
                    size="small"
                    locale={{
                        emptyText: <Text type="secondary">{t("bff.categories.noneYet")}</Text>,
                    }}
                    dataSource={categories}
                    renderItem={(category) => (
                        <List.Item
                            actions={[
                                <ColorPicker
                                    key="color"
                                    size="small"
                                    value={category.color ?? "#1677ff"}
                                    onChangeComplete={(color) =>
                                        handleRecolor(category, color.toHexString())
                                    }
                                />,
                                <Popconfirm
                                    key="delete"
                                    title={t("bff.categories.confirmDelete", {
                                        count: category.tonieCount ?? 0,
                                    })}
                                    okText={t("bff.common.yes")}
                                    cancelText={t("bff.common.no")}
                                    onConfirm={() => handleDelete(category)}
                                >
                                    <DeleteOutlined />
                                </Popconfirm>,
                            ]}
                        >
                            <Flex align="center" gap={8} style={{ width: "100%" }}>
                                <Tag color={category.color ?? undefined}>{category.name}</Tag>
                                <Input
                                    size="small"
                                    defaultValue={category.name}
                                    style={{ maxWidth: 200 }}
                                    onBlur={(event) => handleRename(category, event.target.value)}
                                    onPressEnter={(event) =>
                                        handleRename(category, event.currentTarget.value)
                                    }
                                />
                                <Text type="secondary" style={{ whiteSpace: "nowrap" }}>
                                    {t("bff.categories.assignedCount", {
                                        count: category.tonieCount ?? 0,
                                    })}
                                </Text>
                            </Flex>
                        </List.Item>
                    )}
                />
            )}
        </Modal>
    );
};

export default CategoryManagerModal;
