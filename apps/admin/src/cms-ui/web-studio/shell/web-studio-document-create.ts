import { SCOPE_GENERATION_HEADER } from "@asym/auth/request-headers";
import { readDocumentScopeForSend } from "@asym/database/document-scope";
import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { useEffect, useSyncExternalStore } from "react";

import {
  WEB_STUDIO_REFUSAL_HEADER,
  WEB_STUDIO_REFUSAL_MESSAGES,
  webStudioRefusalResponse,
} from "../../../cms/auth/web-studio-refusal";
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

const UNCONFIRMED_EDIT =
  "This was created. We couldn't confirm your latest changes. Check your connection, then try again.";

type Form = {
  message: string | null;
  pending: Command | null;
  created: (DocumentTime & { by: Command }) | null;
  running: Promise<Response> | null;
  copied: boolean;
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

export function createRequests() {
  let scope: string | undefined;
  const forms = new Map<string, Form>();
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
    const retrying = form.pending !== null;
    form.pending ??= await commandFor(request, text, form.created);

    const ask = (command: Command) =>
      confirm(
        command,
        submission,
        form.closed.signal,
        form.created ? 10_000 : undefined,
      );

    const unconfirmed = () => {
      const message = form.created ? UNCONFIRMED_EDIT : UNCONFIRMED_CREATE;
      form.message = message;

      return Response.json(
        path === "/navigation" || path === "/forms"
          ? { error: message, errors: [] }
          : { error: message, message },
        { status: 503 },
      );
    };

    for (;;) {
      const command = form.pending;
      const answer = await ask(command);

      if (answer?.response.status === 401) {
        form.message = form.created
          ? WEB_STUDIO_REFUSAL_MESSAGES.no_session
          : "Your session has ended. Sign in again, then try again in this form. You won't get a second one.";

        return webStudioRefusalResponse("no_session");
      }

      if (!answer || form.closed.signal.aborted) {
        return unconfirmed();
      }

      const { response, doc } = answer;

      if (
        !form.created &&
        (retrying || answer.retried) &&
        (response.status === 403 ||
          (response.status === 409 &&
            response.headers.get(WEB_STUDIO_REFUSAL_HEADER) ===
              "scope_mismatch"))
      ) {
        form.message =
          "We couldn't confirm that this was created. Keep this form open and try again here when you have access. You won't get a second one.";

        return response;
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
        if (doc && path.endsWith("/duplicate")) {
          form.copied = true;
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

    const path = endpoint(submission.request);

    const form: Form = forms.get(path) ?? {
      message: null,
      pending: null,
      created: null,
      running: null,
      copied: false,
      closed: new AbortController(),
    };

    forms.set(path, form);

    if (!form.running) {
      form.running = resolve(form, submission, path).finally(() => {
        form.running = null;
        notify();
      });

      if (path.endsWith("/duplicate")) {
        notify();
      }
    }

    return form.running.then((reply) => reply.clone());
  }

  return {
    send,
    close,
    copying: (path: string) => {
      const form = forms.get(path);

      return (
        path.endsWith("/duplicate") && Boolean(form?.running ?? form?.copied)
      );
    },
    paused: (path: string) => forms.get(path)?.message ?? null,
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };
}

export const documentCreates = createRequests();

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
  const { userId, tenantId, assignmentId } = scope;
  const pagePath = location.pathname;
  let first = true;

  return documentCreates.send({
    request,
    scope: JSON.stringify([userId, tenantId, assignmentId, pagePath]),
    isOpen: () => location.pathname === pagePath,
    deliver: (outgoing) => {
      const current = first
        ? { kind: "scoped", scope }
        : readDocumentScopeForSend();

      first = false;

      if (
        current.kind !== "scoped" ||
        current.scope.userId !== userId ||
        current.scope.tenantId !== tenantId ||
        current.scope.assignmentId !== assignmentId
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
