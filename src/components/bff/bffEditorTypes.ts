/**
 * Shared contract of the BFF editors in a tonie's edit dialog.
 *
 * The editors do not save while typing: the edit dialog has its own
 * "Save" button, and "Cancel" must leave notes and categories unchanged
 * as well. That is why they keep their draft locally and only write
 * when the dialog calls `save()`.
 */

export interface BffEditorHandle {
    /**
     * Writes the pending changes to the BFF.
     *
     * @throws BffRequestError if the sidecar rejects them - the dialog then stays open.
     */
    save: () => Promise<void>;
}
