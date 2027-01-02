import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { readJsonBody } from "@asym/lib/http/fetch-result";

import { WEB_STUDIO_REFUSAL_HEADER } from "../../../cms/auth/web-studio-refusal";
import {
  documentGone,
  EDITING_PATH,
  editingAnswer,
} from "../../../cms/editor-calls";
import {
  isLastQuestion,
  loadedSaveKey,
  noteEditing,
  noteGone,
  numberQuestion,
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
  question: number,
): Promise<Editing | null> {
  const key = loadedSaveKey(collection, id);
  const { body } = await readJsonBody(response);

  if (response.status === 404 && documentGone.safeParse(body).success) {
    noteGone(key, question);
  }

  const { data } = editingAnswer.safeParse(body);

  return response.ok && data ? noteEditing(key, question, data) : null;
}

export function lookAtEditing(
  edited: EditedDocument,
  signal: AbortSignal,
): Promise<Editing | null> {
  const { collection, id } = edited;
  const question = numberQuestion();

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
        question,
      ),
  );
}

export function takeOverEditing(
  edited: EditedDocument,
  { generation, holder, savedAt }: Editing,
  signal: AbortSignal,
): Promise<Editing | "changed" | null> {
  const question = numberQuestion();

  return runWithin(signal, EDITING_TIME_LIMIT_MS, async (limit) => {
    const response = await fetch(ADDRESS, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...edited, generation, holder, savedAt }),
      signal: limit,
    });

    if (
      response.status === 409 &&
      !response.headers.has(WEB_STUDIO_REFUSAL_HEADER)
    ) {
      return "changed";
    }

    const editing = await readEditing(edited, response, question);

    return editing && !isLastQuestion(question)
      ? await lookAtEditing(edited, limit)
      : editing;
  });
}
