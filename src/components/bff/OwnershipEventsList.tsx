/**
 * Assignment notifications (ADR 0002) as a separate list under "Tonies":
 * "Tonie X was assigned to Anna", "Ben's tonie was placed on Anna's box".
 *
 * A tonie with an owner never changes hands automatically - it is switched
 * manually here: the previous owner hands it over to the box owner, an admin
 * can set any owner.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Popconfirm, Select, Space, Switch, Table, Tag, message } from "antd";

import { bffApi, BffRequestError } from "../../bff/bffApi";
import { useBffAuth } from "../../bff/BffAuthContext";
import type { BffOwner, BffOwnerAssignment, BffOwnershipEvent } from "../../types/bffTypes";

/** Display name of a tonie if the overview knows it; otherwise the RUID. */
type TonieName = (ruid: string) => string | undefined;

const NO_OWNER = 0;

export const OwnershipEventsList = ({ tonieName }: { tonieName?: TonieName }) => {
    const { t } = useTranslation();
    const { user, isAdmin } = useBffAuth();
    const [events, setEvents] = useState<BffOwnershipEvent[]>([]);
    const [assignments, setAssignments] = useState<BffOwnerAssignment[]>([]);
    const [owners, setOwners] = useState<BffOwner[]>([]);
    const [showDone, setShowDone] = useState(false);
    const [loading, setLoading] = useState(true);

    const fail = useCallback(
        (err: unknown) =>
            message.error(err instanceof BffRequestError ? err.message : t("bff.errors.unknown")),
        [t],
    );

    const reload = useCallback(async () => {
        try {
            const [ev, as, ow] = await Promise.all([
                bffApi.listOwnershipEvents(!showDone),
                bffApi.listOwnerAssignments(),
                bffApi.listOwners(),
            ]);
            setEvents(ev.events);
            setAssignments(as.assignments);
            setOwners(ow.owners);
        } catch (err) {
            fail(err);
        } finally {
            setLoading(false);
        }
    }, [showDone, fail]);

    useEffect(() => {
        void reload();
        // Reason: the BFF checks the boxes every few seconds; without reloading
        // here a fresh notification would only show up after F5.
        const timer = window.setInterval(() => void reload(), 15_000);
        return () => window.clearInterval(timer);
    }, [reload]);

    const ownerOf = useMemo(
        () => new Map(assignments.map((entry) => [entry.tonieUid.toLowerCase(), entry])),
        [assignments],
    );

    const act = async (work: () => Promise<unknown>, success?: string) => {
        try {
            await work();
            if (success) message.success(success);
        } catch (err) {
            fail(err);
        } finally {
            await reload();
        }
    };

    const text = (event: BffOwnershipEvent): string => {
        const vars = {
            tonie: tonieName?.(event.tonieUid) ?? event.tonieUid,
            tonieOwner: event.tonieOwnerName ?? "?",
            boxOwner: event.boxOwnerName ?? "?",
            box: event.boxId ?? "",
            count: event.occurrences,
        };
        if (event.kind === "auto_assigned") return t("bff.hints.autoAssigned", vars);
        if (event.kind === "reassigned") return t("bff.hints.reassigned", vars);
        return event.occurrences > 1
            ? t("bff.hints.foreignRepeated", vars)
            : t("bff.hints.foreign", vars);
    };

    /** Handing over is only possible while the tonie still belongs to the reported owner. */
    const canTransfer = (event: BffOwnershipEvent): boolean => {
        if (
            event.kind !== "foreign_tonie" ||
            event.acknowledgedAt !== null ||
            event.boxOwnerId === null
        )
            return false;
        const current = ownerOf.get(event.tonieUid.toLowerCase())?.ownerId ?? null;
        if (current !== event.tonieOwnerId) return false;
        return isAdmin || current === user?.ownerId;
    };

    return (
        <>
            <Space style={{ marginBottom: 16 }}>
                <Switch
                    size="small"
                    checked={showDone}
                    onChange={setShowDone}
                    id="hints-show-done"
                />
                {t("bff.hints.showDone")}
            </Space>
            <Table<BffOwnershipEvent>
                rowKey="id"
                size="small"
                loading={loading}
                dataSource={events}
                pagination={{ pageSize: 50, hideOnSinglePage: true }}
                scroll={{ x: true }}
                locale={{ emptyText: t("bff.hints.empty") }}
                data-testid="ownership-hints"
                columns={[
                    {
                        title: t("bff.hints.when"),
                        dataIndex: "lastAt",
                        width: 170,
                        render: (value: string) => new Date(value).toLocaleString(),
                    },
                    {
                        title: t("bff.hints.message"),
                        key: "message",
                        render: (_, event) => (
                            <Space wrap>
                                <Tag color={event.kind === "foreign_tonie" ? "orange" : "blue"}>
                                    {t(`bff.hints.kinds.${event.kind}`)}
                                </Tag>
                                <span data-testid={`hint-${event.id}`}>{text(event)}</span>
                                {event.acknowledgedAt !== null && <Tag>{t("bff.hints.done")}</Tag>}
                            </Space>
                        ),
                    },
                    {
                        title: t("bff.hints.currentOwner"),
                        key: "owner",
                        render: (_, event) => {
                            const current = ownerOf.get(event.tonieUid.toLowerCase());
                            if (!isAdmin) return current?.ownerName ?? event.tonieOwnerName ?? "–";
                            return (
                                <Select
                                    size="small"
                                    style={{ minWidth: 140 }}
                                    value={current?.ownerId ?? NO_OWNER}
                                    data-testid={`hint-owner-${event.id}`}
                                    onChange={(ownerId: number) =>
                                        void act(() =>
                                            bffApi.setOwnerOfTonie(
                                                event.tonieUid,
                                                ownerId === NO_OWNER ? null : ownerId,
                                            ),
                                        )
                                    }
                                    options={[
                                        { value: NO_OWNER, label: t("bff.hints.noOwner") },
                                        ...owners.map((owner) => ({
                                            value: owner.id,
                                            label: owner.name,
                                        })),
                                    ]}
                                />
                            );
                        },
                    },
                    {
                        title: "",
                        key: "actions",
                        render: (_, event) => (
                            <Space>
                                {canTransfer(event) && (
                                    <Popconfirm
                                        title={t("bff.hints.transferConfirm", {
                                            tonie: tonieName?.(event.tonieUid) ?? event.tonieUid,
                                            name: event.boxOwnerName ?? "?",
                                        })}
                                        okText={t("bff.common.yes")}
                                        cancelText={t("bff.common.no")}
                                        onConfirm={() =>
                                            act(
                                                () => bffApi.transferOwnershipEvent(event.id),
                                                t("bff.hints.transferred", {
                                                    name: event.boxOwnerName ?? "?",
                                                }),
                                            )
                                        }
                                    >
                                        <Button size="small" type="primary">
                                            {t("bff.hints.transfer", {
                                                name: event.boxOwnerName ?? "?",
                                            })}
                                        </Button>
                                    </Popconfirm>
                                )}
                                {event.acknowledgedAt === null && (
                                    <Button
                                        size="small"
                                        onClick={() =>
                                            void act(() =>
                                                bffApi.acknowledgeOwnershipEvent(event.id),
                                            )
                                        }
                                    >
                                        {t("bff.hints.acknowledge")}
                                    </Button>
                                )}
                            </Space>
                        ),
                    },
                ]}
            />
        </>
    );
};

export default OwnershipEventsList;
