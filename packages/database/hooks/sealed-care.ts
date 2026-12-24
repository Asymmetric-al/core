"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback } from "react";

import { ownApiFetch } from "@asym/database/own-api";
import {
  emergencyReviewsSchema,
  sealedCareCaseSchema,
  sealedCareCasesSchema,
  sealedCareChangeSchema,
  sealedCareEntryReceiptSchema,
  sealedCareLogSchema,
  sealedCarePeopleSchema,
  startedEmergencySchema,
  startedSealedCaseSchema,
} from "@asym/database/sealed-care";

import { parseJsonResponse } from "../http/parse-json-response";
import { getAdminSurfaceQueryKey } from "../query-keys";

import type { SealedCareRole } from "@asym/database/sealed-care";
import type { ZodType } from "zod";

const CARE_API = "/api/admin/member-care";

const sealedKey = (...parts: string[]) => [
  ...getAdminSurfaceQueryKey("sealedCare"),
  ...parts,
];

async function read<T>(
  address: string,
  schema: ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  const response = await ownApiFetch(`${CARE_API}/${address}`, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal,
  });

  return await parseJsonResponse(response, schema);
}

async function write<T>(
  method: "DELETE" | "PATCH" | "POST" | "PUT",
  address: string,
  schema: ZodType<T>,
  input?: Readonly<Record<string, string | number | boolean | null>>,
): Promise<T> {
  const response = await ownApiFetch(`${CARE_API}/${address}`, {
    method,
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(input && { "Content-Type": "application/json" }),
    },
    ...(input && { body: JSON.stringify(input) }),
  });

  return await parseJsonResponse(response, schema);
}

export function isSealedCareRefused(error: Error | null): boolean {
  return (
    error !== null &&
    "status" in error &&
    [401, 403, 404].includes(Number(error.status))
  );
}

const readAgain = (failures: number, error: Error) =>
  failures < 2 && !isSealedCareRefused(error);

export function useSealedCareCases(personnelId: string) {
  return useQuery({
    queryKey: sealedKey("worker", personnelId),
    gcTime: 0,
    retry: readAgain,
    queryFn: ({ signal }) =>
      read(
        `directory/${personnelId}/sealed-cases`,
        sealedCareCasesSchema,
        signal,
      ),
  });
}

export function useSealedCareCase(caseId: string) {
  return useInfiniteQuery({
    queryKey: sealedKey("case", caseId),
    gcTime: 0,
    retry: readAgain,
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) =>
      read(
        `sealed-cases/${caseId}${pageParam === null ? "" : `?before=${pageParam}`}`,
        sealedCareCaseSchema,
        signal,
      ),
    getNextPageParam: (page) => page.next_before_no,
  });
}

export function useSealedCareLog(caseId: string) {
  return useInfiniteQuery({
    queryKey: sealedKey("log", caseId),
    gcTime: 0,
    retry: readAgain,
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) =>
      read(
        `sealed-cases/${caseId}/log${pageParam}`,
        sealedCareLogSchema,
        signal,
      ),
    getNextPageParam: (page) => {
      const last = page.items.at(-1);

      return page.has_more && last
        ? `?${new URLSearchParams({ before: last.logged_at, id: last.id })}`
        : null;
    },
  });
}

export function useSealedCarePeople(caseId: string) {
  return useQuery({
    queryKey: sealedKey("people", caseId),
    gcTime: 0,
    retry: readAgain,
    queryFn: ({ signal }) =>
      read(`sealed-cases/${caseId}/people`, sealedCarePeopleSchema, signal),
  });
}

export function useEmergencyReviews() {
  return useQuery({
    queryKey: sealedKey("reviews"),
    gcTime: 0,
    retry: readAgain,
    queryFn: ({ signal }) =>
      read("emergency-access/reviews", emergencyReviewsSchema, signal),
  });
}

function useSealedCareWrite<Input, Answer>(
  mutationFn: (input: Input) => Promise<Answer>,
) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: sealedKey() }),
  });
}

export function useStartSealedCase(personnelId: string) {
  return useSealedCareWrite((purpose: string) =>
    write(
      "POST",
      `directory/${personnelId}/sealed-cases`,
      startedSealedCaseSchema,
      { purpose },
    ),
  );
}

export function useStartEmergencyAccess(personnelId: string) {
  return useSealedCareWrite((reason: string) =>
    write(
      "POST",
      `directory/${personnelId}/emergency-access`,
      startedEmergencySchema,
      { reason },
    ),
  );
}

export function useEndEmergencyAccess() {
  return useSealedCareWrite((emergencyId: string) =>
    write("DELETE", `emergency-access/${emergencyId}`, sealedCareChangeSchema),
  );
}

export function useReviewEmergencyAccess(reviewId: string) {
  return useSealedCareWrite((note: string) =>
    write(
      "POST",
      `emergency-access/reviews/${reviewId}`,
      sealedCareChangeSchema,
      { note },
    ),
  );
}

export function useAddSealedCareEntry(caseId: string) {
  return useSealedCareWrite(
    (input: { content: string; correctsNo: number | null }) =>
      write(
        "POST",
        `sealed-cases/${caseId}/entries`,
        sealedCareEntryReceiptSchema,
        input,
      ),
  );
}

export function useSetSealedCarePerson(caseId: string) {
  return useSealedCareWrite(
    (input: { userId: string; careRole: SealedCareRole | null }) =>
      write(
        "PUT",
        `sealed-cases/${caseId}/people`,
        sealedCareChangeSchema,
        input,
      ),
  );
}

export function useSetSealedCaseClosed(caseId: string) {
  return useSealedCareWrite((closed: boolean) =>
    write("PATCH", `sealed-cases/${caseId}`, sealedCareChangeSchema, {
      closed,
    }),
  );
}

export function useTakeOverSealedCase() {
  return useSealedCareWrite((sealedCaseId: string) =>
    write(
      "POST",
      `sealed-cases/${sealedCaseId}/take-over`,
      sealedCareChangeSchema,
    ),
  );
}

export function useRefreshSealedCare() {
  const queryClient = useQueryClient();

  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: sealedKey() }),
    [queryClient],
  );
}
