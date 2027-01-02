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
  hasHeardGone,
  isLastQuestion,
  loadedSaveKey,
  noteEditing,
  noteGone,
  numberQuestion,
  readLoadedSave,
} from "./web-studio-loaded-save";
import { runWithin } from "./web-studio-save-request";

import type { Editing } from "../../../cms/editor-calls";
import type { SaveCheckedCollection } from "../../../cms/stale-document";

export type EditedDocument = {
  readonly collection: SaveCheckedCollection;
  readonly id: string;
};

type EditingAnswer = {
  readonly newest: Editing | null;
  readonly question: number;
  readonly said: Editing | "gone";
};

const ADDRESS = `${WEB_STUDIO_API_PATH}${EDITING_PATH}`;

export const EDITING_TIME_LIMIT_MS = budgetLimit("save.requestTime");

async function readAnswer(
  { collection, id }: EditedDocument,
  response: Response,
  question: number,
): Promise<EditingAnswer | null> {
  const key = loadedSaveKey(collection, id);
  const { body } = await readJsonBody(response);

  if (response.status === 404 && documentGone.safeParse(body).success) {
    noteGone(key, question);

    return { newest: null, question, said: "gone" };
  }

  const { data } = editingAnswer.safeParse(body);

  return response.ok && data
    ? { newest: noteEditing(key, question, data), question, said: data }
    : null;
}

function ask(
  edited: EditedDocument,
  signal?: AbortSignal,
): Promise<EditingAnswer | null> {
  const { collection, id } = edited;
  const question = numberQuestion();

  return runWithin(
    signal,
    EDITING_TIME_LIMIT_MS,
    async (limit) =>
      await readAnswer(
        edited,
        await fetch(`${ADDRESS}?${new URLSearchParams({ collection, id })}`, {
          cache: "no-store",
          signal: limit,
        }),
        question,
      ),
  );
}

export async function lookAtEditing(
  edited: EditedDocument,
  signal: AbortSignal,
): Promise<Editing | null> {
  const answer = await ask(edited, signal);

  return answer?.newest ?? null;
}

export async function askWhoEdits(
  edited: EditedDocument,
): Promise<Editing | "gone" | null> {
  const key = loadedSaveKey(edited.collection, edited.id);
  const asked = readLoadedSave(key);
  const answer = await ask(edited);
  const open = readLoadedSave(key);

  if (open?.owner !== asked?.owner) {
    return null;
  }

  if (hasHeardGone(key) && open?.heard !== asked?.heard) {
    return "gone";
  }

  if (!answer) {
    return null;
  }

  const { question, said } = answer;

  if (!open) {
    return said;
  }

  if (open.editing?.state === "another") {
    return open.editing;
  }

  return open.heard === question && !open.isHeld ? said : null;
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

    const answer = await readAnswer(edited, response, question);

    return answer?.newest && !isLastQuestion(question)
      ? await lookAtEditing(edited, limit)
      : (answer?.newest ?? null);
  });
}
