/**
 * Notizen an einer Figur - Abschnitt im Informations-Dialog.
 *
 * Die Daten liegen im BFF-Sidecar, nicht im C-Core; ohne laufenden Sidecar
 * rendert die Komponente nichts.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Flex, Input, List, Popconfirm, Spin, Typography } from "antd";
import { DeleteOutlined, EditOutlined, PlusOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import type { BffNote } from "../../types/bffTypes";
import { useTeddyCloud } from "../../contexts/TeddyCloudContext";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";

const { Text } = Typography;
const { TextArea } = Input;

interface TonieNotesProps {
    /** RUID der Figur (16 Hex-Zeichen). */
    tonieUid: string;
    readOnly?: boolean;
}

export const TonieNotes = ({ tonieUid, readOnly = false }: TonieNotesProps) => {
    const { t } = useTranslation();
    const { available } = useBff();
    const { addNotification } = useTeddyCloud();

    const [notes, setNotes] = useState<BffNote[]>([]);
    const [loading, setLoading] = useState(true);
    const [draft, setDraft] = useState("");
    const [editingId, setEditingId] = useState<number | null>(null);
    const [editingDraft, setEditingDraft] = useState("");
    const [saving, setSaving] = useState(false);

    const notify = useCallback(
        (err: unknown) => {
            const message =
                err instanceof BffRequestError ? err.message : t("bff.errors.unknown");
            addNotification(NotificationTypeEnum.Error, t("bff.notes.errorTitle"), message, "bff");
        },
        [addNotification, t]
    );

    const reload = useCallback(async () => {
        setLoading(true);
        try {
            setNotes((await bffApi.listNotes(tonieUid)).notes);
        } catch (err) {
            notify(err);
        } finally {
            setLoading(false);
        }
    }, [tonieUid, notify]);

    useEffect(() => {
        if (!available || !tonieUid) return;
        void reload();
    }, [available, tonieUid, reload]);

    if (!available || !tonieUid) return null;

    const handleAdd = async () => {
        if (draft.trim() === "") return;
        setSaving(true);
        try {
            await bffApi.createNote(tonieUid, draft.trim());
            setDraft("");
            await reload();
        } catch (err) {
            notify(err);
        } finally {
            setSaving(false);
        }
    };

    const handleSaveEdit = async (noteId: number) => {
        if (editingDraft.trim() === "") return;
        setSaving(true);
        try {
            await bffApi.updateNote(tonieUid, noteId, editingDraft.trim());
            setEditingId(null);
            await reload();
        } catch (err) {
            notify(err);
        } finally {
            setSaving(false);
        }
    };

    const handleDelete = async (noteId: number) => {
        try {
            await bffApi.deleteNote(tonieUid, noteId);
            await reload();
        } catch (err) {
            notify(err);
        }
    };

    return (
        <div style={{ marginTop: 16 }}>
            <strong>{t("bff.notes.title")}</strong>
            {loading ? (
                <div style={{ padding: 8 }}>
                    <Spin size="small" />
                </div>
            ) : (
                <List
                    size="small"
                    locale={{ emptyText: <Text type="secondary">{t("bff.notes.empty")}</Text> }}
                    dataSource={notes}
                    renderItem={(note) => (
                        <List.Item
                            actions={
                                readOnly
                                    ? []
                                    : [
                                          <EditOutlined
                                              key="edit"
                                              onClick={() => {
                                                  setEditingId(note.id);
                                                  setEditingDraft(note.body);
                                              }}
                                          />,
                                          <Popconfirm
                                              key="delete"
                                              title={t("bff.notes.confirmDelete")}
                                              okText={t("bff.common.yes")}
                                              cancelText={t("bff.common.no")}
                                              onConfirm={() => handleDelete(note.id)}
                                          >
                                              <DeleteOutlined />
                                          </Popconfirm>,
                                      ]
                            }
                        >
                            {editingId === note.id ? (
                                <Flex vertical gap={8} style={{ width: "100%" }}>
                                    <TextArea
                                        value={editingDraft}
                                        autoSize={{ minRows: 2, maxRows: 6 }}
                                        onChange={(event) => setEditingDraft(event.target.value)}
                                    />
                                    <Flex gap={8}>
                                        <Button size="small" type="primary" loading={saving} onClick={() => handleSaveEdit(note.id)}>
                                            {t("bff.common.save")}
                                        </Button>
                                        <Button size="small" onClick={() => setEditingId(null)}>
                                            {t("bff.common.cancel")}
                                        </Button>
                                    </Flex>
                                </Flex>
                            ) : (
                                <Flex vertical style={{ width: "100%" }}>
                                    <Text style={{ whiteSpace: "pre-wrap" }}>{note.body}</Text>
                                    <Text type="secondary" style={{ fontSize: 12 }}>
                                        {new Date(note.updatedAt).toLocaleString()}
                                    </Text>
                                </Flex>
                            )}
                        </List.Item>
                    )}
                />
            )}

            {!readOnly && (
                <Flex gap={8} align="flex-end" style={{ marginTop: 8 }}>
                    <TextArea
                        value={draft}
                        placeholder={t("bff.notes.placeholder")}
                        autoSize={{ minRows: 1, maxRows: 4 }}
                        onChange={(event) => setDraft(event.target.value)}
                    />
                    <Button
                        icon={<PlusOutlined />}
                        loading={saving}
                        disabled={draft.trim() === ""}
                        onClick={handleAdd}
                    >
                        {t("bff.notes.add")}
                    </Button>
                </Flex>
            )}
        </div>
    );
};

export default TonieNotes;
