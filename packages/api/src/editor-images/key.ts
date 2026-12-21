/** What an editor image belongs to; the editor mount sends it (#2407 OQ19). */
export const EDITOR_IMAGE_PURPOSES = ["care-thread", "care-note"] as const;

export type EditorImagePurpose = (typeof EDITOR_IMAGE_PURPOSES)[number];

export function isEditorImagePurpose(
  value: unknown,
): value is EditorImagePurpose {
  const purposes: readonly unknown[] = EDITOR_IMAGE_PURPOSES;

  return purposes.includes(value);
}
