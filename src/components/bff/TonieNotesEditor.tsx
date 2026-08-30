/**
 * Notizen einer Figur bearbeiten - Abschnitt im Edit-Dialog.
 *
 * Der Entwurf liegt lokal; erst `save()` uebersetzt ihn in die noetigen
 * POST/PATCH/DELETE-Aufrufe (siehe bffEditorTypes.ts). Geloeschte Notizen
 * bleiben bis zum Speichern als Platzhalter stehen, damit "Abbrechen" wirklich
 * nichts angefasst hat.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Flex, Input, Spin, Typography } from "antd";
import { DeleteOutlined, PlusOutlined, UndoOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import { useTeddyCloud } from "../../contexts/TeddyCloudContext";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import type { BffEditorHandle } from "./bffEditorTypes";

const { Text } = Typography;
const { TextArea } = Input;

interface TonieNotesEditorProps {
    /** RUID der Figur (16 Hex-Zeichen). */
    tonieUid: string;
    /** Sichtbarkeit des Dialogs - beim Oeffnen wird der Entwurf neu geladen. */
    open: boolean;
    /** Meldet, ob es ungespeicherte Aenderungen gibt (steuert den Speichern-Knopf). */
    onDirtyChange?: (dirty: boolean) => void;
}

interface NoteDraft {
    /** Stabiler React-Key, auch fuer noch nicht gespeicherte Notizen. */
    key: string;
    /** id im BFF, oder null fuer eine neue Notiz. */
    id: number | null;
    body: string;
    /** Stand beim Laden - null bei neuen Notizen. */
    original: string | null;
    deleted: boolean;
}

export const TonieNotesEditor = forwardRef<BffEditorHandle, TonieNotesEditorProps>(
    ({ tonieUid, open, onDirtyChange }, ref) => {
        const { t } = useTranslation();
        const { available } = useBff();
        const { addNotification } = useTeddyCloud();

        const [drafts, setDrafts] = useState<NoteDraft[]>([]);
        const [loading, setLoading] = useState(true);
        const nextKey = useRef(0);

        const notify = useCallback(
            (err: unknown) => {
                const message = err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
                addNotification(NotificationTypeEnum.Error, t("bff.notes.errorTitle"), message, "bff");
            },
            [addNotification, t]
        );

        const reload = useCallback(async () => {
            setLoading(true);
            try {
                const { notes } = await bffApi.listNotes(tonieUid);
                setDrafts(
                    notes.map((note) => ({
                        key: `note-${note.id}`,
                        id: note.id,
                        body: note.body,
                        original: note.body,
                        deleted: false,
                    }))
                );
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

        const dirty = useMemo(
            () =>
                drafts.some((entry) => {
                    if (entry.id === null) return entry.body.trim() !== "" && !entry.deleted;
                    return entry.deleted || entry.body !== entry.original;
                }),
            [drafts]
        );

        useEffect(() => {
            onDirtyChange?.(dirty);
        }, [dirty, onDirtyChange]);

        useImperativeHandle(
            ref,
            () => ({
                save: async () => {
                    if (!available || !tonieUid || !dirty) return;

                    for (const entry of drafts) {
                        const body = entry.body.trim();
                        if (entry.id === null) {
                            if (entry.deleted || body === "") continue;
                            await bffApi.createNote(tonieUid, body);
                            continue;
                        }
                        if (entry.deleted) {
                            await bffApi.deleteNote(tonieUid, entry.id);
                            continue;
                        }
                        if (entry.body === entry.original) continue;
                        // Reason: eine leergeraeumte Notiz waere im BFF ungueltig -
                        // der Nutzer meint damit "weg".
                        if (body === "") {
                            await bffApi.deleteNote(tonieUid, entry.id);
                            continue;
                        }
                        await bffApi.updateNote(tonieUid, entry.id, body);
                    }

                    await reload();
                },
            }),
            [available, tonieUid, dirty, drafts, reload]
        );

        if (!available || !tonieUid) return null;

        const patchDraft = (key: string, patch: Partial<NoteDraft>) =>
            setDrafts((prev) => prev.map((entry) => (entry.key === key ? { ...entry, ...patch } : entry)));

        const addDraft = () =>
            setDrafts((prev) => [
                ...prev,
                { key: `neu-${nextKey.current++}`, id: null, body: "", original: null, deleted: false },
            ]);

        const removeDraft = (entry: NoteDraft) => {
            // Reason: eine noch nie gespeicherte Notiz kann einfach verschwinden,
            // eine bestehende muss bis zum Speichern rueckholbar bleiben.
            if (entry.id === null) {
                setDrafts((prev) => prev.filter((candidate) => candidate.key !== entry.key));
                return;
            }
            patchDraft(entry.key, { deleted: true });
        };

        return (
            <div>
                {loading ? (
                    <div style={{ padding: 8 }}>
                        <Spin size="small" />
                    </div>
                ) : (
                    <Flex vertical gap={8}>
                        {drafts.length === 0 ? <Text type="secondary">{t("bff.notes.empty")}</Text> : null}
                        {drafts.map((entry) => (
                            <Flex key={entry.key} gap={8} align="flex-start">
                                {entry.deleted ? (
                                    <Text delete type="secondary" style={{ flex: 1, whiteSpace: "pre-wrap" }}>
                                        {entry.original}
                                    </Text>
                                ) : (
                                    <TextArea
                                        value={entry.body}
                                        placeholder={t("bff.notes.placeholder")}
                                        autoSize={{ minRows: 1, maxRows: 6 }}
                                        onChange={(event) => patchDraft(entry.key, { body: event.target.value })}
                                    />
                                )}
                                {entry.deleted ? (
                                    <Button
                                        icon={<UndoOutlined />}
                                        title={t("bff.notes.restore")}
                                        onClick={() => patchDraft(entry.key, { deleted: false })}
                                    />
                                ) : (
                                    <Button
                                        icon={<DeleteOutlined />}
                                        title={t("bff.common.delete")}
                                        onClick={() => removeDraft(entry)}
                                    />
                                )}
                            </Flex>
                        ))}
                        <div>
                            <Button icon={<PlusOutlined />} onClick={addDraft}>
                                {t("bff.notes.add")}
                            </Button>
                        </div>
                    </Flex>
                )}
            </div>
        );
    }
);

TonieNotesEditor.displayName = "TonieNotesEditor";

export default TonieNotesEditor;
