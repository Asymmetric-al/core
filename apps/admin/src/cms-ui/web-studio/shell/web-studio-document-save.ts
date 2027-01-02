import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { WEB_STUDIO_API_PATH, WEB_STUDIO_PATH } from "@asym/auth/web-studio";
import { SCOPE_GENERATION_HEADER } from "@asym/auth/request-headers";
import {
  checkSessionPerson,
  readDocumentScopeForSend,
} from "@asym/database/document-scope";
import { isSessionHeld, watchSessionEnd } from "@asym/database/session-hold";
import { getDataFromFormState } from "payload/shared";
import { z } from "zod";

import {
  EDITING_MOVED_CODE,
  isSaveCheckedCollection,
  staleDocumentAnswer,
  readInstant,
  sameInstant,
} from "../../../cms/stale-document";
import { isJsonBodyRecord } from "../../../../lib/value-guards";
import { WEB_STUDIO_REFUSAL_HEADER } from "../../../cms/auth/web-studio-refusal";
import { LOCK_GENERATION_HEADER } from "../../../cms/editor-calls";
import {
  advanceLoadedSave,
  afterPendingSave,
  isOutdatedRestore,
  loadedSaveKey,
  readEditingTurn,
  readLoadedSave,
  refuseEditing,
  refuseLoadedSave,
} from "./web-studio-loaded-save";
import { comparableText, isTextUnsent } from "./web-studio-open-text";
import {
  settlesRepeatedSave,
  dismissRestoreRefusal,
  ENDED_SCOPE,
  fieldRefusalSchema,
  HELD_SAVE,
  holdSave,
  LOST_ANSWER,
  MISSED_SESSION,
  readFinalRefusal,
  readSaveResult,
  refuseSave,
  resetSaveStatus,
  showMenuRestore,
  settleEarlierSave,
  settleSave,
  STALE_SAVE,
  startSave,
} from "./web-studio-save-status";

import { content, nameSave, sendWithin } from "./web-studio-save-request";
import { keepSavedForm, readForm } from "./web-studio-sent-form";

import type {
  SaveCheckedCollection,
  StaleDocument,
} from "../../../cms/stale-document";
import type { Holder } from "./web-studio-loaded-save";
import type { MenuRestoreResult, SaveResult } from "./web-studio-save-status";
import type { DocumentScope } from "@asym/database/document-scope";
import type { FormState } from "payload";

export type DocumentSave = {
  autosave: boolean;
  key: string;
};

const savedAtSchema = z.iso.datetime({ offset: true }).nullable().catch(null);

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
  includeEditor = false,
): string | null {
  const [id, view] = pagePath
    .split(`${WEB_STUDIO_PATH}/collections/${collection}/`)
    .at(1)
    ?.split("/") ?? [undefined, undefined];

  return id &&
    id !== "create" &&
    (view === "versions" || (includeEditor && !view))
    ? id
    : null;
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
    const id = versionsDocumentId(pagePath, collection, true);

    return id ? { autosave: false, key: loadedSaveKey(collection, id) } : null;
  }

  return null;
}

const SAVE_TIME_LIMIT_MS = budgetLimit("save.requestTime");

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

type Submission = {
  request: Request;
  sentText: string | null;
  scope: DocumentScope;
  send: (request: Request) => Promise<Response>;
  onAccepted: () => void;
  withoutMessage: (response: Response, errors?: readonly unknown[]) => Response;
};

type PendingSave = Pick<Submission, "request" | "sentText" | "scope"> & {
  autosave: boolean;
  menuRestore: boolean;
  sentForm: FormState | null;
};

export type EditorRequests = {
  unconfirmed: PendingSave | null;
  active: {
    text: string;
    scope: DocumentScope;
    answer: Promise<Response>;
  } | null;
};

const menuRestoreBody = z.strictObject({ restoreVersion: z.guid() });

async function isMenuRestore(key: string, request: Request) {
  if (
    !key.startsWith("navigation/") ||
    !request.headers.get("content-type")?.startsWith("application/json")
  ) {
    return false;
  }

  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null);

  return menuRestoreBody.safeParse(body).success;
}

async function sameSave(first: PendingSave, next: PendingSave) {
  if (
    first.autosave !== next.autosave ||
    first.request.method !== next.request.method
  ) {
    return false;
  }

  if (first.request.method === "POST") {
    return first.request.url === next.request.url;
  }

  return (
    (first.sentText ?? (await content(first.request))) ===
    (next.sentText ?? (await content(next.request)))
  );
}

function currentScope({
  userId,
  tenantId,
  assignmentId,
  webStudioSiteId,
}: DocumentScope) {
  const current = readDocumentScopeForSend();

  return current.kind === "scoped" &&
    current.scope.userId === userId &&
    current.scope.tenantId === tenantId &&
    current.scope.assignmentId === assignmentId &&
    current.scope.webStudioSiteId === webStudioSiteId
    ? current.scope
    : null;
}

function whoHolds(
  status: number,
  conflict: StaleDocument | null,
  refusal: string | null,
): Holder | null {
  if (conflict?.code === EDITING_MOVED_CODE) {
    return "another_tab";
  }

  return status === 423 && !refusal ? "another" : null;
}

function readAnswer(
  key: string,
  command: PendingSave,
  { send, request }: Submission,
  scope: DocumentScope,
  timeLimitMs: number | null,
) {
  return sendWithin(
    command.request,
    request.signal,
    timeLimitMs,
    async (copy) => {
      if (scope.generation === undefined) {
        copy.headers.delete(SCOPE_GENERATION_HEADER);
      } else {
        copy.headers.set(SCOPE_GENERATION_HEADER, String(scope.generation));
      }

      const turn = readEditingTurn(key);

      if (turn !== undefined) {
        copy.headers.set(LOCK_GENERATION_HEADER, String(turn));
      }

      const response = await send(copy);

      const answer: unknown = await response
        .clone()
        .json()
        .catch(() => null);

      const savedAt = response.ok ? saveAnswerSchema.parse(answer) : null;

      if (response.ok && !savedAt) {
        return null;
      }

      const refusal = response.headers.get(WEB_STUDIO_REFUSAL_HEADER);

      const conflict =
        response.status === 409 ? staleDocumentAnswer.parse(answer) : null;

      const heldBy = whoHolds(response.status, conflict, refusal);
      const stale = heldBy ? null : conflict;

      const fieldErrors =
        response.status === 400
          ? fieldRefusalSchema.safeParse(answer).data?.errors
          : undefined;

      const answered = stale
        ? {
            ...STALE_SAVE,
            acknowledged: readInstant(stale.acknowledgedAt) !== null,
          }
        : readSaveResult(response, fieldErrors !== undefined, refusal);

      let result = heldBy ? HELD_SAVE : answered;

      if (
        result.outcome.kind === "stopped" &&
        !stale &&
        settlesRepeatedSave(response, isJsonBodyRecord(answer) ? answer : null)
      ) {
        result = { ...result, acknowledged: true };
      }

      return {
        response,
        answer,
        fieldErrors,
        heldBy,
        savedAt,
        stale,
        result,
      };
    },
  );
}

function failedAnswer(message: string | null): Response {
  return Response.json(
    { errors: message === null ? [] : [{ message }] },
    { status: 503 },
  );
}

function skippedSave(refusal?: string | null): Response {
  return Response.json(
    { errors: [] },
    {
      status: 409,
      headers: refusal ? { [WEB_STUDIO_REFUSAL_HEADER]: refusal } : undefined,
    },
  );
}

export function reportMenuRestore(
  key: string,
  loaded: ReturnType<typeof readLoadedSave>,
  result: MenuRestoreResult,
) {
  const current = readLoadedSave(key);

  if (loaded?.owner && current?.owner === loaded.owner) {
    showMenuRestore(key, result, current.loadedAt);

    return;
  }

  const answer = loaded?.whileAway?.current;

  if (answer?.key === key) {
    answer.result = { ...answer.result, menuRestore: result };
  }
}

export function resumeMenuRestore(key: string, hasTypedText: boolean) {
  const away = readLoadedSave(key)?.whileAway;

  if (
    away?.current?.key !== key ||
    away.current.result.menuRestore === undefined ||
    (hasTypedText && away.current.stale !== null)
  ) {
    return false;
  }

  showMenuRestore(key, away.current.result.menuRestore);
  away.current = null;

  return true;
}

function needsMenuComparison(
  key: string,
  command: PendingSave,
  savedAt: string,
) {
  const shownAt = readLoadedSave(key)?.loadedAt;

  if (isOutdatedRestore(command, shownAt) && sameInstant(savedAt, shownAt)) {
    return false;
  }

  const sent = command.sentForm;
  const current = readForm(key);

  return (
    sent &&
    current &&
    comparableText(getDataFromFormState(sent, true)) !==
      comparableText(getDataFromFormState(current, true))
  );
}

export function refuseDocumentSave({ key }: DocumentSave): void {
  refuseSave(key, isSessionHeld() ? MISSED_SESSION : ENDED_SCOPE);
}

export function sendDocumentSave(
  { autosave, key }: DocumentSave,
  submission: Submission,
): Promise<Response> {
  const { request, scope, sentText, onAccepted, withoutMessage } = submission;
  const { owner, requests } = readLoadedSave(key) ?? {};
  const sentForm = request.method === "PATCH" ? readForm(key) : null;

  const announced =
    sentForm &&
    sentText !== null &&
    (key.startsWith("pages/") || key.startsWith("navigation/"));

  if (
    autosave &&
    sentText !== null &&
    (!sentForm || isTextUnsent(key, sentText))
  ) {
    return Promise.resolve(skippedSave());
  }

  const active = requests?.active;

  if (
    autosave &&
    active &&
    active.text === sentText &&
    currentScope(active.scope)
  ) {
    return active.answer.then((reply) => reply.clone());
  }

  const attempt = startSave(key, sentText);
  const metSessionEnd = watchSessionEnd();

  const settle = (result: SaveResult) =>
    settleSave(
      key,
      attempt,
      announced && !autosave ? { ...result, explicit: true } : result,
      sentText,
      Boolean(requests?.unconfirmed),
    );

  const isOpen = () => readLoadedSave(key)?.owner === owner;

  const missSession = (isUnknown: boolean) => {
    if (isOpen()) {
      settle({ ...MISSED_SESSION, isUnknown });
    }

    return failedAnswer(autosave || announced ? null : SESSION_ENDED_MESSAGE);
  };

  const sending = afterPendingSave(key, async () => {
    const loaded = readLoadedSave(key);

    if (!isOpen()) {
      return skippedSave();
    }

    if (loaded?.isHeld) {
      settle(HELD_SAVE);

      return skippedSave();
    }

    const refusal = loaded?.conflict ? STALE_SAVE : readFinalRefusal(key);

    if (autosave && refusal) {
      settle(refusal);

      return skippedSave();
    }

    if (autosave && holdSave(key, attempt)) {
      return failedAnswer(null);
    }

    const menuRestore = await isMenuRestore(key, request);

    const wanted = {
      autosave,
      request,
      scope,
      sentForm,
      sentText,
      menuRestore,
    };

    let command = requests?.unconfirmed ?? wanted;

    for (;;) {
      const current = currentScope(command.scope);

      if (!isOpen()) {
        return skippedSave();
      }

      if (metSessionEnd()) {
        return missSession(false);
      }

      if (!current) {
        settle(ENDED_SCOPE);

        return skippedSave();
      }

      if (command === wanted) {
        nameSave(request, readLoadedSave(key)?.loadedAt);
      }

      const read = await readAnswer(
        key,
        command,
        submission,
        current,
        command === wanted && !autosave ? null : SAVE_TIME_LIMIT_MS,
      );

      const result = read?.result ?? LOST_ANSWER;
      const unanswered = result.isUnknown;
      const expired = read?.response.status === 401;

      if (requests) {
        const staysOpen =
          requests.unconfirmed !== null &&
          !read?.stale &&
          !result.acknowledged &&
          result.outcome.kind !== "saved" &&
          result.outcome.kind !== "invalid";

        const mustAsk =
          (unanswered || staysOpen) &&
          !isOutdatedRestore(command, readLoadedSave(key)?.loadedAt);

        requests.unconfirmed = mustAsk ? command : null;
      }

      if (unanswered || expired) {
        checkSessionPerson();

        if (metSessionEnd()) {
          return missSession(unanswered);
        }
      }

      const savedAt = read?.savedAt ?? null;

      const replayedRestore =
        command !== wanted &&
        command.menuRestore &&
        !(await sameSave(command, wanted));

      const stale =
        replayedRestore && savedAt
          ? {
              code: "stale_document" as const,
              collection: "navigation" as const,
              id: key.slice("navigation/".length),
              loadedAt: loaded?.loadedAt ?? null,
              savedAt,
            }
          : (read?.stale ?? null);

      const isSettled = savedAt !== null || result.outcome.kind === "invalid";

      if (isSettled || stale) {
        onAccepted();
      }

      const heldBy = read?.heldBy ?? null;
      const isHeld = heldBy !== null;

      const restoreRefused =
        command.menuRestore &&
        read &&
        (command === wanted || result.acknowledged) &&
        (isHeld || [400, 404].includes(read.response.status)) &&
        !read.response.headers.has(WEB_STUDIO_REFUSAL_HEADER);

      if (!isOpen()) {
        if (loaded?.whileAway && (!restoreRefused || !replayedRestore)) {
          loaded.whileAway.current = {
            attempt,
            heldBy,
            key,
            result:
              replayedRestore && savedAt
                ? { ...STALE_SAVE, acknowledged: true }
                : result,
            savedAt: command.menuRestore ? null : savedAt,
            sentText: command.sentText,
            stale,
          };
        }

        if (
          command.menuRestore &&
          !replayedRestore &&
          currentScope(command.scope)
        ) {
          return read?.response ?? failedAnswer(null);
        }

        return skippedSave(
          read?.response.headers.get(WEB_STUDIO_REFUSAL_HEADER),
        );
      }

      if (replayedRestore && savedAt && stale) {
        showMenuRestore(key, null);
        refuseLoadedSave(key, stale);
        settle({ ...STALE_SAVE, acknowledged: true });

        return skippedSave();
      }

      if (savedAt && !command.menuRestore) {
        advanceLoadedSave(key, loaded, savedAt);
        keepSavedForm(key, savedAt, command.sentForm);
      }

      const isOver =
        isSettled || restoreRefused || read?.response.status === 413;

      if (command !== wanted && isOver && !(await sameSave(command, wanted))) {
        if (restoreRefused) {
          resetSaveStatus(key);
        } else {
          settleEarlierSave(key);
        }

        command = wanted;
        continue;
      }

      const isPageRestore = command.request.method === "POST";
      const isRestore = isPageRestore || command.menuRestore;

      const isMissing =
        result.outcome.kind === "stopped" &&
        result.outcome.reason === "missing";

      if (heldBy) {
        refuseEditing(key, heldBy, !isRestore);
      } else if (isMissing && !readLoadedSave(key)?.deletion) {
        refuseEditing(key, "another", false);
      }

      if (
        read &&
        ((isHeld && isRestore) ||
          (stale &&
            !stale.acknowledgedAt &&
            (isPageRestore ||
              (command.menuRestore &&
                !replayedRestore &&
                !needsMenuComparison(key, command, stale.savedAt)))))
      ) {
        dismissRestoreRefusal(key, attempt);

        return read.response;
      }

      if (stale && loaded?.owner) {
        refuseLoadedSave(key, stale);
      }

      if (restoreRefused) {
        dismissRestoreRefusal(key, attempt);
      } else {
        settle(result);
      }

      if (!read) {
        return failedAnswer(
          autosave || announced ? null : CONNECTION_FAILED_MESSAGE,
        );
      }

      const { answer, response } = read;

      if ((isHeld && sentForm) || (announced && !response.ok)) {
        return withoutMessage(response, read.fieldErrors);
      }

      if (autosave && (stale || result.outcome.kind === "retrying")) {
        return withoutMessage(response);
      }

      return result.outcome.kind === "retrying" &&
        !saysWhySchema.safeParse(answer).success
        ? failedAnswer(SERVER_FAILED_MESSAGE)
        : response;
    }
  });

  if (!requests) {
    return sending;
  }

  if (!requests.unconfirmed || !autosave || sentText === null) {
    requests.active = null;

    return sending;
  }

  requests.active = { answer: sending, scope, text: sentText };

  return sending.finally(() => {
    if (requests.active?.answer === sending) {
      requests.active = null;
    }
  });
}
