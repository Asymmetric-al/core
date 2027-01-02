import { z } from "zod";

export const EDITOR_CALL_HEADER = "x-asym-web-studio-editor-call";

export const LOCK_GENERATION_HEADER = "x-asym-web-studio-lock-generation";

export const EDITOR_LEFT_HEADER = "x-asym-web-studio-editor-left";

export const EDITING_PATH = "/web-studio/editing";

export const editingAnswer = z.object({
  state: z.enum(["another", "another_tab", "mine", "nobody"]),
  holder: z.guid().nullable(),
  email: z.string().nullable(),
  generation: z.int().nonnegative(),
  lastActivity: z.iso.datetime().nullable(),
  savedAt: z.iso.datetime(),
});

export type Editing = z.infer<typeof editingAnswer>;

export const DOCUMENT_GONE = { error: "This document is unavailable." };

export const documentGone = z.object({ error: z.literal(DOCUMENT_GONE.error) });

export type EditorCall = { readonly order: number; readonly page: string };

const EDITOR_CALL =
  /^(?<page>[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}):(?<order>\d{1,15})$/;

export function readEditorCall(
  headers: Headers,
  name: typeof EDITOR_CALL_HEADER | typeof EDITOR_LEFT_HEADER,
): EditorCall | null {
  const { order, page } =
    EDITOR_CALL.exec(headers.get(name) ?? "")?.groups ?? {};

  return order && page ? { order: Number(order), page } : null;
}

export function countEditorCalls() {
  const page = crypto.randomUUID();
  let order = 0;

  return {
    next: () => {
      order += 1;

      return `${page}:${order}`;
    },
    sentWhileClosing: `${page}:0`,
  };
}
