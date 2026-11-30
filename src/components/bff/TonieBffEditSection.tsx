/**
 * All BFF sections of a tonie's edit dialog in one place.
 *
 * Bundles the individual editors into *one* handle, so the TonieCard only
 * needs to know one `save()` and one "is anything pending?" - and so later
 * sections can be added here without touching the card again.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Divider, Tag } from "antd";

import { useBff } from "../../bff/BffContext";
import { useBffAuth } from "../../bff/BffAuthContext";
import type { BffEditorHandle } from "./bffEditorTypes";
import { TonieCategoryEditor } from "./TonieCategoryEditor";
import { TonieNotesEditor } from "./TonieNotesEditor";
import { TonieOwnerEditor } from "./TonieOwnerEditor";
import { TonieImageEditor } from "./catalog/TonieImageEditor";
import { TonieNameEditor } from "./TonieNameEditor";
import { TonieSharesEditor } from "./TonieSharesEditor";
import { TonieOwnerTag } from "./TonieOwnerTag";

interface TonieBffEditSectionProps {
    /** RUID of the tonie (16 hex characters). */
    tonieUid: string;
    /** Visibility of the edit dialog. */
    open: boolean;
    /** Reports whether any section has unsaved changes. */
    onDirtyChange?: (dirty: boolean) => void;
    /** Image the card currently shows (for comparison in the image editor). */
    currentPicture?: string;
    /** Model name - placeholder for the display name. */
    modelName?: string;
}

export const TonieBffEditSection = forwardRef<BffEditorHandle, TonieBffEditSectionProps>(
    ({ tonieUid, open, onDirtyChange, currentPicture, modelName }, ref) => {
        const { t } = useTranslation();
        const { available, info } = useBff();
        const { isAdmin, user } = useBffAuth();

        const ownerRef = useRef<BffEditorHandle>(null);
        const categoryRef = useRef<BffEditorHandle>(null);
        const notesRef = useRef<BffEditorHandle>(null);
        const imageRef = useRef<BffEditorHandle>(null);
        const nameRef = useRef<BffEditorHandle>(null);
        const sharesRef = useRef<BffEditorHandle>(null);

        const [ownerDirty, setOwnerDirty] = useState(false);
        const [categoriesDirty, setCategoriesDirty] = useState(false);
        const [notesDirty, setNotesDirty] = useState(false);
        const [imageDirty, setImageDirty] = useState(false);
        const [nameDirty, setNameDirty] = useState(false);
        const [sharesDirty, setSharesDirty] = useState(false);
        // A user only sees own tonies here; their image applies only to this
        // tag, the admin's applies to all tonies of the model (BFF catalog.ts).
        const canEditImage = info?.features.catalog === true;
        const canEditName = info?.features.tonieNames === true;

        useEffect(() => {
            onDirtyChange?.(
                ownerDirty ||
                    categoriesDirty ||
                    notesDirty ||
                    imageDirty ||
                    nameDirty ||
                    sharesDirty,
            );
        }, [
            ownerDirty,
            categoriesDirty,
            notesDirty,
            imageDirty,
            nameDirty,
            sharesDirty,
            onDirtyChange,
        ]);

        // Reason: the dialog does not keep its draft when closed -
        // otherwise "unsaved" would stick to the button after cancelling.
        useEffect(() => {
            if (open) return;
            setOwnerDirty(false);
            setCategoriesDirty(false);
            setNotesDirty(false);
            setImageDirty(false);
            setNameDirty(false);
            setSharesDirty(false);
        }, [open]);

        useImperativeHandle(
            ref,
            () => ({
                save: async () => {
                    await nameRef.current?.save();
                    await ownerRef.current?.save();
                    await sharesRef.current?.save();
                    await categoryRef.current?.save();
                    await notesRef.current?.save();
                    await imageRef.current?.save();
                },
            }),
            [],
        );

        const handleOwnerDirty = useCallback((dirty: boolean) => setOwnerDirty(dirty), []);
        const handleCategoriesDirty = useCallback(
            (dirty: boolean) => setCategoriesDirty(dirty),
            [],
        );
        const handleNotesDirty = useCallback((dirty: boolean) => setNotesDirty(dirty), []);
        const handleImageDirty = useCallback((dirty: boolean) => setImageDirty(dirty), []);
        const handleNameDirty = useCallback((dirty: boolean) => setNameDirty(dirty), []);
        const handleSharesDirty = useCallback((dirty: boolean) => setSharesDirty(dirty), []);

        if (!available || !tonieUid) return null;

        return (
            <>
                {canEditName && (
                    <>
                        <Divider orientation="horizontal" titlePlacement="left">
                            {t("bff.names.title")}
                        </Divider>
                        <TonieNameEditor
                            ref={nameRef}
                            tonieUid={tonieUid}
                            open={open}
                            modelName={modelName}
                            onDirtyChange={handleNameDirty}
                        />
                    </>
                )}

                <Divider orientation="horizontal" titlePlacement="left">
                    {t("bff.owners.title")}
                </Divider>
                {/* Only the admin may reassign (ADR 0002); a user only sees own
                    tonies here, so they are the owner themselves. */}
                {isAdmin ? (
                    <>
                        <TonieOwnerEditor
                            ref={ownerRef}
                            tonieUid={tonieUid}
                            open={open}
                            onDirtyChange={handleOwnerDirty}
                        />
                        <div style={{ marginTop: 8 }}>
                            <TonieSharesEditor
                                ref={sharesRef}
                                tonieUid={tonieUid}
                                open={open}
                                onDirtyChange={handleSharesDirty}
                            />
                        </div>
                    </>
                ) : (
                    // With shared tonies not every user is the primary owner.
                    <TonieOwnerTag tonieUid={tonieUid} variant="compact" />
                )}

                <Divider orientation="horizontal" titlePlacement="left">
                    {t("bff.categories.title")}
                </Divider>
                <TonieCategoryEditor
                    ref={categoryRef}
                    tonieUid={tonieUid}
                    open={open}
                    onDirtyChange={handleCategoriesDirty}
                />

                <Divider orientation="horizontal" titlePlacement="left">
                    {t("bff.notes.title")}
                </Divider>
                <TonieNotesEditor
                    ref={notesRef}
                    tonieUid={tonieUid}
                    open={open}
                    onDirtyChange={handleNotesDirty}
                />

                {canEditImage && (
                    <>
                        <Divider orientation="horizontal" titlePlacement="left">
                            {t("bff.catalog.tonieImage")}
                        </Divider>
                        <TonieImageEditor
                            ref={imageRef}
                            tonieUid={tonieUid}
                            open={open}
                            currentPicture={currentPicture}
                            perTag={!isAdmin}
                            onDirtyChange={handleImageDirty}
                        />
                    </>
                )}
            </>
        );
    },
);

TonieBffEditSection.displayName = "TonieBffEditSection";

export default TonieBffEditSection;
