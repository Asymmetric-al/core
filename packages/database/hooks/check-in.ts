"use client";

import {
  checkInAnswerSchema,
  checkInConflictSchema,
  checkInEntrySchema,
  checkInReadySchema,
  checkInSavedSchema,
} from "@asym/database/check-in/answer";
import { ownApiFetch } from "@asym/database/own-api";
import {
  ROUTE_REFUSAL_HEADER,
  SCOPE_REFUSED_HEADER,
} from "@asym/database/request-scope-headers";
import { readRouteRefusal } from "@asym/database/worker-record-state";
import { queryOptions, useQuery } from "@tanstack/react-query";

import type {
  CheckInEntry,
  CheckInSave,
  CheckInSaved,
} from "@asym/database/check-in/answer";
import type { z } from "zod";

const ENTRY_KEY = ["missionary", "check-in", "entry"] as const;

export const CHECK_IN_KEY = ["missionary", "check-in", "draft"] as const;

export const checkInRevision = (saved: CheckInSaved | null) =>
  saved?.draft?.revision ?? saved?.blankRevision ?? null;

const ENTRY_FRESH_MS = 5 * 60 * 1000;
const SAVE_TIMEOUT_MS = 30_000;

export type CheckInSaveOutcome =
  | { readonly kind: "ready"; readonly revision: string }
  | (CheckInSaved & { readonly kind: "saved" })
  | (z.output<typeof checkInConflictSchema> & { readonly kind: "conflict" })
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "not_offered" }
  | { readonly kind: "ended" }
  | { readonly kind: "unreachable" };

class CheckInReadError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`The check-in answered ${status}`);
    this.name = "CheckInReadError";
    this.status = status;
  }
}

const isCoreRefusal = (response: Response) =>
  response.headers.get(ROUTE_REFUSAL_HEADER) === "1" ||
  response.headers.has(SCOPE_REFUSED_HEADER);

async function readAnswer<Schema extends z.ZodType>(
  route: string,
  schema: Schema,
  signal: AbortSignal,
): Promise<z.output<Schema>> {
  const response = await ownApiFetch(route, { method: "GET", signal });

  if (!response.ok) {
    throw new CheckInReadError(isCoreRefusal(response) ? response.status : 503);
  }

  return schema.parse(await response.json());
}

export const checkInEntry = queryOptions({
  queryKey: ENTRY_KEY,
  queryFn: ({ signal }) =>
    readAnswer("/api/missionary/check-in/entry", checkInEntrySchema, signal),
  retry: false,
  staleTime: ENTRY_FRESH_MS,
});

export function useCheckInOffered({ enabled }: { enabled: boolean }): boolean {
  const entry = useQuery({ ...checkInEntry, enabled });

  return entry.data?.state === "offered";
}

export function useCheckIn() {
  return useQuery({
    queryKey: CHECK_IN_KEY,
    queryFn: async ({ signal, client }) => {
      const answer = await readAnswer(
        "/api/missionary/check-in",
        checkInAnswerSchema,
        signal,
      );

      signal.throwIfAborted();

      if (answer.state === "not_offered") {
        await client.cancelQueries({ queryKey: ENTRY_KEY });
        signal.throwIfAborted();
        client.setQueryData<CheckInEntry>(ENTRY_KEY, answer);
      }

      return answer;
    },
    meta: { withdrawOnRefusal: "check-in" },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
  });
}

async function readSaveAnswer(
  response: Response,
  command: CheckInSave,
): Promise<CheckInSaveOutcome> {
  if (response.status === 200) {
    const body: unknown = await response.json();

    if (command.expectedRevision === null) {
      return {
        kind: "ready",
        revision: checkInReadySchema.parse(body).revision,
      };
    }

    const saved = checkInSavedSchema.parse(body);
    const revision = checkInRevision(saved);

    if (
      (saved.draft?.text ?? "") !== command.text ||
      revision === null ||
      revision === command.expectedRevision ||
      (saved.draft !== null && saved.blankRevision !== undefined)
    ) {
      return { kind: "unreachable" };
    }

    return { kind: "saved", ...saved };
  }

  if (
    response.status === 403 ||
    response.status === 404 ||
    response.headers.has(SCOPE_REFUSED_HEADER)
  ) {
    return { kind: isCoreRefusal(response) ? "ended" : "unreachable" };
  }

  if (response.status === 409) {
    const conflict = checkInConflictSchema.safeParse(
      await response.clone().json(),
    );

    if (conflict.success) {
      return { kind: "conflict", ...conflict.data };
    }

    const { code } = await readRouteRefusal(response, "");

    return { kind: code === "not_offered" ? "not_offered" : "unreachable" };
  }

  if (response.status === 400 || response.status === 413) {
    const { error } = await readRouteRefusal(
      response,
      "Core couldn’t accept this text.",
    );

    return { kind: "refused", reason: error };
  }

  return { kind: "unreachable" };
}

export async function saveCheckIn(
  command: CheckInSave,
): Promise<CheckInSaveOutcome> {
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const expired = new Promise<CheckInSaveOutcome>((resolve) => {
    timer = setTimeout(() => {
      deadline.abort();
      resolve({ kind: "unreachable" });
    }, SAVE_TIMEOUT_MS);
  });

  try {
    const answer = ownApiFetch("/api/missionary/check-in", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command),
      keepalive: true,
      signal: deadline.signal,
    }).then((response) => {
      deadline.signal.throwIfAborted();

      return readSaveAnswer(response, command);
    });

    return await Promise.race([answer, expired]);
  } catch {
    return { kind: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}
