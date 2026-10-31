/**
 * Besitzer einer Figur als Chip - fuer die Info-Ansicht und die Uebersichtskarte.
 *
 * Reine Anzeige. Zugewiesen wird im Edit-Dialog (TonieOwnerEditor).
 */

import { useTranslation } from "react-i18next";
import { Tag, Tooltip, Typography } from "antd";
import { UserOutlined } from "@ant-design/icons";

import { useBff } from "../../bff/BffContext";
import { useOwnerAssignments } from "../../bff/ownerAssignments";

const { Text } = Typography;

interface TonieOwnerTagProps {
    /** RUID der Figur (16 Hex-Zeichen). */
    tonieUid: string;
    /**
     * "compact" ist die Variante fuer die Uebersichtskarte: nur der Chip, und
     * nichts, wenn die Figur niemandem gehoert. "section" ist der beschriftete
     * Abschnitt fuer den Info-Dialog.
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
            <Tooltip title={shared.length > 0 ? t("bff.shares.with", { names: shared.join(", ") }) : undefined}>
                <Tag color={owner.color ?? undefined} icon={<UserOutlined />} style={{ marginInlineEnd: 0 }}>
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
                            <Text type="secondary">{t("bff.shares.with", { names: (owner.sharedWith ?? []).join(", ") })}</Text>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};

export default TonieOwnerTag;
