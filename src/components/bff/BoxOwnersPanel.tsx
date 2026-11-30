/**
 * Box ownership (ADR 0002): which box belongs to whom? New tonies placed on a
 * box for the first time automatically get its owner.
 *
 * Admins set the owner, users only see their own boxes.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Card, Select, Table, Tag, Tooltip, message } from "antd";
import { SyncOutlined } from "@ant-design/icons";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBff } from "../../bff/BffContext";
import { useBffAuth } from "../../bff/BffAuthContext";
import type { BffBox, BffOwner } from "../../types/bffTypes";

interface BoxOwnersPanelProps {
    /** Called after "Check now", e.g. so that hints reload. */
    onPolled?: () => void;
}

export const BoxOwnersPanel = ({ onPolled }: BoxOwnersPanelProps) => {
    const { t } = useTranslation();
    const { info } = useBff();
    const { isAdmin } = useBffAuth();
    const [boxes, setBoxes] = useState<BffBox[]>([]);
    const [owners, setOwners] = useState<BffOwner[]>([]);
    const [loading, setLoading] = useState(true);
    const [polling, setPolling] = useState(false);

    const fail = useCallback(
        (err: unknown) =>
            message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown")),
        [t],
    );

    const reload = useCallback(async () => {
        setLoading(true);
        try {
            const [b, o] = await Promise.all([
                bffApi.listBoxes(),
                isAdmin ? bffApi.listOwners() : { owners: [] },
            ]);
            setBoxes(b.boxes);
            setOwners(o.owners);
        } catch (err) {
            fail(err);
        } finally {
            setLoading(false);
        }
    }, [fail, isAdmin]);

    useEffect(() => {
        if (info?.features.boxes) void reload();
    }, [info, reload]);

    if (!info?.features.boxes) return null;

    const setOwner = async (box: BffBox, ownerId: number | null) => {
        try {
            await bffApi.setBoxOwner(box.id, ownerId);
            await reload();
        } catch (err) {
            fail(err);
        }
    };

    const poll = async () => {
        setPolling(true);
        try {
            await bffApi.pollBoxes();
            await reload();
            onPolled?.();
        } catch (err) {
            fail(err);
        } finally {
            setPolling(false);
        }
    };

    return (
        <Card
            size="small"
            title={t("bff.boxes.title")}
            style={{ margin: "16px 0" }}
            extra={
                isAdmin && (
                    <Tooltip title={t("bff.boxes.pollHint")}>
                        <Button
                            size="small"
                            icon={<SyncOutlined spin={polling} />}
                            onClick={() => void poll()}
                        >
                            {t("bff.boxes.poll")}
                        </Button>
                    </Tooltip>
                )
            }
        >
            <p style={{ marginTop: 0 }}>{t("bff.boxes.explanation")}</p>
            <Table<BffBox>
                rowKey="id"
                size="small"
                loading={loading}
                dataSource={boxes}
                pagination={false}
                locale={{ emptyText: t(isAdmin ? "bff.boxes.none" : "bff.boxes.noneOwn") }}
                columns={[
                    {
                        title: t("bff.boxes.name"),
                        dataIndex: "name",
                        render: (name, box) => name || box.commonName,
                    },
                    { title: t("bff.boxes.id"), dataIndex: "id" },
                    {
                        title: t("bff.boxes.owner"),
                        key: "owner",
                        render: (_, box) =>
                            isAdmin ? (
                                <Select
                                    allowClear
                                    size="small"
                                    style={{ minWidth: 180 }}
                                    value={box.owner?.id}
                                    placeholder={t("bff.boxes.noOwner")}
                                    onChange={(value?: number) => void setOwner(box, value ?? null)}
                                    options={owners.map((owner) => ({
                                        value: owner.id,
                                        label: owner.name,
                                    }))}
                                    data-testid={`box-owner-${box.id}`}
                                />
                            ) : box.owner ? (
                                <Tag color={box.owner.color ?? undefined}>{box.owner.name}</Tag>
                            ) : (
                                "–"
                            ),
                    },
                    {
                        title: t("bff.boxes.lastTonie"),
                        key: "last",
                        render: (_, box) =>
                            box.lastRuid
                                ? `${box.lastRuid}${box.lastRuidTime ? ` · ${new Date(box.lastRuidTime * 1000).toLocaleString()}` : ""}`
                                : "–",
                    },
                ]}
            />
        </Card>
    );
};

export default BoxOwnersPanel;
