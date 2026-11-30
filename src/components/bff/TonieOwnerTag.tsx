/**
 * Owner of a tonie as a chip - for the info view and the overview card.
 *
 * Display only. Assignment happens in the edit dialog (TonieOwnerEditor).
 */

import { useTranslation } from "react-i18next";
import { Tag, Tooltip, Typography } from "antd";
import { UserOutlined } from "@ant-design/icons";

import { useBff } from "../../bff/BffContext";
import { useOwnerAssignments } from "../../bff/ownerAssignments";

const { Text } = Typography;

interface TonieOwnerTagProps {
    /** RUID of the tonie (16 hex characters). */
    tonieUid: string;
    /**
     * "compact" is the variant for the overview card: just the chip, and
     * nothing if the tonie belongs to nobody. "section" is the labelled
     * section for the info dialog.
     */
    variant?: "section" | "compact";
}

export const TonieOwnerTag = ({ tonieUid, variant = "section" }: TonieOwnerTagProps) => {
    const { t } = useTranslation();
    const { available } = useBff();
    const assignments = useOwnerAssignments(available);

    if (!available || !tonieUid) return null;

    const owner = assignments.get(tonieUid.toLowerCase());

    if (variant === "compact") {
        if (owner === undefined) return null;
        const shared = owner.sharedWith ?? [];
        return (
            <Tooltip
                title={
                    shared.length > 0
                        ? t("bff.shares.with", { names: shared.join(", ") })
                        : undefined
                }
            >
                <Tag
                    color={owner.color ?? undefined}
                    icon={<UserOutlined />}
                    style={{ marginInlineEnd: 0 }}
                >
                    {owner.ownerName}
                    {shared.length > 0 && <span data-testid="tonie-shared"> +{shared.length}</span>}
                </Tag>
            </Tooltip>
        );
    }

    return (
        <div style={{ marginTop: 16 }}>
            <strong>{t("bff.owners.title")}</strong>
            <div style={{ marginTop: 4 }}>
                {owner === undefined ? (
                    <Text type="secondary">{t("bff.owners.none")}</Text>
                ) : (
                    <>
                        <Tag color={owner.color ?? undefined} icon={<UserOutlined />}>
                            {owner.ownerName}
                        </Tag>
                        {(owner.sharedWith ?? []).length > 0 && (
                            <Text type="secondary">
                                {t("bff.shares.with", {
                                    names: (owner.sharedWith ?? []).join(", "),
                                })}
                            </Text>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};

export default TonieOwnerTag;
