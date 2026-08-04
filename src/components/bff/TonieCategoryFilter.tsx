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
import type { BffCategory } from "../../types/bffTypes";
import { useTeddyCloud } from "../../contexts/TeddyCloudContext";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import { CategoryManagerModal } from "./CategoryManagerModal";

interface TonieCategoryFilterProps {
    /**
     * Gefilterte RUID-Menge, oder null wenn kein Filter aktiv ist.
     * null und "leere Menge" muessen unterscheidbar bleiben.
     */
    onFilterChange: (ruids: string[] | null) => void;
}

export const TonieCategoryFilter = ({ onFilterChange }: TonieCategoryFilterProps) => {
    const { t } = useTranslation();
    const { available } = useBff();
    const { addNotification } = useTeddyCloud();

    const [categories, setCategories] = useState<BffCategory[]>([]);
    const [selected, setSelected] = useState<number | undefined>(undefined);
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

    const applyFilter = useCallback(
        async (categoryId: number | undefined) => {
            setSelected(categoryId);
            if (categoryId === undefined) {
                onFilterChange(null);
                return;
            }
            setBusy(true);
            try {
                onFilterChange((await bffApi.listToniesInCategory(categoryId)).tonieUids);
            } catch (err) {
                notify(err);
                onFilterChange(null);
            } finally {
                setBusy(false);
            }
        },
        [onFilterChange, notify]
    );

    if (!available) return null;

    return (
        <>
            <Flex gap={8} align="center">
                <Select
                    allowClear
                    size="small"
                    style={{ minWidth: 200 }}
                    loading={busy}
                    value={selected}
                    placeholder={t("bff.categories.filterPlaceholder")}
                    options={categories.map((category) => ({
                        label: `${category.name} (${category.tonieCount ?? 0})`,
                        value: category.id,
                    }))}
                    onChange={(value?: number) => void applyFilter(value)}
                />
                <Tooltip title={t("bff.categories.manageTitle")}>
                    <Button size="small" icon={<SettingOutlined />} onClick={() => setManagerOpen(true)} />
                </Tooltip>
            </Flex>

            <CategoryManagerModal
                open={managerOpen}
                onClose={() => setManagerOpen(false)}
                onChanged={() => {
                    void reload();
                    // Reason: nach dem Loeschen einer Kategorie waere der aktive
                    // Filter sonst auf eine verschwundene id gesetzt.
                    void applyFilter(undefined);
                }}
            />
        </>
    );
};

export default TonieCategoryFilter;
