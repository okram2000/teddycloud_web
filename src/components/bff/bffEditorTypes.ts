/**
 * Gemeinsamer Vertrag der BFF-Editoren im Edit-Dialog einer Figur.
 *
 * Die Editoren speichern nicht selbst beim Tippen: der Edit-Dialog hat einen
 * eigenen "Speichern"-Knopf, und "Abbrechen" muss auch die Notizen und
 * Kategorien unveraendert lassen. Deshalb halten sie ihren Entwurf lokal und
 * schreiben erst, wenn der Dialog `save()` ruft.
 */

export interface BffEditorHandle {
    /**
     * Schreibt die offenen Aenderungen in den BFF.
     *
     * @throws BffRequestError wenn der Sidecar ablehnt - der Dialog bleibt dann offen.
     */
    save: () => Promise<void>;
}
