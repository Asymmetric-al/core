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
import {
  ACCOUNTING_REPORT_GAPS_READ,
  ACCOUNTING_REPORT_READ,
} from "../command-registry/accounting";
import type { AnswerOf, OpenRead } from "../command-registry/entry";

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

export class AgentReadsUnavailableError extends Error {
  readonly reason:
    | "no_client"
    | "no_answer"
    | "database_error"
    | "unknown_answer";
  readonly code: string | null;
  readonly paths: readonly string[];

  constructor(
    reason: AgentReadsUnavailableError["reason"],
    { code = null, cause }: { code?: string | null; cause?: unknown } = {},
  ) {
    super("Core's reads for agents are unavailable.");
    this.name = "AgentReadsUnavailableError";
    this.reason = reason;
    this.code = code !== null && ERROR_CODE.test(code) ? code : null;
    this.paths =
      cause instanceof z.ZodError
        ? cause.issues.slice(0, MOST_PATHS).map(({ path }) => path.join("."))
        : [];
  }
}

type AgentRpcName =
  | "take_agent_request"
  | "agent_read_accounting_report"
  | "agent_read_accounting_report_gaps";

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

const CALL_LIMIT_MS = 6000;

const NOBODY_ANSWERED = 0;

const signalForCall = () => AbortSignal.timeout(CALL_LIMIT_MS);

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
    throw new AgentReadsUnavailableError("no_client");
  }

  const functions: AbortableRpcClient = client;

  try {
    const { data, error, status } = await functions
      .rpc(name, args)
      .abortSignal(signalForCall());

    if (status !== NOBODY_ANSWERED) {
      return { data, code: error ? error.code : null };
    }
  } catch {
    throw new AgentReadsUnavailableError("no_answer");
  }

  throw new AgentReadsUnavailableError("no_answer");
}

const LOCK_NOT_AVAILABLE = "55P03";

const QUERY_CANCELED = "57014";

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

const callerOf = ({ token, address }: AgentRequest) => ({
  p_access_digest: `\\x${createHash("sha256").update(token, "utf-8").digest("hex")}`,
  p_address: address,
});

type Caller = ReturnType<typeof callerOf>;

async function stoppedByLimit(caller: Caller): Promise<AgentStopped | null> {
  const { data, code } = await callDatabase("take_agent_request", caller);

  if (code === LOCK_NOT_AVAILABLE || code === QUERY_CANCELED) {
    return { outcome: "busy" };
  }

  if (code !== null) {
    throw new AgentReadsUnavailableError("database_error", { code });
  }

  const admission = admissionRow.safeParse(data);

  if (!admission.success) {
    throw new AgentReadsUnavailableError("unknown_answer", {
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

interface Call<Named extends OpenRead> {
  readonly entry: Named;
  readonly name: AgentReadName;
  readonly read: () => Promise<Returned>;
  readonly answerOf: (data: Json) => ReadAnswer<AnswerOf<Named>>;
}

async function readForAgent<Named extends OpenRead>(
  caller: Caller,
  { entry, name, read, answerOf }: Call<Named>,
): Promise<AgentRead<AnswerOf<Named>>> {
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
    throw new AgentReadsUnavailableError("database_error", { code });
  }

  const refused = refusedRow.safeParse(data);

  if (refused.success) {
    return { outcome: refused.data.reason };
  }

  const result = answerOf(data);

  if (result.outcome === "unavailable") {
    throw new AgentReadsUnavailableError("unknown_answer", result);
  }

  if (result.outcome === "answered") {
    const promised = entry.answer.safeParse(result.answer);

    if (!promised.success) {
      throw new AgentReadsUnavailableError("unknown_answer", {
        cause: promised.error,
      });
    }
  }

  return result;
}

export async function readReportForAgent(
  request: AgentRequest,
  asked: Json,
): Promise<AgentRead<AnswerOf<typeof ACCOUNTING_REPORT_READ>>> {
  const input = inputOf(ACCOUNTING_REPORT_READ, asked);

  if (!input) {
    return { outcome: "invalid_input" };
  }

  const caller = callerOf(request);

  return await readForAgent(caller, {
    entry: ACCOUNTING_REPORT_READ,
    name: "accounting.report.read",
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
): Promise<AgentRead<AnswerOf<typeof ACCOUNTING_REPORT_GAPS_READ>>> {
  const input = inputOf(ACCOUNTING_REPORT_GAPS_READ, asked);

  if (!input) {
    return { outcome: "invalid_input" };
  }

  const caller = callerOf(request);

  return await readForAgent(caller, {
    entry: ACCOUNTING_REPORT_GAPS_READ,
    name: "accounting.report_gaps.read",
    read: () =>
      callDatabase("agent_read_accounting_report_gaps", {
        ...caller,
        p_last_month: input.lastMonth,
      }),
    answerOf: (data) => gapsAnswerOf(gapsResultOf({ data, error: null })),
  });
}
