import "server-only";

import { createHash } from "node:crypto";

import { getAdminClient } from "@asym/database/supabase/admin";
import type {
  Database,
  Json,
  RpcFunctionName,
  RpcResponse,
} from "@asym/database/types";
import { z } from "zod";

import {
  gapsAnswerOf,
  gapsResultOf,
  reportAnswerOf,
  reportResultOf,
} from "../admin/accounting/reports-results";
import type { ReadAnswer } from "../admin/accounting/reports-results";
import type { CodeExchange, Renewal } from "../agent-access";
import {
  ACCOUNTING_REPORT_GAPS_READ,
  ACCOUNTING_REPORT_READ,
} from "../command-registry/accounting";
import type { OpenRead, ShownToAgents } from "../command-registry/entry";

export interface AgentRequest {
  readonly token: string;
  readonly address: string;
}

const TOO_LONG = {
  "accounting.report.read":
    "This report took too long to read. Ask for fewer months.",
  "accounting.report_gaps.read":
    "This list took too long to read. A person can open it in Core.",
} as const;

export type AgentReadName = keyof typeof TOO_LONG;

export type AgentStopped =
  | { readonly outcome: "credential" }
  | { readonly outcome: "right" }
  | { readonly outcome: "busy" }
  | { readonly outcome: "wait"; readonly retryAfterSeconds: number }
  | {
      readonly outcome: "too_long";
      readonly read: AgentReadName;
      readonly message: string;
    };

export type AgentRead<Answer> =
  | Exclude<ReadAnswer<Answer>, { outcome: "unavailable" }>
  | { readonly outcome: "invalid_input" }
  | AgentStopped;

const ERROR_CODE = /^(?:[0-9A-Z]{5}|PGRST[0-9X]\d{2})$/;

const MOST_PATHS = 10;

export class AgentAccessUnavailableError extends Error {
  readonly reason:
    | "no_client"
    | "no_answer"
    | "database_error"
    | "unknown_answer";
  readonly code: string | null;
  readonly paths: readonly string[];

  constructor(
    reason: AgentAccessUnavailableError["reason"],
    { code = null, cause }: { code?: string | null; cause?: unknown } = {},
  ) {
    super("Core's access for agents is unavailable.");
    this.name = "AgentAccessUnavailableError";
    this.reason = reason;
    this.code = code !== null && ERROR_CODE.test(code) ? code : null;
    this.paths =
      cause instanceof z.ZodError
        ? cause.issues.slice(0, MOST_PATHS).map(({ path }) => path.join("."))
        : [];
  }
}

const READ_LIMIT_MS = 6000;

const EXCHANGE_LIMIT_MS = 9000;

const CALL_LIMIT_MS = {
  take_agent_request: READ_LIMIT_MS,
  agent_can_view_accounting: READ_LIMIT_MS,
  agent_read_accounting_report: READ_LIMIT_MS,
  agent_read_accounting_report_gaps: READ_LIMIT_MS,
  exchange_agent_code: EXCHANGE_LIMIT_MS,
  exchange_agent_refresh: EXCHANGE_LIMIT_MS,
  end_agent_connection_by_token: EXCHANGE_LIMIT_MS,
  trim_agent_credentials: EXCHANGE_LIMIT_MS,
} as const;

type AgentRpcName = keyof typeof CALL_LIMIT_MS;

interface AbortableRpcClient {
  rpc: <FnName extends RpcFunctionName>(
    name: FnName,
    args: Database["public"]["Functions"][FnName]["Args"],
  ) => {
    abortSignal: (
      signal: AbortSignal,
    ) => PromiseLike<RpcResponse<FnName> & { readonly status: number }>;
  };
}

const NOBODY_ANSWERED = 0;

interface Returned {
  readonly data: Json;
  readonly code: string | null;
}

async function callDatabase<FnName extends AgentRpcName>(
  name: FnName,
  args: Database["public"]["Functions"][FnName]["Args"],
): Promise<Returned> {
  const { client } = getAdminClient();

  if (!client) {
    throw new AgentAccessUnavailableError("no_client");
  }

  const functions: AbortableRpcClient = client;

  try {
    const { data, error, status } = await functions
      .rpc(name, args)
      .abortSignal(AbortSignal.timeout(CALL_LIMIT_MS[name]));

    if (status !== NOBODY_ANSWERED) {
      return { data, code: error ? error.code : null };
    }
  } catch {
    throw new AgentAccessUnavailableError("no_answer");
  }

  throw new AgentAccessUnavailableError("no_answer");
}

const LOCK_NOT_AVAILABLE = "55P03";

const QUERY_CANCELED = "57014";

const DEADLOCK_DETECTED = "40P01";

const refusedRow = z.strictObject({
  outcome: z.literal("agent_refused"),
  reason: z.enum(["credential", "right", "busy"]),
});

const admissionRow = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("admitted") }),
  z.strictObject({
    outcome: z.literal("wait"),
    retry_after_seconds: z.number().int().positive(),
  }),
  refusedRow,
]);

const byteaOf = (digest: Buffer) => `\\x${digest.toString("hex")}`;

const callerOf = ({ token, address }: AgentRequest) => ({
  p_access_digest: byteaOf(
    createHash("sha256").update(token, "utf-8").digest(),
  ),
  p_address: address,
});

type Caller = ReturnType<typeof callerOf>;

type StoppedBeforeReading = Exclude<
  AgentStopped,
  { readonly outcome: "too_long" }
>;

async function stoppedByLimit(
  caller: Caller,
): Promise<StoppedBeforeReading | null> {
  const { data, code } = await callDatabase("take_agent_request", caller);

  if (code === LOCK_NOT_AVAILABLE || code === QUERY_CANCELED) {
    return { outcome: "busy" };
  }

  if (code !== null) {
    throw new AgentAccessUnavailableError("database_error", { code });
  }

  const admission = admissionRow.safeParse(data);

  if (!admission.success) {
    throw new AgentAccessUnavailableError("unknown_answer", {
      cause: admission.error,
    });
  }

  switch (admission.data.outcome) {
    case "admitted": {
      return null;
    }

    case "wait": {
      return {
        outcome: "wait",
        retryAfterSeconds: admission.data.retry_after_seconds,
      };
    }

    case "agent_refused": {
      return { outcome: admission.data.reason };
    }

    default: {
      return admission.data satisfies never;
    }
  }
}

function inputOf<Input extends z.ZodObject>(
  { input, serverFills }: Pick<OpenRead<Input>, "input" | "serverFills">,
  asked: Json,
) {
  const parsed = input.safeParse(asked);

  return parsed.success &&
    !serverFills.some((name) => Object.hasOwn(parsed.data, name))
    ? parsed.data
    : null;
}

interface Call<Answer, Shown> {
  readonly name: AgentReadName;
  readonly shown: z.ZodType<Shown>;
  readonly read: () => Promise<Returned>;
  readonly answerOf: (data: Json) => ReadAnswer<Answer>;
}

async function readForAgent<Answer, Shown>(
  caller: Caller,
  { name, shown, read, answerOf }: Call<Answer, Shown>,
): Promise<AgentRead<Shown>> {
  const stopped = await stoppedByLimit(caller);

  if (stopped) {
    return stopped;
  }

  const { data, code } = await read();

  if (code === LOCK_NOT_AVAILABLE) {
    return { outcome: "busy" };
  }

  if (code === QUERY_CANCELED) {
    return { outcome: "too_long", read: name, message: TOO_LONG[name] };
  }

  if (code !== null) {
    throw new AgentAccessUnavailableError("database_error", { code });
  }

  const refused = refusedRow.safeParse(data);

  if (refused.success) {
    return { outcome: refused.data.reason };
  }

  const result = answerOf(data);

  if (result.outcome === "unavailable") {
    throw new AgentAccessUnavailableError("unknown_answer", result);
  }

  if (result.outcome !== "answered") {
    return result;
  }

  const promised = shown.safeParse(result.answer);

  if (!promised.success) {
    throw new AgentAccessUnavailableError("unknown_answer", {
      cause: promised.error,
    });
  }

  return { outcome: "answered", answer: promised.data };
}

export async function readReportForAgent(
  request: AgentRequest,
  asked: Json,
): Promise<AgentRead<ShownToAgents<typeof ACCOUNTING_REPORT_READ>>> {
  const input = inputOf(ACCOUNTING_REPORT_READ, asked);

  if (!input) {
    return { outcome: "invalid_input" };
  }

  const caller = callerOf(request);

  return await readForAgent(caller, {
    name: "accounting.report.read",
    shown: ACCOUNTING_REPORT_READ.agents.answer,
    read: () =>
      callDatabase("agent_read_accounting_report", {
        ...caller,
        p_first_month: input.firstMonth ?? null,
        p_last_month: input.lastMonth ?? null,
      }),
    answerOf: (data) => reportAnswerOf(reportResultOf({ data, error: null })),
  });
}

export async function readReportGapsForAgent(
  request: AgentRequest,
  asked: Json,
): Promise<AgentRead<ShownToAgents<typeof ACCOUNTING_REPORT_GAPS_READ>>> {
  const input = inputOf(ACCOUNTING_REPORT_GAPS_READ, asked);

  if (!input) {
    return { outcome: "invalid_input" };
  }

  const caller = callerOf(request);

  return await readForAgent(caller, {
    name: "accounting.report_gaps.read",
    shown: ACCOUNTING_REPORT_GAPS_READ.agents.answer,
    read: () =>
      callDatabase("agent_read_accounting_report_gaps", {
        ...caller,
        p_last_month: input.lastMonth,
      }),
    answerOf: (data) => gapsAnswerOf(gapsResultOf({ data, error: null })),
  });
}

const proofRow = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("allowed") }),
  refusedRow,
]);

export async function proveAgentRequest(
  request: AgentRequest,
): Promise<{ readonly outcome: "allowed" } | StoppedBeforeReading> {
  const caller = callerOf(request);
  const stopped = await stoppedByLimit(caller);

  if (stopped) {
    return stopped;
  }

  const { data, code } = await callDatabase(
    "agent_can_view_accounting",
    caller,
  );

  if (code === LOCK_NOT_AVAILABLE || code === QUERY_CANCELED) {
    return { outcome: "busy" };
  }

  if (code !== null) {
    throw new AgentAccessUnavailableError("database_error", { code });
  }

  const proof = proofRow.safeParse(data);

  if (!proof.success) {
    throw new AgentAccessUnavailableError("unknown_answer", {
      cause: proof.error,
    });
  }

  return proof.data.outcome === "allowed"
    ? { outcome: "allowed" }
    : { outcome: proof.data.reason };
}

export interface NewTokenDigests {
  readonly access: Buffer;
  readonly refresh: Buffer;
}

export type AgentExchange =
  | {
      readonly outcome: "issued";
      readonly scope: readonly string[];
      readonly accessExpiresAt: string;
    }
  | { readonly outcome: "credential" }
  | { readonly outcome: "right" }
  | { readonly outcome: "busy" }
  | {
      readonly outcome: "wait";
      readonly because: "limit" | "paused";
      readonly retryAfterSeconds: number;
    };

const exchangeRow = z.discriminatedUnion("outcome", [
  z.strictObject({
    outcome: z.literal("issued"),
    scope: z.array(z.string()).min(1),
    access_expires_at: z.iso.datetime({ offset: true }),
  }),
  z.strictObject({
    outcome: z.literal("wait"),
    because: z.enum(["limit", "paused"]),
    retry_after_seconds: z.number().int().positive(),
  }),
  z.strictObject({
    outcome: z.literal("agent_refused"),
    reason: z.enum(["credential", "right"]),
  }),
]);

const PASSES_BY_ITSELF = new Set<string | null>([
  LOCK_NOT_AVAILABLE,
  QUERY_CANCELED,
  DEADLOCK_DETECTED,
]);

const isBusy = (code: string | null) => PASSES_BY_ITSELF.has(code);

function exchangeOf({ data, code }: Returned): AgentExchange {
  if (isBusy(code)) {
    return { outcome: "busy" };
  }

  if (code !== null) {
    throw new AgentAccessUnavailableError("database_error", { code });
  }

  const answer = exchangeRow.safeParse(data);

  if (!answer.success) {
    throw new AgentAccessUnavailableError("unknown_answer", {
      cause: answer.error,
    });
  }

  switch (answer.data.outcome) {
    case "issued": {
      return {
        outcome: "issued",
        scope: answer.data.scope,
        accessExpiresAt: answer.data.access_expires_at,
      };
    }

    case "wait": {
      return {
        outcome: "wait",
        because: answer.data.because,
        retryAfterSeconds: answer.data.retry_after_seconds,
      };
    }

    case "agent_refused": {
      return { outcome: answer.data.reason };
    }

    default: {
      return answer.data satisfies never;
    }
  }
}

export async function exchangeAgentCode(
  digest: Buffer,
  asked: Omit<CodeExchange, "grant" | "digest"> | null,
  issue: NewTokenDigests | null,
): Promise<AgentExchange> {
  return exchangeOf(
    await callDatabase("exchange_agent_code", {
      p_code_digest: byteaOf(digest),
      p_client_id: asked?.clientId ?? null,
      p_redirect_uri: asked?.redirectUri ?? null,
      p_challenge: asked?.challenge ?? null,
      p_address: asked?.host ?? null,
      p_access_digest: issue && byteaOf(issue.access),
      p_refresh_digest: issue && byteaOf(issue.refresh),
    }),
  );
}

export async function exchangeAgentRefresh(
  digest: Buffer,
  asked: Pick<Renewal, "clientId" | "host"> | null,
  issue: NewTokenDigests | null,
): Promise<AgentExchange> {
  return exchangeOf(
    await callDatabase("exchange_agent_refresh", {
      p_refresh_digest: byteaOf(digest),
      p_client_id: asked?.clientId ?? null,
      p_address: asked?.host ?? null,
      p_access_digest: issue && byteaOf(issue.access),
      p_new_refresh_digest: issue && byteaOf(issue.refresh),
    }),
  );
}

const doneRow = z.strictObject({ outcome: z.literal("done") });

export async function endAgentConnectionByToken(
  digest: Buffer,
  clientId: string,
): Promise<"done" | "busy"> {
  const { data, code } = await callDatabase("end_agent_connection_by_token", {
    p_digest: byteaOf(digest),
    p_client_id: clientId,
  });

  if (isBusy(code)) {
    return "busy";
  }

  if (code !== null) {
    throw new AgentAccessUnavailableError("database_error", { code });
  }

  const answer = doneRow.safeParse(data);

  if (!answer.success) {
    throw new AgentAccessUnavailableError("unknown_answer", {
      cause: answer.error,
    });
  }

  return answer.data.outcome;
}

const TRIMMED_AT_ONCE = 500;

export async function trimAgentCredentials(): Promise<number> {
  const { data, code } = await callDatabase("trim_agent_credentials", {
    p_limit: TRIMMED_AT_ONCE,
  });

  if (code !== null) {
    throw new AgentAccessUnavailableError("database_error", { code });
  }

  const removed = z.number().int().nonnegative().safeParse(data);

  if (!removed.success) {
    throw new AgentAccessUnavailableError("unknown_answer", {
      cause: removed.error,
    });
  }

  return removed.data;
}
