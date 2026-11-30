/**
 * Category filter for the tonies overview, including access to management.
 *
 * Deliberately *outside* the existing filter panel: its state is stored in
 * localStorage and has its own expression language
 * (components/tonies/tonieslist/hooks/useToniesFilter.ts). An additional
 * filter based on data from another service would be out of place there.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Flex, Select, Tooltip } from "antd";
import { SettingOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import { useBffAuth } from "../../bff/BffAuthContext";
import type { BffCategory } from "../../types/bffTypes";
import { useTeddyCloud } from "../../provider/TeddyCloudProvider";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import { CategoryManagerModal } from "./CategoryManagerModal";

interface TonieCategoryFilterProps {
    /**
     * Selected category, undefined = no filter.
     *
     * Reason: the selection deliberately lives outside (ToniesPage), not here -
     * only then can "reset all filters" include it.
     */
    selectedCategoryId?: number;
    /** Selection changed (also when cleared via the x). */
    onSelectCategory: (categoryId?: number) => void;
    /**
     * Filtered RUID set, or null if no filter is active.
     * null and "empty set" must remain distinguishable.
     * Must be referentially stable (e.g. a useState setter).
     */
    onFilterChange: (ruids: string[] | null) => void;
}

export const TonieCategoryFilter = ({
    selectedCategoryId,
    onSelectCategory,
    onFilterChange,
}: TonieCategoryFilterProps) => {
    const { t } = useTranslation();
    // Renaming/deleting global categories is an admin task (ADR 0002).
    const { isAdmin } = useBffAuth();
    const { available } = useBff();
    const { addNotification } = useTeddyCloud();

    const [categories, setCategories] = useState<BffCategory[]>([]);
    const [managerOpen, setManagerOpen] = useState(false);
    const [busy, setBusy] = useState(false);

    const notify = useCallback(
        (err: unknown) => {
            const message = err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
            addNotification(
                NotificationTypeEnum.Error,
                t("bff.categories.errorTitle"),
                message,
                "bff",
            );
        },
        [addNotification, t],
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

    // Reason: the RUID set depends solely on the selection. As an effect instead of
    // in the onChange handler, so that a reset from outside works just like
    // a click on the x - no stale intermediate state.
    useEffect(() => {
        if (!available) return;
        if (selectedCategoryId === undefined) {
            onFilterChange(null);
            return;
        }

        let isCurrent = true;
        setBusy(true);
        bffApi
            .listToniesInCategory(selectedCategoryId)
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
                        <Button
                            size="small"
                            icon={<SettingOutlined />}
                            onClick={() => setManagerOpen(true)}
                        />
                    </Tooltip>
                )}
            </Flex>

            <CategoryManagerModal
                open={managerOpen}
                onClose={() => setManagerOpen(false)}
                onChanged={() => {
                    void reload();
                    // Reason: after deleting a category the active filter would
                    // otherwise point to an id that no longer exists.
                    onSelectCategory(undefined);
                }}
            />
        </>
    );
};

export default TonieCategoryFilter;
