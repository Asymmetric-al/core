import type { Json } from "@asym/database/types";
import type { ImportProfiles } from "@asym/lib/import/profiles";
import { z } from "zod";

import { ENDS_THE_UPLOAD, PART_BYTES } from "./import-answers";
import type {
  CommandResult,
  ImportCaller,
  OpenImport,
} from "./import-commands";
import { createFileRecords } from "./import-file-records";
import type { StoredFile } from "./import-file-records";
import { acceptFile, brokenRule } from "./import-files";
import { withJob } from "./import-job-request";
import type { JobResult, JobSubject } from "./import-job-request";
import { SEPARATORS } from "./import-records";
import type { OutcomeCode } from "./outcome-codes";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

const uploadPlace = { importId: z.guid(), uploadId: z.guid() };

const startSchema = z.strictObject({
  operationId: z.guid(),
  importId: z.guid(),
  expectedRevision: z.int().positive(),
  fileName: z.string().trim().min(1).max(1000),
  fileType: z.enum(["csv", "tsv", "txt", "xlsx"]),
  sizeBytes: z.int().nonnegative(),
});

const partSchema = z.strictObject({
  ...uploadPlace,
  from: z.int().nonnegative(),
});

const uploadSchema = z.strictObject(uploadPlace);

const readSchema = z.strictObject({
  ...uploadPlace,
  operationId: z.guid(),
  expectedRevision: z.int().positive(),
  separator: z.enum(SEPARATORS).optional(),
  sheet: z.int().positive().optional(),
});

export type UploadResult =
  | (Exclude<JobResult, Refused> & {
      readonly upload: Pick<StoredFile, "id" | "receivedBytes"> & {
        readonly finished: boolean;
      };
    })
  | Refused;

const ENDING: ReadonlySet<OutcomeCode> = new Set(ENDS_THE_UPLOAD);

function upTo(body: AsyncIterable<Uint8Array>, mostBytes: number) {
  let taken = 0;

  return {
    async *parts() {
      for await (const part of body) {
        taken += part.byteLength;

        if (taken > mostBytes) {
          return;
        }

        yield part;
      }
    },
    isTooMuch: () => taken > mostBytes,
  };
}

async function keepOrLetGo<Kept>(
  keep: () => Promise<Kept>,
  letGo: () => Promise<void>,
): Promise<Kept> {
  try {
    return await keep();
  } catch (error) {
    await Promise.allSettled([letGo()]);

    throw error;
  }
}

const uploadOf = ({ id, receivedBytes, state }: StoredFile) => ({
  id,
  receivedBytes,
  finished: state !== "receiving",
});

const readOf = ({
  id,
  readRevision,
  readFor,
}: StoredFile): JobSubject | undefined =>
  readRevision === null || readFor === null
    ? undefined
    : {
        type: "import_file",
        id,
        planRevision: readRevision,
        personId: readFor,
      };

export function createFileCommands(
  openImport: OpenImport,
  profiles: ImportProfiles,
) {
  const filesOf = ({ client, subject }: ImportCaller) =>
    createFileRecords(client, subject.tenantId);

  return {
    async startUpload(
      caller: ImportCaller,
      given: Json,
    ): Promise<UploadResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        startSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { fileName, fileType, sizeBytes, ...target } = opened.request;
      const accepted = acceptFile(fileType, sizeBytes, [], undefined, profiles);

      if ("outcome" in accepted) {
        return accepted;
      }

      const started = await filesOf(caller).start(target, {
        name: fileName,
        type: accepted.type,
        sizeBytes,
        profile: { id: accepted.profileId, version: accepted.profileVersion },
      });

      if (started.outcome === "refused") {
        return started;
      }

      return started.upload.state === "cancelled"
        ? refuse("changed_elsewhere")
        : {
            outcome: started.outcome,
            import: started.import,
            upload: uploadOf(started.upload),
            job: undefined,
          };
    },

    async sendPart(
      caller: ImportCaller,
      given: Json,
      body: AsyncIterable<Uint8Array>,
    ): Promise<UploadResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        partSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { importId, uploadId, from } = opened.request;
      const { custody } = opened.owners;
      const files = filesOf(caller);
      const held = { tenantId: caller.subject.tenantId, fileId: uploadId };

      const giveUp = async (refused: Refused): Promise<Refused> => {
        const cancelled = await files.cancel(importId, uploadId);

        if (cancelled.outcome !== "refused") {
          await custody.discard(held);
        }

        return refused;
      };

      let sent = await files.recordPart(importId, uploadId, from, from);

      if (sent.outcome === "refused") {
        return sent;
      }

      const { sizeBytes, state } = sent.upload;

      const broken =
        state === "receiving" ? brokenRule(sent.upload, profiles) : undefined;

      if (broken !== undefined) {
        return await giveUp(broken);
      }

      if (
        state === "receiving" &&
        from < sizeBytes &&
        sent.upload.receivedBytes === from
      ) {
        const taken = upTo(body, Math.min(PART_BYTES, sizeBytes - from));

        const { receivedBytes } = await keepOrLetGo(
          async () =>
            await custody.store({
              ...held,
              importId,
              from,
              body: taken.parts(),
            }),
          async () => {
            const kept = await files.recordPart(importId, uploadId, from, from);

            if (kept.outcome === "refused" && ENDING.has(kept.code)) {
              await giveUp(kept);
            }
          },
        );

        if (taken.isTooMuch()) {
          return refuse("file_incomplete");
        }

        sent = await files.recordPart(importId, uploadId, from, receivedBytes);

        if (sent.outcome === "refused") {
          return ENDING.has(sent.code) ? await giveUp(sent) : sent;
        }
      }

      const { upload } = sent;

      if (upload.state !== "receiving" || upload.receivedBytes < sizeBytes) {
        return {
          outcome: sent.outcome,
          import: sent.import,
          upload: uploadOf(upload),
          job: undefined,
        };
      }

      const sealed = await custody.finish(held);

      const accepted = acceptFile(
        upload.type,
        sealed.sizeBytes,
        [],
        upload.profile,
        profiles,
      );

      const wrong =
        sealed.sizeBytes === sizeBytes ? undefined : refuse("file_incomplete");

      const finished =
        "outcome" in accepted
          ? accepted
          : (wrong ?? (await files.finish(importId, uploadId, sealed)));

      if (finished.outcome !== "refused") {
        return {
          ...withJob(finished, readOf(finished.upload)),
          upload: uploadOf(finished.upload),
        };
      }

      return ENDING.has(finished.code) ? await giveUp(finished) : finished;
    },

    async cancelUpload(
      caller: ImportCaller,
      given: Json,
    ): Promise<CommandResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        uploadSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { importId, uploadId } = opened.request;
      const cancelled = await filesOf(caller).cancel(importId, uploadId);

      if (cancelled.outcome === "refused") {
        return cancelled;
      }

      await opened.owners.custody.discard({
        tenantId: caller.subject.tenantId,
        fileId: uploadId,
      });

      return { outcome: cancelled.outcome, import: cancelled.import };
    },

    async readAgain(caller: ImportCaller, given: Json): Promise<JobResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        readSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { uploadId, separator, sheet, ...target } = opened.request;

      if (separator !== undefined && sheet !== undefined) {
        return refuse("request_refused");
      }

      const requested = await filesOf(caller).requestRead(target, uploadId, {
        separator,
        sheet,
      });

      return requested.outcome === "refused"
        ? requested
        : withJob(requested, readOf(requested.upload));
    },

    async confirmLetters(
      caller: ImportCaller,
      given: Json,
    ): Promise<CommandResult> {
      const opened = await openImport(
        caller,
        "imports.prepare",
        uploadSchema,
        given,
      );

      if (opened.outcome === "refused") {
        return opened;
      }

      const { importId, uploadId } = opened.request;

      const confirmed = await filesOf(caller).confirmEncoding(
        importId,
        uploadId,
      );

      return confirmed.outcome === "refused"
        ? confirmed
        : { outcome: confirmed.outcome, import: confirmed.import };
    },
  };
}
