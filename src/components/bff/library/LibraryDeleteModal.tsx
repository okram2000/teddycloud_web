/**
 * Deleting in the library via the BFF (ADR 0003).
 *
 * Before confirming, queries for each file who owns it and which tonies
 * play it, and warns clearly if assignments will be removed.
 * Only files the BFF allows are deleted; the rest are listed with a reason.
 * Folders keep using the previous path (admin only).
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, List, Modal, Spin, Tag, Typography, message } from "antd";

import { bffApi, BffRequestError } from "../../../bff/bffApi";
import { useBffAuth } from "../../../bff/BffAuthContext";
import type { BffLibraryUsage } from "../../../types/bffTypes";

export interface LibraryDeleteItem {
    path: string;
    isDir: boolean;
}

interface LibraryDeleteModalProps {
    open: boolean;
    items: LibraryDeleteItem[];
    onClose: () => void;
    /** After deleting (even partially) - reload the list. */
    onDone: () => void;
    /** Previous path for folders (admin only). */
    deleteDir?: (path: string) => Promise<void>;
}

type UsageState = BffLibraryUsage | { error: string };

const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const errorText = (err: unknown): string =>
    err instanceof BffRequestError ? err.message : String(err);

export const LibraryDeleteModal = ({
    open,
    items,
    onClose,
    onDone,
    deleteDir,
}: LibraryDeleteModalProps) => {
    const { t } = useTranslation();
    const { isAdmin } = useBffAuth();
    const [usages, setUsages] = useState<Record<string, UsageState>>({});
    const [loading, setLoading] = useState(false);
    const [deleting, setDeleting] = useState(false);

    // Reason: the caller rebuilds items on every render - the query only runs
    // when the selection really changes.
    const itemsKey = items.map((item) => `${item.isDir ? "d" : "f"}:${item.path}`).join("\n");

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setLoading(true);
        setUsages({});
        Promise.all(
            items
                .filter((item) => !item.isDir)
                .map(async (item): Promise<[string, UsageState]> => {
                    try {
                        return [item.path, await bffApi.getLibraryUsage(item.path)];
                    } catch (err) {
                        return [item.path, { error: errorText(err) }];
                    }
                }),
        )
            .then((entries) => !cancelled && setUsages(Object.fromEntries(entries)))
            .finally(() => !cancelled && setLoading(false));
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, itemsKey]);

    const usageOf = (path: string): BffLibraryUsage | null => {
        const state = usages[path];
        return state !== undefined && !("error" in state) ? state : null;
    };
    const deletableFiles = items.filter(
        (item) => !item.isDir && usageOf(item.path)?.canDelete === true,
    );
    const deletableDirs = isAdmin && deleteDir ? items.filter((item) => item.isDir) : [];
    const affected = deletableFiles.reduce(
        (sum, item) => sum + (usageOf(item.path)?.tonies.length ?? 0),
        0,
    );

    const confirm = async () => {
        setDeleting(true);
        for (const item of deletableFiles) {
            try {
                const result = await bffApi.deleteLibraryFile(item.path, true);
                message.success(
                    result.unassigned.length > 0
                        ? t("bff.library.deletedUnassigned", {
                              name: fileName(item.path),
                              count: result.unassigned.length,
                          })
                        : t("bff.library.deleted", { name: fileName(item.path) }),
                );
            } catch (err) {
                message.error(
                    t("bff.library.failed", { name: fileName(item.path), message: errorText(err) }),
                );
            }
        }
        for (const item of deletableDirs) {
            await deleteDir?.(item.path);
        }
        setDeleting(false);
        onDone();
        onClose();
    };

    const describe = (item: LibraryDeleteItem) => {
        if (item.isDir) {
            return deletableDirs.includes(item) ? null : <Tag>{t("bff.library.folder")}</Tag>;
        }
        const state = usages[item.path];
        if (state === undefined) return null;
        if ("error" in state) return <Typography.Text type="danger">{state.error}</Typography.Text>;
        return (
            <>
                <Typography.Text type="secondary">
                    {state.owner
                        ? t("bff.library.owner", { name: state.owner.name })
                        : t("bff.library.noOwner")}
                </Typography.Text>
                {state.tonies.length > 0 && (
                    <div data-testid="library-delete-tonies">
                        {t("bff.library.usedBy", {
                            names: state.tonies.map((tonie) => tonie.name).join(", "),
                        })}
                    </div>
                )}
                {state.reason === "not_owner" && (
                    <Typography.Text type="danger" style={{ display: "block" }}>
                        {t("bff.library.blockedNotOwner")}
                    </Typography.Text>
                )}
                {state.reason === "used_by_foreign" && (
                    <Typography.Text type="danger" style={{ display: "block" }}>
                        {t("bff.library.blockedForeign", { count: state.foreignCount })}
                    </Typography.Text>
                )}
            </>
        );
    };

    const nothing = !loading && deletableFiles.length === 0 && deletableDirs.length === 0;

    return (
        <Modal
            open={open}
            title={t("bff.library.deleteTitle")}
            okText={t("bff.library.deleteButton")}
            okButtonProps={{
                danger: true,
                disabled: loading || nothing,
                id: "library-delete-confirm",
            }}
            cancelText={t("bff.common.cancel")}
            confirmLoading={deleting}
            onOk={() => void confirm()}
            onCancel={onClose}
            destroyOnHidden
        >
            <Typography.Paragraph>{t("bff.library.deleteIntro")}</Typography.Paragraph>
            {loading ? (
                <Spin tip={t("bff.library.loading")}>
                    <div style={{ minHeight: 48 }} />
                </Spin>
            ) : (
                <>
                    {affected > 0 && (
                        <Alert
                            type="warning"
                            showIcon
                            style={{ marginBottom: 12 }}
                            title={t("bff.library.unassignWarning", { count: affected })}
                            data-testid="library-delete-warning"
                        />
                    )}
                    {nothing && (
                        <Alert
                            type="info"
                            style={{ marginBottom: 12 }}
                            title={t("bff.library.nothingToDelete")}
                        />
                    )}
                    <List
                        size="small"
                        style={{ maxHeight: 320, overflowY: "auto" }}
                        dataSource={items}
                        renderItem={(item) => (
                            <List.Item>
                                <List.Item.Meta
                                    title={fileName(item.path) || item.path}
                                    description={describe(item)}
                                />
                            </List.Item>
                        )}
                    />
                </>
            )}
        </Modal>
    );
};

export default LibraryDeleteModal;
