import { z } from "zod";

import { exportKeyRefusals } from "../../storage/tenant-export-key";

import { sha256StateSchema } from "./resumable-sha256";

const sha256 = z.string().regex(/^[\da-f]{64}$/);
const count = z.number().int().nonnegative();

const exportStatus = z.enum(["queued", "running", "paused", "ready", "failed"]);

export const offboardingExportSchema = z.object({
  exportId: z.guid(),
  tenantId: z.guid(),
  status: exportStatus,
  operatorUserId: z.guid(),
  operatorActive: z.boolean(),
  startedByUserId: z.guid(),
  recipientUserId: z.guid(),
  reason: z.string(),
  pausedReason: z.string().nullable(),
  failureReason: z.string().nullable(),
  rowCount: count,
  fileCount: count,
  missingFileCount: count,
  refusedFileCount: count,
  archiveSha256: sha256.nullable(),
  archiveSizeBytes: count.nullable(),
  completedSteps: count,
  plannedSteps: count,
  createdAt: z.string(),
  completedAt: z.string().nullable(),
  downloadedAt: z.string().nullable(),
  downloadCount: count,
});

export const startedExportSchema = offboardingExportSchema.extend({
  created: z.boolean(),
});

const claimedFileSchema = z.object({
  bucket: z.string().min(1),
  key: z.string().min(1),
  recordedSha256: z.string().nullable(),
});

const refusedFileSchema = z.object({
  bucket: z.string().min(1),
  refused: z.enum(exportKeyRefusals),
  keySha256: sha256,
});

const finishedFileSchema = z.union([
  refusedFileSchema,
  claimedFileSchema.extend({ missing: z.literal(true) }),
  claimedFileSchema.extend({
    missing: z.literal(false),
    sha256,
    byteSize: count,
  }),
]);

export type FinishedFile = z.infer<typeof finishedFileSchema>;

const claimed = { claimId: z.guid(), name: z.string().min(1) };

const manifestSchema = z.looseObject({
  exportId: z.guid(),
  tenantId: z.guid(),
  startedAt: z.iso.datetime({ offset: true }),
});

export type OffboardingManifest = z.infer<typeof manifestSchema>;

const archivePartSchema = z.object({
  index: z.number().int().positive(),
  key: z.string().min(1),
  bytes: z.number().int().positive(),
  sha256,
});

export type ArchivePart = z.infer<typeof archivePartSchema>;

const plannedMember = {
  path: z.string().min(1),
  byteSize: count,
  sha256,
  offset: count,
};

const archiveMemberSchema = z.union([
  z.object({ ...plannedMember, content: z.string() }),
  z.object({
    ...plannedMember,
    bucket: z.string().min(1),
    key: z.string().min(1),
  }),
]);

export type ArchiveMember = z.infer<typeof archiveMemberSchema>;

const archivePlanSchema = z.object({
  partBytes: z.number().int().positive(),
  writtenAt: count,
  byteSize: z.number().int().positive(),
  members: z.array(archiveMemberSchema).min(1),
});

export type ArchivePlan = z.infer<typeof archivePlanSchema>;

const archiveProgressSchema = z.object({
  completedParts: z.array(archivePartSchema),
  nextEntryIndex: count,
  nextEntryOffset: count,
  nextPartIndex: z.number().int().positive(),
  totalBytesWritten: count,
  sha256State: sha256StateSchema,
  entrySha256State: sha256StateSchema.nullable(),
});

export type ArchiveProgress = z.infer<typeof archiveProgressSchema>;

const stepSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("rows"),
    ...claimed,
    storageKey: z.string().min(1),
    sha256,
    byteSize: count,
    content: z.string().min(1),
  }),
  z.object({
    kind: z.literal("files"),
    ...claimed,
    files: z.array(z.union([refusedFileSchema, claimedFileSchema])),
  }),
  z.object({
    kind: z.literal("archive"),
    ...claimed,
    manifest: manifestSchema,
    plan: archivePlanSchema.nullable(),
    progress: archiveProgressSchema.nullable(),
  }),
]);

export type OffboardingStep = z.infer<typeof stepSchema>;

export const claimAnswerSchema = z.object({
  status: exportStatus,
  tenantId: z.guid(),
  step: stepSchema.nullable(),
});

export const finishAnswerSchema = z.object({
  status: exportStatus,
  recorded: z.boolean(),
});

export const savedAnswerSchema = z.object({
  status: exportStatus,
  saved: z.boolean(),
});

const entrySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("rows"),
    source: z.string().min(1),
    page: z.number().int().positive(),
    rows: z.number().int().positive(),
    storageKey: z.string().min(1),
    sha256,
    byteSize: z.number().int().positive(),
  }),
  z.object({
    kind: z.literal("files"),
    files: z.array(finishedFileSchema),
  }),
]);

export type OffboardingEntry = z.infer<typeof entrySchema>;

export const entriesAnswerSchema = z.object({
  status: exportStatus,
  entries: z.array(entrySchema),
});

export const downloadAnswerSchema = z
  .object({
    export_id: z.guid(),
    tenant_id: z.guid(),
    archive_parts: z.array(archivePartSchema).min(1),
    archive_sha256: sha256,
    archive_size_bytes: z.number().int().positive(),
  })
  .nullable();
