/**
 * Besitzer einer Figur zuweisen - Abschnitt im Edit-Dialog.
 *
 * Genau ein Besitzer je Figur (maxCount 1), "gehoert niemandem" bleibt ein
 * gueltiger Zustand: Feld leeren. Neue Besitzer lassen sich wie bei den
 * Kategorien direkt hier per Freitext anlegen - dieselbe Bedienung, nur eben
 * auf einen Eintrag begrenzt. Geschrieben wird erst in `save()`, siehe
 * bffEditorTypes.ts.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Select, Spin, Tag } from "antd";
import { UserOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import { reloadOwnerAssignments } from "../../bff/ownerAssignments";
import type { BffOwner } from "../../types/bffTypes";
import { useTeddyCloud } from "../../contexts/TeddyCloudContext";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import type { BffEditorHandle } from "./bffEditorTypes";

interface TonieOwnerEditorProps {
    /** RUID der Figur (16 Hex-Zeichen). */
    tonieUid: string;
    /** Sichtbarkeit des Dialogs - beim Oeffnen wird der Entwurf neu geladen. */
    open: boolean;
    /** Meldet, ob es ungespeicherte Aenderungen gibt (steuert den Speichern-Knopf). */
    onDirtyChange?: (dirty: boolean) => void;
}

/** id eines bestehenden Besitzers, oder Freitext fuer einen neuen. */
type Draft = number | string;

export const TonieOwnerEditor = forwardRef<BffEditorHandle, TonieOwnerEditorProps>(
    ({ tonieUid, open, onDirtyChange }, ref) => {
        const { t } = useTranslation();
        const { available } = useBff();
        const { addNotification } = useTeddyCloud();

        const [all, setAll] = useState<BffOwner[]>([]);
        const [initialId, setInitialId] = useState<number | null>(null);
        const [draft, setDraft] = useState<Draft[]>([]);
        const [loading, setLoading] = useState(true);

        const notify = useCallback(
            (err: unknown) => {
                const message = err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
                addNotification(NotificationTypeEnum.Error, t("bff.owners.errorTitle"), message, "bff");
            },
            [addNotification, t]
        );

        const reload = useCallback(async () => {
            setLoading(true);
            try {
                const [owners, mine] = await Promise.all([bffApi.listOwners(), bffApi.getOwnerOfTonie(tonieUid)]);
                setAll(owners.owners);
                setInitialId(mine.owner?.id ?? null);
                setDraft(mine.owner === null ? [] : [mine.owner.id]);
            } catch (err) {
                notify(err);
            } finally {
                setLoading(false);
            }
        }, [tonieUid, notify]);

        useEffect(() => {
            if (!available || !tonieUid || !open) return;
            void reload();
        }, [available, tonieUid, open, reload]);

        const dirty = useMemo(() => {
            const gewaehlt = draft[0];
            if (typeof gewaehlt === "string") return gewaehlt.trim() !== "";
            return (gewaehlt ?? null) !== initialId;
        }, [draft, initialId]);

        useEffect(() => {
            onDirtyChange?.(dirty);
        }, [dirty, onDirtyChange]);

        useImperativeHandle(
            ref,
            () => ({
                save: async () => {
                    if (!available || !tonieUid || !dirty) return;

                    const gewaehlt = draft[0];
                    let ownerId: number | null = null;
                    if (typeof gewaehlt === "number") {
                        ownerId = gewaehlt;
                    } else if (typeof gewaehlt === "string" && gewaehlt.trim() !== "") {
                        // Reason: den Namen erst gegen die bestehende Liste halten -
                        // sonst quittiert der BFF ein Duplikat mit 409.
                        const bekannt = all.find(
                            (owner) => owner.name.toLowerCase() === gewaehlt.trim().toLowerCase()
                        );
                        ownerId = bekannt ? bekannt.id : (await bffApi.createOwner(gewaehlt.trim())).id;
                    }

                    const result = await bffApi.setOwnerOfTonie(tonieUid, ownerId);
                    setInitialId(result.owner?.id ?? null);
                    setDraft(result.owner === null ? [] : [result.owner.id]);
                    setAll((await bffApi.listOwners()).owners);
                    // Reason: die Uebersichtskarten zeigen den Besitzer aus dem
                    // gemeinsamen Cache - der weiss sonst nichts von der Aenderung.
                    await reloadOwnerAssignments();
                },
            }),
            [available, tonieUid, dirty, draft, all]
        );

        const options = useMemo(() => all.map((owner) => ({ label: owner.name, value: owner.id })), [all]);

        if (!available || !tonieUid) return null;

        return (
            <div>
                {loading ? (
                    <div style={{ padding: 8 }}>
                        <Spin size="small" />
                    </div>
                ) : (
                    <Select
                        mode="tags"
                        maxCount={1}
                        style={{ width: "100%" }}
                        placeholder={t("bff.owners.placeholder")}
                        value={draft}
                        options={options}
                        onChange={(values: Draft[]) => setDraft(values)}
                        tagRender={({ label, value, closable, onClose }) => {
                            const owner = all.find((candidate) => candidate.id === value);
                            return (
                                <Tag
                                    color={owner?.color ?? undefined}
                                    icon={<UserOutlined />}
                                    closable={closable}
                                    onClose={onClose}
                                    style={{ marginInlineEnd: 4 }}
                                >
                                    {label}
                                </Tag>
                            );
                        }}
                    />
                )}
            </div>
        );
    }
);

TonieOwnerEditor.displayName = "TonieOwnerEditor";

export default TonieOwnerEditor;
