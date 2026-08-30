/**
 * Filter "wessen Tonies" fuer die Uebersicht, samt Einstieg in die Verwaltung.
 *
 * Aufbau bewusst identisch zum Kategorie-Filter (TonieCategoryFilter): auch
 * dieser Filter beruht auf Daten eines anderen Dienstes und hat deshalb im
 * bestehenden Filterpanel nichts verloren.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Flex, Select, Tooltip } from "antd";
import { SettingOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import type { BffOwner } from "../../types/bffTypes";
import { useTeddyCloud } from "../../contexts/TeddyCloudContext";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import { OwnerManagerModal } from "./OwnerManagerModal";

interface TonieOwnerFilterProps {
    /**
     * Gefilterte RUID-Menge, oder null wenn kein Filter aktiv ist.
     * null und "leere Menge" muessen unterscheidbar bleiben.
     */
    onFilterChange: (ruids: string[] | null) => void;
}

export const TonieOwnerFilter = ({ onFilterChange }: TonieOwnerFilterProps) => {
    const { t } = useTranslation();
    const { available } = useBff();
    const { addNotification } = useTeddyCloud();

    const [owners, setOwners] = useState<BffOwner[]>([]);
    const [selected, setSelected] = useState<number | undefined>(undefined);
    const [managerOpen, setManagerOpen] = useState(false);
    const [busy, setBusy] = useState(false);

    const notify = useCallback(
        (err: unknown) => {
            const message = err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
            addNotification(NotificationTypeEnum.Error, t("bff.owners.errorTitle"), message, "bff");
        },
        [addNotification, t]
    );

    const reload = useCallback(async () => {
        try {
            setOwners((await bffApi.listOwners()).owners);
        } catch (err) {
            notify(err);
        }
    }, [notify]);

    useEffect(() => {
        if (!available) return;
        void reload();
    }, [available, reload]);

    const applyFilter = useCallback(
        async (ownerId: number | undefined) => {
            setSelected(ownerId);
            if (ownerId === undefined) {
                onFilterChange(null);
                return;
            }
            setBusy(true);
            try {
                onFilterChange((await bffApi.listToniesOfOwner(ownerId)).tonieUids);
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
                    placeholder={t("bff.owners.filterPlaceholder")}
                    options={owners.map((owner) => ({
                        label: `${owner.name} (${owner.tonieCount ?? 0})`,
                        value: owner.id,
                    }))}
                    onChange={(value?: number) => void applyFilter(value)}
                />
                <Tooltip title={t("bff.owners.manageTitle")}>
                    <Button size="small" icon={<SettingOutlined />} onClick={() => setManagerOpen(true)} />
                </Tooltip>
            </Flex>

            <OwnerManagerModal
                open={managerOpen}
                onClose={() => setManagerOpen(false)}
                onChanged={() => {
                    void reload();
                    // Reason: nach dem Loeschen eines Besitzers waere der aktive
                    // Filter sonst auf eine verschwundene id gesetzt.
                    void applyFilter(undefined);
                }}
            />
        </>
    );
};

export default TonieOwnerFilter;
