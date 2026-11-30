import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Alert } from "antd";

import BreadcrumbWrapper, {
    StyledContent,
    StyledLayout,
    StyledSider,
} from "../../components/common/StyledComponents";
import { SettingsSubNav } from "../../components/settings/SettingsSubNav";
import { UsersTable } from "../../components/bff/users/UsersTable";
import { useBffAuth } from "../../bff/BffAuthContext";

/** User management (ADR 0002) - admins only. */
export const UsersPage = () => {
    const { t } = useTranslation();
    const { authEnabled, isAdmin } = useBffAuth();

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
                        <Alert type="warning" showIcon title={t("bff.users.adminOnly")} />
                    )}
                </StyledContent>
            </StyledLayout>
        </>
    );
};

export default UsersPage;
