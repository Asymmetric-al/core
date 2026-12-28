import { SCOPE_GENERATION_HEADER } from "@asym/auth/request-headers";
import { readDocumentScopeForSend } from "@asym/database/document-scope";
import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { useEffect, useSyncExternalStore } from "react";
import { z } from "zod";

import {
  WEB_STUDIO_SAVE_KEY_HEADER,
  WEB_STUDIO_ACKNOWLEDGED_AT_HEADER,
} from "../../../cms/save-key";
import { WEB_STUDIO_LOADED_AT_HEADER } from "../../../cms/stale-document";

import type { DocumentScope } from "@asym/database/document-scope";

export const UNCONFIRMED_CREATE =
  "We couldn't confirm that this was created. Check your connection, then try again. You won't get a second one.";

const TEMPLATE = "/web-studio/create-from-template";
const DELAYS = [0, 500, 1000, 2000];

const documentSchema = z.object({
  id: z.guid(),
  updatedAt: z.iso.datetime({ offset: true }),
});

const saved = z.object({ doc: documentSchema });

const fromTemplate = z.object({
  id: z.guid(),
  collectionSlug: z.literal("pages"),
});

type DocumentTime = z.infer<typeof documentSchema>;

type Deliver = (request: Request) => Promise<Response>;

type Submission = {
  request: Request;
  scope: string;
  deliver: Deliver;
  isOpen?: () => boolean;
};

type Command = { request: Request; text: string };

type Form = {
  scope: string;
  path: string;
  pending: Command | null;
  created: DocumentTime | null;
  running: Promise<Response> | null;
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
    path === "/navigation" ||
    /^\/(pages|navigation|media)\/[^/]+\/duplicate$/.test(path)
  );
}

function unconfirmed() {
  return Response.json(
    { error: UNCONFIRMED_CREATE, message: UNCONFIRMED_CREATE },
    { status: 503 },
  );
}

async function content(request: Request) {
  const copy = request.clone();

  if (copy.headers.get("content-type")?.startsWith("multipart/form-data")) {
    const form = await copy.formData();

    return z.string().catch("").parse(form.get("_payload"));
  }

  return await copy.text();
}

async function commandFor(
  request: Request,
  text: string,
  created: DocumentTime | null,
): Promise<Command> {
  const headers = new Headers(request.headers);
  headers.set(WEB_STUDIO_SAVE_KEY_HEADER, crypto.randomUUID());

  if (!created) {
    return { request: new Request(request.clone(), { headers }), text };
  }

  const address = new URL(request.url);

  if (
    /\/pages\/[^/]+\/duplicate\/?$/.test(address.pathname) &&
    !address.searchParams.has("draft")
  ) {
    address.searchParams.set("draft", "true");
  }

  address.pathname = address.pathname.replace(
    /(\/[^/]+\/duplicate)?\/?$/,
    `/${created.id}`,
  );
  headers.set(WEB_STUDIO_LOADED_AT_HEADER, created.updatedAt);

  const patch = new Request(address, {
    method: "PATCH",
    credentials: request.credentials,
    headers,
    body: await request.clone().blob(),
  });

  return { request: patch, text };
}

async function attempt(
  command: Command,
  submission: Submission,
  closed: AbortSignal,
) {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), 2750);

  try {
    const signal = AbortSignal.any([closed, limit.signal]);

    const response = await submission.deliver(
      new Request(command.request.clone(), { signal }),
    );

    if (submission.isOpen && !submission.isOpen()) {
      return { response, doc: null };
    }

    if (response.status >= 500) {
      return null;
    }

    if (!response.ok) {
      return { response, doc: null };
    }

    const json: unknown = await response.clone().json();

    if (
      new URL(command.request.url).pathname
        .replace(/\/$/, "")
        .endsWith(TEMPLATE)
    ) {
      return fromTemplate.safeParse(json).success
        ? { response, doc: null }
        : null;
    }

    const { doc } = saved.parse(json);

    const updatedAt =
      response.headers.get(WEB_STUDIO_ACKNOWLEDGED_AT_HEADER) ?? doc.updatedAt;

    return { response, doc: documentSchema.parse({ id: doc.id, updatedAt }) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function confirm(
  command: Command,
  submission: Submission,
  closed: AbortSignal,
) {
  for (const delay of DELAYS) {
    if (delay) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
    }

    if (
      closed.aborted ||
      (delay && submission.isOpen && !submission.isOpen())
    ) {
      break;
    }

    const answer = await attempt(command, submission, closed);

    if (answer) {
      return answer;
    }
  }

  return null;
}

export function createRequests() {
  let form: Form | null = null;
  let paused = false;
  const listeners = new Set<() => void>();

  function pause(value: boolean) {
    paused = value;

    for (const listener of listeners) {
      listener();
    }
  }

  function close() {
    form?.closed.abort();
    form = null;
    pause(false);
  }

  async function resolve(
    current: Form,
    submission: Submission,
  ): Promise<Response> {
    const { request } = submission;
    const text = await content(request);

    current.pending ??= await commandFor(request, text, current.created);

    for (;;) {
      const command = current.pending;
      const answer = await confirm(command, submission, current.closed.signal);

      if (current !== form) {
        return unconfirmed();
      }

      if (!answer || answer.response.status === 401) {
        pause(true);

        return answer?.response ?? unconfirmed();
      }

      const { response, doc } = answer;

      if (!response.ok && current.created) {
        current.pending = null;
        pause(false);

        return response;
      }

      if (!doc || command.text === text) {
        form = null;
        pause(false);

        return response;
      }

      current.created = doc;
      current.pending = await commandFor(request, text, doc);
    }
  }

  function send(submission: Submission) {
    const { scope, request } = submission;
    const path = new URL(request.url).pathname;

    if (!form || form.scope !== scope || form.path !== path) {
      close();
      form = {
        scope,
        path,
        pending: null,
        created: null,
        running: null,
        closed: new AbortController(),
      };
    }

    const current = form;

    current.running ??= resolve(current, submission).finally(() => {
      current.running = null;
    });

    return current.running.then((reply) => reply.clone());
  }

  return {
    send,
    close,
    paused: () => paused,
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
  send: Deliver;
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

export function useCreateRetry() {
  useEffect(() => documentCreates.close, []);

  return useSyncExternalStore(
    documentCreates.subscribe,
    documentCreates.paused,
    () => false,
  );
}
