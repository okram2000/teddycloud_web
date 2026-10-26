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
import { SettingOutlined, UserOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import type { BffOwner } from "../../types/bffTypes";
import { useTeddyCloud } from "../../contexts/TeddyCloudContext";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import { OwnerManagerModal } from "./OwnerManagerModal";
import { useAuth } from "../../bff/AuthContext";

interface TonieOwnerFilterProps {
    /**
     * Gewaehlter Besitzer, undefined = kein Filter.
     *
     * Reason: die Auswahl liegt bewusst aussen (ToniesPage) und nicht hier -
     * nur so kann "alle Filter zuruecksetzen" sie mitnehmen.
     */
    selectedOwnerId?: number;
    /** Auswahl geaendert (auch beim Leeren ueber das x). */
    onSelectOwner: (ownerId?: number) => void;
    /**
     * Gefilterte RUID-Menge, oder null wenn kein Filter aktiv ist.
     * null und "leere Menge" muessen unterscheidbar bleiben.
     * Muss referenzstabil sein (z. B. ein useState-Setter).
     */
    onFilterChange: (ruids: string[] | null) => void;
}

export const TonieOwnerFilter = ({ selectedOwnerId, onSelectOwner, onFilterChange }: TonieOwnerFilterProps) => {
    const { t } = useTranslation();
    const { available } = useBff();
    const { addNotification } = useTeddyCloud();
    const { authEnabled, user, isAdmin } = useAuth();

    const [owners, setOwners] = useState<BffOwner[]>([]);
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

    // Reason: die RUID-Menge haengt allein an der Auswahl. Als Effekt statt im
    // onChange-Handler, damit ein Zuruecksetzen von aussen genauso greift wie
    // ein Klick auf das x - kein haengenbleibender Zwischenstand.
    useEffect(() => {
        if (!available) return;
        if (selectedOwnerId === undefined) {
            onFilterChange(null);
            return;
        }

        let aktuell = true;
        setBusy(true);
        bffApi
            .listToniesOfOwner(selectedOwnerId)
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
    }, [available, selectedOwnerId, onFilterChange, notify]);

    if (!available) return null;

    return (
        <>
            <Flex gap={8} align="center">
                {/* "Meine Tonies" (ADR 0002): Abkuerzung auf den eigenen Besitzer. */}
                {authEnabled && user !== null && (
                    <Button
                        size="small"
                        id="filter-my-tonies"
                        icon={<UserOutlined />}
                        type={selectedOwnerId === user.ownerId ? "primary" : "default"}
                        onClick={() => onSelectOwner(selectedOwnerId === user.ownerId ? undefined : user.ownerId)}
                    >
                        {t("bff.owners.myTonies")}
                    </Button>
                )}
                <Select
                    allowClear
                    size="small"
                    style={{ minWidth: 200 }}
                    loading={busy}
                    value={selectedOwnerId}
                    placeholder={t("bff.owners.filterPlaceholder")}
                    options={owners.map((owner) => ({
                        label: `${owner.name} (${owner.tonieCount ?? 0})`,
                        value: owner.id,
                    }))}
                    onChange={(value?: number) => onSelectOwner(value)}
                />
                {isAdmin && (
                    <Tooltip title={t("bff.owners.manageTitle")}>
                        <Button size="small" icon={<SettingOutlined />} onClick={() => setManagerOpen(true)} />
                    </Tooltip>
                )}
            </Flex>

            <OwnerManagerModal
                open={managerOpen}
                onClose={() => setManagerOpen(false)}
                onChanged={() => {
                    void reload();
                    // Reason: nach dem Loeschen eines Besitzers waere der aktive
                    // Filter sonst auf eine verschwundene id gesetzt.
                    onSelectOwner(undefined);
                }}
            />
        </>
    );
};

export default TonieOwnerFilter;
