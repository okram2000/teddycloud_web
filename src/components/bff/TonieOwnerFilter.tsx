/**
 * "Whose tonies" filter for the overview, including access to management.
 *
 * Deliberately built like the category filter (TonieCategoryFilter): this
 * filter is also based on data from another service and therefore does not
 * belong in the existing filter panel.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Flex, Select, Tooltip } from "antd";
import { SettingOutlined, UserOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import type { BffOwner } from "../../types/bffTypes";
import { useTeddyCloud } from "../../provider/TeddyCloudProvider";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import { OwnerManagerModal } from "./OwnerManagerModal";
import { useBffAuth } from "../../bff/BffAuthContext";

interface TonieOwnerFilterProps {
    /**
     * Selected owner, undefined = no filter.
     *
     * Reason: the selection deliberately lives outside (ToniesPage), not here -
     * only then can "reset all filters" include it.
     */
    selectedOwnerId?: number;
    /** Selection changed (also when cleared via the x). */
    onSelectOwner: (ownerId?: number) => void;
    /**
     * Filtered RUID set, or null if no filter is active.
     * null and "empty set" must remain distinguishable.
     * Must be referentially stable (e.g. a useState setter).
     */
    onFilterChange: (ruids: string[] | null) => void;
}

export const TonieOwnerFilter = ({
    selectedOwnerId,
    onSelectOwner,
    onFilterChange,
}: TonieOwnerFilterProps) => {
    const { t } = useTranslation();
    const { available } = useBff();
    const { addNotification } = useTeddyCloud();
    const { authEnabled, user, isAdmin } = useBffAuth();

    const [owners, setOwners] = useState<BffOwner[]>([]);
    const [managerOpen, setManagerOpen] = useState(false);
    const [busy, setBusy] = useState(false);

    const notify = useCallback(
        (err: unknown) => {
            const message = err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
            addNotification(NotificationTypeEnum.Error, t("bff.owners.errorTitle"), message, "bff");
        },
        [addNotification, t],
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

    // Reason: the RUID set depends solely on the selection. As an effect instead of
    // in the onChange handler, so that a reset from outside works just like
    // a click on the x - no stale intermediate state.
    useEffect(() => {
        if (!available) return;
        if (selectedOwnerId === undefined) {
            onFilterChange(null);
            return;
        }

        let isCurrent = true;
        setBusy(true);
        bffApi
            .listToniesOfOwner(selectedOwnerId)
            .then((res) => isCurrent && onFilterChange(res.tonieUids))
            .catch((err) => {
                if (!isCurrent) return;
                notify(err);
                onFilterChange(null);
            })
            .finally(() => {
                if (isCurrent) setBusy(false);
            });

        // fast switching: an outdated response must not win
        return () => {
            isCurrent = false;
        };
    }, [available, selectedOwnerId, onFilterChange, notify]);

    if (!available) return null;

    return (
        <>
            <Flex gap={8} align="center">
                {/* "My tonies" (ADR 0002): shortcut to the user's own owner entry. */}
                {authEnabled && user !== null && (
                    <Button
                        size="small"
                        id="filter-my-tonies"
                        icon={<UserOutlined />}
                        type={selectedOwnerId === user.ownerId ? "primary" : "default"}
                        onClick={() =>
                            onSelectOwner(
                                selectedOwnerId === user.ownerId ? undefined : user.ownerId,
                            )
                        }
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
                        <Button
                            size="small"
                            icon={<SettingOutlined />}
                            onClick={() => setManagerOpen(true)}
                        />
                    </Tooltip>
                )}
            </Flex>

            <OwnerManagerModal
                open={managerOpen}
                onClose={() => setManagerOpen(false)}
                onChanged={() => {
                    void reload();
                    // Reason: after deleting an owner the active filter would
                    // otherwise point to an id that no longer exists.
                    onSelectOwner(undefined);
                }}
            />
        </>
    );
};

export default TonieOwnerFilter;
