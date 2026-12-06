/**
 * The Android shell sets this context so every `SessionDialog` below it is
 * drawn as a bottom sheet (`BottomSheet.svelte`) instead of a centred modal.
 * The dialogs keep their words, roles and buttons; only the surface changes.
 */
export const SHEET_CONTEXT = Symbol('termru.sheets');
