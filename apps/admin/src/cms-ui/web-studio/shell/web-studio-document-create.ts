import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { SCOPE_GENERATION_HEADER } from "@asym/auth/request-headers";
import { readDocumentScopeForSend } from "@asym/database/document-scope";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { useEffect, useSyncExternalStore } from "react";

import {
  WEB_STUDIO_REFUSAL_HEADER,
  isWebStudioRefusal,
} from "../../../cms/auth/web-studio-refusal";
import { isJsonBodyRecord } from "../../../../lib/value-guards";
import { useOpenEditor } from "./web-studio-open-editors";
import { rememberEditorFocus } from "./web-studio-open-created";
import { saveAdvice } from "./web-studio-save-message";
import type { SaveProblem } from "./web-studio-save-message";
import {
  fieldRefusalSchema,
  saveStopReason,
  settlesRepeatedSave,
} from "./web-studio-save-status";
import { content } from "./web-studio-save-request";
import { SAVED_DOCUMENT_GONE } from "../../../cms/save-key";
import { staleDocumentAnswer } from "../../../cms/stale-document";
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

const CREATING: SaveProblem = {
  action: "try",
  atRisk: true,
  unconfirmed: true,
  reason: "connection",
};

export const UNCONFIRMED_CREATE = saveAdvice(CREATING);

const CORRECTING: SaveProblem = {
  ...CREATING,
  created: true,
  reason: "correcting",
  unconfirmed: false,
};

type Form = {
  problem: SaveProblem | null;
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

async function definiteRefusal(path: string, response: Response) {
  if (response.headers.has(WEB_STUDIO_REFUSAL_HEADER)) {
    return false;
  }

  const { body } = await readJsonBody(response.clone());

  return (
    settlesRepeatedSave(response, isJsonBodyRecord(body) ? body : null) ||
    (path === TEMPLATE &&
      isJsonBodyRecord(body) &&
      (body.code === "website_unavailable" || response.status === 422))
  );
}

async function correctionStopReason(response: Response) {
  const { body } = await readJsonBody(response.clone());

  if (response.status === 400 && fieldRefusalSchema.safeParse(body).success) {
    return "fields";
  }

  return response.status === 409 && staleDocumentAnswer.parse(body)
    ? "stale"
    : saveStopReason(response.status);
}

function keepsForm(form: Form) {
  return (
    form.completedId === null &&
    (form.running !== null || form.problem?.action === "try")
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
    const retrying = form.problem?.unconfirmed ? form.pending : null;
    form.pending ??= await commandFor(request, text, form.created);

    const ask = (command: Command) =>
      confirm(
        command,
        submission,
        form.closed.signal,
        form.created ? budgetLimit("save.correctionRetryTime") : undefined,
      );

    const pause = (
      reason: SaveProblem["reason"],
      unconfirmed: boolean,
      status = 503,
      refusal?: string | null,
    ) => {
      form.problem = {
        ...CREATING,
        created: Boolean(form.created),
        reason,
        unconfirmed,
      };
      const message = saveAdvice(form.problem);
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

      const unconfirmed = retrying === command || answer.unconfirmed;
      const { response, doc } = answer;

      if (!response || form.closed.signal.aborted) {
        return pause(
          "busy" in answer && answer.busy ? "server" : "connection",
          unconfirmed,
        );
      }

      const refusal = response.headers.get(WEB_STUDIO_REFUSAL_HEADER);

      const reason = isWebStudioRefusal(refusal)
        ? refusal
        : saveStopReason(response.status);

      if (response.status === 401) {
        return pause("no_session", unconfirmed, 401, "no_session");
      }

      if (
        !response.ok &&
        unconfirmed &&
        !(await definiteRefusal(path, response))
      ) {
        return pause(reason, true, response.status, refusal);
      }

      form.problem = null;
      form.pending = null;

      if (response.status === 413 && command.text !== text) {
        const shorter = await commandFor(request, text, form.created);

        if (submission.isOpen?.() !== false) {
          form.problem = form.created && CORRECTING;
          form.pending = shorter;
          notify();
          continue;
        }
      }

      if (form.created && !response.ok) {
        const check =
          [403, 404].includes(response.status) && !refusal
            ? (await ask(form.created.by)).response
            : response;

        if (!check) {
          return pause("connection", false);
        }

        if (check.status !== SAVED_DOCUMENT_GONE.status) {
          const gate = check.headers.get(WEB_STUDIO_REFUSAL_HEADER);
          form.problem = {
            action: "save",
            created: true,
            atRisk: true,
            reason: isWebStudioRefusal(gate)
              ? gate
              : await correctionStopReason(response),
            unconfirmed: false,
          };

          return check.status === 401 || check.status === 409
            ? check
            : response;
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
      form.problem = CORRECTING;
      notify();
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
      problem: null,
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
    problem: (path: string) => forms.get(path)?.problem ?? null,
    paused: (path: string) => {
      const problem = forms.get(path)?.problem;

      return problem ? saveAdvice(problem) : null;
    },
    recovery: () => {
      const form = [...forms.values()].find(keepsForm);

      return form ? (form.problem ?? CREATING) : null;
    },
    hasUnconfirmedCreate: () =>
      [...forms.values()].some((form) => form.problem?.unconfirmed),
    keepOpen: () => {
      for (const form of forms.values()) {
        if (keepsForm(form)) {
          kept.add(form);
        }
      }
    },
    keptOpen: () =>
      [...forms.values()].some((form) => kept.has(form) && keepsForm(form)),
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };
}

export const documentCreates = createRequests();

export function useCreateRecovery(key?: string) {
  return useSyncExternalStore(
    documentCreates.subscribe,
    () =>
      documentCreates.recovery() ?? (key ? documentCreates.problem(key) : null),
    () => null,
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

export function useCreateProblem(collection: string, id: DocumentId) {
  return useSyncExternalStore(
    documentCreates.subscribe,
    () => (isCreateForm(id) ? documentCreates.problem(collection) : null),
    () => null,
  );
}

export function useTemplateRetry() {
  useOpenCreate(TEMPLATE, null);

  const problem = useCreateProblem(TEMPLATE, null);

  return problem ? saveAdvice(problem) : null;
}
