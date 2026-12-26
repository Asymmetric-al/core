import { z } from "zod";

export const CHECK_IN_MAX_CHARACTERS = 4000;
export const CHECK_IN_MAX_REQUEST_BYTES = 256 * 1024;

const BROKEN_CHARACTER = /\p{Surrogate}/u;

export function countCharacters(text: string): number {
  let count = 0;

  for (const _character of text) {
    count += 1;
  }

  return count;
}

export const canBeStored = (text: string) =>
  !text.includes("\0") && !BROKEN_CHARACTER.test(text);

export const checkInDraftSchema = z.object({
  text: z.string(),
  revision: z.uuid(),
  savedAt: z.iso.datetime({ offset: true }),
  keptUntil: z.iso.datetime({ offset: true }),
});

export const checkInSavedSchema = z.object({
  keptDays: z.int().positive(),
  draft: checkInDraftSchema.nullable(),
});

export const checkInAnswerSchema = z.discriminatedUnion("state", [
  checkInSavedSchema.extend({ state: z.literal("offered") }),
  z.object({ state: z.literal("not_offered") }),
]);

export const checkInEntrySchema = z.object({
  state: z.enum(["offered", "not_offered"]),
});

export const checkInSaveSchema = z.strictObject({
  text: z.string(),
  expectedRevision: z.uuid().nullable(),
});

export type CheckInDraft = z.output<typeof checkInDraftSchema>;

export type CheckInSaved = z.output<typeof checkInSavedSchema>;

export type CheckInAnswer = z.output<typeof checkInAnswerSchema>;

export type CheckInEntry = z.output<typeof checkInEntrySchema>;

export type CheckInSave = z.output<typeof checkInSaveSchema>;
