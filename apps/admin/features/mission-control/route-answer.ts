import { readErrorMessage } from "@asym/lib/http/fetch-result";

import type { z } from "zod";

export const unreadAnswer = (subject: string) =>
  `${subject} couldn’t be read. Reload the page to try again.`;

export const UNREAD_CHANGE =
  "The change may have been saved, but its answer couldn’t be read. Reload the page before you try again.";

export async function readRouteAnswer<Schema extends z.ZodType>(
  response: Response,
  schema: Schema,
  words: { refused: string; unread: string },
  readRefusal: (payload: unknown) => string | null = readErrorMessage,
): Promise<z.output<Schema>> {
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const said = readRefusal(payload);
    throw new Error(said?.trim() ? said : words.refused);
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new Error(words.unread);
  return parsed.data;
}
