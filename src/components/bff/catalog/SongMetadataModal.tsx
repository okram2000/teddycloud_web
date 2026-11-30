/**
 * Edit metadata and cover of a song (TAF in the library).
 *
 * A TAF carries no title: what gets stored is a separate
 * catalog entry for audio_id + hash, the audio file stays untouched.
 * "Reset" restores the state before the first change.
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, Form, Input, Modal, Popconfirm, Select, Space, message } from "antd";

import { bffApi, BffRequestError } from "../../../bff/bffApi";
import type { BffCatalogOverride, BffSongFields } from "../../../types/bffTypes";
import type { TonieInfo } from "../../../types/tonieTypes";
import { CatalogImageField } from "./CatalogImageField";
import { ContribYamlButton } from "./ContribYamlButton";

interface SongMetadataModalProps {
    open: boolean;
    fileName: string;
    audioId: number | string;
    hash: string;
    /** What the core currently shows for this file - prefill without an own entry. */
    tonieInfo?: TonieInfo;
    /** Payload size and chapters from tafHeader - for the tonies-json export. */
    size?: number;
    tracks?: number;
    onClose: () => void;
    onSaved: () => void;
}

interface SongForm {
    series: string;
    title: string;
    episodes: string;
    tracks: string[];
    language: string;
    category: string;
    pic: string;
}

export const SongMetadataModal = ({
    open,
    fileName,
    audioId,
    hash,
    tonieInfo,
    size,
    tracks = 1,
    onClose,
    onSaved,
}: SongMetadataModalProps) => {
    const { t } = useTranslation();
    const [form] = Form.useForm<SongForm>();
    const [override, setOverride] = useState<BffCatalogOverride | null>(null);
    const [busy, setBusy] = useState(false);

    const fail = (err: unknown) =>
        message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown"));

    useEffect(() => {
        if (!open) return;
        const key = hash.toLowerCase();
        bffApi
            .getSongCatalog(audioId, key)
            .then(({ entry, override: saved }) => {
                setOverride(saved);
                form.setFieldsValue({
                    series: entry?.series ?? tonieInfo?.series ?? "",
                    title: entry?.title ?? "",
                    episodes: entry?.episodes ?? tonieInfo?.episode ?? "",
                    tracks: entry?.tracks ?? tonieInfo?.tracks ?? [],
                    language: entry?.language ?? tonieInfo?.language ?? "",
                    category: entry?.category ?? "",
                    pic: entry?.pic ?? tonieInfo?.picture ?? "",
                });
            })
            .catch(fail);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, audioId, hash]);

    const save = async () => {
        const values = await form.validateFields();
        const fields: BffSongFields = {
            ...values,
            tracks: values.tracks.map((track) => track.trim()).filter(Boolean),
        };
        setBusy(true);
        try {
            await bffApi.saveSongCatalog(audioId, hash.toLowerCase(), fields);
            message.success(t("bff.catalog.saved"));
            onSaved();
        } catch (err) {
            fail(err);
        } finally {
            setBusy(false);
        }
    };

    const reset = async () => {
        setBusy(true);
        try {
            await bffApi.resetSongCatalog(audioId, hash.toLowerCase());
            message.success(t("bff.catalog.resetDone"));
            onSaved();
        } catch (err) {
            fail(err);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open={open}
            title={t("bff.catalog.songTitle", { name: fileName })}
            onCancel={onClose}
            destroyOnHidden
            footer={
                <Space wrap>
                    <ContribYamlButton
                        audioId={audioId}
                        hash={hash.toLowerCase()}
                        size={size}
                        tracks={tracks}
                        model={tonieInfo?.model}
                    />
                    {override !== null && (
                        <Popconfirm
                            title={t("bff.catalog.resetConfirm")}
                            okText={t("bff.common.yes")}
                            cancelText={t("bff.common.no")}
                            onConfirm={reset}
                        >
                            <Button danger disabled={busy} data-testid="song-reset">
                                {t("bff.catalog.reset")}
                            </Button>
                        </Popconfirm>
                    )}
                    <Button onClick={onClose}>{t("bff.common.cancel")}</Button>
                    <Button
                        type="primary"
                        loading={busy}
                        onClick={() => void save()}
                        data-testid="song-save"
                    >
                        {t("bff.common.save")}
                    </Button>
                </Space>
            }
        >
            <Alert
                type="info"
                showIcon
                title={t("bff.catalog.songHint")}
                style={{ marginBottom: 16 }}
            />
            <Form<SongForm> form={form} layout="vertical">
                <Form.Item name="episodes" label={t("bff.catalog.fields.episodes")}>
                    <Input id="song-episodes" />
                </Form.Item>
                <Form.Item name="series" label={t("bff.catalog.fields.series")}>
                    <Input id="song-series" />
                </Form.Item>
                <Form.Item name="title" label={t("bff.catalog.fields.title")}>
                    <Input id="song-title" />
                </Form.Item>
                <Form.Item
                    name="tracks"
                    label={t("bff.catalog.fields.tracks")}
                    extra={t("bff.catalog.fields.tracksHint")}
                >
                    <Select mode="tags" open={false} tokenSeparators={["\n"]} id="song-tracks" />
                </Form.Item>
                <Space wrap>
                    <Form.Item name="language" label={t("bff.catalog.fields.language")}>
                        <Input placeholder="de-de" style={{ width: 120 }} />
                    </Form.Item>
                    <Form.Item name="category" label={t("bff.catalog.fields.category")}>
                        <Input style={{ width: 200 }} />
                    </Form.Item>
                </Space>
                <Form.Item name="pic" label={t("bff.catalog.fields.pic")}>
                    {/* Form.Item passes value/onChange through by itself. */}
                    <CatalogImageField target={`song-${hash.toLowerCase().slice(0, 16)}`} />
                </Form.Item>
            </Form>
        </Modal>
    );
};

export default SongMetadataModal;
