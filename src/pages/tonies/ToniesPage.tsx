import { useCallback, useMemo, useRef, useState } from "react";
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
import { TonieOwnerFilter } from "../../components/bff/TonieOwnerFilter";
import { OwnershipHints, type OwnershipHintsHandle } from "../../components/bff/OwnershipHints";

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

    // Filter des BFF-Sidecars: null = der jeweilige Filter ist nicht aktiv.
    // Auswahl (id) und Ergebnis (ruids) liegen hier, damit ein Zuruecksetzen
    // beides zugleich loswird - die Selects sind darauf nur die Anzeige.
    const [categoryId, setCategoryId] = useState<number | undefined>(undefined);
    const [ownerId, setOwnerId] = useState<number | undefined>(undefined);
    const [categoryRuids, setCategoryRuids] = useState<string[] | null>(null);
    const [ownerRuids, setOwnerRuids] = useState<string[] | null>(null);

    const bffFiltersActive = categoryId !== undefined || ownerId !== undefined;

    /**
     * Reason: das Zuruecksetzen kommt aus dem Filterpanel der Liste, damit es
     * genau *einen* Weg zurueck zur vollen Liste gibt. Die ruids werden mit
     * zurueckgesetzt und nicht nur die Auswahl - sonst bliebe die Liste bis
     * zum naechsten Render der Selects eingeschraenkt.
     */
    const resetBffFilters = useCallback(() => {
        setCategoryId(undefined);
        setOwnerId(undefined);
        setCategoryRuids(null);
        setOwnerRuids(null);
    }, []);

    const visibleTonies = useMemo(() => {
        // Reason: beide Filter zusammen sind ein UND ("Alices Hoerspiele"),
        // deshalb Schnittmenge statt Vereinigung.
        const filter = [categoryRuids, ownerRuids].filter((liste): liste is string[] => liste !== null);
        if (filter.length === 0) return tonies;

        const erlaubt = filter.map((liste) => new Set(liste.map((ruid) => ruid.toLowerCase())));
        return tonies.filter((tonie) => {
            const ruid = (tonie.ruid || "").toLowerCase();
            return erlaubt.every((menge) => menge.has(ruid));
        });
    }, [tonies, categoryRuids, ownerRuids]);

    const hintsRef = useRef<OwnershipHintsHandle>(null);
    const tonieName = useCallback(
        (ruid: string) => {
            const tonie = tonies.find((candidate) => (candidate.ruid || "").toLowerCase() === ruid);
            if (!tonie) return undefined;
            return [tonie.tonieInfo.series, tonie.tonieInfo.episode].filter(Boolean).join(" – ") || undefined;
        },
        [tonies]
    );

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
                    <OwnershipHints ref={hintsRef} tonieName={tonieName} />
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
