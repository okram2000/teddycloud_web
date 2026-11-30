/**
 * Login page (ADR 0002). Shown by BffAuthGate instead of the whole UI
 * as long as nobody is logged in.
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, Card, Form, Input, Typography } from "antd";
import { LockOutlined, UserOutlined } from "@ant-design/icons";

import { useBffAuth } from "../../../bff/BffAuthContext";
import logoImg from "../../../assets/logo.png";
import { BffRequestError } from "../../../bff/bffApi";

const { Title } = Typography;

interface LoginForm {
    username: string;
    password: string;
}

export const BffLoginPage = () => {
    const { t } = useTranslation();
    const { login } = useBffAuth();
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const submit = async (values: LoginForm) => {
        setBusy(true);
        setError(null);
        try {
            await login(values.username.trim(), values.password);
        } catch (err) {
            const slug = err instanceof BffRequestError ? err.slug : "unknown";
            const known = ["invalid_credentials", "account_locked", "rate_limited", "unreachable"];
            setError(t(`bff.auth.errors.${known.includes(slug) ? slug : "unknown"}`));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            style={{
                minHeight: "100vh",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 16,
            }}
        >
            <Card style={{ width: "100%", maxWidth: 380 }}>
                <div style={{ textAlign: "center", marginBottom: 16 }}>
                    <img src={logoImg} alt="" style={{ height: 56 }} />
                    <Title level={3} style={{ marginTop: 8 }}>
                        {t("bff.auth.loginTitle")}
                    </Title>
                </div>
                {error && (
                    <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} />
                )}
                <Form<LoginForm>
                    layout="vertical"
                    onFinish={submit}
                    requiredMark={false}
                    data-testid="login-form"
                >
                    <Form.Item
                        name="username"
                        label={t("bff.auth.username")}
                        rules={[{ required: true, message: t("bff.auth.usernameRequired") }]}
                    >
                        <Input
                            prefix={<UserOutlined />}
                            autoComplete="username"
                            autoFocus
                            id="login-username"
                        />
                    </Form.Item>
                    <Form.Item
                        name="password"
                        label={t("bff.auth.password")}
                        rules={[{ required: true, message: t("bff.auth.passwordRequired") }]}
                    >
                        <Input.Password
                            prefix={<LockOutlined />}
                            autoComplete="current-password"
                            id="login-password"
                        />
                    </Form.Item>
                    <Button type="primary" htmlType="submit" block loading={busy} id="login-submit">
                        {t("bff.auth.login")}
                    </Button>
                </Form>
            </Card>
        </div>
    );
};

export default BffLoginPage;
