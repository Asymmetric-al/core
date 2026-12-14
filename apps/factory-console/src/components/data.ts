"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { z } from "zod";

import {
  analysisReportResponse,
  artifactsResponse,
  chatViewResponse,
  controlReceiptResponse,
  conversationResponse,
  issueDetailResponse,
  ledgerPageResponse,
  performanceResponse,
  requestIdResponse,
  runDetailResponse,
} from "./responses";
import { isRetryable } from "../lib/factory";

import type { ChatView, ControlAction, ControlReceipt } from "../lib/factory";
import type { LedgerQuery } from "../lib/ledger";

export class ApiError extends Error {
  status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

type RequestValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly RequestValue[]
  | RequestBody;

export type RequestBody = { readonly [key: string]: RequestValue };

const failureSchema = z.object({ error: z.unknown() });

async function readJson(response: Response) {
  try {
    const body: unknown = await response.json();

    return body;
  } catch {
    return null;
  }
}

/** Same-origin BFF call. Network loss is reported with status null. */
export async function api<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  body?: RequestBody,
): Promise<z.output<Schema>> {
  const init: RequestInit = { cache: "no-store" };

  if (body !== undefined) {
    init.method = "POST";
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }

  let response: Response;

  try {
    response = await fetch(`/api/console/${path}`, init);
  } catch {
    throw new ApiError("The Console could not reach its server.", null);
  }

  const result = await readJson(response);

  if (!response.ok) {
    const failure = failureSchema.safeParse(result);

    const message = failure.success
      ? String(failure.data.error)
      : `Console request failed (HTTP ${response.status})`;

    throw new ApiError(message, response.status);
  }

  const parsed = schema.safeParse(result);

  if (!parsed.success) {
    throw new ApiError(
      `The Console server sent a response this page cannot read (HTTP ${response.status}). Reload the page; the page and its server may be on different versions.`,
      response.status,
    );
  }

  return parsed.data;
}

export const STALE_AFTER_MS = 45_000;

export const keys = {
  snapshot: (scope: string, offset: number) =>
    [scope, "snapshot", offset] as const,
  issue: (scope: string, issue: number) => [scope, "issue", issue] as const,
  run: (scope: string, run: string) => [scope, "run", run] as const,
  artifacts: (scope: string, run: string) => [scope, "artifacts", run] as const,
  chat: (scope: string) => [scope, "chat"] as const,
  conversation: (scope: string, id: string) =>
    [scope, "conversation", id] as const,
  report: (scope: string, run: string) => [scope, "report", run] as const,
  ledger: (scope: string, query: LedgerQuery) =>
    [scope, "ledger", query] as const,
  performance: (scope: string) => [scope, "performance"] as const,
};

/** Why a read failed, in words an operator can act on. */
export function failureText(error: Error | null): string {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) {
      return "Owner authentication is required for this read. Reload the page and sign in as the Console owner.";
    }

    if (error.status === null) {
      return "Disconnected: the Console could not reach its server. Nothing is retried for you except the next scheduled read.";
    }
  }

  return error instanceof Error ? error.message : "The read failed.";
}

export function ledgerPath(query: LedgerQuery) {
  const params = new URLSearchParams();

  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") {
      params.set(key, String(value));
    }
  }

  return `ledger?${params.toString()}`;
}

/** One server-side page of History & decisions or Checks & reviews. */
export function useLedger(
  scope: string,
  query: LedgerQuery,
  { paused, active }: { paused: boolean; active: boolean },
) {
  return useQuery({
    queryKey: keys.ledger(scope, query),
    queryFn: async () => {
      const page = await api(ledgerPath(query), ledgerPageResponse);

      return { ...page, receivedAt: Date.now() };
    },
    enabled: active,
    refetchInterval: paused || !active ? false : 30_000,
    refetchOnWindowFocus: !paused && active,
    refetchOnReconnect: !paused,
    // Keep the previous page on screen while the next one is read.
    placeholderData: (previous) => previous,
  });
}

/** Performance is re-read every minute; two missed reads make it stale. */
export const PERFORMANCE_REFRESH_MS = 60_000;

export function usePerformance(
  scope: string,
  { paused, active }: { paused: boolean; active: boolean },
) {
  return useQuery({
    queryKey: keys.performance(scope),
    queryFn: () => api("performance", performanceResponse),
    enabled: active,
    refetchInterval: paused || !active ? false : PERFORMANCE_REFRESH_MS,
    refetchOnWindowFocus: !paused && active,
    refetchOnReconnect: !paused,
  });
}

export function useIssue(scope: string, issue: number | null, paused: boolean) {
  return useQuery({
    queryKey: keys.issue(scope, issue ?? 0),
    queryFn: () => api(`issues/${issue}`, issueDetailResponse),
    enabled: issue !== null,
    // Controls in the sheet act on this read, so it is always re-read when the
    // sheet opens (cached data alone never authorizes an action).
    refetchOnMount: "always",
    refetchInterval: paused ? false : 15_000,
    refetchOnWindowFocus: !paused,
    refetchOnReconnect: !paused,
  });
}

export function useRun(scope: string, run: string | null, paused: boolean) {
  return useQuery({
    queryKey: keys.run(scope, run ?? ""),
    queryFn: () =>
      api(`runs/${encodeURIComponent(run ?? "")}`, runDetailResponse),
    enabled: Boolean(run),
    refetchOnMount: "always",
    refetchInterval: paused ? false : 10_000,
    refetchOnWindowFocus: !paused,
    refetchOnReconnect: !paused,
  });
}

export function useArtifacts(
  scope: string,
  run: string | null,
  enabled: boolean,
) {
  return useQuery({
    queryKey: keys.artifacts(scope, run ?? ""),
    queryFn: () =>
      api(`runs/${encodeURIComponent(run ?? "")}/artifacts`, artifactsResponse),
    enabled: Boolean(run) && enabled,
  });
}

/**
 * Conversations. `fast` is evaluated against the latest data, so fast polling
 * stops as soon as the awaited reply is listed; `idle` (a hidden tab with
 * nothing pending) stops polling altogether.
 */
export function useChat(
  scope: string,
  paused: boolean,
  idle: boolean,
  fast: (view: ChatView | undefined) => boolean,
) {
  return useQuery({
    queryKey: keys.chat(scope),
    queryFn: () => api("chat", chatViewResponse),
    refetchInterval: (query) => {
      if (paused || idle) {
        return false;
      }

      return fast(query.state.data) ? 4000 : 20_000;
    },
    refetchOnWindowFocus: !paused && !idle,
    refetchOnReconnect: !paused,
  });
}

export function useConversation(
  scope: string,
  id: string | null,
  poll: boolean,
) {
  return useQuery({
    queryKey: keys.conversation(scope, id ?? ""),
    queryFn: () =>
      api(`chat/${encodeURIComponent(id ?? "")}`, conversationResponse),
    enabled: Boolean(id) && poll,
    refetchInterval: poll ? 3000 : false,
  });
}

export function useReport(scope: string, run: string | null) {
  return useQuery({
    queryKey: keys.report(scope, run ?? ""),
    queryFn: () =>
      api(`analysis/${encodeURIComponent(run ?? "")}`, analysisReportResponse),
    enabled: Boolean(run),
  });
}

export type ControlState =
  | { phase: "idle" }
  | { phase: "running"; requestId: string | null; startedAt: string }
  | { phase: "done"; receipt: ControlReceipt }
  | {
      phase: "error";
      requestId: string | null;
      message: string;
      transport: boolean;
    };

/**
 * One operator control attempt. Each click mints a new request id on the
 * server; Retry resends the same action with the same id, which control.mjs
 * treats as idempotent. Nothing here is a record of state: the result shown is
 * the server's receipt, and the durable state is re-read afterwards.
 */
export function useControl(scope: string) {
  const client = useQueryClient();
  const [state, setState] = useState<ControlState>({ phase: "idle" });

  const last = useRef<{
    action: ControlAction;
    confirmed: boolean;
    requestId: string | null;
  } | null>(null);

  const busy = useRef(false);

  const send = useCallback(
    async (action: ControlAction, confirmed: boolean, reuse: string | null) => {
      if (busy.current) {
        return;
      }

      busy.current = true;
      let requestId = reuse;
      setState({
        phase: "running",
        requestId,
        startedAt: new Date().toISOString(),
      });

      try {
        if (!requestId) {
          requestId = (await api("request-ids", requestIdResponse, {}))
            .requestId;
          last.current = { action, confirmed, requestId };
          setState({
            phase: "running",
            requestId,
            startedAt: new Date().toISOString(),
          });
        }

        const receipt = await api("controls", controlReceiptResponse, {
          requestId,
          action,
          confirmed,
        });

        setState({ phase: "done", receipt });
      } catch (error) {
        setState({
          phase: "error",
          requestId,
          message:
            error instanceof Error ? error.message : "The control failed.",
          transport:
            error instanceof ApiError &&
            (error.status === null || error.status >= 500),
        });
      } finally {
        busy.current = false;
        client
          .invalidateQueries({ queryKey: [scope] })
          .catch(globalThis.reportError);
      }
    },
    [client, scope],
  );

  return {
    state,
    run: (action: ControlAction, { confirmed = false } = {}) => {
      // A click while an attempt is in flight is dropped before it can
      // overwrite the retry record of that attempt.
      if (busy.current) {
        return Promise.resolve();
      }

      last.current = { action, confirmed, requestId: null };

      return send(action, confirmed, null);
    },
    retry: () => {
      const previous = last.current;

      if (!previous) {
        return Promise.resolve();
      }

      return send(previous.action, previous.confirmed, previous.requestId);
    },
    canRetry:
      (state.phase === "error" && state.transport) ||
      (state.phase === "done" && isRetryable(state.receipt.outcome)),
    reset: () => {
      last.current = null;
      setState({ phase: "idle" });
    },
  };
}

export type Control = ReturnType<typeof useControl>;
