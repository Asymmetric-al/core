import { isDonorLoginAddress } from "@asym/env/donor-login-address";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  FAILURE_TEXT,
  LEVEL_SOURCES,
  NOT_PERMITTED_TEXT,
  OUTCOME_UNKNOWN_TEXT,
  SECURITY_LEVELS,
  workerRowsSchema,
} from "./envelopes";
import type {
  workerRowSchema,
  Worker,
  WorkerErrorCode,
  WorkerOutcomeUnknown,
  WorkerRefusal,
} from "./envelopes";
import { normalizesToNothing } from "./safety-text";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ApiHttpError,
  ensureJsonBody,
  reportOperationFailure,
} from "../../shared/http-errors";
import { READ_ALL_PAGE_SIZE, readAllPages } from "../../shared/read-all-pages";

import type { RequestSessionClient } from "../../shared/request-session-client";

export {
  FAILURE_TEXT,
  NOT_PERMITTED_TEXT,
  OUTCOME_UNKNOWN_TEXT,
  SECURITY_LEVELS,
  workerRowSchema,
  workerRowsSchema,
  type Worker,
} from "./envelopes";

export const WORKERS_CAPABILITY = "safety.restrict_publication";

export const REASON_MAX = 500;
export const ALIAS_MAX = 200;

export const commandResultSchema = z.strictObject({
  tenant_id: z.guid(),
  party_id: z.guid(),
  security_level: z.enum(SECURITY_LEVELS),
  security_level_source: z.enum(LEVEL_SOURCES),
  do_not_publish: z.boolean(),
});

export const revealResultSchema = z.strictObject({
  party_id: z.guid(),
  legal_name: z.string(),
  real_country: z.string().nullable(),
  precise_location: z.string().nullable(),
  real_photo_asset_id: z.guid().nullable(),
});

export const realPhotoResultSchema = z.strictObject({
  tenant_id: z.guid(),
  party_id: z.guid(),
  has_real_photo: z.boolean(),
  changed: z.boolean(),
});

const reason = z.string().max(REASON_MAX);

export const restrictBodySchema = z.strictObject({
  level: z.enum(SECURITY_LEVELS).optional(),
  alias: z.string().max(ALIAS_MAX).optional(),
  aliasIsPseudonym: z.boolean().optional(),
  doNotPublish: z.literal(true).optional(),
  reason,
});

export const liftBodySchema = z.strictObject({
  level: z.enum(SECURITY_LEVELS).optional(),
  clearDoNotPublish: z.literal(true).optional(),
  reason,
});

export const confirmBodySchema = z.strictObject({
  level: z.enum(SECURITY_LEVELS),
  reason,
});

export const revealBodySchema = z.strictObject({ reason });

export const realPhotoBodySchema = z.strictObject({ reason });

export const createBodySchema = z.strictObject({
  displayName: z.string().max(ALIAS_MAX),
  legalName: z.string().max(ALIAS_MAX),
  realCountry: z.string().max(ALIAS_MAX).optional(),
  preciseLocation: z.string().max(REASON_MAX).optional(),
  level: z.enum(SECURITY_LEVELS).optional(),
  alias: z.string().max(ALIAS_MAX).optional(),
  aliasIsPseudonym: z.boolean().optional(),
  legalEntityId: z.guid().optional(),
  reason,
});

export const inviteBodySchema = z.strictObject({
  email: z
    .string()
    .trim()
    .max(320)
    .pipe(z.email())
    .refine((email) => !isDonorLoginAddress(email)),
  reason,
});

export const inviteResultSchema = z.strictObject({
  invitation_id: z.guid(),
  tenant_id: z.guid(),
  selector: z.string().min(1),
  verifier: z.string().min(1),
  expires_at: z.string(),
  role: z.literal("missionary"),
  staff_role: z.null(),
  is_tenant_admin: z.literal(false),
  party_id: z.guid(),
  assignment_id: z.guid(),
});

export const createResultSchema = z.strictObject({
  tenant_id: z.guid(),
  party_id: z.guid(),
  assignment_id: z.guid(),
  security_level: z.enum(SECURITY_LEVELS),
  security_level_source: z.enum(LEVEL_SOURCES),
});

export type WorkerRow = z.infer<typeof workerRowSchema>;

export function toWorker(row: WorkerRow): Worker {
  return {
    assignmentId: row.assignment_id,
    partyId: row.party_id,
    displayName: row.display_name,
    publicAlias: row.public_alias,
    securityLevel: row.security_level,
    securityLevelSource: row.security_level_source,
    doNotPublish: row.do_not_publish,
    hasLegalIdentity: row.has_legal_identity,
    hasLogin: row.has_login,
    createdAt: row.created_at,
  };
}

export const WORKER_ERRORS = {
  NOT_PERMITTED: { status: 403, text: NOT_PERMITTED_TEXT },
  NOT_FOUND: { status: 404, text: "Worker not found." },
  NO_IDENTITY: {
    status: 404,
    text: "No legal name is recorded for this worker.",
  },
  REASON_REQUIRED: { status: 400, text: "Give a reason." },
  NOTHING_TO_CHANGE: { status: 400, text: "Choose what to change." },
  LEVEL_CHANGED: {
    status: 409,
    text: "This worker's level has changed. Reload to see it.",
  },
  INVALID_CHANGE: { status: 400, text: "That change is not allowed here." },
  ALIAS_REQUIRED: {
    status: 400,
    text: "A restricted or high-risk worker needs a public alias.",
  },
  ALIAS_IS_LEGAL_NAME: {
    status: 400,
    text: "The public alias must differ from the worker's legal name.",
  },
  ALIAS_ALREADY_KNOWN: {
    status: 400,
    text: "Core already uses this name for the worker, so people may know it. Choose a different alias, or confirm below.",
  },
  PSEUDONYM_NOT_CONFIRMABLE: {
    status: 400,
    text: "This name can't be confirmed as a pseudonym. Choose a different alias.",
  },
  RETRY: { status: 503, text: "Mission Control is busy. Try again." },
  INVALID_INPUT: { status: 400, text: "Check the form and try again." },
  DISPLAY_NAME_REQUIRED: { status: 400, text: "Give a display name." },
  LEGAL_NAME_REQUIRED: { status: 400, text: "Give the worker's legal name." },
  LEGAL_ENTITY_REQUIRED: {
    status: 400,
    text: "Choose the legal entity this worker serves under.",
  },
  LEGAL_ENTITY_NOT_FOUND: {
    status: 404,
    text: "That legal entity is not this organization's.",
  },
  NO_LEGAL_ENTITY: {
    status: 400,
    text: "This organization has no legal entity yet.",
  },
  HAS_LOGIN: { status: 409, text: "This worker already has a login." },
  EMAIL_REQUIRED: { status: 400, text: "Give a valid e-mail address." },
  PHOTO_REQUIRED: { status: 400, text: "Choose a photo." },
  PHOTO_TYPE: { status: 415, text: "Choose a JPEG, PNG or WebP picture." },
  PHOTO_TOO_LARGE: { status: 413, text: "Choose a picture of 4 MB or less." },
  PHOTO_NOT_STORED: {
    status: 503,
    text: "The photo could not be stored. Nothing was changed.",
  },
} as const satisfies Record<WorkerErrorCode, { status: number; text: string }>;

export type { WorkerErrorCode } from "./envelopes";

export const INVITE_CAPABILITIES = [
  "people.manage_members",
  "safety.restrict_publication",
] as const;

export type InviteCapability = (typeof INVITE_CAPABILITIES)[number];

const INVITE_PERMISSION_LABELS: Record<InviteCapability, string> = {
  "people.manage_members": "Manage members",
  "safety.restrict_publication": "Restrict publication",
};

export const INVITE_PERMISSIONS_CHANGED_TEXT =
  "Your permissions here have changed. Reload the page to see what you can do.";

export function inviteNotPermittedText(
  missing: readonly InviteCapability[],
): string {
  if (missing.length === 0) {
    return INVITE_PERMISSIONS_CHANGED_TEXT;
  }

  const labels: string[] = [];

  for (const capability of INVITE_CAPABILITIES) {
    if (missing.includes(capability)) {
      labels.push(INVITE_PERMISSION_LABELS[capability]);
    }
  }

  return labels.length === 1
    ? `Inviting a worker to sign in needs the ${labels[0]} permission.`
    : `Inviting a worker to sign in needs the ${labels.join(" and ")} permissions.`;
}

const NO_STORE = "no-store";

export function workerError(
  code: WorkerErrorCode,
  status: number = WORKER_ERRORS[code].status,
): NextResponse {
  return NextResponse.json(
    { error: WORKER_ERRORS[code].text, code } satisfies WorkerRefusal,
    { status, headers: { "Cache-Control": NO_STORE } },
  );
}

export function inviteNotPermitted(
  missing: readonly InviteCapability[],
): NextResponse {
  return NextResponse.json(
    {
      error: inviteNotPermittedText(missing),
      code: "NOT_PERMITTED",
    } satisfies WorkerRefusal,
    { status: 403, headers: { "Cache-Control": NO_STORE } },
  );
}

export type WorkersOperation =
  | "list"
  | "count"
  | "aliasWarnings"
  | "fundNames"
  | "record"
  | "restrict"
  | "restrictPreview"
  | "withdrawnPages"
  | "lift"
  | "confirm"
  | "reveal"
  | "create"
  | "invite"
  | "entities"
  | "realPhoto";

async function reportWorkersFailure(
  operation: WorkersOperation,
  code: string | null,
  requestId: string,
): Promise<void> {
  const failure = new Error(`admin.workers.${operation}`);
  const reported = code === null ? failure : Object.assign(failure, { code });
  await reportOperationFailure(
    `admin.workers.${operation}`,
    reported,
    requestId,
    500,
  );
}

export async function workersFailure(
  operation: WorkersOperation,
  code: string | null,
  requestId: string,
): Promise<NextResponse> {
  await reportWorkersFailure(operation, code, requestId);

  return NextResponse.json({ error: FAILURE_TEXT } satisfies WorkerRefusal, {
    status: 500,
    headers: { "Cache-Control": NO_STORE },
  });
}

export async function workersOutcomeUnknown(
  operation: WorkersOperation,
  code: string | null,
  requestId: string,
): Promise<NextResponse> {
  await reportWorkersFailure(operation, code, requestId);

  return NextResponse.json(
    {
      error: OUTCOME_UNKNOWN_TEXT,
      code: "OUTCOME_UNKNOWN",
    } satisfies WorkerOutcomeUnknown,
    { status: 500, headers: { "Cache-Control": NO_STORE } },
  );
}

export interface RpcError {
  code?: string | null;
  message?: string | null;
  hint?: string | null;
}

const ALIAS_REFUSAL_HINTS = new Map<string | null | undefined, WorkerErrorCode>(
  [
    ["alias_repeats_known_name", "ALIAS_ALREADY_KNOWN"],
    ["alias_confirmation_refused", "PSEUDONYM_NOT_CONFIRMABLE"],
  ],
);

function refusalOf(error: RpcError): WorkerErrorCode | null {
  const code = error.code ?? null;
  const message = error.message ?? "";

  if (code === "42501") {
    return "NOT_PERMITTED";
  }

  if (code === "P0002") {
    if (message === "No private identity for that worker") {
      return "NO_IDENTITY";
    }

    if (message === "No legal entity with that id in this organization") {
      return "LEGAL_ENTITY_NOT_FOUND";
    }

    if (message === "No uploaded photo with that id for that worker") {
      return "PHOTO_NOT_STORED";
    }

    return "NOT_FOUND";
  }

  if (code === "22023") {
    if (message === "A reason is required") {
      return "REASON_REQUIRED";
    }

    if (message === "A display name is required") {
      return "DISPLAY_NAME_REQUIRED";
    }

    if (message === "A legal name is required") {
      return "LEGAL_NAME_REQUIRED";
    }

    if (message === "Name the legal entity") {
      return "LEGAL_ENTITY_REQUIRED";
    }

    if (message === "This organization has no legal entity") {
      return "NO_LEGAL_ENTITY";
    }

    if (message === "A valid email address is required") {
      return "EMAIL_REQUIRED";
    }

    if (message === "Nothing to change") {
      return "NOTHING_TO_CHANGE";
    }

    if (
      message.startsWith("Lowering a level") ||
      message.startsWith("Raising a level") ||
      message === "The level changed since it was read"
    ) {
      return "LEVEL_CHANGED";
    }

    if (
      message === "Unknown security level" ||
      message.startsWith("Clearing do-not-publish")
    ) {
      return "INVALID_CHANGE";
    }

    return null;
  }

  if (code === "23514") {
    const hinted = ALIAS_REFUSAL_HINTS.get(error.hint);

    if (hinted) {
      return hinted;
    }

    if (message.endsWith("needs a public alias")) {
      return "ALIAS_REQUIRED";
    }

    if (message.endsWith("must differ from the legal name")) {
      return "ALIAS_IS_LEGAL_NAME";
    }

    return null;
  }

  if (code === "55006") {
    return "HAS_LOGIN";
  }

  if (code === "55P03" || code === "40001" || code === "40P01") {
    return "RETRY";
  }

  return null;
}

export async function refusal(
  operation: WorkersOperation,
  error: RpcError,
  requestId: string,
): Promise<NextResponse> {
  const staffRefusal = databaseStaffRefusal(error);

  if (staffRefusal) {
    return staffRefusal;
  }

  const known = refusalOf(error);

  if (known) {
    return workerError(known);
  }

  return await workersFailure(operation, error.code ?? null, requestId);
}

export function isBlank(value: string): boolean {
  return normalizesToNothing(value);
}

export async function readBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  let raw: unknown;

  try {
    raw = await ensureJsonBody(request);
  } catch (error) {
    const status = error instanceof ApiHttpError ? error.status : 400;

    return { ok: false, response: workerError("INVALID_INPUT", status) };
  }

  const parsed = schema.safeParse(raw);

  if (!parsed.success) {
    return { ok: false, response: workerError("INVALID_INPUT") };
  }

  return { ok: true, data: parsed.data };
}

export const assignmentIdSchema = z.guid();

export async function assignmentIdOf(context?: {
  params?: Promise<Record<string, string | string[] | undefined>>;
}): Promise<string | null> {
  const params = context?.params ? await context.params : undefined;
  const parsed = assignmentIdSchema.safeParse(params?.assignmentId);

  return parsed.success ? parsed.data : null;
}

const refusalBodySchema = z.object({
  code: z.string().optional(),
  requestId: z.string().optional(),
});

type RefusalBody = z.infer<typeof refusalBodySchema>;

async function jsonBody(response: Response): Promise<RefusalBody | null> {
  try {
    const parsed = refusalBodySchema.safeParse(await response.clone().json());

    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function withWorkersWrite<Args extends unknown[]>(
  handler: (...args: Args) => Promise<Response>,
): (...args: Args) => Promise<Response> {
  return async (...args: Args) => {
    const response = await handler(...args);

    if (response.status === 403) {
      const body = await jsonBody(response);

      if (
        body?.code === "FRESH_PROOF_REQUIRED" &&
        response.headers.get("x-asym-fresh-proof") === "required"
      ) {
        return response;
      }

      if (body?.code !== "NOT_PERMITTED") {
        const payload: WorkerRefusal = {
          error: WORKER_ERRORS.NOT_PERMITTED.text,
          code: "NOT_PERMITTED",
        };

        if (body?.requestId !== undefined) {
          payload.requestId = body.requestId;
        }

        return NextResponse.json(payload, {
          status: 403,
          headers: { "Cache-Control": NO_STORE },
        });
      }
    }

    response.headers.set("Cache-Control", NO_STORE);

    return response;
  };
}

export interface WorkersRpcResult {
  data: unknown;
  error: RpcError | null;
  count?: number | null;
}

export interface WorkersRpcQuery extends PromiseLike<WorkersRpcResult> {
  order: (column: string) => WorkersRpcQuery;
  range: (from: number, to: number) => WorkersRpcQuery;
}

export interface WorkerRecordsRpcArgs {
  p_assignment_id?: string;
}

export interface WorkersRpcClient {
  rpc: (
    fn: "worker_records",
    args: WorkerRecordsRpcArgs,
    options?: { count?: "exact"; head?: boolean },
  ) => WorkersRpcQuery;
}

export function rpcClient(client: RequestSessionClient): RequestSessionClient {
  return client;
}

type WorkerRowsRead =
  | { ok: true; rows: WorkerRow[] }
  | { ok: false; error: RpcError | null };

async function readDirectory(
  client: RequestSessionClient | WorkersRpcClient,
  pageSize: number,
): Promise<WorkerRowsRead> {
  let failedError: RpcError | null = null;
  let rows: WorkerRow[];

  try {
    rows = await readAllPages<WorkerRow>(async (from, to) => {
      const page = await ("from" in client
        ? client
            .rpc("worker_records", {})
            .order("display_name")
            .order("assignment_id")
            .range(from, to)
        : client
            .rpc("worker_records", {})
            .order("display_name")
            .order("assignment_id")
            .range(from, to));

      if (page.error) {
        failedError = page.error;

        return { data: null, error: { message: "worker_records page" } };
      }

      const parsedPage = workerRowsSchema.safeParse(page.data);

      if (!parsedPage.success) {
        return { data: null, error: { message: "worker_records page" } };
      }

      return { data: parsedPage.data, error: null };
    }, pageSize);
  } catch {
    return { ok: false, error: failedError };
  }

  const ids = new Set(rows.map((row) => row.assignment_id));

  if (ids.size !== rows.length) {
    return { ok: false, error: null };
  }

  return { ok: true, rows };
}

export async function readWorkerRows(
  client: RequestSessionClient | WorkersRpcClient,
  assignmentId: string | null,
  pageSize = READ_ALL_PAGE_SIZE,
): Promise<WorkerRowsRead> {
  if (assignmentId === null) {
    return await readDirectory(client, pageSize);
  }

  const { data, error } = await ("from" in client
    ? client.rpc("worker_records", {
        p_assignment_id: assignmentId,
      })
    : client.rpc("worker_records", {
        p_assignment_id: assignmentId,
      }));

  if (error) {
    return { ok: false, error };
  }

  const parsed = workerRowsSchema.safeParse(data);

  if (!parsed.success) {
    return { ok: false, error: null };
  }

  return { ok: true, rows: parsed.data };
}

export function sameId(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}
