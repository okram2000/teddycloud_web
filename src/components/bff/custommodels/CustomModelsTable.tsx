/**
 * Custom tonie models from tonies.custom.json: list, new, edit, delete
 * (admin only). Entries the BFF created for song metadata or
 * tonie images (bff-song-*, bff-tonie-*) are included, but are
 * maintained there - here they are only marked.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Image, Input, Popconfirm, Space, Table, Tag, message } from "antd";
import { DeleteOutlined, EditOutlined, PlusOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../../bff/bffApi";
import type { BffCustomTonie } from "../../../types/bffTypes";
import { CustomModelEditModal } from "./CustomModelEditModal";

const isManaged = (model: string): boolean => /^bff-(song|tonie)-/.test(model);

interface CustomModelsTableProps {
    /** After every change - e.g. so the gallery reloads "used by". */
    onChanged?: () => void;
}

export const CustomModelsTable = ({ onChanged }: CustomModelsTableProps) => {
    const { t } = useTranslation();
    const [entries, setEntries] = useState<BffCustomTonie[]>([]);
    const [loading, setLoading] = useState(true);
    const [filter, setFilter] = useState("");
    const [editing, setEditing] = useState<BffCustomTonie | null | undefined>(undefined);

    const fail = (err: unknown) =>
        message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown"));

    const load = useCallback(() => {
        setLoading(true);
        bffApi
            .listCustomTonies()
            .then(({ entries: list }) => setEntries(list))
            .catch(fail)
            .finally(() => setLoading(false));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(load, [load]);

    const remove = async (model: string) => {
        try {
            await bffApi.deleteCustomTonie(model);
            message.success(t("bff.modelGallery.deleted"));
            load();
            onChanged?.();
        } catch (err) {
            fail(err);
        }
    };

    const needle = filter.trim().toLowerCase();
    const shown = entries.filter(
        (entry) =>
            needle === "" ||
            [entry.model, entry.series, entry.episodes, entry.title].some((value) =>
                String(value ?? "")
                    .toLowerCase()
                    .includes(needle),
            ),
    );

    return (
        <>
            <Space style={{ marginBottom: 12 }} wrap>
                <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={() => setEditing(null)}
                    id="custom-model-new"
                >
                    {t("bff.modelGallery.create")}
                </Button>
                <Input.Search
                    allowClear
                    placeholder={t("bff.modelGallery.search")}
                    onChange={(e) => setFilter(e.target.value)}
                    style={{ width: 260 }}
                />
            </Space>
            <Table<BffCustomTonie>
                rowKey="model"
                size="small"
                loading={loading}
                dataSource={shown}
                pagination={{ pageSize: 20, hideOnSinglePage: true }}
                data-testid="custom-models"
                columns={[
                    {
                        title: "",
                        dataIndex: "pic",
                        width: 64,
                        render: (pic: string) =>
                            pic ? (
                                <Image
                                    src={pic}
                                    width={48}
                                    height={48}
                                    style={{ objectFit: "contain" }}
                                />
                            ) : null,
                    },
                    {
                        title: t("bff.modelGallery.fields.model"),
                        dataIndex: "model",
                        render: (model: string) => (
                            <Space size={4}>
                                <code>{model}</code>
                                {isManaged(model) && <Tag>{t("bff.modelGallery.managed")}</Tag>}
                            </Space>
                        ),
                    },
                    { title: t("bff.catalog.fields.series"), dataIndex: "series" },
                    { title: t("bff.catalog.fields.episodes"), dataIndex: "episodes" },
                    { title: t("bff.catalog.fields.language"), dataIndex: "language", width: 90 },
                    {
                        title: "",
                        width: 96,
                        render: (_: unknown, entry) => (
                            <Space>
                                <Button
                                    size="small"
                                    icon={<EditOutlined />}
                                    onClick={() => setEditing(entry)}
                                    data-testid={`custom-model-edit-${entry.model}`}
                                    aria-label={t("bff.modelGallery.edit")}
                                />
                                <Popconfirm
                                    title={t("bff.modelGallery.deleteConfirm", {
                                        model: entry.model,
                                    })}
                                    okText={t("bff.common.yes")}
                                    cancelText={t("bff.common.no")}
                                    onConfirm={() => void remove(entry.model)}
                                >
                                    <Button
                                        size="small"
                                        danger
                                        icon={<DeleteOutlined />}
                                        data-testid={`custom-model-delete-${entry.model}`}
                                        aria-label={t("bff.common.delete")}
                                    />
                                </Popconfirm>
                            </Space>
                        ),
                    },
                ]}
            />
            <CustomModelEditModal
                open={editing !== undefined}
                entry={editing ?? null}
                onClose={() => setEditing(undefined)}
                onSaved={() => {
                    setEditing(undefined);
                    load();
                    onChanged?.();
                }}
            />
        </>
    );
};

export default CustomModelsTable;
