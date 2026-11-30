/**
 * Create or edit a custom tonie model (admin only).
 *
 * The model key is the identity of the entry and cannot be changed after
 * creation - instead: create a new one, delete the old one.
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Form, Input, Modal, Select, Space, message } from "antd";

import { bffApi, BffRequestError } from "../../../bff/bffApi";
import type { BffCustomTonie } from "../../../types/bffTypes";
import { CustomImagePicker } from "./CustomImagePicker";

interface CustomModelEditModalProps {
    open: boolean;
    /** null = new model. */
    entry: BffCustomTonie | null;
    onClose: () => void;
    onSaved: () => void;
}

interface ModelForm {
    model: string;
    series: string;
    episodes: string;
    title: string;
    language: string;
    category: string;
    tracks: string[];
    audio_id: string[];
    hash: string[];
    pic: string;
}

export const CustomModelEditModal = ({
    open,
    entry,
    onClose,
    onSaved,
}: CustomModelEditModalProps) => {
    const { t } = useTranslation();
    const [form] = Form.useForm<ModelForm>();
    const [saving, setSaving] = useState(false);
    const isNew = entry === null;

    useEffect(() => {
        if (!open) return;
        form.setFieldsValue({
            model: entry?.model ?? "",
            series: entry?.series ?? "",
            episodes: entry?.episodes ?? "",
            title: entry?.title ?? "",
            language: entry?.language ?? "de-de",
            category: String(entry?.category ?? ""),
            tracks: entry?.tracks ?? [],
            audio_id: entry?.audio_id ?? [],
            hash: entry?.hash ?? [],
            pic: entry?.pic ?? "",
        });
    }, [open, entry, form]);

    const save = async () => {
        const values = await form.validateFields();
        const { model, ...rest } = values;
        setSaving(true);
        try {
            if (isNew) await bffApi.createCustomTonie({ model: model.trim(), ...rest });
            else await bffApi.updateCustomTonie(entry.model, rest);
            message.success(t("bff.modelGallery.saved"));
            onSaved();
        } catch (err) {
            message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown"));
        } finally {
            setSaving(false);
        }
    };

    const tags = (id: string, hint?: string) => (
        <Select mode="tags" open={false} tokenSeparators={[",", "\n"]} id={id} placeholder={hint} />
    );

    return (
        <Modal
            open={open}
            title={
                isNew
                    ? t("bff.modelGallery.createTitle")
                    : t("bff.modelGallery.editTitle", { model: entry?.model })
            }
            onCancel={onClose}
            onOk={() => void save()}
            okText={t("bff.common.save")}
            cancelText={t("bff.common.cancel")}
            confirmLoading={saving}
            okButtonProps={{ id: "custom-model-save" }}
            width={640}
            destroyOnHidden
        >
            <Form<ModelForm> form={form} layout="vertical">
                <Form.Item
                    name="model"
                    label={t("bff.modelGallery.fields.model")}
                    extra={isNew ? t("bff.modelGallery.fields.modelHint") : undefined}
                    rules={[
                        { required: true, message: t("bff.modelGallery.fields.modelRequired") },
                        {
                            pattern: /^[A-Za-z0-9._-]{1,64}$/,
                            message: t("bff.modelGallery.fields.modelPattern"),
                        },
                    ]}
                >
                    <Input id="custom-model-model" disabled={!isNew} />
                </Form.Item>
                <Form.Item
                    name="series"
                    label={t("bff.catalog.fields.series")}
                    rules={[{ required: true, whitespace: true, message: t("bff.modelGallery.fields.seriesRequired") }]}
                >
                    <Input id="custom-model-series" />
                </Form.Item>
                <Form.Item name="episodes" label={t("bff.catalog.fields.episodes")}>
                    <Input id="custom-model-episodes" />
                </Form.Item>
                <Form.Item name="title" label={t("bff.catalog.fields.title")}>
                    <Input />
                </Form.Item>
                <Space wrap>
                    <Form.Item name="language" label={t("bff.catalog.fields.language")}>
                        <Input placeholder="de-de" style={{ width: 120 }} />
                    </Form.Item>
                    <Form.Item name="category" label={t("bff.catalog.fields.category")}>
                        <Input style={{ width: 200 }} />
                    </Form.Item>
                </Space>
                <Form.Item
                    name="tracks"
                    label={t("bff.catalog.fields.tracks")}
                    extra={t("bff.catalog.fields.tracksHint")}
                >
                    {tags("custom-model-tracks")}
                </Form.Item>
                <Form.Item
                    name="audio_id"
                    label={t("bff.modelGallery.fields.audioId")}
                    extra={t("bff.modelGallery.fields.audioHint")}
                    rules={[
                        {
                            validator: (_, v: string[]) =>
                                (v ?? []).every((x) => /^\d{1,20}$/.test(x))
                                    ? Promise.resolve()
                                    : Promise.reject(
                                          new Error(t("bff.modelGallery.fields.audioIdPattern")),
                                      ),
                        },
                    ]}
                >
                    {tags("custom-model-audio-id")}
                </Form.Item>
                <Form.Item
                    name="hash"
                    label={t("bff.modelGallery.fields.hash")}
                    rules={[
                        {
                            validator: (_, v: string[]) =>
                                (v ?? []).every((x) => /^[0-9a-fA-F]{40}$/.test(x))
                                    ? Promise.resolve()
                                    : Promise.reject(
                                          new Error(t("bff.modelGallery.fields.hashPattern")),
                                      ),
                        },
                    ]}
                >
                    {tags("custom-model-hash")}
                </Form.Item>
                <Form.Item name="pic" label={t("bff.catalog.fields.pic")}>
                    <CustomImagePicker />
                </Form.Item>
            </Form>
        </Modal>
    );
};

export default CustomModelEditModal;
