import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Alert } from "antd";

import BreadcrumbWrapper, { StyledContent, StyledLayout, StyledSider } from "../../components/common/StyledComponents";
import { SettingsSubNav } from "../../components/settings/SettingsSubNav";
import { UsersTable } from "../../components/bff/users/UsersTable";
import { useAuth } from "../../bff/AuthContext";

/** Benutzerverwaltung (ADR 0002) - nur fuer Admins. */
export const UsersPage = () => {
    const { t } = useTranslation();
    const { authEnabled, isAdmin } = useAuth();

    return (
        <>
            <StyledSider>
                <SettingsSubNav />
            </StyledSider>
            <StyledLayout>
                <BreadcrumbWrapper
                    items={[
                        { title: <Link to="/">{t("home.navigationTitle")}</Link> },
                        { title: <Link to="/settings">{t("settings.navigationTitle")}</Link> },
                        { title: t("bff.users.title") },
                    ]}
                />
                <StyledContent>
                    <h1>{t("bff.users.title")}</h1>
                    {authEnabled && isAdmin ? (
                        <UsersTable />
                    ) : (
                        <Alert type="warning" showIcon message={t("bff.users.adminOnly")} />
                    )}
                </StyledContent>
            </StyledLayout>
        </>
    );
};

export default UsersPage;
