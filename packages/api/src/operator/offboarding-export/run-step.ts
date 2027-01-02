import { createHash } from "node:crypto";

import type { z } from "zod";

import type { RequestSessionClient } from "../../shared/request-session-client";
import {
  exportKeyRefusal,
  TENANT_EXPORT_BUCKET,
} from "../../storage/tenant-export-key";
import type { ExportKeyRefusal } from "../../storage/tenant-export-key";
import type { TenantExportStorage } from "../../storage/tenant-export-store";

import {
  archiveBytes,
  ArchiveSourceChangedError,
  measureBytes,
  planArchive,
} from "./archive";
import {
  claimAnswerSchema,
  entriesAnswerSchema,
  finishAnswerSchema,
} from "./contract";
import type { OffboardingEntry, OffboardingStep } from "./contract";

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
  problem?: string;
}

export interface StepRun {
  client: ExportClient;
  storage: TenantExportStorage;
  exportId: string;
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

async function storeRows({ storage }: StepRun, step: StepOf<"rows">) {
  await storage.write(
    step.storageKey,
    Buffer.from(step.content),
    "application/x-ndjson",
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

function digested(source: AsyncGenerator<Uint8Array>) {
  const hash = createHash("sha256");
  let byteSize = 0;
  let failure: unknown;

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await source.next();

        if (next.done) {
          controller.close();

          return;
        }

        hash.update(next.value);
        byteSize += next.value.byteLength;
        controller.enqueue(next.value);
      } catch (error) {
        failure = error;
        controller.error(error);
      }
    },
    async cancel() {
      await source.return(undefined);
    },
  });

  return {
    body,
    failure: () => failure,
    measured: () => ({ sha256: hash.digest("hex"), byteSize }),
  };
}

async function storeArchive(
  run: StepRun,
  step: StepOf<"archive">,
): Promise<StepResult | null> {
  const entries = await readEntries(run);

  if (!entries) {
    return null;
  }

  const members = planArchive(step.manifest, entries);
  const writtenAt = Math.floor(Date.parse(step.manifest.startedAt) / 1000);
  const build = () => archiveBytes(run.storage, members, writtenAt);
  const upload = digested(build());

  try {
    const outcome = await run.storage.write(
      step.storageKey,
      upload.body,
      "application/x-tar",
    );

    if (outcome === "stored") {
      return upload.measured();
    }

    const expected = await measureBytes(build());

    const stored = await run.storage.read(
      TENANT_EXPORT_BUCKET,
      step.storageKey,
      step.manifest.tenantId,
    );

    const found = stored ? await measureBytes(stored) : null;

    return found?.sha256 === expected.sha256
      ? expected
      : { problem: "another archive is stored under this export" };
  } catch (error) {
    const cause = upload.failure() ?? error;

    if (cause instanceof ArchiveSourceChangedError) {
      return { problem: cause.message };
    }

    throw error;
  }
}

async function carryOut(
  run: StepRun,
  step: OffboardingStep,
  tenantId: string,
): Promise<StepResult | null> {
  switch (step.kind) {
    case "rows": {
      return await storeRows(run, step);
    }

    case "files": {
      return await measureFiles(run, step, tenantId);
    }

    case "archive": {
      return await storeArchive(run, step);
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

  const finished = commandAnswer(
    await client.rpc("finish_tenant_offboarding_step", {
      p_export_id: exportId,
      p_claim_id: step.claimId,
      p_sha256: result.sha256 ?? null,
      p_byte_size: result.byteSize ?? null,
      p_files: result.files ?? null,
      p_problem: result.problem ?? null,
    }),
    finishAnswerSchema,
  );

  return {
    status: finished.status,
    step: { name: step.name, recorded: finished.recorded },
  };
}
