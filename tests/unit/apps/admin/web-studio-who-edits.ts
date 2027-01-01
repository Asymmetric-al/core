import { EDITING_PATH } from "../../../../apps/admin/src/cms/editor-calls";

import type { Editing } from "../../../../apps/admin/src/cms/editor-calls";

export const NOBODY_EDITS: Editing = {
  state: "nobody",
  holder: null,
  email: null,
  generation: 0,
  lastActivity: null,
  savedAt: "2026-01-01T00:00:00.000Z",
};

export function answerWhoEdits(
  address: string,
  editing: Editing = NOBODY_EDITS,
): Response | null {
  const { pathname } = new URL(address, "http://localhost");

  return pathname.endsWith(EDITING_PATH) ? Response.json(editing) : null;
}
