/**
 * Alle BFF-Abschnitte des Edit-Dialogs einer Figur an einer Stelle.
 *
 * Buendelt die einzelnen Editoren zu *einem* Handle, damit die TonieCard nur
 * ein `save()` und ein "ist etwas offen?" kennen muss - und damit spaetere
 * Abschnitte hier dazukommen koennen, ohne die Karte erneut anzufassen.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Divider, Tag } from "antd";

import { useBff } from "../../bff/BffContext";
import { useAuth } from "../../bff/AuthContext";
import type { BffEditorHandle } from "./bffEditorTypes";
import { TonieCategoryEditor } from "./TonieCategoryEditor";
import { TonieNotesEditor } from "./TonieNotesEditor";
import { TonieOwnerEditor } from "./TonieOwnerEditor";
import { TonieImageEditor } from "./catalog/TonieImageEditor";

interface TonieBffEditSectionProps {
    /** RUID der Figur (16 Hex-Zeichen). */
    tonieUid: string;
    /** Sichtbarkeit des Edit-Dialogs. */
    open: boolean;
    /** Meldet, ob irgendein Abschnitt ungespeicherte Aenderungen hat. */
    onDirtyChange?: (dirty: boolean) => void;
    /** Bild, das die Karte gerade zeigt (Vergleich im Bild-Editor). */
    currentPicture?: string;
}

export const TonieBffEditSection = forwardRef<BffEditorHandle, TonieBffEditSectionProps>(
    ({ tonieUid, open, onDirtyChange, currentPicture }, ref) => {
        const { t } = useTranslation();
        const { available, info } = useBff();
        const { isAdmin, user } = useAuth();

        const ownerRef = useRef<BffEditorHandle>(null);
        const categoryRef = useRef<BffEditorHandle>(null);
        const notesRef = useRef<BffEditorHandle>(null);
        const imageRef = useRef<BffEditorHandle>(null);

        const [ownerDirty, setOwnerDirty] = useState(false);
        const [categoriesDirty, setCategoriesDirty] = useState(false);
        const [notesDirty, setNotesDirty] = useState(false);
        const [imageDirty, setImageDirty] = useState(false);
        // Katalog gilt fuer alle - Bild aendern nur Admin (ADR 0002).
        const canEditImage = isAdmin && info?.features.catalog === true;

        useEffect(() => {
            onDirtyChange?.(ownerDirty || categoriesDirty || notesDirty || imageDirty);
        }, [ownerDirty, categoriesDirty, notesDirty, imageDirty, onDirtyChange]);

        // Reason: der Dialog haelt seinen Entwurf beim Schliessen nicht -
        // sonst haengt "ungespeichert" nach dem Abbrechen weiter am Knopf.
        useEffect(() => {
            if (open) return;
            setOwnerDirty(false);
            setCategoriesDirty(false);
            setNotesDirty(false);
            setImageDirty(false);
        }, [open]);

        useImperativeHandle(
            ref,
            () => ({
                save: async () => {
                    await ownerRef.current?.save();
                    await categoryRef.current?.save();
                    await notesRef.current?.save();
                    await imageRef.current?.save();
                },
            }),
            []
        );

        const handleOwnerDirty = useCallback((dirty: boolean) => setOwnerDirty(dirty), []);
        const handleCategoriesDirty = useCallback((dirty: boolean) => setCategoriesDirty(dirty), []);
        const handleNotesDirty = useCallback((dirty: boolean) => setNotesDirty(dirty), []);
        const handleImageDirty = useCallback((dirty: boolean) => setImageDirty(dirty), []);

        if (!available || !tonieUid) return null;

        return (
            <>
                <Divider orientation="horizontal" titlePlacement="left">
                    {t("bff.owners.title")}
                </Divider>
                {/* Umhaengen darf nur der Admin (ADR 0002); ein Benutzer sieht hier
                    nur eigene Figuren, also ist er selbst der Besitzer. */}
                {isAdmin ? (
                    <TonieOwnerEditor ref={ownerRef} tonieUid={tonieUid} open={open} onDirtyChange={handleOwnerDirty} />
                ) : (
                    <Tag>{user?.ownerName}</Tag>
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
                <TonieNotesEditor ref={notesRef} tonieUid={tonieUid} open={open} onDirtyChange={handleNotesDirty} />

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
                            onDirtyChange={handleImageDirty}
                        />
                    </>
                )}
            </>
        );
    }
);

TonieBffEditSection.displayName = "TonieBffEditSection";

export default TonieBffEditSection;
