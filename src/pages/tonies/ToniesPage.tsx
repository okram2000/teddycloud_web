import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

import { TonieCardProps } from "../../types/tonieTypes";
import { naturalCompare } from "../../utils/helper";

import BreadcrumbWrapper, {
    StyledContent,
    StyledLayout,
    StyledSider,
} from "../../components/common/StyledComponents";
import { ToniesList } from "../../components/tonies/tonieslist/ToniesList";
import { ToniesSubNav } from "../../components/tonies/ToniesSubNav";
import LoadingSpinner from "../../components/common/elements/LoadingSpinner";
import { TonieboxOverlaySelect } from "../../components/tonies/common/elements/TonieboxOverlaySelect";
import { useTonieboxContentOverlay } from "../../hooks/useTonieboxContentOverlay";
import { useTonies } from "../../hooks/useTonies";
import { TonieCategoryFilter } from "../../components/bff/TonieCategoryFilter";
import { TonieOwnerFilter } from "../../components/bff/TonieOwnerFilter";

export const ToniesPage = () => {
    const { t } = useTranslation();
    const { overlay, tonieBoxContentDirs, changeOverlay } = useTonieboxContentOverlay();

    const sortTonies = (a: TonieCardProps, b: TonieCardProps) => {
        const bySeries = naturalCompare(a.tonieInfo.series || "", b.tonieInfo.series || "");
        if (bySeries !== 0) return bySeries;
        return naturalCompare(a.tonieInfo.episode || "", b.tonieInfo.episode || "");
    };

    const { tonies, defaultLanguage, loading, setTonies } = useTonies({
        overlay: overlay ?? "",
        merged: false,
        sort: sortTonies,
        filter: "tag",
    });

    // BFF sidecar filters: null = the respective filter is not active.
    // Selection (id) and result (ruids) live here, so that a reset
    // clears both at once - the selects are merely the display.
    const [categoryId, setCategoryId] = useState<number | undefined>(undefined);
    const [ownerId, setOwnerId] = useState<number | undefined>(undefined);
    const [categoryRuids, setCategoryRuids] = useState<string[] | null>(null);
    const [ownerRuids, setOwnerRuids] = useState<string[] | null>(null);

    const bffFiltersActive = categoryId !== undefined || ownerId !== undefined;

    /**
     * Reason: the reset comes from the list's filter panel, so that there is
     * exactly *one* way back to the full list. The ruids are reset as well,
     * not just the selection - otherwise the list would stay restricted
     * until the next render of the selects.
     */
    const resetBffFilters = useCallback(() => {
        setCategoryId(undefined);
        setOwnerId(undefined);
        setCategoryRuids(null);
        setOwnerRuids(null);
    }, []);

    const visibleTonies = useMemo(() => {
        // Reason: both filters together are an AND ("Alice's audio plays"),
        // hence intersection instead of union.
        const filter = [categoryRuids, ownerRuids].filter(
            (ruidList): ruidList is string[] => ruidList !== null,
        );
        if (filter.length === 0) return tonies;

        const allowedSets = filter.map(
            (ruidList) => new Set(ruidList.map((ruid) => ruid.toLowerCase())),
        );
        return tonies.filter((tonie) => {
            const ruid = (tonie.ruid || "").toLowerCase();
            return allowedSets.every((allowedSet) => allowedSet.has(ruid));
        });
    }, [tonies, categoryRuids, ownerRuids]);

    const handleUpdate = (updatedTonieCard: TonieCardProps) => {
        setTonies((prevTonies) =>
            prevTonies.map((tonie) =>
                tonie.ruid === updatedTonieCard.ruid ? updatedTonieCard : tonie,
            ),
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
                        <div
                            style={{
                                display: "flex",
                                gap: 8,
                                alignItems: "center",
                                flexWrap: "wrap",
                            }}
                        >
                            <TonieOwnerFilter
                                selectedOwnerId={ownerId}
                                onSelectOwner={setOwnerId}
                                onFilterChange={setOwnerRuids}
                            />
                            <TonieCategoryFilter
                                selectedCategoryId={categoryId}
                                onSelectCategory={setCategoryId}
                                onFilterChange={setCategoryRuids}
                            />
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
                            externalFiltersActive={bffFiltersActive}
                            onResetExternalFilters={resetBffFilters}
                        />
                    )}
                </StyledContent>
            </StyledLayout>
        </>
    );
};
