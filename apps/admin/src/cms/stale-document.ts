import { z } from "zod";

export const WEB_STUDIO_LOADED_AT_HEADER = "x-asym-web-studio-loaded-at";

export const EDITING_MOVED_CODE = "editing_moved";

export const PAGES_BUSY =
  "Somebody else is changing the page structure. Your text is still here. Try again.";

export const STALE_DOCUMENT_CODE = "stale_document";

export const STALE_DOCUMENT_MESSAGE =
  "This was saved somewhere else after you opened it, so your last change was not saved. Copy anything you want to keep, then reload to continue from the newest version.";

export const LOST_ANSWER_MESSAGE =
  "An earlier save may have gone through without this page hearing back. Copy anything you want to keep, then reload.";

export const SAVE_CHECKED_COLLECTIONS = [
  "pages",
  "navigation",
  "forms",
  "media",
] as const;

export type SaveCheckedCollection = (typeof SAVE_CHECKED_COLLECTIONS)[number];

export const DOCUMENT_NAMES: Record<SaveCheckedCollection, string> = {
  forms: "form",
  media: "image",
  navigation: "menu",
  pages: "page",
};

export const heldByAnother = (name: string) =>
  `Someone else is editing this ${name}. Wait until they finish, then try again.`;

export const noLongerHere = (name: string) => `This ${name} is no longer here.`;

export const openSomewhereElse = (name: string) =>
  `You have this ${name} open for editing somewhere else. Save and close it there, or open the ${name} and take over editing.`;

export function isSaveCheckedCollection(
  value: unknown,
): value is SaveCheckedCollection {
  return SAVE_CHECKED_COLLECTIONS.some((slug) => slug === value);
}

const staleDocumentSchema = z.object({
  code: z.enum([STALE_DOCUMENT_CODE, EDITING_MOVED_CODE]),
  collection: z.enum(SAVE_CHECKED_COLLECTIONS),
  id: z.string(),
  loadedAt: z.string().nullable(),
  savedAt: z.string(),
  acknowledgedAt: z.string().optional(),
});

export type StaleDocument = z.infer<typeof staleDocumentSchema>;

export const staleDocumentAnswer = z
  .object({
    errors: z.array(
      z.object({ data: staleDocumentSchema.nullable().catch(null) }),
    ),
  })
  .transform(
    ({ errors }) => errors.find(({ data }) => data !== null)?.data ?? null,
  )
  .catch(null);

const instantSchema = z.iso.datetime({ offset: true });

export function readInstant(
  value: Date | string | null | undefined,
): number | null {
  const parsed = instantSchema.safeParse(
    value instanceof Date && !Number.isNaN(value.getTime())
      ? value.toISOString()
      : value,
  );

  return parsed.success ? Date.parse(parsed.data) : null;
}

export function sameInstant(
  left: Date | string | null | undefined,
  right: Date | string | null | undefined,
): boolean {
  const leftInstant = readInstant(left);

  return leftInstant !== null && leftInstant === readInstant(right);
}

export function isSavedLater(
  first: string | null | undefined,
  second: string | null | undefined,
): boolean {
  const [firstAt, secondAt] = [readInstant(first), readInstant(second)];

  return firstAt !== null && secondAt !== null && firstAt > secondAt;
}

const savedAtValue = z
  .union([z.string(), z.date()])
  .nullish()
  .catch(null)
  .transform(readInstant);

export const pageVersionSave = z
  .object({
    updatedAt: savedAtValue,
    version: z.object({ updatedAt: savedAtValue }).nullish().catch(null),
  })
  .transform(({ updatedAt, version }) => {
    const instant = version?.updatedAt ?? updatedAt;

    return instant === null ? null : new Date(instant).toISOString();
  })
  .catch(null);
