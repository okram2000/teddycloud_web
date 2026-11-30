import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Alert, Divider } from "antd";

import BreadcrumbWrapper, {
    StyledContent,
    StyledLayout,
    StyledSider,
} from "../../components/common/StyledComponents";
import { ToniesSubNav } from "../../components/tonies/ToniesSubNav";
import { CustomModelsTable } from "../../components/bff/custommodels/CustomModelsTable";
import { CustomImagesGallery } from "../../components/bff/custommodels/CustomImagesGallery";
import { useBffAuth } from "../../bff/BffAuthContext";

/** Model gallery: custom models and images - admin only, the catalog applies to everyone. */
export const ModelGalleryPage = () => {
    const { t } = useTranslation();
    const { isAdmin } = useBffAuth();
    const [reloadKey, setReloadKey] = useState(0);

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
                        { title: t("bff.modelGallery.navigationTitle") },
                    ]}
                />
                <StyledContent>
                    <h1>{t("bff.modelGallery.navigationTitle")}</h1>
                    {isAdmin ? (
                        <>
                            <Alert
                                type="info"
                                showIcon
                                title={t("bff.modelGallery.intro")}
                                style={{ marginBottom: 16 }}
                            />
                            <CustomModelsTable onChanged={() => setReloadKey((key) => key + 1)} />
                            <Divider orientation="horizontal" titlePlacement="left">
                                {t("bff.modelGallery.images")}
                            </Divider>
                            <CustomImagesGallery reloadKey={reloadKey} />
                        </>
                    ) : (
                        <Alert type="warning" showIcon title={t("bff.modelGallery.adminOnly")} />
                    )}
                </StyledContent>
            </StyledLayout>
        </>
    );
};

export default ModelGalleryPage;
