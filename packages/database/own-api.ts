import { runDetached } from "./detached";
import { withAppBasePath } from "./document-reload";
import {
  checkSessionPerson,
  isDocumentScopeRetired,
  readDocumentScopeForSend,
  retireDocumentScope,
  scopeRetirementSignal,
  sendAfterSessionCommit,
} from "./document-scope";
import { readErrorBody } from "./http/parse-json-response";
import { OwnApiPathError } from "./own-api-path-error";
import {
  applyRequestScopeHeaders,
  retiredScopeResponse,
  SCOPE_GENERATION_HEADER,
  SCOPE_REFUSED_HEADER,
} from "./request-scope-headers";
import {
  noteUnconfirmedChange,
  sessionHoldEnded,
  sessionHoldsBegun,
} from "./session-hold";

export { OwnApiPathError } from "./own-api-path-error";

export const STAFF_PROOF_EVENT = "asym-staff-proof-required";

/**
 * The one way page code calls the app's own API routes (plan 5.2, "Calls from
 * a page to the app's own API carry the tenant too"; WP2b, AL-2675).
 *
 * It sends the document's tenant and assignment as the `x-asym-tenant` and
 * `x-asym-assignment` request headers, read once when each call is made
 * (`readDocumentScopeForSend`), and from nothing else: never the live address, never a
 * remembered value. `getAuthContext` passes them to the resolver as the
 * expected tenant and the proposed assignment, which it checks against the
 * caller's own live rows; they are proposals and nothing on the server trusts
 * them without that check. Without them the resolver refuses a person who
 * belongs to two organizations, or holds two staff rows in one, because it
 * never guesses.
 *
 * When the document has no scope (sign-in, the chooser, the public website,
 * any page outside the tenant segment that renders no scope of its own) the
 * call sends neither header. A value the caller set for either header is
 * always removed. When the document's scope is retired, the call is not sent
 * at all (JR1): it answers the server's refusal, made in the browser
 * (`retiredScopeResponse`).
 *
 * It lives in `@asym/database`, beside the document scope it reads, because
 * this is the lowest workspace package and every caller (the three apps,
 * `@asym/ui`, `@asym/lib`, `@asym/missionary`, `@asym/auth` and this
 * package's own collections and hooks) already depends on it. A lint rule in
 * `@asym/eslint-config` refuses a direct call to an own-API path anywhere
 * else.
 */

const OWN_API_PATH = /^\/api(?:[/?#]|$)/;

function assertOwnApiPath(path: string): void {
  if (!OWN_API_PATH.test(path)) {
    throw new OwnApiPathError(path);
  }
}

const refused = () => retiredScopeResponse({ error: "Unauthorized" });

const unconfirmed = () =>
  Response.json(
    {
      code: "SESSION_UNAVAILABLE",
      error: "Session verification is unavailable.",
    },
    { status: 503 },
  );

const sessionEnded = () =>
  Response.json(
    { code: "SESSION_EXPIRED", error: "Sign in again." },
    { status: 401 },
  );

const UNGUARDED_PATH = /^\/api\/(?:auth\/|assignment(?:[?#]|$))/;
const SESSION_PATH = /^\/api\/auth\/(?:activity|session|signout)(?:[/?#]|$)/;
const READ_METHOD = /^(?:GET|HEAD)$/i;
const SLOW_READ_MS = 2000;

type AssignmentConfirmation = () => Promise<boolean>;

let confirmAssignment: AssignmentConfirmation | null = null;

export function confirmSlowReadsWith(
  confirmation: AssignmentConfirmation,
): () => void {
  confirmAssignment = confirmation;

  return () => {
    if (confirmAssignment === confirmation) {
      confirmAssignment = null;
    }
  };
}

type StaffProofWait = () => Promise<boolean> | null;

let waitForStaffProof: StaffProofWait | null = null;

export function waitForStaffProofWith(wait: StaffProofWait): () => void {
  waitForStaffProof = wait;

  return () => {
    if (waitForStaffProof === wait) {
      waitForStaffProof = null;
    }
  };
}

function freshProofAsked(response: Response): string | null | undefined {
  return response.status === 403
    ? response.headers?.get?.("x-asym-fresh-proof")
    : null;
}

function readSignal(caller: AbortSignal | null | undefined): AbortSignal {
  return caller
    ? AbortSignal.any([caller, scopeRetirementSignal])
    : scopeRetirementSignal;
}

async function answerInScope(
  sent: Promise<Response>,
  caller: AbortSignal | null | undefined,
): Promise<Response> {
  try {
    const response = await sent;

    return isDocumentScopeRetired() ? refused() : response;
  } catch (error) {
    if (isDocumentScopeRetired() && caller?.aborted !== true) {
      return refused();
    }

    throw error;
  }
}

async function readToEnd(response: Response): Promise<Response> {
  await response.clone().arrayBuffer();

  return response;
}

async function confirmFor(
  caller: AbortSignal | null | undefined,
  confirm: AssignmentConfirmation,
): Promise<boolean> {
  caller?.throwIfAborted();

  const dropped = new Promise<false>((resolve) => {
    caller?.addEventListener("abort", () => resolve(false), { once: true });
  });

  const live = await Promise.race([confirm(), dropped]);
  caller?.throwIfAborted();

  return live;
}

async function confirmedRead(
  response: Response,
  sentAt: number,
  caller: AbortSignal | null | undefined,
): Promise<Response> {
  const confirm = confirmAssignment;

  if (!confirm) {
    return response;
  }

  const answer = await answerInScope(readToEnd(response), caller);

  if (answer !== response || performance.now() - sentAt <= SLOW_READ_MS) {
    return answer;
  }

  const live = await confirmFor(caller, confirm);

  if (isDocumentScopeRetired()) {
    return refused();
  }

  return live ? response : unconfirmed();
}

async function isUnconfirmed(
  sent: Promise<Response>,
  caller: AbortSignal | null | undefined,
): Promise<boolean> {
  try {
    const { status } = await sent;

    return status === 401 || status >= 500;
  } catch {
    return caller?.aborted !== true;
  }
}

async function noteChangeThatMetExpiry(
  sent: Promise<Response>,
  holdsBegun: number,
  caller: AbortSignal | null | undefined,
): Promise<void> {
  if (
    (await isUnconfirmed(sent, caller)) &&
    sessionHoldsBegun() !== holdsBegun
  ) {
    noteUnconfirmedChange();
  }
}

async function readAgainAfterHold(
  sent: Promise<Response>,
  holdsBegun: number,
  readAfterReturn: () => Promise<Response>,
): Promise<Response> {
  try {
    const response = await sent;

    if (sessionHoldsBegun() === holdsBegun) {
      return response;
    }
  } catch (error) {
    if (sessionHoldsBegun() === holdsBegun) {
      throw error;
    }
  }

  return await readAfterReturn();
}

/**
 * `fetch` for an own-API path (`/api/...`, relative to the document), with
 * the document's scope. The tenant headers never leave the app's origin: any
 * other address is refused before a request is made.
 *
 * Responses are never taken from the HTTP cache. The browser keys that cache
 * by address alone, while the same address answers for whichever tenant the
 * headers name.
 *
 * When the server refuses the tenant or assignment the request carried (the
 * `x-asym-scope-refused` header: the resolver's own refusal, never any other
 * 401 or 403), the document's scope is retired and the document reloads
 * once, where the proxy then decides (plan 5.2; AL-2675, JB1). The response
 * is still returned to the caller.
 */
export function ownApiFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  // Refused before any request, synchronously, so the headers never leave.
  assertOwnApiPath(path);

  // One decision for this send (L1).
  const state = readDocumentScopeForSend();

  if (state.kind === "retired") {
    return Promise.resolve(refused());
  }

  const scope = state.kind === "unscoped" ? null : state.scope;
  const guarded = scope !== null && !UNGUARDED_PATH.test(path);
  const read = READ_METHOD.test(init.method ?? "GET");
  const guardedRead = guarded && read;

  const readAfterReturn = () =>
    sessionHoldEnded(init.signal).then(() => ownApiFetch(path, init));

  if (state.kind === "held" && guarded) {
    if (guardedRead) {
      return readAfterReturn();
    }

    noteUnconfirmedChange();

    return Promise.resolve(sessionEnded());
  }

  const holdsBegun = sessionHoldsBegun();
  const headers = applyRequestScopeHeaders(new Headers(init.headers), scope);
  headers.delete(SCOPE_GENERATION_HEADER);

  if (scope?.generation !== undefined) {
    headers.set(SCOPE_GENERATION_HEADER, String(scope.generation));
  }

  const address = withAppBasePath(path);

  const options: RequestInit = {
    credentials: "same-origin",
    ...init,
    headers,
    cache: "no-store",
  };

  if (guardedRead) {
    options.signal = readSignal(init.signal);
  }

  const sentAt = performance.now();

  const sent = sendAfterSessionCommit(
    address,
    options,
    (input, requestInit) => fetch(input, requestInit),
    refused,
  );

  const answered = guarded ? answerInScope(sent, init.signal) : sent;

  const settled = Promise.resolve(answered).then((response) => {
    if (scope && response.status === 401) {
      checkSessionPerson();
    }

    if (sessionHoldsBegun() !== holdsBegun) {
      return response;
    }

    const proof = freshProofAsked(response);

    if (proof && typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(STAFF_PROOF_EVENT, { detail: proof }),
      );
    }

    if (scope && response.headers.has(SCOPE_REFUSED_HEADER)) {
      retireDocumentScope();
    }

    return guardedRead && response.ok
      ? confirmedRead(response, sentAt, init.signal)
      : response;
  });

  if (scope && !read && !SESSION_PATH.test(path)) {
    runDetached(noteChangeThatMetExpiry(settled, holdsBegun, init.signal));
  }

  return guardedRead
    ? readAgainAfterHold(settled, holdsBegun, readAfterReturn)
    : settled;
}

function fileNameFrom(response: Response, fallback: string): string {
  const disposition = response.headers.get("content-disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];

  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // Fall through to the plain form.
    }
  }

  return /filename="?([^";]+)"?/i.exec(disposition)?.[1] ?? fallback;
}

/**
 * A refused download. `message` is the route's own error text, for logs;
 * `status` lets a page tell the person in plain words what went wrong.
 */
export class OwnApiDownloadError extends Error {
  readonly status: number;
  readonly proofRequired: boolean;

  constructor(
    status: number,
    routeMessage: string | null,
    proofRequired = false,
  ) {
    super(routeMessage ?? `Download failed with status ${status}`);
    this.name = "OwnApiDownloadError";
    this.status = status;
    this.proofRequired = proofRequired;
  }
}

/**
 * How long a downloaded file's `blob:` address stays readable after the click
 * (council round 1 on slice B, SB4). WebKit can still be reading it after the
 * click returns; a minute is long past that. The next download revokes the
 * previous address at once, so at most one stays.
 */
const FILE_ADDRESS_LIFETIME_MS = 60_000;

let lastFile: { url: string; timer: ReturnType<typeof setTimeout> } | null =
  null;

function releaseLastFile(): void {
  if (!lastFile) {
    return;
  }

  clearTimeout(lastFile.timer);
  URL.revokeObjectURL(lastFile.url);
  lastFile = null;
}

function keepFileAddress(url: string): void {
  releaseLastFile();

  const timer = setTimeout(() => {
    if (lastFile?.url === url) {
      lastFile = null;
    }

    URL.revokeObjectURL(url);
  }, FILE_ADDRESS_LIFETIME_MS);

  lastFile = { url, timer };
}

/**
 * Downloads a file an own-API route serves, through `ownApiFetch`. A link or
 * `window.open` to the route would be a page load, which carries no tenant
 * header, so a person in two organizations would be refused.
 *
 * Resolves once the browser has been handed the file; rejects with an
 * `OwnApiDownloadError` (the route's status and message) when it refuses.
 */
export async function ownApiDownload(
  path: string,
  options: {
    fileName?: string;
    signal?: AbortSignal;
    check?: (file: Blob, headers: Headers) => Promise<void>;
  } = {},
): Promise<void> {
  const response = await ownApiFetch(path, {
    signal: options.signal,
  });

  if (!response.ok) {
    const proofRequired = Boolean(freshProofAsked(response));

    if (proofRequired && (await waitForStaffProof?.())) {
      await ownApiDownload(path, options);

      return;
    }

    const { error } = await readErrorBody(response);

    throw new OwnApiDownloadError(
      response.status,
      error !== undefined && error !== "" ? error : null,
      proofRequired,
    );
  }

  const blob = await response.blob();
  await options.check?.(blob, response.headers);
  const url = URL.createObjectURL(blob);

  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = fileNameFrom(response, options.fileName ?? "download");
    link.rel = "noopener";
    link.style.display = "none";
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    keepFileAddress(url);
  }
}
