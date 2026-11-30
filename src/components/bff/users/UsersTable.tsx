/**
 * User management for admins (ADR 0002): create, rename, reset password,
 * change role and permissions, deactivate, unlock, delete.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
    Button,
    Checkbox,
    Form,
    Input,
    Modal,
    Popconfirm,
    Select,
    Space,
    Switch,
    Table,
    Tag,
    Tooltip,
    message,
} from "antd";
import { DeleteOutlined, EditOutlined, PlusOutlined, UnlockOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../../bff/bffApi";
import { useBffAuth } from "../../../bff/BffAuthContext";
import type { BffOwner, BffUser } from "../../../types/bffTypes";

interface CreateForm {
    username: string;
    password: string;
    role: "admin" | "user";
    ownerId?: number;
    libraryWrite: boolean;
}

export const UsersTable = () => {
    const { t } = useTranslation();
    const { user: me, refresh } = useBffAuth();
    const [users, setUsers] = useState<BffUser[]>([]);
    const [owners, setOwners] = useState<BffOwner[]>([]);
    const [loading, setLoading] = useState(true);
    const [createOpen, setCreateOpen] = useState(false);
    const [editFor, setEditFor] = useState<BffUser | null>(null);
    const [createForm] = Form.useForm<CreateForm>();
    const [editForm] = Form.useForm<{ username: string; password?: string }>();

    const fail = useCallback(
        (err: unknown) =>
            message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown")),
        [t],
    );

    const reload = useCallback(async () => {
        setLoading(true);
        try {
            const [u, o] = await Promise.all([bffApi.listUsers(), bffApi.listOwners()]);
            setUsers(u.users);
            setOwners(o.owners);
        } catch (err) {
            fail(err);
        } finally {
            setLoading(false);
        }
    }, [fail]);

    useEffect(() => {
        void reload();
    }, [reload]);

    const update = async (target: BffUser, patch: Parameters<typeof bffApi.updateUser>[1]) => {
        try {
            await bffApi.updateUser(target.id, patch);
            await reload();
        } catch (err) {
            fail(err);
        }
    };

    const create = async () => {
        const values = await createForm.validateFields();
        try {
            await bffApi.createUser(values);
            message.success(t("bff.users.created", { name: values.username }));
            setCreateOpen(false);
            createForm.resetFields();
            await reload();
        } catch (err) {
            fail(err);
        }
    };

    const openEdit = (target: BffUser) => {
        editForm.setFieldsValue({ username: target.username, password: "" });
        setEditFor(target);
    };

    /** Only send changed fields; empty password = unchanged. */
    const saveEdit = async () => {
        if (editFor === null) return;
        const values = await editForm.validateFields();
        const username = values.username.trim();
        const patch: Parameters<typeof bffApi.updateUser>[1] = {};
        if (username !== editFor.username) patch.username = username;
        if (values.password) patch.password = values.password;
        if (Object.keys(patch).length === 0) {
            setEditFor(null);
            return;
        }
        try {
            await bffApi.updateUser(editFor.id, patch);
            message.success(
                t(patch.password ? "bff.users.savedWithPassword" : "bff.users.saved", {
                    name: username,
                }),
            );
            setEditFor(null);
            editForm.resetFields();
            // Reason: the user's own new name should show up in the user menu immediately.
            if (editFor.id === me?.id) await refresh();
            await reload();
        } catch (err) {
            fail(err);
        }
    };

    // Owners without an account - from before login existed, or e.g. a grandparent without access.
    const freeOwners = owners.filter(
        (owner) => owner.userId === null || owner.userId === undefined,
    );
    const isLocked = (target: BffUser) =>
        target.lockedUntil !== null && target.lockedUntil > new Date().toISOString();

    return (
        <>
            <Space style={{ marginBottom: 16 }}>
                <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={() => setCreateOpen(true)}
                    id="user-create"
                >
                    {t("bff.users.create")}
                </Button>
            </Space>
            <Table<BffUser>
                rowKey="id"
                size="small"
                loading={loading}
                dataSource={users}
                pagination={false}
                scroll={{ x: true }}
                columns={[
                    {
                        title: t("bff.auth.username"),
                        dataIndex: "username",
                        render: (_, row) => (
                            <Space>
                                {row.username}
                                {row.disabled && <Tag>{t("bff.users.disabled")}</Tag>}
                                {isLocked(row) && <Tag color="red">{t("bff.users.locked")}</Tag>}
                            </Space>
                        ),
                    },
                    {
                        title: t("bff.users.role"),
                        dataIndex: "role",
                        render: (_, row) => (
                            <Select
                                size="small"
                                value={row.role}
                                style={{ width: 130 }}
                                disabled={row.id === me?.id}
                                onChange={(role) => void update(row, { role })}
                                options={[
                                    { value: "user", label: t("bff.users.roles.user") },
                                    { value: "admin", label: t("bff.users.roles.admin") },
                                ]}
                            />
                        ),
                    },
                    {
                        title: t("bff.users.libraryWrite"),
                        dataIndex: "libraryWrite",
                        render: (_, row) => (
                            <Tooltip title={t("bff.users.libraryWriteHint")}>
                                <Switch
                                    size="small"
                                    checked={row.libraryWrite || row.role === "admin"}
                                    disabled={row.role === "admin"}
                                    onChange={(libraryWrite) => void update(row, { libraryWrite })}
                                />
                            </Tooltip>
                        ),
                    },
                    {
                        title: t("bff.users.active"),
                        dataIndex: "disabled",
                        render: (_, row) => (
                            <Switch
                                size="small"
                                checked={!row.disabled}
                                disabled={row.id === me?.id}
                                onChange={(active) => void update(row, { disabled: !active })}
                            />
                        ),
                    },
                    {
                        title: t("bff.users.lastLogin"),
                        dataIndex: "lastLoginAt",
                        render: (value: string | null) =>
                            value ? new Date(value).toLocaleString() : "–",
                    },
                    {
                        title: "",
                        key: "actions",
                        render: (_, row) => (
                            <Space>
                                <Tooltip title={t("bff.users.edit")}>
                                    <Button
                                        size="small"
                                        icon={<EditOutlined />}
                                        onClick={() => openEdit(row)}
                                        data-testid={`user-edit-${row.username}`}
                                    />
                                </Tooltip>
                                {isLocked(row) && (
                                    <Tooltip title={t("bff.users.unlock")}>
                                        <Button
                                            size="small"
                                            icon={<UnlockOutlined />}
                                            onClick={() => void update(row, { unlock: true })}
                                        />
                                    </Tooltip>
                                )}
                                {row.id !== me?.id && (
                                    <Popconfirm
                                        title={t("bff.users.confirmDelete", { name: row.username })}
                                        okText={t("bff.common.yes")}
                                        cancelText={t("bff.common.no")}
                                        onConfirm={async () => {
                                            try {
                                                await bffApi.deleteUser(row.id);
                                                await reload();
                                            } catch (err) {
                                                fail(err);
                                            }
                                        }}
                                    >
                                        <Button size="small" danger icon={<DeleteOutlined />} />
                                    </Popconfirm>
                                )}
                            </Space>
                        ),
                    },
                ]}
            />

            <Modal
                open={createOpen}
                title={t("bff.users.create")}
                okText={t("bff.common.save")}
                cancelText={t("bff.common.cancel")}
                onOk={() => void create()}
                onCancel={() => setCreateOpen(false)}
                destroyOnHidden
            >
                <Form<CreateForm>
                    form={createForm}
                    layout="vertical"
                    initialValues={{ role: "user", libraryWrite: false }}
                >
                    <Form.Item
                        name="username"
                        label={t("bff.auth.username")}
                        rules={[
                            {
                                required: true,
                                pattern: /^[\p{L}\p{N}._-]{2,32}$/u,
                                message: t("bff.users.usernameRule"),
                            },
                        ]}
                    >
                        <Input autoComplete="off" id="user-create-username" />
                    </Form.Item>
                    <Form.Item
                        name="password"
                        label={t("bff.auth.password")}
                        rules={[{ required: true, min: 10, message: t("bff.auth.passwordPolicy") }]}
                    >
                        <Input.Password autoComplete="new-password" id="user-create-password" />
                    </Form.Item>
                    <Form.Item name="role" label={t("bff.users.role")}>
                        <Select
                            options={[
                                { value: "user", label: t("bff.users.roles.user") },
                                { value: "admin", label: t("bff.users.roles.admin") },
                            ]}
                        />
                    </Form.Item>
                    <Form.Item
                        name="ownerId"
                        label={t("bff.users.linkOwner")}
                        extra={t("bff.users.linkOwnerHint")}
                    >
                        <Select
                            allowClear
                            placeholder={t("bff.users.newOwner")}
                            options={freeOwners.map((owner) => ({
                                value: owner.id,
                                label: `${owner.name} (${owner.tonieCount ?? 0})`,
                            }))}
                        />
                    </Form.Item>
                    <Form.Item name="libraryWrite" valuePropName="checked">
                        <Checkbox>{t("bff.users.libraryWriteHint")}</Checkbox>
                    </Form.Item>
                </Form>
            </Modal>

            <Modal
                open={editFor !== null}
                title={t("bff.users.editFor", { name: editFor?.username ?? "" })}
                okText={t("bff.common.save")}
                cancelText={t("bff.common.cancel")}
                onOk={() => void saveEdit()}
                onCancel={() => setEditFor(null)}
                forceRender
            >
                <Form form={editForm} layout="vertical">
                    <Form.Item
                        name="username"
                        label={t("bff.auth.username")}
                        rules={[
                            {
                                required: true,
                                pattern: /^[\p{L}\p{N}._-]{2,32}$/u,
                                message: t("bff.users.usernameRule"),
                            },
                        ]}
                    >
                        <Input autoComplete="off" id="user-edit-username" />
                    </Form.Item>
                    <Form.Item
                        name="password"
                        label={t("bff.users.newPasswordOptional")}
                        extra={t("bff.users.newPasswordHint")}
                        rules={[{ min: 10, message: t("bff.auth.passwordPolicy") }]}
                    >
                        <Input.Password autoComplete="new-password" id="user-edit-password" />
                    </Form.Item>
                </Form>
            </Modal>
        </>
    );
};

export default UsersTable;
