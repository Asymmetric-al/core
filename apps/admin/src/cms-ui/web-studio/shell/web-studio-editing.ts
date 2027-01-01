import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { readJsonBody } from "@asym/lib/http/fetch-result";

import { WEB_STUDIO_REFUSAL_HEADER } from "../../../cms/auth/web-studio-refusal";
import { EDITING_PATH, editingAnswer } from "../../../cms/editor-calls";
import {
  loadedSaveKey,
  noteEditing,
  readLoadedSave,
} from "./web-studio-loaded-save";
import { runWithin } from "./web-studio-save-request";

import type { Editing } from "../../../cms/editor-calls";
import type { SaveCheckedCollection } from "../../../cms/stale-document";

export type EditedDocument = {
  readonly collection: SaveCheckedCollection;
  readonly id: string;
};

const ADDRESS = `${WEB_STUDIO_API_PATH}${EDITING_PATH}`;

export const EDITING_TIME_LIMIT_MS = budgetLimit("save.requestTime");

async function readEditing(
  { collection, id }: EditedDocument,
  response: Response,
  asked: ReturnType<typeof readLoadedSave>,
): Promise<Editing | null> {
  if (!response.ok) {
    return null;
  }

  const { body } = await readJsonBody(response);
  const editing = editingAnswer.safeParse(body).data ?? null;

  if (editing) {
    noteEditing(loadedSaveKey(collection, id), asked, editing);
  }

  return editing;
}

export function lookAtEditing(
  edited: EditedDocument,
  signal: AbortSignal,
): Promise<Editing | null> {
  const { collection, id } = edited;
  const asked = readLoadedSave(loadedSaveKey(collection, id));

  return runWithin(
    signal,
    EDITING_TIME_LIMIT_MS,
    async (limit) =>
      await readEditing(
        edited,
        await fetch(`${ADDRESS}?${new URLSearchParams({ collection, id })}`, {
          cache: "no-store",
          signal: limit,
        }),
        asked,
      ),
  );
}

export function takeOverEditing(
  edited: EditedDocument,
  { generation, holder, savedAt }: Editing,
  signal: AbortSignal,
): Promise<Editing | "changed" | null> {
  const asked = readLoadedSave(loadedSaveKey(edited.collection, edited.id));

  return runWithin(signal, EDITING_TIME_LIMIT_MS, async (limit) => {
    const response = await fetch(ADDRESS, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...edited, generation, holder, savedAt }),
      signal: limit,
    });

    return response.status === 409 &&
      !response.headers.has(WEB_STUDIO_REFUSAL_HEADER)
      ? "changed"
      : await readEditing(edited, response, asked);
  });
}
