import { createHash } from "node:crypto";

import type { z } from "zod";

import type { RequestSessionClient } from "../../shared/request-session-client";
import {
  archivePartKey,
  exportKeyRefusal,
} from "../../storage/tenant-export-key";
import type {
  ExportKeyRefusal,
  ExportOwner,
} from "../../storage/tenant-export-key";
import type { TenantExportStorage } from "../../storage/tenant-export-store";

import {
  ArchiveSourceChangedError,
  beginArchive,
  buildNextPart,
  measureBytes,
  planArchive,
} from "./archive";
import {
  claimAnswerSchema,
  entriesAnswerSchema,
  finishAnswerSchema,
  savedAnswerSchema,
} from "./contract";
import type {
  ArchivePart,
  ArchivePlan,
  ArchiveProgress,
  OffboardingEntry,
  OffboardingStep,
} from "./contract";
import { ResumableSha256 } from "./resumable-sha256";

export const MAX_ARCHIVE_PART_BYTES = 32 * 1024 * 1024;

const ENTRIES_PAGE = 200;

type ExportClient = Pick<RequestSessionClient, "rpc">;

type StepOf<Kind extends OffboardingStep["kind"]> = Extract<
  OffboardingStep,
  { kind: Kind }
>;

interface StepResult {
  sha256?: string;
  byteSize?: number;
  files?: (
    | { refused: ExportKeyRefusal }
    | { missing: true }
    | { missing: false; sha256: string; byteSize: number }
  )[];
  parts?: ArchivePart[];
  problem?: string;
  progress?: ArchiveProgress;
}

export interface StepRun {
  client: ExportClient;
  storage: TenantExportStorage;
  exportId: string;
  maxPartBytes?: number;
}

export class OffboardingCommandError extends Error {
  override name = "OffboardingCommandError";
  readonly code: string | undefined;
  readonly hint: string | undefined;

  constructor(error: { code?: string; hint?: string; message: string }) {
    super(error.message);
    this.code = error.code;
    this.hint = error.hint;
  }
}

export function commandAnswer<Schema extends z.ZodType>(
  answer: {
    data: unknown;
    error: { code?: string; hint?: string; message: string } | null;
  },
  schema: Schema,
): z.infer<Schema> {
  if (answer.error) {
    throw new OffboardingCommandError(answer.error);
  }

  return schema.parse(answer.data);
}

async function storeRows(
  { storage, exportId }: StepRun,
  step: StepOf<"rows">,
  tenantId: string,
) {
  await storage.write(
    step.storageKey,
    Buffer.from(step.content),
    "application/x-ndjson",
    { tenantId, exportId },
  );

  return { sha256: step.sha256, byteSize: step.byteSize };
}

async function measureFiles(
  { storage }: StepRun,
  step: StepOf<"files">,
  tenantId: string,
) {
  const files: NonNullable<StepResult["files"]> = [];

  for (const file of step.files) {
    if ("refused" in file) {
      files.push({ refused: file.refused });
      continue;
    }

    const refused = exportKeyRefusal(tenantId, file.bucket, file.key);

    if (refused) {
      files.push({ refused });
      continue;
    }

    const body = await storage.read(file.bucket, file.key, tenantId);
    files.push(
      body
        ? { missing: false, ...(await measureBytes(body)) }
        : { missing: true },
    );
  }

  return { files };
}

async function readEntries({ client, exportId }: StepRun) {
  const entries: OffboardingEntry[] = [];

  while (true) {
    const page = commandAnswer(
      await client.rpc("tenant_offboarding_entries", {
        p_export_id: exportId,
        p_skip: entries.length,
      }),
      entriesAnswerSchema,
    );

    if (page.status !== "running") {
      return null;
    }

    entries.push(...page.entries);

    if (page.entries.length < ENTRIES_PAGE) {
      return entries;
    }
  }
}

async function storePart(
  { storage }: StepRun,
  owner: ExportOwner,
  index: number,
  bytes: Uint8Array,
): Promise<ArchivePart | null> {
  const part = {
    index,
    key: archivePartKey(owner, index),
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };

  const outcome = await storage.write(
    part.key,
    bytes,
    "application/octet-stream",
    owner,
  );

  if (outcome === "stored") {
    return part;
  }

  const stored = await storage.readArchivePart(part.key, owner);
  const found = stored ? await measureBytes(stored) : null;

  return found?.sha256 === part.sha256 ? part : null;
}

async function saveArchive(
  { client, exportId }: StepRun,
  claimId: string,
  saved: { plan: ArchivePlan } | { progress: ArchiveProgress },
) {
  return commandAnswer(
    await client.rpc("save_tenant_offboarding_archive", {
      p_export_id: exportId,
      p_claim_id: claimId,
      p_plan: "plan" in saved ? saved.plan : null,
      p_progress: "progress" in saved ? saved.progress : null,
    }),
    savedAnswerSchema,
  );
}

async function fixPlan(
  run: StepRun,
  step: StepOf<"archive">,
): Promise<ArchivePlan | null> {
  const entries = await readEntries(run);

  if (!entries) {
    return null;
  }

  const plan = planArchive(
    step.manifest,
    entries,
    run.maxPartBytes ?? MAX_ARCHIVE_PART_BYTES,
  );

  const { saved } = await saveArchive(run, step.claimId, { plan });

  return saved ? plan : null;
}

async function buildPart(
  run: StepRun,
  tenantId: string,
  plan: ArchivePlan,
  progress: ArchiveProgress,
) {
  try {
    return await buildNextPart(run.storage, tenantId, plan, progress);
  } catch (error) {
    if (error instanceof ArchiveSourceChangedError) {
      return { problem: error.message };
    }

    throw error;
  }
}

async function storeNextPart(
  run: StepRun,
  step: StepOf<"archive">,
  tenantId: string,
): Promise<StepResult | null> {
  const plan = step.plan ?? (await fixPlan(run, step));

  if (!plan) {
    return null;
  }

  const progress = step.progress ?? beginArchive();
  const built = await buildPart(run, tenantId, plan, progress);

  if ("problem" in built) {
    return built;
  }

  const part = await storePart(
    run,
    { tenantId, exportId: run.exportId },
    progress.nextPartIndex,
    built.bytes,
  );

  if (!part) {
    return { problem: "another archive is stored under this export" };
  }

  const parts = [...progress.completedParts, part];

  if (built.next.totalBytesWritten < plan.byteSize) {
    return {
      progress: {
        ...built.next,
        completedParts: parts,
        nextPartIndex: progress.nextPartIndex + 1,
      },
    };
  }

  return {
    sha256: new ResumableSha256(built.next.sha256State).digestHex(),
    byteSize: plan.byteSize,
    parts,
  };
}

async function carryOut(
  run: StepRun,
  step: OffboardingStep,
  tenantId: string,
): Promise<StepResult | null> {
  switch (step.kind) {
    case "rows": {
      return await storeRows(run, step, tenantId);
    }

    case "files": {
      return await measureFiles(run, step, tenantId);
    }

    case "archive": {
      return await storeNextPart(run, step, tenantId);
    }

    default: {
      const exhaustive: never = step;

      throw new Error(`Unknown export step: ${String(exhaustive)}`);
    }
  }
}

export async function runOffboardingStep(run: StepRun) {
  const { client, exportId } = run;

  const { status, tenantId, step } = commandAnswer(
    await client.rpc("claim_tenant_offboarding_step", {
      p_export_id: exportId,
    }),
    claimAnswerSchema,
  );

  if (!step) {
    return { status, step: null };
  }

  const result = await carryOut(run, step, tenantId);

  if (!result) {
    return await runOffboardingStep(run);
  }

  if (result.progress) {
    const { status: now, saved } = await saveArchive(run, step.claimId, {
      progress: result.progress,
    });

    return { status: now, step: { name: step.name, recorded: saved } };
  }

  const finished = commandAnswer(
    await client.rpc("finish_tenant_offboarding_step", {
      p_export_id: exportId,
      p_claim_id: step.claimId,
      p_sha256: result.sha256 ?? null,
      p_byte_size: result.byteSize ?? null,
      p_files: result.files ?? null,
      p_parts: result.parts ?? null,
      p_problem: result.problem ?? null,
    }),
    finishAnswerSchema,
  );

  return {
    status: finished.status,
    step: { name: step.name, recorded: finished.recorded },
  };
}
