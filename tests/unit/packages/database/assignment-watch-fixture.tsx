import { act, render } from "@testing-library/react";
import { vi } from "vitest";
import { z } from "zod";

import type { DocumentScope } from "../../../../packages/database/document-scope";

export const TENANT_A = "00000000-0000-0000-0000-000000000001";
export const TENANT_B = "00000000-0000-0000-0000-000000000002";

export const SCOPE_A: DocumentScope = {
  userId: "00000000-0000-4000-8000-0000000000a1",
  tenantId: TENANT_A,
  assignmentId: "00000000-0000-4000-8000-000000000101",
  addressPrefix: "",
  sessionSignal: null,
};

export const SCOPE_B: DocumentScope = {
  ...SCOPE_A,
  tenantId: TENANT_B,
  assignmentId: "00000000-0000-4000-8000-000000000201",
};

const EVERY_PAGE = { name: "/", contains: () => true };

export const reloadDocument = vi.fn();

export const live = (isTenantAdmin = false) =>
  Response.json({ state: "live", isTenantAdmin });

export const ended = () =>
  Response.json(
    { error: "Unauthorized" },
    {
      status: 401,
      headers: { "x-asym-scope-refused": "not_owned_or_inactive" },
    },
  );

export const unavailable = () =>
  Response.json({ code: "SESSION_UNAVAILABLE" }, { status: 503 });

export interface SentRequest {
  path: string;
  method: string;
  headers: Headers;
  signal: AbortSignal | null | undefined;
}

export const sent: SentRequest[] = [];

type Answer = (request: SentRequest) => Response | Promise<Response>;

interface FixtureServer {
  assignment: Answer;
  other: Answer;
}

export const server: FixtureServer = {
  assignment: () => live(),
  other: () => Response.json({}),
};

export const asked = () =>
  sent.filter(({ path }) => path === "/api/assignment");

export function abortable(
  { signal }: SentRequest,
  answer: Promise<Response>,
): Promise<Response> {
  const aborted = new Promise<never>((_resolve, reject) => {
    signal?.addEventListener("abort", () => {
      reject(new DOMException("Aborted", "AbortError"));
    });
  });

  return Promise.race([answer, aborted]);
}

let visibility: DocumentVisibilityState = "visible";
let listeners: { mockRestore: () => void }[] = [];
let removeListeners: (() => void)[] = [];

function trackListeners(target: Window | Document) {
  const spy = vi.spyOn(target, "addEventListener");
  listeners.push(spy);
  removeListeners.push(() => {
    for (const [type, listener, options] of spy.mock.calls) {
      target.removeEventListener(type, listener, options);
    }
  });
}

export function startBrowser(state: DocumentVisibilityState = "visible") {
  visibility = state;
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
  trackListeners(window);
  trackListeners(document);
  window.sessionStorage.clear();
  reloadDocument.mockReset();
  vi.stubGlobal("location", {
    origin: document.location.origin,
    protocol: document.location.protocol,
    host: document.location.host,
    hostname: document.location.hostname,
    href: document.location.href,
    pathname: document.location.pathname,
    search: "",
    hash: "",
    reload: reloadDocument,
  });
  sent.length = 0;
  server.assignment = () => live();
  server.other = () => Response.json({});
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const request = {
        path: z.string().parse(input),
        method: init.method ?? "GET",
        headers: new Headers(init.headers),
        signal: init.signal,
      };

      sent.push(request);

      return await (request.path === "/api/assignment"
        ? server.assignment(request)
        : server.other(request));
    },
  );
}

export function stopBrowser() {
  for (const remove of removeListeners) {
    remove();
  }

  for (const spy of listeners) {
    spy.mockRestore();
  }

  removeListeners = [];
  listeners = [];
  document.documentElement.removeAttribute("style");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
}

export async function elapse(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

export async function show(state: DocumentVisibilityState) {
  visibility = state;
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });
}

export async function wake(...types: string[]) {
  await act(async () => {
    for (const type of types) {
      window.dispatchEvent(new Event(type));
    }

    await vi.advanceTimersByTimeAsync(0);
  });
}

export async function turnPage(
  type: "pagehide" | "pageshow",
  persisted: boolean,
) {
  await act(async () => {
    window.dispatchEvent(
      Object.assign(new Event(type), { persisted }) satisfies Event,
    );
    await vi.advanceTimersByTimeAsync(0);
  });
}

export async function loadDocument() {
  vi.resetModules();
  const scope = await import("../../../../packages/database/document-scope");
  const ownApi = await import("../../../../packages/database/own-api");

  const watch = await import("../../../../packages/database/assignment-watch");

  return { ...scope, ...ownApi, ...watch };
}

export async function openPage(
  scope: DocumentScope = SCOPE_A,
  text = "private care note",
) {
  const mod = await loadDocument();
  const { AssignmentWatch, DocumentScopeProvider } = mod;
  await act(async () => {
    render(
      <DocumentScopeProvider scope={scope} segment={EVERY_PAGE}>
        <AssignmentWatch />
        <p>{text}</p>
      </DocumentScopeProvider>,
    );
    await vi.advanceTimersByTimeAsync(0);
  });

  return mod;
}
