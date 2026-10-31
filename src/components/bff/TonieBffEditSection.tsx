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
import { TonieNameEditor } from "./TonieNameEditor";
import { TonieSharesEditor } from "./TonieSharesEditor";
import { TonieOwnerTag } from "./TonieOwnerTag";

interface TonieBffEditSectionProps {
    /** RUID der Figur (16 Hex-Zeichen). */
    tonieUid: string;
    /** Sichtbarkeit des Edit-Dialogs. */
    open: boolean;
    /** Meldet, ob irgendein Abschnitt ungespeicherte Aenderungen hat. */
    onDirtyChange?: (dirty: boolean) => void;
    /** Bild, das die Karte gerade zeigt (Vergleich im Bild-Editor). */
    currentPicture?: string;
    /** Modellname - Platzhalter des Anzeigenamens. */
    modelName?: string;
}

export const TonieBffEditSection = forwardRef<BffEditorHandle, TonieBffEditSectionProps>(
    ({ tonieUid, open, onDirtyChange, currentPicture, modelName }, ref) => {
        const { t } = useTranslation();
        const { available, info } = useBff();
        const { isAdmin, user } = useAuth();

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
        // Ein Benutzer sieht hier nur eigene Figuren; sein Bild gilt nur fuer diesen
        // Tag, das des Admins fuer alle Figuren des Modells (BFF catalog.ts).
        const canEditImage = info?.features.catalog === true;
        const canEditName = info?.features.tonieNames === true;

        useEffect(() => {
            onDirtyChange?.(ownerDirty || categoriesDirty || notesDirty || imageDirty || nameDirty || sharesDirty);
        }, [ownerDirty, categoriesDirty, notesDirty, imageDirty, nameDirty, sharesDirty, onDirtyChange]);

        // Reason: der Dialog haelt seinen Entwurf beim Schliessen nicht -
        // sonst haengt "ungespeichert" nach dem Abbrechen weiter am Knopf.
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
            []
        );

        const handleOwnerDirty = useCallback((dirty: boolean) => setOwnerDirty(dirty), []);
        const handleCategoriesDirty = useCallback((dirty: boolean) => setCategoriesDirty(dirty), []);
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
                {/* Umhaengen darf nur der Admin (ADR 0002); ein Benutzer sieht hier
                    nur eigene Figuren, also ist er selbst der Besitzer. */}
                {isAdmin ? (
                    <>
                        <TonieOwnerEditor ref={ownerRef} tonieUid={tonieUid} open={open} onDirtyChange={handleOwnerDirty} />
                        <div style={{ marginTop: 8 }}>
                            <TonieSharesEditor ref={sharesRef} tonieUid={tonieUid} open={open} onDirtyChange={handleSharesDirty} />
                        </div>
                    </>
                ) : (
                    // Bei geteilten Tonies ist nicht jeder Benutzer der Hauptbesitzer.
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
                            perTag={!isAdmin}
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
