import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { TonieCardProps } from "../../types/tonieTypes";

import BreadcrumbWrapper, { StyledContent, StyledLayout, StyledSider } from "../../components/common/StyledComponents";
import { ToniesList } from "../../components/tonies/tonieslist/ToniesList";
import { ToniesSubNav } from "../../components/tonies/ToniesSubNav";
import LoadingSpinner from "../../components/common/elements/LoadingSpinner";
import { TonieboxOverlaySelect } from "../../components/tonies/common/elements/TonieboxOverlaySelect";
import { useTonieboxContentOverlay } from "../../hooks/useTonieboxContentOverlay";
import { useTonies } from "../../hooks/useTonies";
import { TonieCategoryFilter } from "../../components/bff/TonieCategoryFilter";

export const ToniesPage = () => {
    const { t } = useTranslation();
    const { overlay, tonieBoxContentDirs, changeOverlay } = useTonieboxContentOverlay();

    const sortTonies = (a: TonieCardProps, b: TonieCardProps) => {
        if (a.tonieInfo.series < b.tonieInfo.series) return -1;
        if (a.tonieInfo.series > b.tonieInfo.series) return 1;

        if (a.tonieInfo.episode < b.tonieInfo.episode) return -1;
        if (a.tonieInfo.episode > b.tonieInfo.episode) return 1;

        return 0;
    };

    const { tonies, defaultLanguage, loading, setTonies } = useTonies({
        overlay: overlay ?? "",
        merged: false,
        sort: sortTonies,
        filter: "tag",
    });

    // Kategorie-Filter des BFF-Sidecars: null = kein Filter aktiv.
    const [categoryRuids, setCategoryRuids] = useState<string[] | null>(null);

    const visibleTonies = useMemo(() => {
        if (categoryRuids === null) return tonies;
        const erlaubt = new Set(categoryRuids.map((ruid) => ruid.toLowerCase()));
        return tonies.filter((tonie) => erlaubt.has((tonie.ruid || "").toLowerCase()));
    }, [tonies, categoryRuids]);

    const handleUpdate = (updatedTonieCard: TonieCardProps) => {
        setTonies((prevTonies) =>
            prevTonies.map((tonie) => (tonie.ruid === updatedTonieCard.ruid ? updatedTonieCard : tonie))
        );
    };

    return (
        <>
            <StyledSider>
                <ToniesSubNav />
            </StyledSider>
            <StyledLayout>
                <BreadcrumbWrapper
                    items={[
                        { title: <Link to="/">{t("home.navigationTitle")}</Link> },
                        { title: t("tonies.navigationTitle") },
                    ]}
                />
                <StyledContent>
                    <div
                        style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignContent: "center",
                            flexDirection: "row",
                            flexWrap: "wrap",
                            gap: 8,
                            alignItems: "center",
                        }}
                    >
                        <h1 style={{ width: "100px" }}>{t("tonies.title")}</h1>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                            <TonieCategoryFilter onFilterChange={setCategoryRuids} />
                            <TonieboxOverlaySelect
                                tonieBoxContentDirs={tonieBoxContentDirs}
                                overlay={overlay}
                                onChange={changeOverlay}
                                selectProps={{ size: "small", style: { maxWidth: 300 } }}
                            />
                        </div>
                    </div>
                    {loading ? (
                        <LoadingSpinner />
                    ) : (
                        <ToniesList
                            showFilter={true}
                            showPagination={true}
                            tonieCards={visibleTonies}
                            overlay={overlay}
                            readOnly={false}
                            defaultLanguage={defaultLanguage}
                            onToniesCardUpdate={handleUpdate}
                        />
                    )}
                </StyledContent>
            </StyledLayout>
        </>
    );
};
