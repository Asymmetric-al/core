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

const uploadSchema = z.strictObject(uploadPlace);

const readSchema = z.strictObject({
  ...uploadPlace,
  operationId: z.guid(),
  expectedRevision: z.int().positive(),
  separator: z.enum(SEPARATORS).optional(),
});

export type UploadResult =
  | (Exclude<JobResult, Refused> & {
      readonly upload: Pick<StoredFile, "id" | "receivedBytes"> & {
        readonly finished: boolean;
        readonly nextPart?:
          | { readonly address: string; readonly byteLength: number }
          | undefined;
      };
    })
  | Refused;

const ENDING: ReadonlySet<OutcomeCode> = new Set(ENDS_THE_UPLOAD);

interface Look {
  readonly isSettled: boolean;
  readonly answer: UploadResult;
}

const settled = (answer: UploadResult): Look => ({ isSettled: true, answer });

const LOST: Look = { isSettled: false, answer: refuse("file_incomplete") };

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

    async nextPart(caller: ImportCaller, given: Json): Promise<UploadResult> {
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
      const { custody } = opened.owners;
      const files = filesOf(caller);
      const held = { tenantId: caller.subject.tenantId, fileId: uploadId };

      const count = async (from: number, to: number) =>
        await files.recordPart(importId, uploadId, from, to);

      const giveUp = async (refused: Refused): Promise<Refused> => {
        const cancelled = await files.cancel(importId, uploadId);

        if (cancelled.outcome !== "refused") {
          await custody.discard(held);
        }

        return refused;
      };

      const stop = async (refused: Refused): Promise<Look> =>
        settled(ENDING.has(refused.code) ? await giveUp(refused) : refused);

      const seal = async (upload: StoredFile): Promise<UploadResult> => {
        const sealed = await custody.finish(held);

        const accepted = acceptFile(
          upload.type,
          sealed.sizeBytes,
          [],
          upload.profile,
          profiles,
        );

        const wrong =
          sealed.sizeBytes === upload.sizeBytes
            ? undefined
            : refuse("file_incomplete");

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
      };

      const look = async (): Promise<Look> => {
        const known = await count(0, 0);

        if (known.outcome === "refused") {
          return await stop(known);
        }

        const { receivedBytes: counted, sizeBytes, state } = known.upload;

        const broken =
          state === "receiving"
            ? brokenRule(known.upload, profiles)
            : undefined;

        if (broken !== undefined) {
          return settled(await giveUp(broken));
        }

        const { receivedBytes } =
          state === "receiving"
            ? await custody.take(held)
            : { receivedBytes: counted };

        if (receivedBytes < counted || receivedBytes > sizeBytes) {
          return LOST;
        }

        const sent =
          receivedBytes === counted
            ? known
            : await count(counted, receivedBytes);

        if (sent.outcome === "refused") {
          return await stop(sent);
        }

        const { upload } = sent;

        const answer = {
          outcome: sent.outcome,
          import: sent.import,
          upload: uploadOf(upload),
          job: undefined,
        };

        if (upload.state !== "receiving") {
          return settled(answer);
        }

        const from = upload.receivedBytes;

        if (from === sizeBytes) {
          return settled(await seal(upload));
        }

        const byteLength = Math.min(PART_BYTES, sizeBytes - from);

        const place = await custody.place({
          ...held,
          importId,
          from,
          byteLength,
        });

        if (place.state === "closed") {
          return LOST;
        }

        return place.state === "arrived"
          ? { isSettled: false, answer }
          : settled({
              ...answer,
              upload: {
                ...answer.upload,
                nextPart: { address: place.address, byteLength },
              },
            });
      };

      const first = await look();
      const { isSettled, answer } = first.isSettled ? first : await look();

      return !isSettled && answer.outcome === "refused"
        ? await giveUp(answer)
        : answer;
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

      const { uploadId, separator, ...target } = opened.request;

      const requested = await filesOf(caller).requestRead(
        target,
        uploadId,
        separator,
      );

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
