"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import { ownApiFetch } from "@asym/database/own-api";

import { readErrorText } from "../http/parse-json-response";
import { readErrorStatus, readRefusalKind } from "../load-failure";

import { crmRecordDetailSchema } from "./crm-record-detail-schema";
import { useCrmNoteSubmission } from "./crm-note-submission";

export const ADMIN_CRM_RECORD_DETAIL_QUERY_KEY = [
  "admin",
  "crm",
  "records",
  "detail",
] as const;

export const ADMIN_CRM_RECORDS_QUERY_KEY = ["admin", "crm", "records"] as const;

const CRM_DETAIL_QUERY_KEY = ADMIN_CRM_RECORD_DETAIL_QUERY_KEY;
const CRM_RECORDS_QUERY_KEY = ADMIN_CRM_RECORDS_QUERY_KEY;

async function fetchCrmRecordDetail({
  recordId,
  signal,
}: {
  recordId: string;
  signal: AbortSignal;
}) {
  const response = await ownApiFetch(`/api/admin/crm/records/${recordId}`, {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
    },
    signal,
  });

  if (!response.ok) {
    // The status tells a record that isn't there apart from a failed read.
    throw Object.assign(
      new Error(
        await readErrorText(
          response,
          `Failed to load CRM record detail (${response.status})`,
        ),
      ),
      { status: response.status },
    );
  }

  return crmRecordDetailSchema.parse(await response.json());
}

/** Statuses no retry can change: no such record, or no access to it. */
function isFinalDetailError(error: Error): boolean {
  return readRefusalKind(error) !== null || readErrorStatus(error) === 400;
}

export function useAdminCrmRecordDetail(recordId: string | null) {
  const { queryHash } = useQueryClient().defaultQueryOptions({
    queryKey: CRM_RECORDS_QUERY_KEY,
  });

  return useQuery({
    meta: { withdrawWithList: queryHash },
    retry: (failureCount, error) =>
      !isFinalDetailError(error) && failureCount < 3,
    enabled: Boolean(recordId),
    gcTime: 5 * 60 * 1000,
    queryFn: ({ signal }) =>
      recordId === null
        ? Promise.reject(new Error("No CRM record is selected."))
        : fetchCrmRecordDetail({
            recordId,
            signal,
          }),
    queryKey: [...CRM_DETAIL_QUERY_KEY, recordId],
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  });
}

export function useCreateLinkedCrmNote(recordId: string | null) {
  const queryClient = useQueryClient();

  return useCrmNoteSubmission<{
    body: string;
    linkedRecordId: string;
    linkedRecordType: "donor_profile";
    title: string;
    visibility?: "standard" | "restricted";
  }>({
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: CRM_DETAIL_QUERY_KEY,
        }),
        queryClient.invalidateQueries({
          queryKey: CRM_RECORDS_QUERY_KEY,
        }),
        queryClient.invalidateQueries({
          queryKey: ["admin", "crm", "notes"],
        }),
      ]);
    },
    scope: {
      id: recordId ? `crm-note:${recordId}` : "crm-note",
    },
  });
}
