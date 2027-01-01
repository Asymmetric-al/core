import {
  ASSIGNMENT_HEADER,
  SCOPE_GENERATION_HEADER,
  TENANT_HEADER,
} from "@asym/auth/request-headers";
import { isWebStudioApiPath, isWebStudioPagePath } from "@asym/auth/web-studio";
import { appPathname } from "@asym/database/document-reload";
import {
  checkSessionPerson,
  readDocumentScopeForSend,
  sendAfterSessionCommit,
} from "@asym/database/document-scope";
import type {
  DocumentScope,
  DocumentScopeForSend,
} from "@asym/database/document-scope";
import { retiredScopeResponse } from "@asym/database/request-scope-headers";
import {
  isSessionHeld,
  noteUnconfirmedChange,
  watchSessionEnd,
} from "@asym/database/session-hold";

import { readJsonBody } from "@asym/lib/http/fetch-result";
import { z } from "zod";
import {
  loadedSaveKey,
  readLoadedSave,
  refuseTakeover,
  resumeEditing,
} from "./web-studio-loaded-save";
import { WEB_STUDIO_LOADED_AT_HEADER } from "../../../cms/stale-document";
import { runDetached } from "../../../../lib/detached";
import { isString } from "../../../../lib/value-guards";
import {
  readWebStudioRefusalDigest,
  WEB_STUDIO_CLAIM_ASSIGNMENT_HEADER,
  WEB_STUDIO_CLAIM_GENERATION_HEADER,
  WEB_STUDIO_CLAIM_SITE_HEADER,
  WEB_STUDIO_CLAIM_TENANT_HEADER,
  WEB_STUDIO_REFUSAL_HEADER,
} from "../../../cms/auth/web-studio-refusal";
import {
  countEditorCalls,
  EDITOR_CALL_HEADER,
  EDITOR_LEFT_HEADER,
  LOCK_GENERATION_HEADER,
} from "../../../cms/editor-calls";
import {
  createPreferenceSender,
  storedPreferenceKey,
} from "../preferences/stored-preferences";
import {
  isDocumentCreate,
  sendDocumentCreate,
} from "./web-studio-document-create";
import {
  documentSaveOf,
  refuseDocumentSave,
  sendDocumentSave,
} from "./web-studio-document-save";
import { endpoint } from "./web-studio-create-command";
import { followCall } from "./web-studio-refusal-notice";

/**
 * Every call a Web Studio document makes to Payload's REST routes names the
 * tenant and membership row the document was rendered for (plan 5.2; AL-2675,
 * WP2b slice C), in the same `x-asym-tenant` and `x-asym-assignment` headers
 * the rest of the platform uses. Payload's strategy compares them with the
 * organization the Web Studio cookie selects now and refuses a call from a
 * document rendered for another, so switching organization in another tab
 * never retargets an open form.
 *
 * Payload's admin makes its calls with the global `fetch` (its `requests`
 * helper, forms, uploads); nothing else reaches it, so the document wraps
 * `fetch` once. Only same-origin calls under `/web-studio/api` change; Mission
 * Control's own `/api` routes are scoped by slice B's shared fetch wrapper.
 *
 * Payload's server functions are server actions, which Next posts with the
 * global `fetch` to the page's own address (`next-action` header). On a Web
 * Studio page they name the same tenant and row, in Web Studio's own claim
 * headers, because the proxy deletes the REST pair from a page request; the
 * Payload layout compares them with the cookie's choice before Payload runs
 * (council on the joined release, JC2). The chooser's own action, under
 * `/web-studio` but not a Web Studio page, names nothing.
 *
 * None of these calls asks the browser to bypass its cache, as slice B's
 * own-API wrapper does: Payload's REST answers carry no `Cache-Control`,
 * `ETag`, `Last-Modified` or `Expires`, so the browser stores none of them
 * to reuse, and a server action is a POST (council on the joined release,
 * JC9, checked against the answers a development server gives).
 *
 * A response the server marks as a Web Studio refusal is reported to the
 * document, which asks the person to reload once (council C2); the response
 * itself reaches Payload unchanged, except a later refused autosave, which
 * reaches it without a message (council r2 CR5). A server action cannot
 * set a header, so a refused server function names its refusal in the
 * digest of the error its answer carries; the hook reads a copy of that
 * answer, and Next reads the answer itself.
 *
 * Once the document's scope is retired (another person signed in, the
 * person signed out, or a scope was refused; JB1), neither kind of call is
 * sent (check of the fix lists, JR1): without the document's claims the
 * server would act for whoever is signed in now. Each answers the refusal
 * the platform's wrappers give, made in the browser, while the document
 * shows the reload notice in place of Payload's view and reloads.
 */

const WRAPPED = Symbol.for("asym.webStudio.documentFetch");

type WrappableWindow = Window & { [WRAPPED]?: true };

function requestUrl(input: RequestInfo | URL): string {
  if (isString(input)) {
    return input;
  }

  if (input instanceof URL) {
    return input.href;
  }

  return input.url;
}

function withoutMessage(
  response: Response,
  errors: readonly unknown[] = [],
): Response {
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");

  return Response.json(
    { errors },
    {
      status: response.status,
      statusText: response.statusText,
      headers,
    },
  );
}

type ScopeToSend = {
  readonly retired: boolean;
  readonly scope: DocumentScope | null;
};

const WITHOUT_SCOPE: Record<
  Exclude<DocumentScopeForSend["kind"], "scoped">,
  ScopeToSend
> = {
  held: { retired: true, scope: null },
  retired: { retired: true, scope: null },
  unscoped: { retired: false, scope: null },
};

const scopeToSend = (state: DocumentScopeForSend): ScopeToSend =>
  state.kind === "scoped"
    ? { retired: false, scope: state.scope }
    : WITHOUT_SCOPE[state.kind];

function savedText(init: RequestInit | undefined): string | null {
  const text =
    init?.body instanceof FormData ? init.body.get("_payload") : null;

  return isString(text) ? text : null;
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  return (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
}

const KEPT_BY_PAYLOAD =
  /\/(?:payload-locked-documents|payload-preferences)(?:\/|$)/;

const ANSWERS_ANYBODY =
  /\/(?:access|payload-preferences|principal-links)(?:\/|$)/;

function isCreateAnswer({ ok, status, headers }: Response): boolean {
  return (
    ok ||
    ((status === 400 || status === 409) &&
      !headers.has(WEB_STUDIO_REFUSAL_HEADER))
  );
}

function leavesWithThePage(
  method: string,
  pathname: string,
  init?: RequestInit,
): boolean {
  return (
    method === "DELETE" &&
    init?.keepalive === true &&
    pathname.endsWith("/payload-locked-documents")
  );
}

function isPersonsChange(
  method: string,
  pathname: string,
  headers: Headers,
): boolean {
  return (
    method !== "GET" &&
    method !== "HEAD" &&
    !headers.has("x-payload-http-method-override") &&
    !KEPT_BY_PAYLOAD.test(pathname)
  );
}

async function noteChangeThatMetSessionEnd(
  answered: Promise<Response>,
  metSessionEnd: () => boolean,
): Promise<void> {
  const status = await answered
    .then((response) => response.status)
    .catch(() => 503);

  if (metSessionEnd() && (status === 401 || status >= 500)) {
    noteUnconfirmedChange();
  }
}

/**
 * Reads a refused server function's answer, from a copy, and asks the person
 * to reload when it names a Web Studio refusal. Next reads the answer itself.
 */
function noticeRefusedServerFunction(
  response: Response,
  refused: (refusal: string | null) => boolean,
): void {
  if (response.ok) {
    return;
  }

  void response
    .clone()
    .text()
    .then((body) => refused(readWebStudioRefusalDigest(body)))
    .catch(() => {
      // An answer that cannot be read names no refusal.
    });
}

const lockReference = z.union([
  z.guid(),
  z.object({ id: z.guid() }).transform(({ id }) => id),
]);

export const documentLock = z.object({
  id: z.guid(),
  document: z.object({
    relationTo: z.enum(["pages", "navigation", "forms", "media"]),
    value: lockReference,
  }),
  user: z.object({ value: lockReference }).optional(),
  editorGeneration: z.int().nonnegative().optional(),
  anotherTab: z.boolean().optional(),
});

const editingLock = documentLock.required({ editorGeneration: true });

const editingLocks = z.object({ docs: z.array(z.unknown()) });
const transferredLock = z.object({ doc: editingLock });

function trackEditorLocks() {
  const reviewed = new Map<string, { key: string; generation: number }>();
  const acquired = new Map<string, number>();

  return {
    prepare(
      headers: Headers,
      lockId: string | undefined,
      key: string | undefined,
    ) {
      const lock = lockId ? reviewed.get(lockId) : undefined;

      if (lock) {
        const loaded = readLoadedSave(lock.key);

        if (
          loaded?.loadedAt &&
          (!loaded.conflict || loaded.conflict.code === "editing_moved")
        ) {
          headers.set(WEB_STUDIO_LOADED_AT_HEADER, loaded.loadedAt);
          headers.set(LOCK_GENERATION_HEADER, String(lock.generation));
        }
      } else if (key && acquired.has(key)) {
        headers.set(LOCK_GENERATION_HEADER, String(acquired.get(key)));
      }
    },
    failed(lockId: string | undefined) {
      const lock = lockId ? reviewed.get(lockId) : undefined;

      if (lock) {
        refuseTakeover(lock.key);
      }
    },
    async remember(response: Response, lockId: string | undefined) {
      if (!response.ok) {
        this.failed(lockId);

        return;
      }

      const { body } = await readJsonBody(response.clone());

      if (lockId) {
        const transfer = transferredLock.safeParse(body).data?.doc;
        const lock = reviewed.get(lockId);

        if (
          transfer?.id === lockId &&
          lock &&
          loadedSaveKey(
            transfer.document.relationTo,
            transfer.document.value,
          ) === lock.key &&
          transfer.editorGeneration > lock.generation &&
          !transfer.anotherTab
        ) {
          acquired.set(lock.key, transfer.editorGeneration);
          resumeEditing(lock.key);
        } else {
          this.failed(lockId);
        }

        return;
      }

      for (const value of editingLocks.safeParse(body).data?.docs ?? []) {
        const row = editingLock.safeParse(value).data;

        if (row) {
          reviewed.set(row.id, {
            key: loadedSaveKey(row.document.relationTo, row.document.value),
            generation: row.editorGeneration,
          });
        }
      }
    },
  };
}

export function installWebStudioDocumentFetch(
  target: WrappableWindow = window,
): void {
  if (target[WRAPPED]) {
    return;
  }

  const original = target.fetch.bind(target);
  const editorCalls = countEditorCalls();
  const locks = trackEditorLocks();
  let isClosing = false;

  target.addEventListener("pagehide", ({ persisted }) => {
    isClosing = !persisted;
  });

  const editorCall = () =>
    isClosing ? editorCalls.sentWhileClosing : editorCalls.next();

  const refused = () =>
    retiredScopeResponse({ errors: [{ message: "Unauthorized" }] });

  const sendPreference = createPreferenceSender();

  const sendOwn = (url: URL, input: RequestInfo | URL, init?: RequestInit) => {
    // One decision for this call (L1).
    const { retired, scope } = scopeToSend(readDocumentScopeForSend());

    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );

    const pathname = appPathname(url.pathname);
    const method = requestMethod(input, init);
    const pagePath = target.location.pathname;

    // A server function of Payload's, posted from a Web Studio page (JC2).
    const serverFunction =
      isWebStudioPagePath(pathname) &&
      method === "POST" &&
      headers.has("next-action");

    const isChange =
      isWebStudioApiPath(pathname) &&
      isPersonsChange(method, pathname, headers);

    const save = isWebStudioApiPath(pathname)
      ? documentSaveOf({
          method,
          pagePath,
          pathname,
          searchParams: url.searchParams,
        })
      : null;

    if (!scope) {
      // Retired (JR1): a call that would carry the claims is not sent.
      if (!serverFunction && !isWebStudioApiPath(pathname)) {
        return original(input, init);
      }

      if (!retired) {
        return sendAfterSessionCommit(input, init, original, refused);
      }

      if (isChange && isSessionHeld()) {
        noteUnconfirmedChange();
      }

      if (save) {
        refuseDocumentSave(save);
      }

      return Promise.resolve(refused());
    }

    if (!serverFunction && !isWebStudioApiPath(pathname)) {
      return original(input, init);
    }

    const isCreate = isChange && isDocumentCreate(method, pathname);

    const call = followCall({
      fetch: original,
      provesChoice: !ANSWERS_ANYBODY.test(pathname),
      restore: Boolean(save && method === "POST"),
      savedKey: save?.key ?? (isCreate ? endpoint(url) : undefined),
      isSaveAnswer: isCreate ? isCreateAnswer : undefined,
    });

    const send = (outgoing: RequestInfo | URL, options?: RequestInit) =>
      sendAfterSessionCommit(outgoing, options, call.send, refused);

    if (scope.webStudioSiteId === undefined) {
      headers.delete(WEB_STUDIO_CLAIM_SITE_HEADER);
    } else {
      headers.set(WEB_STUDIO_CLAIM_SITE_HEADER, scope.webStudioSiteId);
    }

    if (serverFunction) {
      headers.set(WEB_STUDIO_CLAIM_TENANT_HEADER, scope.tenantId);
      headers.set(WEB_STUDIO_CLAIM_ASSIGNMENT_HEADER, scope.assignmentId);
      headers.set(EDITOR_CALL_HEADER, editorCall());

      if (scope.generation !== undefined) {
        headers.set(
          WEB_STUDIO_CLAIM_GENERATION_HEADER,
          String(scope.generation),
        );
      }

      return send(input, { ...init, headers }).then((response) => {
        noticeRefusedServerFunction(response, call.refused);

        return response;
      });
    }

    headers.set(TENANT_HEADER, scope.tenantId);
    headers.set(ASSIGNMENT_HEADER, scope.assignmentId);

    if (scope.generation !== undefined) {
      headers.set(SCOPE_GENERATION_HEADER, String(scope.generation));
    }

    const lockId =
      method === "PATCH"
        ? /\/payload-locked-documents\/([^/]+)$/.exec(pathname)?.[1]
        : undefined;

    const checksLock =
      method === "GET" && pathname.endsWith("/payload-locked-documents");

    if (lockId || save || checksLock) {
      headers.set(EDITOR_CALL_HEADER, editorCall());
      locks.prepare(headers, lockId, save?.key);
    }

    const isRelease = leavesWithThePage(method, pathname, init);

    if (isRelease) {
      headers.set(EDITOR_LEFT_HEADER, editorCalls.next());
    }

    const request = () =>
      new Request(input instanceof Request ? input : url, {
        ...init,
        headers,
      });

    const sendOther = async () => {
      if (!isCreate) {
        const response = (isRelease ? call.send : send)(input, {
          ...init,
          headers,
        });

        if (checksLock || lockId) {
          try {
            const answer = await response;
            await locks.remember(answer, lockId);

            return answer;
          } catch (error) {
            locks.failed(lockId);
            throw error;
          }
        }

        return await response;
      }

      return await sendDocumentCreate({
        request: request(),
        location: target.location,
        scope,
        send,
        refused,
      });
    };

    const opened = save && readLoadedSave(save.key);

    if (opened?.takeoverFailed || opened?.conflict?.code === "locked") {
      return Promise.resolve(Response.json({ errors: [] }, { status: 409 }));
    }

    const answered = save
      ? sendDocumentSave(save, {
          request: request(),
          sentText: savedText(init),
          scope,
          send: (outgoing) => send(outgoing, { headers: outgoing.headers }),
          onAccepted: call.accepted,
          withoutMessage,
        })
      : sendOther();

    const settled = answered.then((response) => {
      if (isChange && response.status === 401) {
        checkSessionPerson();
      }

      return response;
    });

    if (isChange) {
      runDetached(noteChangeThatMetSessionEnd(settled, watchSessionEnd()));
    }

    return settled.then((response) => {
      const refusal = response.headers.get(WEB_STUDIO_REFUSAL_HEADER);
      const first = call.refused(refusal);

      if (refusal && !first && url.searchParams.get("autosave") === "true") {
        return withoutMessage(response);
      }

      return response;
    });
  };

  target.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    let url: URL;

    try {
      url = new URL(requestUrl(input), target.location.href);
    } catch {
      return original(input, init);
    }

    if (url.origin !== target.location.origin) {
      return original(input, init);
    }

    const preference = storedPreferenceKey(appPathname(url.pathname));

    if (!preference) {
      return sendOwn(url, input, init);
    }

    return sendPreference(
      preference,
      requestMethod(input, init),
      (changed = init) => sendOwn(url, input, changed),
      init,
    );
  };

  target[WRAPPED] = true;
}
