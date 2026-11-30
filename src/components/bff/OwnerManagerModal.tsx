/**
 * Owner management: create, rename, color, delete.
 *
 * Deleting also removes the assignments (ON DELETE CASCADE in the BFF); the tonies
 * themselves remain and no longer have an owner - hence the confirmation
 * showing the number of affected tonies.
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
import { DeleteOutlined, PlusOutlined, UserOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { reloadOwnerAssignments } from "../../bff/ownerAssignments";
import type { BffOwner } from "../../types/bffTypes";
import { useTeddyCloud } from "../../provider/TeddyCloudProvider";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";

const { Text } = Typography;

interface OwnerManagerModalProps {
    open: boolean;
    onClose: () => void;
    /** Called after every change so the filter can reload. */
    onChanged?: () => void;
}

export const OwnerManagerModal = ({ open, onClose, onChanged }: OwnerManagerModalProps) => {
    const { t } = useTranslation();
    const { addNotification } = useTeddyCloud();

    const [owners, setOwners] = useState<BffOwner[]>([]);
    const [loading, setLoading] = useState(false);
    const [newName, setNewName] = useState("");
    const [newColor, setNewColor] = useState<string>("#52c41a");
    const [busy, setBusy] = useState(false);

    const notify = useCallback(
        (err: unknown) => {
            const message = err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
            addNotification(NotificationTypeEnum.Error, t("bff.owners.errorTitle"), message, "bff");
        },
        [addNotification, t],
    );

    const reload = useCallback(async () => {
        setLoading(true);
        try {
            setOwners((await bffApi.listOwners()).owners);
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
        await reloadOwnerAssignments();
        onChanged?.();
    };

    const handleCreate = async () => {
        if (newName.trim() === "") return;
        setBusy(true);
        try {
            await bffApi.createOwner(newName.trim(), newColor);
            setNewName("");
            await afterChange();
        } catch (err) {
            notify(err);
        } finally {
            setBusy(false);
        }
    };

    const handleRename = async (owner: BffOwner, name: string) => {
        if (name.trim() === "" || name === owner.name) return;
        try {
            await bffApi.updateOwner(owner.id, { name: name.trim() });
            await afterChange();
        } catch (err) {
            notify(err);
        }
    };

    const handleRecolor = async (owner: BffOwner, color: string) => {
        try {
            await bffApi.updateOwner(owner.id, { color });
            await afterChange();
        } catch (err) {
            notify(err);
        }
    };

    const handleDelete = async (owner: BffOwner) => {
        try {
            await bffApi.deleteOwner(owner.id);
            await afterChange();
        } catch (err) {
            notify(err);
        }
    };

    return (
        <Modal
            title={t("bff.owners.manageTitle")}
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
                    placeholder={t("bff.owners.newPlaceholder")}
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
                    {t("bff.owners.create")}
                </Button>
            </Flex>

            {loading ? (
                <Spin />
            ) : (
                <List
                    size="small"
                    locale={{ emptyText: <Text type="secondary">{t("bff.owners.noneYet")}</Text> }}
                    dataSource={owners}
                    renderItem={(owner) => (
                        <List.Item
                            actions={[
                                <ColorPicker
                                    key="color"
                                    size="small"
                                    value={owner.color ?? "#52c41a"}
                                    onChangeComplete={(color) =>
                                        handleRecolor(owner, color.toHexString())
                                    }
                                />,
                                <Popconfirm
                                    key="delete"
                                    title={t("bff.owners.confirmDelete", {
                                        count: owner.tonieCount ?? 0,
                                    })}
                                    okText={t("bff.common.yes")}
                                    cancelText={t("bff.common.no")}
                                    onConfirm={() => handleDelete(owner)}
                                >
                                    <DeleteOutlined />
                                </Popconfirm>,
                            ]}
                        >
                            <Flex align="center" gap={8} style={{ width: "100%" }}>
                                <Tag color={owner.color ?? undefined} icon={<UserOutlined />}>
                                    {owner.name}
                                </Tag>
                                <Input
                                    size="small"
                                    defaultValue={owner.name}
                                    style={{ maxWidth: 200 }}
                                    onBlur={(event) => handleRename(owner, event.target.value)}
                                    onPressEnter={(event) =>
                                        handleRename(owner, event.currentTarget.value)
                                    }
                                />
                                <Text type="secondary" style={{ whiteSpace: "nowrap" }}>
                                    {t("bff.owners.assignedCount", {
                                        count: owner.tonieCount ?? 0,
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

export default OwnerManagerModal;
