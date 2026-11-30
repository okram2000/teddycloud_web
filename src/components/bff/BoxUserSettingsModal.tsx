/**
 * Settings of the user's own box: volume, slap, LED.
 *
 * Deliberately small instead of the core's full settings page - cloud, content
 * directory and everything global stay with the admin (BFF box-settings.ts).
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Form, Modal, Select, Spin, Switch, message } from "antd";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import type { BffBoxSettings } from "../../types/bffTypes";

interface BoxUserSettingsModalProps {
    open: boolean;
    boxId: string;
    boxName: string;
    onClose: () => void;
}

export const BoxUserSettingsModal = ({
    open,
    boxId,
    boxName,
    onClose,
}: BoxUserSettingsModalProps) => {
    const { t } = useTranslation();
    const [form] = Form.useForm<BffBoxSettings>();
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

    const fail = (err: unknown) =>
        message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown"));

    useEffect(() => {
        if (!open) return;
        setLoading(true);
        bffApi
            .getBoxSettings(boxId)
            .then(({ settings }) => form.setFieldsValue(settings))
            .catch(fail)
            .finally(() => setLoading(false));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, boxId]);

    const save = async () => {
        setSaving(true);
        try {
            await bffApi.saveBoxSettings(boxId, form.getFieldsValue());
            message.success(t("bff.boxSettings.saved"));
            onClose();
        } catch (err) {
            fail(err);
        } finally {
            setSaving(false);
        }
    };

    const volume = [0, 1, 2, 3].map((value) => ({ value, label: `${(value + 1) * 25} %` }));
    const led = [
        { value: 0, label: t("bff.boxSettings.ledOn") },
        { value: 2, label: t("bff.boxSettings.ledDimmed") },
        { value: 1, label: t("bff.boxSettings.ledOff") },
    ];

    return (
        <Modal
            open={open}
            title={t("bff.boxSettings.title", { name: boxName })}
            onCancel={onClose}
            onOk={() => void save()}
            okText={t("bff.common.save")}
            cancelText={t("bff.common.cancel")}
            confirmLoading={saving}
            okButtonProps={{ disabled: loading, id: "box-settings-save" }}
            destroyOnHidden
        >
            <Spin spinning={loading}>
                <Form<BffBoxSettings> form={form} layout="vertical">
                    <Form.Item name="maxVolSpeaker" label={t("bff.boxSettings.maxVolSpeaker")}>
                        <Select options={volume} id="box-settings-vol-spk" />
                    </Form.Item>
                    <Form.Item name="maxVolHeadphone" label={t("bff.boxSettings.maxVolHeadphone")}>
                        <Select options={volume} id="box-settings-vol-hdp" />
                    </Form.Item>
                    <Form.Item
                        name="slapEnabled"
                        label={t("bff.boxSettings.slapEnabled")}
                        valuePropName="checked"
                    >
                        <Switch id="box-settings-slap" />
                    </Form.Item>
                    <Form.Item
                        name="slapBackLeft"
                        label={t("bff.boxSettings.slapBackLeft")}
                        valuePropName="checked"
                        extra={t("bff.boxSettings.slapBackLeftHint")}
                    >
                        <Switch />
                    </Form.Item>
                    <Form.Item name="led" label={t("bff.boxSettings.led")}>
                        <Select options={led} id="box-settings-led" />
                    </Form.Item>
                </Form>
            </Spin>
        </Modal>
    );
};

export default BoxUserSettingsModal;
