import { WEB_STUDIO_API_PATH, WEB_STUDIO_PATH } from "@asym/auth/web-studio";
import { checkSessionPerson } from "@asym/database/document-scope";
import { isSessionHeld, watchSessionEnd } from "@asym/database/session-hold";
import { z } from "zod";

import {
  isSaveCheckedCollection,
  staleDocumentAnswer,
  WEB_STUDIO_LOADED_AT_HEADER,
} from "../../../cms/stale-document";
import { WEB_STUDIO_REFUSAL_HEADER } from "../../../cms/auth/web-studio-refusal";
import {
  advanceLoadedSave,
  afterPendingSave,
  loadedSaveKey,
  readLoadedSave,
  refuseLoadedSave,
} from "./web-studio-loaded-save";
import { isTextUnsent } from "./web-studio-open-text";
import {
  ENDED_SCOPE,
  fieldRefusalSchema,
  holdSave,
  LOST_ANSWER,
  MISSED_SESSION,
  readFinalRefusal,
  readSaveResult,
  readSaveStatus,
  refuseSave,
  settleSave,
  STALE_SAVE,
  startSave,
} from "./web-studio-save-status";

import { keepSavedForm, readForm } from "./web-studio-sent-form";

import type {
  SaveCheckedCollection,
  StaleDocument,
} from "../../../cms/stale-document";
import type { SaveResult } from "./web-studio-save-status";

export type DocumentSave = {
  autosave: boolean;
  key: string;
};

const savedAtSchema = z.string().nullable().catch(null);

const saveAnswerSchema = z
  .object({
    doc: z.object({ updatedAt: savedAtSchema }).nullable().catch(null),
    updatedAt: savedAtSchema,
  })
  .transform(({ doc, updatedAt }) => doc?.updatedAt ?? updatedAt)
  .catch(null);

export function versionsDocumentId(
  pagePath: string,
  collection: SaveCheckedCollection,
): string | null {
  const [id, view] = pagePath
    .split(`${WEB_STUDIO_PATH}/collections/${collection}/`)
    .at(1)
    ?.split("/") ?? [undefined, undefined];

  return id && view === "versions" ? id : null;
}

export function documentSaveOf({
  method,
  pagePath,
  pathname,
  searchParams,
}: {
  method: string;
  pagePath: string;
  pathname: string;
  searchParams: URLSearchParams;
}): DocumentSave | null {
  const [collection, second, third, ...rest] = pathname
    .slice(WEB_STUDIO_API_PATH.length + 1)
    .split("/");

  if (!isSaveCheckedCollection(collection) || !second || rest.length > 0) {
    return null;
  }

  if (method === "PATCH" && third === undefined) {
    return {
      autosave: searchParams.get("autosave") === "true",
      key: loadedSaveKey(collection, second),
    };
  }

  if (method === "POST" && second === "versions" && third) {
    const id = versionsDocumentId(pagePath, collection);

    return id ? { autosave: false, key: loadedSaveKey(collection, id) } : null;
  }

  return null;
}

const AUTOSAVE_TIME_LIMIT_MS = 30_000;

export const CONNECTION_FAILED_MESSAGE =
  "Couldn't save. Check your connection and try again.";

export const SESSION_ENDED_MESSAGE =
  "Couldn't save. Your session ended. Save again.";

export const SERVER_FAILED_MESSAGE =
  "Couldn't save. The server didn't respond. Try again in a moment.";

const saysWhySchema = z.union([
  z.object({ message: z.string().min(1) }),
  z.object({
    errors: z.tuple([z.object({ message: z.string().min(1) })], z.unknown()),
  }),
]);

type ReadAnswer = { answer: unknown; response: Response };

async function readAnswer(
  send: (signal?: AbortSignal) => Promise<Response>,
  timeLimitMs: number | null,
): Promise<ReadAnswer | null> {
  const limit = new AbortController();

  const timer =
    timeLimitMs === null
      ? undefined
      : setTimeout(() => limit.abort(), timeLimitMs);

  try {
    const response = await send(
      timeLimitMs === null ? undefined : limit.signal,
    );

    const answer: unknown = await response
      .clone()
      .json()
      .catch(() => null);

    return response.ok && answer === null ? null : { answer, response };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function failedAnswer(message: string | null): Response {
  return Response.json(
    { errors: message === null ? [] : [{ message }] },
    { status: 503 },
  );
}

function skippedSave(): Response {
  return Response.json({ errors: [] }, { status: 409 });
}

export function refuseDocumentSave({ key }: DocumentSave): void {
  refuseSave(key, isSessionHeld() ? MISSED_SESSION : ENDED_SCOPE);
}

export function sendDocumentSave(
  { autosave, key }: DocumentSave,
  sentText: string | null,
  headers: Headers,
  send: (headers: Headers, signal?: AbortSignal) => Promise<Response>,
  withoutMessage: (response: Response) => Response,
): Promise<Response> {
  const owner = readLoadedSave(key)?.owner;
  const sentForm = readForm(key);

  if (
    autosave &&
    sentText !== null &&
    (!sentForm || isTextUnsent(key, sentText))
  ) {
    return Promise.resolve(skippedSave());
  }

  const attempt = startSave(key, sentText);
  const metSessionEnd = watchSessionEnd();

  const missSession = (isUnknown: boolean) => {
    settleSave(key, attempt, { ...MISSED_SESSION, isUnknown });

    return failedAnswer(autosave ? null : SESSION_ENDED_MESSAGE);
  };

  return afterPendingSave(key, async () => {
    const loaded = readLoadedSave(key);

    if (loaded?.owner !== owner) {
      return skippedSave();
    }

    const refusal = loaded?.conflict ? STALE_SAVE : readFinalRefusal(key);

    if (autosave && refusal) {
      settleSave(key, attempt, refusal);

      return skippedSave();
    }

    if (metSessionEnd()) {
      return missSession(false);
    }

    if (autosave && holdSave(key, attempt)) {
      return failedAnswer(null);
    }

    if (loaded?.loadedAt) {
      headers.set(WEB_STUDIO_LOADED_AT_HEADER, loaded.loadedAt);
    }

    const read = await readAnswer(
      (signal) => send(headers, signal),
      autosave ? AUTOSAVE_TIME_LIMIT_MS : null,
    );

    const isUnanswered = !read || read.response.status >= 500;

    if (isUnanswered || read.response.status === 401) {
      checkSessionPerson();

      if (metSessionEnd()) {
        return missSession(isUnanswered);
      }
    }

    const finish = (
      result: SaveResult,
      savedAt: string | null,
      stale: StaleDocument | null,
    ) => {
      if (readLoadedSave(key)?.owner !== owner) {
        if (loaded?.whileAway) {
          loaded.whileAway.current = { key, result, savedAt, sentText, stale };
        }

        return;
      }

      if (savedAt) {
        advanceLoadedSave(key, loaded, savedAt);
        keepSavedForm(key, savedAt, sentForm);
      }

      if (stale) {
        refuseLoadedSave(key, stale);
      }

      const activeAttempt =
        result.outcome.kind === "saved" &&
        readSaveStatus(key)?.inFlight.size === 0
          ? startSave(key, sentText)
          : attempt;

      settleSave(key, activeAttempt, result);
    };

    if (!read) {
      finish(LOST_ANSWER, null, null);

      return failedAnswer(autosave ? null : CONNECTION_FAILED_MESSAGE);
    }

    const { answer, response } = read;
    const savedAt = response.ok ? saveAnswerSchema.parse(answer) : null;

    const stale =
      response.status === 409 ? staleDocumentAnswer.parse(answer) : null;

    const result = stale
      ? STALE_SAVE
      : readSaveResult(
          response,
          fieldRefusalSchema.safeParse(answer).success,
          response.headers.get(WEB_STUDIO_REFUSAL_HEADER),
        );

    finish(result, savedAt, stale);

    if (autosave && (stale || result.outcome.kind === "retrying")) {
      return withoutMessage(response);
    }

    return result.outcome.kind === "retrying" &&
      !saysWhySchema.safeParse(answer).success
      ? failedAnswer(SERVER_FAILED_MESSAGE)
      : response;
  });
}
