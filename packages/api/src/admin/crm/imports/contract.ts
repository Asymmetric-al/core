import { z } from "zod";

import type {
  ActiveImport,
  ApplyImportChunkArgs,
  Claim,
  ClaimImportChunkArgs,
  CommitImportArgs,
  ConfirmImportAddressesArgs,
  ImportActivePhase,
  ImportAddressConfirmation,
  ImportBatchState,
  ImportPhase,
  ImportReversal,
  ImportRowError,
  ImportSummaryCounts,
  IssueImportUploadArgs,
  PurgeDue,
  PurgeImportChunkArgs,
  PurgeReport,
  ReadImportBatchArgs,
  ResumeImportArgs,
  ReverseImportArgs,
  ReverseImportChunkArgs,
  StageImportChunkArgs,
  StartImportDryRunArgs,
  Status,
  Summary,
  Tick,
  Upload,
} from "@asym/database/types";

export const IMPORT_CAPABILITY = "imports.commit" as const;

export const IMPORT_BUCKET = "core-imports" as const;

export const IMPORT_MAX_ROW_BYTES = 16_384;

export const IMPORT_MAX_GIFT_LINES = 20;

export const IMPORT_MAX_CHUNK_ROWS = 25;

export const IMPORT_MAX_GIFT_CHUNK_ROWS = 5;

export const IMPORT_MAX_CHUNK_BYTES = 262_144;

export const IMPORT_MAX_REJECT_PAGE = 50;

export const IMPORT_LEASE_SECONDS = 60;

export const IMPORT_MAX_LEASE_LOSSES = 5;

export const IMPORT_REVERSAL_WINDOW_DAYS = 30;

export const IMPORT_SLUG_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

export const IMPORT_SHA256_PATTERN = /^[0-9a-f]{64}$/;

export const IMPORT_SAFE_CODE_PATTERN = /^[a-z0-9_]{1,64}$/;

export const IMPORT_ROW_KINDS = ["worker", "fund", "donor", "gift"] as const;

export const IMPORT_BATCH_STATES = [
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
] as const;

export const IMPORT_ACTIVE_PHASES = ["validate", "apply", "reverse"] as const;

export const IMPORT_PHASES = ["validate", "apply", "reverse", "purge"] as const;

export const importBatchStateSchema: z.ZodType<ImportBatchState> =
  z.enum(IMPORT_BATCH_STATES);

export const importActivePhaseSchema: z.ZodType<ImportActivePhase> =
  z.enum(IMPORT_ACTIVE_PHASES);

export const importPhaseSchema: z.ZodType<ImportPhase> = z.enum(IMPORT_PHASES);

export const importSummaryCountsSchema: z.ZodType<ImportSummaryCounts> =
  z.object({
    worker: z.number().int().nonnegative(),
    fund: z.number().int().nonnegative(),
    donor: z.number().int().nonnegative(),
    gift: z.number().int().nonnegative(),
  });

export const importSummarySchema: z.ZodType<Summary> = z.object({
  counts: importSummaryCountsSchema,
  totals: z.record(z.string(), z.string()),
  created: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
});

export const importRowErrorSchema: z.ZodType<ImportRowError> = z.object({
  row_no: z.number().int().positive(),
  code: z.string().regex(IMPORT_SAFE_CODE_PATTERN),
  detail: z
    .object({
      field: z.string().optional(),
      reason: z.string().optional(),
      value: z.string().optional(),
      total: z.string().optional(),
    })
    .nullable()
    .default(null),
});

export const importReversalSchema: z.ZodType<ImportReversal> = z.object({
  people_archived: z.number().int().nonnegative(),
  people_kept: z.number().int().nonnegative(),
  gifts_stay: z.number().int().nonnegative().nullable(),
  funds_stay: z.number().int().nonnegative().nullable(),
});

export const importAddressConfirmationSchema: z.ZodType<ImportAddressConfirmation> =
  z.object({
    confirmed_at: z.string(),
    withdrawn_at: z.string().nullable(),
  });

export const activeImportSchema: z.ZodType<ActiveImport> = z.object({
  batch_id: z.guid().nullable(),
});

export const importStatusSchema: z.ZodType<Status> = z.object({
  batch_id: z.guid(),
  state: importBatchStateSchema,
  phase: importPhaseSchema.nullable(),
  cursor: z.number().int().nonnegative(),
  digest: z.string().regex(IMPORT_SHA256_PATTERN).nullable(),
  expected: importSummarySchema.nullable(),
  actual: importSummarySchema.nullable(),
  rejected: z.number().int().nonnegative(),
  errors: z.array(importRowErrorSchema),
  problem: z.string().regex(IMPORT_SAFE_CODE_PATTERN).nullable(),
  purge_problem: z.string().regex(IMPORT_SAFE_CODE_PATTERN).nullable(),
  reverse_until: z.string().nullable(),
  discard_at: z.string().nullable(),
  discarded: z.boolean(),
  source: z.string().nullable().default(null),
  created_at: z.string().nullable().default(null),
  legal_entities: z.record(z.string(), z.string()).default({}),
  reversal: importReversalSchema.nullable().default(null),
  addresses: importAddressConfirmationSchema.nullable().default(null),
});

export const importUploadSchema: z.ZodType<Upload> = z.object({
  batch_id: z.guid(),
  object_key: z.string().min(1),
});

export const importClaimSchema: z.ZodType<Claim> = z.object({
  batch_id: z.guid(),
  phase: importPhaseSchema,
  attempt: z.number().int().positive(),
  byte_offset: z.number().int().nonnegative(),
  object_key: z.string().min(1).nullable(),
  cursor: z.number().int().nonnegative(),
});

export const importTickSchema: z.ZodType<Tick> = z.object({
  state: importBatchStateSchema,
  cursor: z.number().int().nonnegative(),
  problem: z.string().regex(IMPORT_SAFE_CODE_PATTERN).nullable(),
});

export const importPurgeDueSchema: z.ZodType<PurgeDue> = z.object({
  batch_id: z.guid(),
  tenant_id: z.guid(),
  state: importBatchStateSchema,
  purge_at: z.string(),
  problem: z.string().regex(IMPORT_SAFE_CODE_PATTERN).nullable(),
});

export const importPurgeReportSchema: z.ZodType<PurgeReport> = z.object({
  deletes: z.boolean(),
  total: z.number().int().nonnegative(),
  due: z.array(importPurgeDueSchema),
});

export interface HumanImports {
  read_active_import: () => Promise<ActiveImport>;
  issue_import_upload: (args: IssueImportUploadArgs) => Promise<Upload>;
  start_import_dry_run: (args: StartImportDryRunArgs) => Promise<Status>;
  read_import_batch: (args: ReadImportBatchArgs) => Promise<Status>;
  commit_import: (args: CommitImportArgs) => Promise<Status>;
  reverse_import: (args: ReverseImportArgs) => Promise<Status>;
  resume_import: (args: ResumeImportArgs) => Promise<Status>;
  confirm_import_addresses: (
    args: ConfirmImportAddressesArgs,
  ) => Promise<Status>;
}

export interface WorkerImports {
  claim_import_chunk: (args: ClaimImportChunkArgs) => Promise<Claim | null>;
  stage_import_chunk: (args: StageImportChunkArgs) => Promise<Tick>;
  apply_import_chunk: (args: ApplyImportChunkArgs) => Promise<Tick>;
  reverse_import_chunk: (args: ReverseImportChunkArgs) => Promise<Tick>;
}

export interface PurgeImports {
  report_import_purge: () => Promise<PurgeReport>;
  claim_import_purge: () => Promise<Claim | null>;
  purge_import_chunk: (args: PurgeImportChunkArgs) => Promise<Tick>;
}

export interface ImportStore {
  sign: (upload: Upload) => Promise<{ signedUrl: string }>;
  read: (
    claim: Claim,
    maxBytes: number,
  ) => Promise<
    { bytes: Uint8Array; eof: boolean } | { problem: "upload_missing" }
  >;
  remove: (claim: Claim) => Promise<void>;
}

export type {
  ActiveImport,
  ApplyImportChunkArgs,
  Claim,
  ClaimImportChunkArgs,
  CommitImportArgs,
  ConfirmImportAddressesArgs,
  FileRow,
  ImportActivePhase,
  ImportAddressConfirmation,
  ImportBatchState,
  ImportPhase,
  ImportPostRequest,
  ImportReversal,
  ImportRowDetail,
  ImportRowError,
  ImportSummaryCounts,
  IssueImportUploadArgs,
  Parsed,
  PurgeDue,
  PurgeImportChunkArgs,
  PurgeReport,
  ReadImportBatchArgs,
  ResumeImportArgs,
  ReverseImportArgs,
  ReverseImportChunkArgs,
  SignedUpload,
  StageImportChunkArgs,
  StartImportDryRunArgs,
  Status,
  Summary,
  Tick,
  Upload,
} from "@asym/database/types";
