/**
 * Kategorie-Filter fuer die Tonies-Uebersicht, samt Einstieg in die Verwaltung.
 *
 * Bewusst *ausserhalb* des bestehenden Filterpanels: dessen Zustand wird im
 * localStorage gespeichert und kennt eine eigene Ausdruckssprache
 * (components/tonies/tonieslist/hooks/useToniesFilter.ts). Ein zusaetzlicher
 * Filter, der auf Daten eines anderen Dienstes beruht, waere dort ein Fremdkoerper.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Flex, Select, Tooltip } from "antd";
import { SettingOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import { useAuth } from "../../bff/AuthContext";
import type { BffCategory } from "../../types/bffTypes";
import { useTeddyCloud } from "../../contexts/TeddyCloudContext";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import { CategoryManagerModal } from "./CategoryManagerModal";

interface TonieCategoryFilterProps {
    /**
     * Gewaehlte Kategorie, undefined = kein Filter.
     *
     * Reason: die Auswahl liegt bewusst aussen (ToniesPage) und nicht hier -
     * nur so kann "alle Filter zuruecksetzen" sie mitnehmen.
     */
    selectedCategoryId?: number;
    /** Auswahl geaendert (auch beim Leeren ueber das x). */
    onSelectCategory: (categoryId?: number) => void;
    /**
     * Gefilterte RUID-Menge, oder null wenn kein Filter aktiv ist.
     * null und "leere Menge" muessen unterscheidbar bleiben.
     * Muss referenzstabil sein (z. B. ein useState-Setter).
     */
    onFilterChange: (ruids: string[] | null) => void;
}

export const TonieCategoryFilter = ({
    selectedCategoryId,
    onSelectCategory,
    onFilterChange,
}: TonieCategoryFilterProps) => {
    const { t } = useTranslation();
    // Umbenennen/Loeschen globaler Kategorien ist Admin-Sache (ADR 0002).
    const { isAdmin } = useAuth();
    const { available } = useBff();
    const { addNotification } = useTeddyCloud();

    const [categories, setCategories] = useState<BffCategory[]>([]);
    const [managerOpen, setManagerOpen] = useState(false);
    const [busy, setBusy] = useState(false);

    const notify = useCallback(
        (err: unknown) => {
            const message = err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
            addNotification(NotificationTypeEnum.Error, t("bff.categories.errorTitle"), message, "bff");
        },
        [addNotification, t]
    );

    const reload = useCallback(async () => {
        try {
            setCategories((await bffApi.listCategories()).categories);
        } catch (err) {
            notify(err);
        }
    }, [notify]);

    useEffect(() => {
        if (!available) return;
        void reload();
    }, [available, reload]);

    // Reason: die RUID-Menge haengt allein an der Auswahl. Als Effekt statt im
    // onChange-Handler, damit ein Zuruecksetzen von aussen genauso greift wie
    // ein Klick auf das x - kein haengenbleibender Zwischenstand.
    useEffect(() => {
        if (!available) return;
        if (selectedCategoryId === undefined) {
            onFilterChange(null);
            return;
        }

        let aktuell = true;
        setBusy(true);
        bffApi
            .listToniesInCategory(selectedCategoryId)
            .then((res) => aktuell && onFilterChange(res.tonieUids))
            .catch((err) => {
                if (!aktuell) return;
                notify(err);
                onFilterChange(null);
            })
            .finally(() => {
                if (aktuell) setBusy(false);
            });

        // schnelles Umschalten: eine ueberholte Antwort darf nicht gewinnen
        return () => {
            aktuell = false;
        };
    }, [available, selectedCategoryId, onFilterChange, notify]);

    if (!available) return null;

    return (
        <>
            <Flex gap={8} align="center">
                <Select
                    allowClear
                    size="small"
                    style={{ minWidth: 200 }}
                    loading={busy}
                    value={selectedCategoryId}
                    placeholder={t("bff.categories.filterPlaceholder")}
                    options={categories.map((category) => ({
                        label: `${category.name} (${category.tonieCount ?? 0})`,
                        value: category.id,
                    }))}
                    onChange={(value?: number) => onSelectCategory(value)}
                />
                {isAdmin && (
                    <Tooltip title={t("bff.categories.manageTitle")}>
                        <Button size="small" icon={<SettingOutlined />} onClick={() => setManagerOpen(true)} />
                    </Tooltip>
                )}
            </Flex>

            <CategoryManagerModal
                open={managerOpen}
                onClose={() => setManagerOpen(false)}
                onChanged={() => {
                    void reload();
                    // Reason: nach dem Loeschen einer Kategorie waere der aktive
                    // Filter sonst auf eine verschwundene id gesetzt.
                    onSelectCategory(undefined);
                }}
            />
        </>
    );
};

export default TonieCategoryFilter;
