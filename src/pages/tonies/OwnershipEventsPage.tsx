import { useCallback } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Alert } from "antd";

import BreadcrumbWrapper, {
    StyledContent,
    StyledLayout,
    StyledSider,
} from "../../components/common/StyledComponents";
import { ToniesSubNav } from "../../components/tonies/ToniesSubNav";
import { OwnershipEventsList } from "../../components/bff/OwnershipEventsList";
import { useBff } from "../../bff/BffContext";
import { useTonies } from "../../hooks/useTonies";

/** Assignment notifications (ADR 0002) - a separate menu item under "Tonies". */
export const OwnershipEventsPage = () => {
    const { t } = useTranslation();
    const { info } = useBff();
    const { tonies } = useTonies({ overlay: "", merged: false, filter: "tag" });

    const tonieName = useCallback(
        (ruid: string) => {
            const tonie = tonies.find(
                (candidate) => (candidate.ruid || "").toLowerCase() === ruid.toLowerCase(),
            );
            if (!tonie) return undefined;
            return (
                [tonie.tonieInfo.series, tonie.tonieInfo.episode].filter(Boolean).join(" – ") ||
                undefined
            );
        },
        [tonies],
    );

    return (
        <>
            <StyledSider>
                <ToniesSubNav />
            </StyledSider>
            <StyledLayout>
                <BreadcrumbWrapper
                    items={[
                        { title: <Link to="/">{t("home.navigationTitle")}</Link> },
                        { title: <Link to="/tonies">{t("tonies.navigationTitle")}</Link> },
                        { title: t("bff.hints.navigationTitle") },
                    ]}
                />
                <StyledContent>
                    <h1>{t("bff.hints.navigationTitle")}</h1>
                    <Alert
                        type="info"
                        showIcon
                        title={t("bff.hints.intro")}
                        style={{ marginBottom: 16 }}
                    />
                    {info?.features.boxes === true ? (
                        <OwnershipEventsList tonieName={tonieName} />
                    ) : (
                        <Alert type="warning" showIcon title={t("bff.hints.unavailable")} />
                    )}
                </StyledContent>
            </StyledLayout>
        </>
    );
};

export default OwnershipEventsPage;
