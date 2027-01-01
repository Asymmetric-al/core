import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { SCOPE_GENERATION_HEADER } from "@asym/auth/request-headers";
import { readDocumentScopeForSend } from "@asym/database/document-scope";
import { isSessionHeld } from "@asym/database/session-hold";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { useEffect, useSyncExternalStore } from "react";

import {
  WEB_STUDIO_REFUSAL_HEADER,
  WEB_STUDIO_REFUSAL_MESSAGES,
} from "../../../cms/auth/web-studio-refusal";
import { isJsonBodyRecord } from "../../../../lib/value-guards";
import { useOpenEditor } from "./web-studio-open-editors";
import { rememberEditorFocus } from "./web-studio-open-created";
import { checkedSaveReceipt } from "./web-studio-save-status";
import { content } from "./web-studio-save-request";
import { SAVED_DOCUMENT_GONE } from "../../../cms/save-key";
import {
  commandFor,
  confirm,
  endpoint,
  TEMPLATE,
} from "./web-studio-create-command";

import type {
  Command,
  DocumentTime,
  Submission,
} from "./web-studio-create-command";
import type { DocumentScope } from "@asym/database/document-scope";

export const UNCONFIRMED_CREATE =
  "We couldn't confirm that this was created. Check your connection, then try again. You won't get a second one.";

export const MAYBE_CREATED =
  "It may already have been created. Check the list before you create it again.";

const UNCONFIRMED_EDIT =
  "This was created. We couldn't confirm your latest changes. Check your connection, then try again.";

type Form = {
  message: string | null;
  pending: Command | null;
  created: (DocumentTime & { by: Command }) | null;
  running: Promise<Response> | null;
  completedId: string | null;
  closed: AbortController;
};

export function isDocumentCreate(method: string, pathname: string) {
  if (method !== "POST" || !pathname.startsWith(WEB_STUDIO_API_PATH)) {
    return false;
  }

  const path = pathname.slice(WEB_STUDIO_API_PATH.length).replace(/\/$/, "");

  return (
    path === TEMPLATE ||
    path === "/pages" ||
    path === "/forms" ||
    path === "/navigation" ||
    /^\/(pages|navigation|forms)\/[^/]+\/duplicate$/.test(path)
  );
}

async function refusedAfterLookup(path: string, response: Response) {
  if (response.headers.has(WEB_STUDIO_REFUSAL_HEADER)) {
    return false;
  }

  const { body } = await readJsonBody(response.clone());

  return (
    checkedSaveReceipt(response, isJsonBodyRecord(body) ? body : null) ||
    (path === TEMPLATE &&
      isJsonBodyRecord(body) &&
      (body.code === "website_unavailable" || response.status === 422))
  );
}

function uncheckedMessage(status: number, created: boolean) {
  let reason = "The server refused the check.";

  if (status === 413) {
    reason = "The request is too large.";
  } else if (status === 403) {
    reason = "You don't have access.";
  }

  return created
    ? `This was created. We couldn't confirm your latest changes. ${reason} Keep this form open and try again here.`
    : `We couldn't confirm that this was created. ${reason} Keep this form open and try again here. You won't get a second one.`;
}

function isUnconfirmed(form: Form) {
  return (
    form.completedId === null &&
    form.created === null &&
    (form.running !== null || (form.pending !== null && form.message !== null))
  );
}

export function createRequests() {
  let scope: string | undefined;
  const forms = new Map<string, Form>();
  const kept = new WeakSet<Form>();
  const listeners = new Set<() => void>();

  function notify() {
    for (const listener of listeners) {
      listener();
    }
  }

  function close(path: string) {
    forms.get(path)?.closed.abort();
    forms.delete(path);
    notify();
  }

  async function resolve(
    form: Form,
    submission: Submission,
    path: string,
  ): Promise<Response> {
    const { request } = submission;
    const text = await content(request);
    const retrying = form.pending;
    form.pending ??= await commandFor(request, text, form.created);

    const ask = (command: Command) =>
      confirm(
        command,
        submission,
        form.closed.signal,
        form.created ? budgetLimit("save.correctionRetryTime") : undefined,
      );

    const unconfirmed = (
      message = form.created ? UNCONFIRMED_EDIT : UNCONFIRMED_CREATE,
      status = 503,
      refusal?: string | null,
    ) => {
      form.message = message;
      const headers = new Headers({ "cache-control": "no-store" });

      if (refusal) {
        headers.set(WEB_STUDIO_REFUSAL_HEADER, refusal);
      }

      return Response.json(
        path === "/navigation" || path === "/forms"
          ? { error: message, errors: [] }
          : { error: message, message },
        { status, headers },
      );
    };

    for (;;) {
      const command = form.pending;
      const answer = await ask(command);

      if (answer?.response.status === 401) {
        const advice = isSessionHeld()
          ? "Your session has ended. Sign in again, then try again in this form. You won't get a second one."
          : `Your session has ended. Copy your text first, then sign in again. ${MAYBE_CREATED}`;

        return unconfirmed(
          form.created ? WEB_STUDIO_REFUSAL_MESSAGES.no_session : advice,
          401,
          "no_session",
        );
      }

      if (!answer || form.closed.signal.aborted) {
        return unconfirmed();
      }

      const { response, doc } = answer;

      if (
        !response.ok &&
        (retrying === command || answer.retried) &&
        !(await refusedAfterLookup(path, response))
      ) {
        return unconfirmed(
          uncheckedMessage(response.status, Boolean(form.created)),
          response.status,
          response.headers.get(WEB_STUDIO_REFUSAL_HEADER),
        );
      }

      form.message = null;
      form.pending = null;

      if (form.created && !response.ok) {
        const reason =
          response.status === 403 &&
          !response.headers.has(WEB_STUDIO_REFUSAL_HEADER)
            ? (await ask(form.created.by))?.response
            : response;

        if (!reason) {
          return unconfirmed();
        }

        if (reason.status === 401 || reason.status === 409) {
          return reason;
        }

        if (reason.status !== SAVED_DOCUMENT_GONE.status) {
          return response;
        }

        forms.delete(path);

        return Response.json(
          { message: SAVED_DOCUMENT_GONE.message },
          { status: SAVED_DOCUMENT_GONE.status },
        );
      }

      if (!doc || command.text === text) {
        if (doc) {
          form.completedId = doc.id;

          if (!path.endsWith("/duplicate")) {
            rememberEditorFocus(doc.id);
          }
        } else {
          forms.delete(path);
        }

        return response;
      }

      form.created = { ...doc, by: form.created?.by ?? command };
      form.pending = await commandFor(request, text, doc);
    }
  }

  function send(submission: Submission) {
    if (scope !== submission.scope) {
      for (const path of forms.keys()) {
        close(path);
      }

      scope = submission.scope;
    }

    const path = endpoint(new URL(submission.request.url));

    const form: Form = forms.get(path) ?? {
      message: null,
      pending: null,
      created: null,
      running: null,
      completedId: null,
      closed: new AbortController(),
    };

    if (form.completedId && !path.endsWith("/duplicate")) {
      return Promise.resolve(Response.json({ errors: [] }, { status: 409 }));
    }

    forms.set(path, form);

    if (!form.running) {
      kept.delete(form);
      form.running = resolve(form, submission, path).finally(() => {
        form.running = null;
        notify();
      });
    }

    notify();

    return form.running.then((reply) => reply.clone());
  }

  return {
    send,
    close,
    copying: (path: string) => {
      const form = forms.get(path);

      return (
        path.endsWith("/duplicate") &&
        Boolean(form?.running ?? form?.completedId)
      );
    },
    completedId: (path: string) => forms.get(path)?.completedId ?? null,
    paused: (path: string) => forms.get(path)?.message ?? null,
    hasUnconfirmedCreate: () => [...forms.values()].some(isUnconfirmed),
    keepOpen: () => {
      for (const form of forms.values()) {
        if (isUnconfirmed(form)) {
          kept.add(form);
        }
      }
    },
    keptOpen: () =>
      [...forms.values()].some((form) => kept.has(form) && isUnconfirmed(form)),
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };
}

export const documentCreates = createRequests();

export function useUnconfirmedCreate() {
  return useSyncExternalStore(
    documentCreates.subscribe,
    documentCreates.hasUnconfirmedCreate,
    () => false,
  );
}

export function sendDocumentCreate({
  request,
  location,
  scope,
  send,
  refused,
}: {
  request: Request;
  location: Location;
  scope: DocumentScope;
  send: Submission["deliver"];
  refused: () => Response;
}) {
  const { userId, tenantId, assignmentId, webStudioSiteId } = scope;
  const pagePath = location.pathname;
  let first = true;

  return documentCreates.send({
    request,
    scope: JSON.stringify([
      userId,
      tenantId,
      assignmentId,
      webStudioSiteId,
      pagePath,
    ]),
    isOpen: () => location.pathname === pagePath,
    redirects: pagePath.endsWith(
      `/collections${endpoint(new URL(request.url))}/create`,
    ),
    deliver: (outgoing) => {
      const current = first
        ? { kind: "scoped", scope }
        : readDocumentScopeForSend();

      first = false;

      if (
        current.kind !== "scoped" ||
        current.scope.userId !== userId ||
        current.scope.tenantId !== tenantId ||
        current.scope.assignmentId !== assignmentId ||
        current.scope.webStudioSiteId !== webStudioSiteId
      ) {
        return Promise.resolve(refused());
      }

      if (current.scope.generation === undefined) {
        outgoing.headers.delete(SCOPE_GENERATION_HEADER);
      } else {
        outgoing.headers.set(
          SCOPE_GENERATION_HEADER,
          String(current.scope.generation),
        );
      }

      return send(outgoing);
    },
  });
}

type DocumentId = string | number | null | undefined;

export const isCreateForm = (id: DocumentId) =>
  id === undefined || id === null || id === "";

export function useOpenCreate(collection: string, id: DocumentId) {
  const path = isCreateForm(id) ? collection : `${collection}/${id}/duplicate`;
  useOpenEditor(isCreateForm(id) ? collection : null);
  useEffect(() => () => documentCreates.close(path), [path]);

  return useSyncExternalStore(
    documentCreates.subscribe,
    () => documentCreates.copying(path),
    () => false,
  );
}

export function useCreateMessage(collection: string, id: DocumentId) {
  return useSyncExternalStore(
    documentCreates.subscribe,
    () => (isCreateForm(id) ? documentCreates.paused(collection) : null),
    () => null,
  );
}

export function useTemplateRetry() {
  useOpenCreate(TEMPLATE, null);

  return useCreateMessage(TEMPLATE, null);
}
