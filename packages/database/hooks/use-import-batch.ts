"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { useListLoadOptions } from "../load-failure";
import { ownApiFetch } from "../own-api";

import type {
  ActiveImport,
  CommitImportArgs,
  ConfirmImportAddressesArgs,
  ImportApi,
  ImportBatchState,
  ImportPostRequest,
  IssueImportUploadArgs,
  ReadImportBatchArgs,
  ResumeImportArgs,
  ReverseImportArgs,
  SignedUpload,
  StartImportDryRunArgs,
  Status,
} from "../types/imports";

const IMPORTS_API_PATH = "/api/admin/crm/imports";

const IMPORT_BATCH_QUERY_KEY = ["admin", "crm", "imports"] as const;

const IMPORT_UPLOAD_PATH = "/storage/v1/object/upload/sign/core-imports/";

const DEFAULT_POLL_MS = 2000;

const ACTIVE_STATES: ReadonlySet<ImportBatchState> = new Set([
  "validating",
  "committing",
  "reversing",
]);

export class ImportRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ImportRequestError";
    this.status = status;
  }
}

const safeCode = z.string().regex(/^[a-z0-9_]{1,64}$/);

const summarySchema = z.object({
  counts: z.object({
    worker: z.number().int().nonnegative(),
    fund: z.number().int().nonnegative(),
    donor: z.number().int().nonnegative(),
    gift: z.number().int().nonnegative(),
  }),
  totals: z.record(z.string(), z.string()),
  created: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
});

const activeImportSchema: z.ZodType<ActiveImport> = z.object({
  batch_id: z.guid().nullable(),
});

const statusSchema: z.ZodType<Status> = z.object({
  batch_id: z.guid(),
  state: z.enum([
    "uploading",
    "validating",
    "ready",
    "rejected",
    "committing",
    "committed",
    "reversing",
    "reversed",
    "stopped",
    "paused",
  ]),
  phase: z.enum(["validate", "apply", "reverse", "purge"]).nullable(),
  cursor: z.number().int().nonnegative(),
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  expected: summarySchema.nullable(),
  actual: summarySchema.nullable(),
  rejected: z.number().int().nonnegative(),
  errors: z.array(
    z.object({
      row_no: z.number().int().positive(),
      code: safeCode,
      detail: z
        .object({
          field: z.string().optional(),
          reason: z.string().optional(),
          value: z.string().optional(),
          total: z.string().optional(),
        })
        .nullable()
        .default(null),
    }),
  ),
  problem: safeCode.nullable(),
  purge_problem: safeCode.nullable(),
  reverse_until: z.string().nullable(),
  discard_at: z.string().nullable(),
  discarded: z.boolean(),
  source: z.string().nullable().default(null),
  created_at: z.string().nullable().default(null),
  legal_entities: z.record(z.string(), z.string()).default({}),
  reversal: z
    .object({
      people_archived: z.number().int().nonnegative(),
      people_kept: z.number().int().nonnegative(),
      gifts_stay: z.number().int().nonnegative().nullable(),
      funds_stay: z.number().int().nonnegative().nullable(),
    })
    .nullable()
    .default(null),
  addresses: z
    .object({
      confirmed_at: z.string(),
      withdrawn_at: z.string().nullable(),
    })
    .nullable()
    .default(null),
});

const signedUploadSchema: z.ZodType<SignedUpload> = z.object({
  batch_id: z.guid(),
  signedUrl: z.url({ protocol: /^https?$/ }),
});

const refusalSchema = z.object({ error: z.string().trim().min(1) });

async function readAnswer<T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<T> {
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const refusal = refusalSchema.safeParse(body);

    throw new ImportRequestError(
      response.status,
      refusal.success ? refusal.data.error : "The import could not be read.",
    );
  }

  const parsed = schema.safeParse(body);

  if (!parsed.success) {
    throw new ImportRequestError(
      response.status,
      "The import's answer could not be read.",
      { cause: parsed.error },
    );
  }

  return parsed.data;
}

async function post<T>(
  request: ImportPostRequest,
  schema: z.ZodType<T>,
): Promise<T> {
  const response = await ownApiFetch(IMPORTS_API_PATH, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(request),
  });

  return await readAnswer(response, schema);
}

async function readImportBatch(args: ReadImportBatchArgs): Promise<Status> {
  const query = new URLSearchParams({
    batch_id: args.p_batch_id,
    after: String(args.p_after),
  });

  const response = await ownApiFetch(`${IMPORTS_API_PATH}?${query}`, {
    method: "GET",
    headers: { accept: "application/json" },
  });

  return await readAnswer(response, statusSchema);
}

export const importApi: ImportApi = {
  async read_active_import() {
    const response = await ownApiFetch(`${IMPORTS_API_PATH}?active=true`, {
      method: "GET",
      headers: { accept: "application/json" },
    });

    return await readAnswer(response, activeImportSchema);
  },
  issue_import_upload: (args: IssueImportUploadArgs) =>
    post({ method: "issue_import_upload", args }, signedUploadSchema),
  start_import_dry_run: (args: StartImportDryRunArgs) =>
    post({ method: "start_import_dry_run", args }, statusSchema),
  read_import_batch: readImportBatch,
  commit_import: (args: CommitImportArgs) =>
    post({ method: "commit_import", args }, statusSchema),
  reverse_import: (args: ReverseImportArgs) =>
    post({ method: "reverse_import", args }, statusSchema),
  resume_import: (args: ResumeImportArgs) =>
    post({ method: "resume_import", args }, statusSchema),
  confirm_import_addresses: (args: ConfirmImportAddressesArgs) =>
    post({ method: "confirm_import_addresses", args }, statusSchema),
};

function isImportUploadAddress(address: string): boolean {
  if (!URL.canParse(address)) {
    return false;
  }

  const url = new URL(address);

  return (
    ["http:", "https:"].includes(url.protocol) &&
    url.pathname.startsWith(IMPORT_UPLOAD_PATH)
  );
}

export async function putImportFile(
  signedUrl: string,
  file: Blob,
): Promise<void> {
  if (!isImportUploadAddress(signedUrl)) {
    throw new ImportRequestError(0, "The upload address could not be used.");
  }

  const stored = await fetch(signedUrl, {
    method: "PUT",
    headers: { "content-type": "application/x-ndjson" },
    body: file,
  });

  if (!stored.ok) {
    throw new ImportRequestError(
      stored.status,
      "The file could not be stored. Try again.",
    );
  }
}

export function importBatchIsActive(status: Status): boolean {
  return ACTIVE_STATES.has(status.state);
}

export function importBatchQueryKey(batchId: string | null) {
  return [...IMPORT_BATCH_QUERY_KEY, batchId] as const;
}

const ACTIVE_IMPORT_QUERY_KEY = [...IMPORT_BATCH_QUERY_KEY, "active"] as const;

export function useActiveImport() {
  return useQuery<ActiveImport, ImportRequestError>({
    queryKey: ACTIVE_IMPORT_QUERY_KEY,
    queryFn: importApi.read_active_import,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: true,
    ...useListLoadOptions(ACTIVE_IMPORT_QUERY_KEY, 0),
  });
}

export function useImportBatch(
  batchId: string | null,
  options: { pollMs?: number } = {},
) {
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const queryKey = importBatchQueryKey(batchId);

  return useQuery<Status, ImportRequestError>({
    queryKey,
    queryFn: () =>
      importApi.read_import_batch({ p_batch_id: batchId ?? "", p_after: 0 }),
    enabled: batchId !== null,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: (query) =>
      query.state.data && importBatchIsActive(query.state.data)
        ? pollMs
        : false,
    ...useListLoadOptions(queryKey, 0),
  });
}
