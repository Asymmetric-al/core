"use client";

import {
  checkInAnswerSchema,
  checkInEntrySchema,
  checkInSavedSchema,
} from "@asym/api/check-in/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { readRouteRefusal } from "@asym/database/worker-record-state";
import { useQuery } from "@tanstack/react-query";

import type { CheckInDraft, CheckInSave } from "@asym/api/check-in/answer";
import type { z } from "zod";

const ENTRY_KEY = ["missionary", "check-in", "entry"] as const;

export const CHECK_IN_KEY = ["missionary", "check-in", "draft"] as const;

const ENTRY_FRESH_MS = 5 * 60 * 1000;

export type CheckInSaveOutcome =
  | { readonly kind: "saved"; readonly draft: CheckInDraft | null }
  | { readonly kind: "conflict"; readonly draft: CheckInDraft | null }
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

async function isCoreRefusal(response: Response): Promise<boolean> {
  const { error, code } = await readRouteRefusal(response.clone(), "");

  return error !== "" || code !== undefined;
}

async function readAnswer<Schema extends z.ZodType>(
  route: string,
  schema: Schema,
  signal: AbortSignal,
): Promise<z.output<Schema>> {
  const response = await ownApiFetch(route, { method: "GET", signal });

  if (!response.ok) {
    throw new CheckInReadError(
      (await isCoreRefusal(response)) ? response.status : 503,
    );
  }

  return schema.parse(await response.json());
}

export function useCheckInOffered({ enabled }: { enabled: boolean }): boolean {
  const entry = useQuery({
    queryKey: ENTRY_KEY,
    queryFn: ({ signal }) =>
      readAnswer("/api/missionary/check-in/entry", checkInEntrySchema, signal),
    enabled,
    retry: false,
    staleTime: ENTRY_FRESH_MS,
  });

  return entry.data?.state === "offered";
}

export function useCheckIn() {
  return useQuery({
    queryKey: CHECK_IN_KEY,
    queryFn: ({ signal }) =>
      readAnswer("/api/missionary/check-in", checkInAnswerSchema, signal),
    meta: { withdrawOnRefusal: "check-in" },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
  });
}

async function readSaveAnswer(response: Response): Promise<CheckInSaveOutcome> {
  if (response.ok) {
    const { draft } = checkInSavedSchema.parse(await response.json());

    return { kind: "saved", draft };
  }

  if (response.status === 403 || response.status === 404) {
    return { kind: (await isCoreRefusal(response)) ? "ended" : "unreachable" };
  }

  if (response.status === 409) {
    const conflict = checkInSavedSchema.safeParse(
      await response.clone().json(),
    );

    if (conflict.success) {
      return { kind: "conflict", draft: conflict.data.draft };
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
  try {
    return await readSaveAnswer(
      await ownApiFetch("/api/missionary/check-in", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
        keepalive: true,
      }),
    );
  } catch {
    return { kind: "unreachable" };
  }
}
