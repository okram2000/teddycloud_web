// to be refactored

import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal, Form, Input, Button, Col, Row, Tooltip, Alert, Upload, Space } from "antd";
import { InfoCircleOutlined, UploadOutlined } from "@ant-design/icons";

import { TonieCardProps } from "../../types/tonieTypes";

import { TeddyCloudApi } from "../../api";
import { defaultAPIConfig } from "../../config/defaultApiConfig";
import CodeSnippet from "../common/elements/CodeSnippet";
import { useTeddyCloud } from "../../contexts/TeddyCloudContext";
import { NotificationTypeEnum } from "../../types/teddyCloudNotificationTypes";
import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";

const api = new TeddyCloudApi(defaultAPIConfig());

interface ToniesCustomJsonEditorProps {
    open: boolean;
    onClose: () => void;
    setValue?: (value: any) => void;
    props?: any;
    tonieCardProps?: TonieCardProps;
    audioId?: number;
    hash?: string;
}

export const ToniesCustomJsonEditor: React.FC<ToniesCustomJsonEditorProps> = ({
    open,
    onClose,
    setValue,
    props,
    tonieCardProps,
    audioId,
    hash,
}) => {
    const { t } = useTranslation();
    const { addNotification } = useTeddyCloud();
    const [form] = Form.useForm();
    // Laeuft der BFF-Sidecar, wird wirklich gespeichert; sonst bleibt es beim
    // Copy-Paste-Fragment wie bisher (docs/adr/0001-bff-sidecar.md).
    const { available: bffAvailable } = useBff();
    const [saving, setSaving] = useState(false);
    const [uploading, setUploading] = useState(false);

    useEffect(() => {
        if (open) {
            resetForm();
        }
        if (open && tonieCardProps) {
            // to do prefill form
            form.setFieldsValue({
                series: tonieCardProps.tonieInfo.series,
                episodes: tonieCardProps.tonieInfo.episode,
                model: tonieCardProps.tonieInfo.model,
                language: tonieCardProps.tonieInfo.language,
                pic: tonieCardProps.tonieInfo.picture,
                tracks: tonieCardProps.tonieInfo.tracks,
            });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, tonieCardProps, form]);

    /**
     * Bringt die Formularwerte in das Format von tonies.custom.json.
     *
     * Der C-Parser (src/src/toniesJson.c:317-390) erwartet Strings, wo im
     * Formular Zahlen stehen koennten, und Arrays fuer audio_id/hash. Leere
     * Eingaben muessen raus - "" waere kein gueltiger Zahlen-String.
     */
    const toCustomTonie = (values: any) => {
        const paare = (values.audio_id || []).filter(
            (paar: { audio_id?: string; hash?: string }) =>
                paar && paar.audio_id && paar.audio_id.trim() && paar.hash && paar.hash.trim()
        );

        const tracks = (values.tracks || [])
            .map((eintrag: { track?: string } | string) =>
                typeof eintrag === "string" ? eintrag : eintrag?.track || ""
            )
            .filter((track: string) => track.trim() !== "");

        const eintrag: Record<string, unknown> = {
            model: (values.model || "").trim(),
            audio_id: paare.map((paar: { audio_id: string }) => paar.audio_id.trim()),
            hash: paare.map((paar: { hash: string }) => paar.hash.trim()),
            tracks,
        };

        for (const feld of ["no", "title", "series", "episodes", "release", "language", "category", "pic"]) {
            const wert = values[feld];
            if (wert !== undefined && wert !== null && String(wert).trim() !== "") {
                eintrag[feld] = String(wert).trim();
            }
        }
        return eintrag as { model: string };
    };

    const handleFinish = async (values: any) => {
        const eintrag = toCustomTonie(values);

        if (!bffAvailable) {
            // Fallback wie bisher: Fragment anzeigen, der Nutzer kopiert es selbst.
            setJsonData(eintrag as any);
            setJsonViewerModalOpened(true);
            return;
        }

        setSaving(true);
        try {
            await bffApi.createCustomTonie(eintrag);

            // Gegenprobe: hat der Core den Eintrag nach dem Reload wirklich?
            const sicht = await bffApi.customTonieCoreView(eintrag.model);

            addNotification(
                sicht.visibleInCore ? NotificationTypeEnum.Success : NotificationTypeEnum.Warning,
                t("bff.customTonies.savedTitle"),
                sicht.visibleInCore ? t("bff.customTonies.savedText") : t("bff.customTonies.coreNotVisible"),
                t("tonies.addToniesCustomJsonEntry")
            );

            // Wird der Editor aus der Artikelsuche heraus benutzt, den Modellschluessel zurueckgeben.
            if (setValue && props?.onChange) {
                setValue(eintrag.model);
                props.onChange(eintrag.model);
            }

            resetForm();
            onClose();
        } catch (error) {
            const nachricht = error instanceof BffRequestError ? error.message : String(error);
            addNotification(
                NotificationTypeEnum.Error,
                t("bff.customTonies.errorTitle"),
                nachricht,
                t("tonies.addToniesCustomJsonEntry")
            );
        } finally {
            setSaving(false);
        }
    };

    /** Laedt ein Bild in data/www/custom_img/ und traegt den Pfad als `pic` ein. */
    const handlePicUpload = async (file: File): Promise<boolean> => {
        setUploading(true);
        try {
            const bild = await bffApi.uploadImage(file);
            form.setFieldsValue({ pic: bild.url });
        } catch (error) {
            const nachricht = error instanceof BffRequestError ? error.message : String(error);
            addNotification(
                NotificationTypeEnum.Error,
                t("bff.customTonies.errorTitle"),
                nachricht,
                t("tonies.addToniesCustomJsonEntry")
            );
        } finally {
            setUploading(false);
        }
        // false: antd soll den Upload nicht selbst ausfuehren.
        return false;
    };

    const handleOk = () => {
        form.submit();
    };

    const handleCancel = () => {
        resetForm();
        onClose();
    };
    const resetForm = () => {
        form.resetFields();
        form.setFieldsValue({
            audio_id: [{ audio_id: audioId ? audioId : "", hash: hash ? hash : "" }],
            tracks: [{ track: "" }],
        });
    };

    // just for now, can be removed later when API is available
    const [jsonData, setJsonData] = useState<string>("");
    const [jsonViewerModalOpened, setJsonViewerModalOpened] = useState(false);

    const jsonViewerModalFooter = (
        <Button type="primary" onClick={() => handleJsonViewerModalClose()}>
            {t("tonies.informationModal.ok")}
        </Button>
    );

    const handleJsonViewerModalClose = () => {
        setJsonViewerModalOpened(false);
        handleCancel();
    };

    const jsonViewerModal = (
        <Modal
            footer={jsonViewerModalFooter}
            width={1000}
            title={"File (you can copy the content to the tonies.custom.json)"}
            open={jsonViewerModalOpened}
            onCancel={handleJsonViewerModalClose}
        >
            {jsonData ? (
                <>
                    <CodeSnippet key="json-readable" language="json" code={JSON.stringify(jsonData, null, 2)} />
                    <div style={{ margin: "16px 0 8px 0" }}>Minimized json:</div>
                    <CodeSnippet
                        key="json-minimized"
                        language="json"
                        showLineNumbers={false}
                        code={JSON.stringify(jsonData, null, 0)}
                    />
                </>
            ) : (
                "Loading..."
            )}
        </Modal>
    );
    // end removal json viewer

    return (
        <>
            <Modal
                title={t("tonies.addNewCustomTonieModal.title")}
                open={open}
                onCancel={handleCancel}
                onOk={handleOk}
                okText={t("tonies.addNewCustomTonieModal.save")}
                confirmLoading={saving}
                width={Math.max(Math.min(window.innerWidth * 0.75, 800), 500)}
            >
                {!bffAvailable ? (
                    <Alert
                        type="info"
                        showIcon={true}
                        title="Work in progress - be aware!"
                        description="Currently, only the generated json fragment is displayed when saving the new model. This is not automatically inserted into the tonies.custom.json. You have to copy this into the file yourself."
                        style={{ marginBottom: 8 }}
                    />
                ) : null}
                <Form form={form} layout="vertical" onFinish={handleFinish}>
                    <Row gutter={[16, 0]}>
                        <Col span={24}>
                            <Row gutter={[16, 0]}>
                                <Col span={8}>
                                    <Form.Item
                                        key="series"
                                        label={[
                                            t("tonies.addNewCustomTonieModal.series"),
                                            <Tooltip
                                                key="series-tooltip"
                                                title={t("tonies.addNewCustomTonieModal.seriesHint")}
                                            >
                                                <InfoCircleOutlined style={{ marginLeft: 2 }} />
                                            </Tooltip>,
                                        ]}
                                        name="series"
                                        rules={[
                                            {
                                                required: true,
                                                message: t("tonies.addNewCustomTonieModal.seriesRequired"),
                                            },
                                        ]}
                                    >
                                        <Input style={{ width: "100%" }} />
                                    </Form.Item>
                                </Col>
                                <Col span={10}>
                                    <Form.Item
                                        key="episodes"
                                        label={[
                                            t("tonies.addNewCustomTonieModal.episode"),
                                            <Tooltip
                                                key="episodes-tooltip"
                                                title={t("tonies.addNewCustomTonieModal.episodeHint")}
                                            >
                                                <InfoCircleOutlined style={{ marginLeft: 2 }} />
                                            </Tooltip>,
                                        ]}
                                        name="episodes"
                                    >
                                        <Input style={{ width: "100%" }} />
                                    </Form.Item>
                                </Col>
                                <Col span={6}>
                                    <Form.Item
                                        key="language"
                                        label={[
                                            t("tonies.addNewCustomTonieModal.language"),
                                            <Tooltip
                                                key="language-tooltip"
                                                title={t("tonies.addNewCustomTonieModal.languageHint")}
                                            >
                                                <InfoCircleOutlined style={{ marginLeft: 2 }} />
                                            </Tooltip>,
                                        ]}
                                        name="language"
                                    >
                                        <Input style={{ width: "100%" }} />
                                    </Form.Item>
                                </Col>
                            </Row>
                        </Col>
                        <Col span={24}>
                            <Row gutter={[16, 0]}>
                                <Col span={8}>
                                    <Form.Item
                                        key="model"
                                        label={t("tonies.addNewCustomTonieModal.model")}
                                        name="model"
                                        rules={[
                                            {
                                                required: true,
                                                message: t("tonies.addNewCustomTonieModal.modelRequired"),
                                            },
                                        ]}
                                    >
                                        <Input style={{ width: "100%" }} />
                                    </Form.Item>
                                </Col>
                                <Col span={16}>
                                    <Form.Item
                                        key="pic"
                                        label={[
                                            t("tonies.addNewCustomTonieModal.pic"),
                                            bffAvailable ? (
                                                <Tooltip key="pic-tooltip" title={t("bff.customTonies.picHint")}>
                                                    <InfoCircleOutlined style={{ marginLeft: 2 }} />
                                                </Tooltip>
                                            ) : null,
                                        ]}
                                    >
                                        {/* Reason: Form.Item reicht value/onChange nur an sein direktes
                                            Kind weiter - deshalb das innere noStyle-Item um den Input. */}
                                        <Space.Compact style={{ width: "100%" }}>
                                            <Form.Item name="pic" noStyle>
                                                <Input style={{ width: "100%" }} />
                                            </Form.Item>
                                            {bffAvailable ? (
                                                <Upload
                                                    accept="image/png,image/jpeg,image/gif,image/webp"
                                                    showUploadList={false}
                                                    beforeUpload={handlePicUpload}
                                                >
                                                    <Button loading={uploading} icon={<UploadOutlined />}>
                                                        {t("bff.customTonies.picUpload")}
                                                    </Button>
                                                </Upload>
                                            ) : null}
                                        </Space.Compact>
                                    </Form.Item>
                                </Col>
                            </Row>
                        </Col>
                        <Col span={24}>
                            <Row gutter={[16, 0]}>
                                <Col span={8}>
                                    <Form.Item key="no" label={t("tonies.addNewCustomTonieModal.no")} name="no">
                                        <Input style={{ width: "100%" }} />
                                    </Form.Item>
                                </Col>
                                <Col span={16}>
                                    <Form.Item
                                        key="title"
                                        label={[
                                            t("tonies.addNewCustomTonieModal.formfieldTitle"),
                                            <Tooltip
                                                key="title-tooltip"
                                                title={t("tonies.addNewCustomTonieModal.formfieldTitleHint")}
                                            >
                                                <InfoCircleOutlined style={{ marginLeft: 2 }} />
                                            </Tooltip>,
                                        ]}
                                        name="title"
                                    >
                                        <Input style={{ width: "100%" }} />
                                    </Form.Item>
                                </Col>
                            </Row>
                        </Col>
                        <Col span={24}>
                            <Row gutter={[16, 0]}>
                                <Col span={8}>
                                    <Form.Item
                                        key="release"
                                        label={t("tonies.addNewCustomTonieModal.release")}
                                        name="release"
                                    >
                                        <Input style={{ width: "100%" }} />
                                    </Form.Item>
                                </Col>
                                <Col span={16}>
                                    <Form.Item
                                        key="category"
                                        label={t("tonies.addNewCustomTonieModal.category")}
                                        name="category"
                                    >
                                        <Input style={{ width: "100%" }} />
                                    </Form.Item>
                                </Col>
                            </Row>
                        </Col>
                        <Col span={24}>
                            <Row gutter={[16, 0]}>
                                <Col span={24}>
                                    <Form.List key="audio-id-hash-list" name="audio_id">
                                        {(fields, { add, remove }) => (
                                            <>
                                                {fields.map(({ key, name, ...restField }, index) => (
                                                    <Row key={`audio-id-hash-row-${key}`} gutter={[16, 0]}>
                                                        <Col span={8}>
                                                            <Form.Item
                                                                {...restField}
                                                                key={`audio-id-${key}`}
                                                                name={[name, "audio_id"]}
                                                                label={
                                                                    <div key={`audio-id-label-${key}`}>
                                                                        {index === 0
                                                                            ? t("tonies.addNewCustomTonieModal.audioId")
                                                                            : ""}
                                                                    </div>
                                                                }
                                                            >
                                                                <Input style={{ width: "100%" }} />
                                                            </Form.Item>
                                                        </Col>
                                                        <Col span={16}>
                                                            <Form.Item
                                                                {...restField}
                                                                key={`hash-${key}`}
                                                                name={[name, "hash"]}
                                                                label={
                                                                    <div key={`hash-label-${key}`}>
                                                                        {index === 0
                                                                            ? t("tonies.addNewCustomTonieModal.hash")
                                                                            : ""}
                                                                    </div>
                                                                }
                                                            >
                                                                <Input
                                                                    style={{ width: "100%" }}
                                                                    suffix={
                                                                        <Button
                                                                            key={`audio-id-hash-remove-${key}`}
                                                                            type="link"
                                                                            onClick={() => remove(name)}
                                                                            style={{ height: "auto", margin: -2 }}
                                                                        >
                                                                            {t("tonies.addNewCustomTonieModal.remove")}
                                                                        </Button>
                                                                    }
                                                                />
                                                            </Form.Item>
                                                        </Col>
                                                    </Row>
                                                ))}
                                                <Form.Item key="add-audio-id-hash">
                                                    <Button type="dashed" onClick={() => add()} block>
                                                        {t("tonies.addNewCustomTonieModal.addAudioIdHash")}
                                                    </Button>
                                                </Form.Item>
                                            </>
                                        )}
                                    </Form.List>
                                </Col>
                            </Row>
                        </Col>
                        <Col span={24}>
                            <Form.List key="track-list" name="tracks">
                                {(fields, { add, remove }) => (
                                    <>
                                        {fields.map(({ key, name, ...restField }, index) => (
                                            <Row key={`track-row-${key}`} gutter={[16, 0]}>
                                                <Col span={24}>
                                                    <Form.Item
                                                        {...restField}
                                                        key={`track-${key}`}
                                                        name={[name, "track"]}
                                                        label={
                                                            <div key={`track-label-${key}`}>
                                                                {index === 0
                                                                    ? t("tonies.addNewCustomTonieModal.track")
                                                                    : ""}
                                                            </div>
                                                        }
                                                    >
                                                        <Input
                                                            key={"input-track-" + key}
                                                            style={{ width: "100%" }}
                                                            suffix={
                                                                <Button
                                                                    key={`track-remove-${key}`}
                                                                    type="link"
                                                                    onClick={() => remove(name)}
                                                                    style={{ height: "auto", margin: -2 }}
                                                                >
                                                                    {t("tonies.addNewCustomTonieModal.remove")}
                                                                </Button>
                                                            }
                                                        />
                                                    </Form.Item>
                                                </Col>
                                            </Row>
                                        ))}
                                        <Form.Item key="add-track">
                                            <Button type="dashed" onClick={() => add()} block>
                                                {t("tonies.addNewCustomTonieModal.addTrack")}
                                            </Button>
                                        </Form.Item>
                                    </>
                                )}
                            </Form.List>
                        </Col>
                    </Row>
                </Form>
            </Modal>
            {/* remove next line later when API is available */}
            {jsonViewerModal}
        </>
    );
};

export default ToniesCustomJsonEditor;
