/**
 * Account menu in the header: who is logged in, change password, log out.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dropdown, Form, Input, Modal, message, type MenuProps } from "antd";
import { KeyOutlined, LogoutOutlined, TeamOutlined, UserOutlined } from "@ant-design/icons";
import { useNavigate } from "react-router-dom";

import { useBffAuth } from "../../../bff/BffAuthContext";
import { bffApi, BffRequestError } from "../../../bff/bffApi";

interface PasswordForm {
    currentPassword: string;
    newPassword: string;
    repeat: string;
}

export const UserMenu = () => {
    const { t } = useTranslation();
    const { authEnabled, user, isAdmin, logout } = useBffAuth();
    const navigate = useNavigate();
    const [passwordOpen, setPasswordOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [form] = Form.useForm<PasswordForm>();

    if (!authEnabled || user === null) return null;

    const items: MenuProps["items"] = [
        {
            key: "who",
            label: `${user.username} (${t(`bff.users.roles.${user.role}`)})`,
            disabled: true,
        },
        { type: "divider" },
        ...(isAdmin ? [{ key: "users", icon: <TeamOutlined />, label: t("bff.users.title") }] : []),
        { key: "password", icon: <KeyOutlined />, label: t("bff.auth.changePassword") },
        { key: "logout", icon: <LogoutOutlined />, label: t("bff.auth.logout") },
    ];

    const onClick: MenuProps["onClick"] = ({ key }) => {
        if (key === "users") navigate("/settings/users");
        if (key === "password") setPasswordOpen(true);
        if (key === "logout") void logout();
    };

    const changePassword = async () => {
        const values = await form.validateFields();
        setBusy(true);
        try {
            await bffApi.changePassword(values.currentPassword, values.newPassword);
            message.success(t("bff.auth.passwordChanged"));
            setPasswordOpen(false);
            form.resetFields();
        } catch (err) {
            message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown"));
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <Dropdown menu={{ items, onClick }} trigger={["click"]}>
                <Button
                    size="small"
                    icon={<UserOutlined />}
                    id="user-menu"
                    style={{ marginLeft: 8 }}
                >
                    {user.username}
                </Button>
            </Dropdown>
            <Modal
                open={passwordOpen}
                title={t("bff.auth.changePassword")}
                okText={t("bff.common.save")}
                cancelText={t("bff.common.cancel")}
                confirmLoading={busy}
                onOk={() => void changePassword()}
                onCancel={() => setPasswordOpen(false)}
                destroyOnHidden
            >
                <Form form={form} layout="vertical">
                    <Form.Item
                        name="currentPassword"
                        label={t("bff.auth.currentPassword")}
                        rules={[{ required: true }]}
                    >
                        <Input.Password autoComplete="current-password" />
                    </Form.Item>
                    <Form.Item
                        name="newPassword"
                        label={t("bff.auth.newPassword")}
                        rules={[{ required: true, min: 10, message: t("bff.auth.passwordPolicy") }]}
                    >
                        <Input.Password autoComplete="new-password" />
                    </Form.Item>
                    <Form.Item
                        name="repeat"
                        label={t("bff.auth.repeatPassword")}
                        dependencies={["newPassword"]}
                        rules={[
                            { required: true },
                            ({ getFieldValue }) => ({
                                validator: (_, value) =>
                                    value === getFieldValue("newPassword")
                                        ? Promise.resolve()
                                        : Promise.reject(new Error(t("bff.auth.passwordMismatch"))),
                            }),
                        ]}
                    >
                        <Input.Password autoComplete="new-password" />
                    </Form.Item>
                </Form>
            </Modal>
        </>
    );
};

export default UserMenu;
