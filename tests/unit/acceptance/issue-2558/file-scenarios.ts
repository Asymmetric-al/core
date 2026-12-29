import { randomUUID } from "node:crypto";

import {
  createImportProfiles,
  importProfiles,
} from "@asym/lib/import/profiles";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import type { UploadResult } from "../../../../packages/api/src/admin/imports-migration/import-file-commands";
import { createImportFileJob } from "../../../../packages/api/src/admin/imports-migration/import-file-job";
import type { JobResult } from "../../../../packages/api/src/admin/imports-migration/import-job-request";
import { createImportPlanJob } from "../../../../packages/api/src/admin/imports-migration/import-plan-job";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { createFileRecords } from "../../../../packages/api/src/admin/imports-migration/import-file-records";
import type { ImportOwners } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { FileView } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { workbook } from "../issue-2087/harness";
import { NAMES as sheetNames, people, rowsOf } from "../issue-2564/harness";
import { recordedTelemetry } from "../issue-2545/harness";
import { deliver, outbox } from "../issue-2547/harness";
import { change, clientOf, REGISTRY } from "../issue-2552/harness";
import {
  bodyOf,
  checkRows,
  confirmHeader,
  MATCHES,
  PEOPLE_FIELDS,
  previewOf,
  readSentFile,
  readWith,
  saved,
  sendFile,
  sendRest,
  stage,
  start,
  target,
  toColumns,
  toReview,
  turnOn,
  upload,
  pressConfirm,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { confirmedImport, recoverImport } from "../issue-2557/job-scenarios";
import { LETTERS, LETTERS_FILE, utf16, windows1252 } from "./files";

const refused = (code: string) => ({ outcome: "refused", code });

const LAST_ATTEMPT = 4;

type Sent = Exclude<UploadResult, { readonly outcome: "refused" }>;

function accepted(result: UploadResult): Sent {
  if (result.outcome === "refused") {
    throw new Error(result.code);
  }

  return result;
}

const LONG_FILE = [
  "First name,Last name,Email",
  ...Array.from(
    { length: 60_000 },
    (_value, index) => `Ana${index},Reyes,ana${index}@example.org`,
  ),
].join("\n");

const bytesOf = (content: string) => new TextEncoder().encode(content);

async function* broken(content: Uint8Array) {
  yield await Promise.resolve(content);
  throw new Error("connection lost");
}

function smallFileStage(world: World) {
  const s = stage(world);
  const { versions } = importProfiles;
  const now = importProfiles.current("staff-import");

  const small = {
    ...now,
    version: "small",
    bounds: { ...now.bounds, maxRows: 4 },
  };

  const profiles = createImportProfiles([...versions, small]);

  const later = createImportProfiles([
    ...versions,
    small,
    { ...now, version: "later" },
  ]);

  s.commands = createImportCommands({ ...s.ports, profiles });
  s.fileJob = createImportFileJob({ ...s.ports, profiles: later });
  s.queries = createImportQueries({ ...s.ports, profiles: later });

  const publish = () => {
    s.commands = createImportCommands({ ...s.ports, profiles: later });
  };

  return { s, publish };
}

export function describeFileStep(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
    });

    const viewOf = async (s: Stage, importId: string) => {
      const view = await s.queries.readImport(s.caller(), importId);

      if (view.outcome === "refused") {
        throw new Error(view.code);
      }

      return view;
    };

    const fileOf = async (s: Stage, importId: string): Promise<FileView> => {
      const { prepared } = await viewOf(s, importId);

      if (prepared?.file === undefined) {
        throw new Error("The import has no file");
      }

      return prepared.file;
    };

    const begin = async (s: Stage, content: string | Uint8Array) => {
      const draft = await start(s);

      const request = {
        ...target(draft),
        fileName: "people.csv",
        fileType: "csv",
        sizeBytes: Buffer.byteLength(content),
      };

      const begun = accepted(await s.commands.startUpload(s.caller(), request));

      const place = { importId: draft.id, uploadId: begun.upload.id };

      const askNext = async (by = s) =>
        await by.commands.nextPart(by.caller(), place);

      const openPlace = async () => {
        const { upload: at } = accepted(await askNext());

        if (at.nextPart === undefined) {
          throw new Error("No place was given");
        }

        return at.nextPart;
      };

      return { draft, request, begun, place, askNext, openPlace };
    };

    it("refuses a changed file at its start", async () => {
      const s = stage(world);
      const sent = accepted(await upload(s, await start(s), FILE));

      for (const file of s.files.values()) {
        file.bytes[0] = 88;
      }

      await expect(
        s.queries.readFileStart(s.caller(), previewOf(sent.import)),
      ).resolves.toEqual(refused("file_not_safe"));
    });

    it.each(["start", "last part"])(
      "recovers the pending job after losing the %s reply",
      async (lost) => {
        const s = stage(world);
        const { request, place, askNext } = await begin(s, FILE);
        const { job } = accepted(await sendRest(s, place, bytesOf(FILE)));

        if (!job) {
          throw new Error("No job");
        }

        const retry = async () =>
          lost === "start"
            ? await s.commands.startUpload(s.caller(), request)
            : await askNext();

        expect(accepted(await retry()).job).toEqual(job);
        await world.work.setRequest(job.dispatchRequestId, {
          status: "dispatched",
        });
        expect(accepted(await retry()).job).toBeUndefined();
        expect(await world.work.requests()).toHaveLength(1);
      },
    );

    const queued = async (sent: UploadResult | JobResult) => {
      if (sent.outcome === "refused" || sent.job === undefined) {
        throw new Error("No job was asked for");
      }

      const box = outbox();
      await sendJob(sent.job, box.dispatcher);
      const [event] = box.events;

      if (event === undefined) {
        throw new Error("No event was sent");
      }

      return { box, event };
    };

    const readingJob = (
      s: Stage,
      custody: Partial<ImportOwners["custody"]> = {},
      telemetry = recordedTelemetry(),
    ) =>
      createImportFileJob({
        owners: { custody: { ...s.owners.custody, ...custody } },
        access: s.ports.access,
        registry: REGISTRY,
        telemetry: telemetry.ports,
      });

    const run = async (
      job: ReturnType<typeof createImportFileJob>,
      { box, event }: Awaited<ReturnType<typeof queued>>,
      attempt = 0,
    ) => await deliver(world.work, job, box, event, attempt);

    const runs = async (
      s: Stage,
      custody?: Partial<ImportOwners["custody"]>,
    ) => {
      const sent = await sendFile(s, target(await start(s)), FILE);
      const { import: record } = accepted(sent);

      return {
        id: record.id,
        record,
        outcome: await run(readingJob(s, custody), await queued(sent)),
      };
    };

    const FILE = "First name,Last name,Email\nAna,Reyes,ana@example.org\n";

    describe("the upload", () => {
      it.each([
        ["over the limit", { sizeBytes: 3_000_000_000 }, "file_too_large"],
        [
          "of Excel over its own limit",
          { fileType: "xlsx", sizeBytes: 50_000_001 },
          "excel_file_too_large",
        ],
      ])("begins no upload for a file %s", async (_, changes, code) => {
        const s = stage(world);
        const draft = await start(s);
        const before = await world.recorded();

        await expect(
          s.commands.startUpload(s.caller(), {
            ...target(draft),
            fileName: "people.csv",
            fileType: "csv",
            ...changes,
          }),
        ).resolves.toEqual(refused(code));
        await expect(world.recorded()).resolves.toEqual(before);
        expect(s.calls).toEqual([]);
      });

      it.each([
        ["has another size", { sizeBytes: 5 }, "file_incomplete"],
        ["is over the limit", { sizeBytes: 3_000_000_000 }, "file_too_large"],
      ] as const)(
        "gives up an upload whose stored file %s",
        async (_, changes, code) => {
          const s = stage(world);
          const { custody } = s.owners;

          const commands = createImportCommands({
            ...s.ports,
            owners: {
              ...s.owners,
              custody: {
                ...custody,
                finish: async (held) => ({
                  ...(await custody.finish(held)),
                  ...changes,
                }),
              },
            },
          });

          const changed = { ...s, commands };
          const { draft, place, askNext } = await begin(changed, FILE);

          await expect(
            sendRest(changed, place, bytesOf(FILE)),
          ).resolves.toEqual(refused(code));
          expect(s.files.size).toBe(1);
          await expect(viewOf(s, draft.id)).resolves.toMatchObject({
            revision: draft.revision,
            prepared: { file: undefined },
          });
          await expect(askNext()).resolves.toEqual(
            refused("changed_elsewhere"),
          );
        },
      );

      it.each([
        [
          "an unknown profile version",
          { version: "none" },
          "upload_out_of_date",
        ],
        ["a former profile version", { version: "1" }, "upload_out_of_date"],
        [
          "a profile of another import",
          { id: "bank-statement", version: "1" },
          "upload_out_of_date",
        ],
        [
          "a size over the limit",
          { sizeBytes: 9_000_000_000_000_000 },
          "file_too_large",
        ],
        [
          "no byte and an unknown profile",
          { version: "none", sizeBytes: 0 },
          "upload_out_of_date",
        ],
      ] as const)(
        "gives no place to an upload that was started past us with %s",
        async (_, changes, code) => {
          const s = stage(world);
          const draft = await start(s);
          const { client, subject } = s.caller();

          const given: {
            id?: string;
            version?: string;
            sizeBytes?: number;
          } = changes;

          const begun = await createFileRecords(client, subject.tenantId).start(
            target(draft),
            {
              name: "people.csv",
              type: "csv",
              sizeBytes: given.sizeBytes ?? FILE.length,
              profile: {
                id: given.id ?? "staff-import",
                version:
                  given.version ??
                  importProfiles.current("staff-import").version,
              },
            },
          );

          if (begun.outcome === "refused") {
            throw new Error(begun.code);
          }

          const send = async () =>
            await s.commands.nextPart(s.caller(), {
              importId: draft.id,
              uploadId: begun.upload.id,
            });

          await expect(send()).resolves.toEqual(refused(code));
          expect(s.calls).toEqual([]);
          await expect(send()).resolves.toEqual(refused("changed_elsewhere"));
          expect(s.files.size).toBe(0);
          await expect(viewOf(s, draft.id)).resolves.toMatchObject({
            revision: draft.revision,
            prepared: { file: undefined },
          });
        },
      );

      it("rejects an old preview and header after replacing a reviewed file", async () => {
        const s = stage(world);
        const reviewed = await toReview(s);

        const sent = await sendFile(
          s,
          { ...target(reviewed), fileName: "b.csv" },
          "Just one column\nFirst,Last\nAnn,Smith\n",
        );

        await readSentFile(s, sent);

        const current = saved(sent);
        const preview = previewOf(current);

        await expect(confirmHeader(s, reviewed, 1)).resolves.toEqual(
          refused("changed_elsewhere"),
        );

        for (const stale of [
          { ...preview, fileId: previewOf(reviewed).fileId },
          { ...preview, expectedRevision: reviewed.revision },
        ]) {
          await expect(
            s.queries.readFileStart(s.caller(), stale),
          ).resolves.toEqual(refused("changed_elsewhere"));
        }

        await expect(
          s.queries.readFileStart(s.caller(), preview),
        ).resolves.toMatchObject({
          rows: [
            { cells: ["Just one column"] },
            { cells: ["First", "Last"] },
            { cells: ["Ann", "Smith"] },
          ],
        });
      });

      it.each([1, 3])(
        "rereads a complete view after %i replacements between the two reads",
        async (count) => {
          const s = stage(world);
          s.permissions.grantLevel(world.personOf(world.A), "manage", {
            tenantId: world.A,
          });

          const send = async (
            record: Awaited<ReturnType<typeof start>>,
            name: string,
            content: string,
          ) => {
            const sent = await sendFile(
              s,
              { ...target(record), fileName: name },
              content,
            );

            await readSentFile(s, sent);

            return saved(sent);
          };

          let latest = await send(
            await start(s),
            "a.csv",
            "Name,City\nAna,Lima\n",
          );

          const caller = s.caller();
          let calls = 0;

          const result = await s.queries.readImport(
            {
              ...caller,
              client: {
                rpc: async (name, args) => {
                  if (name === "read_data_import_file" && ++calls <= count) {
                    latest = await send(
                      latest,
                      "b.csv",
                      "Name,City,Age\nBob,Lima,34\n",
                    );
                  }

                  return await caller.client.rpc(name, args);
                },
              },
            },
            latest.id,
          );

          expect(result).toMatchObject(
            count === 1
              ? {
                  revision: latest.revision,
                  prepared: {
                    fileName: "b.csv",
                    file: { id: latest.file?.id, summary: { columns: 3 } },
                  },
                }
              : refused("unexpected_failure"),
          );
          expect(calls).toBe(Math.min(3, count + 1));
        },
      );

      it("believes no answer about a file or an import of another ministry", async () => {
        const s = stage(world);
        const { import: record } = accepted(await upload(s, await start(s)));
        const { client, subject } = s.caller();
        const place = [record.id, record.file?.id ?? ""] as const;

        const answersFor = (changed: "import" | "upload" | "tenant_id") =>
          createFileRecords(
            {
              rpc: async (name, args) => {
                const reply = await client.rpc(name, args);

                if (reply.error !== null) {
                  return reply;
                }

                const data = z.record(z.string(), z.json()).parse(reply.data);

                return {
                  ...reply,
                  data: {
                    ...data,
                    [changed]:
                      changed === "tenant_id"
                        ? world.B
                        : {
                            ...z
                              .record(z.string(), z.json())
                              .parse(data[changed]),
                            tenant_id: world.B,
                          },
                  },
                };
              },
            },
            subject.tenantId,
          );

        const honest = createFileRecords(client, subject.tenantId);

        await expect(honest.confirmEncoding(...place)).resolves.toMatchObject({
          outcome: "recorded",
        });
        await expect(honest.read(record.id)).resolves.toMatchObject({
          outcome: "found",
        });

        for (const changed of ["import", "upload"] as const) {
          await expect(
            answersFor(changed).confirmEncoding(...place),
            changed,
          ).resolves.toEqual(refused("unexpected_failure"));
        }

        await expect(answersFor("tenant_id").read(record.id)).resolves.toEqual(
          refused("unexpected_failure"),
        );
      });

      it("answers a repeated request like the first, and asks for one read", async () => {
        const s = stage(world);
        const { draft, request, begun, place, askNext } = await begin(s, FILE);

        await expect(
          s.commands.startUpload(s.caller(), request),
        ).resolves.toMatchObject({
          outcome: "existing",
          upload: begun.upload,
        });

        const first = accepted(await sendRest(s, place, bytesOf(FILE)));

        expect(first.job).toMatchObject({
          subject: { type: "import_file", id: begun.upload.id },
        });

        s.calls.length = 0;

        for (const _ of [1, 2]) {
          const { import: record, upload: again } = accepted(await askNext());

          expect(record.revision).toBe(first.import.revision);
          expect(again).toEqual({
            id: begun.upload.id,
            receivedBytes: FILE.length,
            finished: true,
          });
        }

        expect(s.calls).toEqual([]);

        const requests = await world.work.requests();

        expect(
          requests.filter(({ subject_type: type }) => type === "import_file"),
        ).toHaveLength(1);
        await expect(
          s.commands.startUpload(s.caller(), {
            ...request,
            fileType: "xlsx",
            sizeBytes: 50_000_001,
          }),
        ).resolves.toEqual(refused("excel_file_too_large"));
        await expect(viewOf(s, draft.id)).resolves.toMatchObject({
          revision: first.import.revision,
        });
      });

      it("keeps the file that was whole first when two are sent at once", async () => {
        const s = stage(world);
        const { draft, request, begun, place } = await begin(s, FILE);

        const second = accepted(
          await s.commands.startUpload(s.caller(), {
            ...request,
            operationId: randomUUID(),
          }),
        );

        expect(second.upload.id).not.toBe(begun.upload.id);
        accepted(await sendRest(s, place, bytesOf(FILE)));

        await expect(
          s.commands.nextPart(s.caller(), {
            importId: draft.id,
            uploadId: second.upload.id,
          }),
        ).resolves.toEqual(refused("changed_elsewhere"));
        await expect(fileOf(s, draft.id)).resolves.toMatchObject({
          id: begun.upload.id,
        });
        expect([...s.files.keys()]).toEqual([`${world.A}/${begun.upload.id}`]);
      });

      it("gives up an upload on Cancel, and changes nothing about a whole file", async () => {
        const s = stage(world);

        const { draft, request, place, askNext, openPlace } = await begin(
          s,
          FILE,
        );

        const { address } = await openPlace();

        expect(s.files.size).toBe(1);
        await expect(
          s.commands.cancelUpload(s.caller(), place),
        ).resolves.toMatchObject({ outcome: "recorded" });
        expect(s.files.size).toBe(1);
        await expect(s.put(address, bytesOf(FILE))).resolves.toBe(403);
        await expect(askNext()).resolves.toEqual(refused("changed_elsewhere"));
        await expect(
          s.commands.startUpload(s.caller(), request),
        ).resolves.toEqual(refused("changed_elsewhere"));

        const whole = accepted(await sendFile(s, target(draft), FILE));

        await expect(
          s.commands.cancelUpload(s.caller(), {
            importId: draft.id,
            uploadId: whole.upload.id,
          }),
        ).resolves.toEqual(refused("changed_elsewhere"));
        expect(s.files.size).toBe(2);
      });

      it("gives a place to nobody but the person who began the upload", async () => {
        const s = stage(world);
        const { place, askNext } = await begin(s, FILE);
        const other: Stage = { ...s, caller: () => s.caller(world.B) };

        s.calls.length = 0;
        await expect(askNext(other)).resolves.toEqual(
          refused("import_not_found"),
        );

        await s.handToColleague();
        await expect(askNext()).resolves.toEqual(refused("import_not_found"));
        await expect(
          s.commands.cancelUpload(s.caller(), place),
        ).resolves.toEqual(refused("import_not_found"));
        expect(s.calls).toEqual([]);
      });

      it("counts only the rows below the chosen header and accepts exactly the limit", async () => {
        const { s, publish } = smallFileStage(world);

        const sent = accepted(
          await upload(
            s,
            await start(s),
            `List,May\nFirst name,Last name\n${"Ana,Reyes\n".repeat(4)}`,
          ),
        );

        publish();
        await expect(confirmHeader(s, sent.import, 1)).resolves.toEqual({
          outcome: "refused",
          code: "rows_exceeded",
          maxRows: 4,
        });
        expect(
          (await viewOf(s, sent.import.id)).prepared?.mapping,
        ).toBeUndefined();
        saved(await confirmHeader(s, sent.import, 2));
        await expect(fileOf(s, sent.import.id)).resolves.toMatchObject({
          summary: { rows: 4 },
        });
      });

      it.each(["csv", "tsv", "txt", "xlsx"])(
        "refuses too many rows in %s under the saved limit without keeping a partial read",
        async (fileType) => {
          const { s, publish } = smallFileStage(world);

          const lines = [sheetNames, ...people(15)];

          const content =
            fileType === "xlsx"
              ? workbook({ sheets: [{ name: "People", rows: rowsOf(lines) }] })
              : lines
                  .map((line) => line.join(fileType === "tsv" ? "\t" : ","))
                  .join("\n");

          const sent = accepted(
            await sendFile(
              s,
              {
                ...target(await start(s)),
                fileName: `people.${fileType}`,
                fileType,
              },
              content,
            ),
          );

          publish();
          await readSentFile(s, sent);

          if (fileType === "txt") {
            await readWith(s, sent.import, ",");
          }

          const view = await viewOf(s, sent.import.id);
          expect(view.plan).toBeUndefined();
          expect(view.prepared?.mapping).toBeUndefined();
          expect(view.prepared?.file).toMatchObject({
            state: "stopped",
            otherSeparator: false,
            readAgain: false,
            summary: undefined,
            letters: undefined,
            advice: {
              happened: "This file has more than 4 rows below the header row.",
              nextStep:
                "Split the list into smaller files. Keep everyone in one household in the same file.",
            },
          });
          await expect(
            s.queries.readFileStart(s.caller(), {
              ...previewOf(sent.import),
              expectedRevision: view.revision,
            }),
          ).resolves.toMatchObject({
            outcome: "refused",
            code: "rows_exceeded",
          });
          await expect(confirmHeader(s, sent.import, 1)).resolves.toMatchObject(
            { outcome: "refused" },
          );
        },
      );

      it("shows the first rows of a file with a very wide header", async () => {
        const s = stage(world);
        const header = "Heading of a column,".repeat(5002);

        const { import: record } = accepted(
          await upload(s, await start(s), `${header}Last\nAna,Reyes\n`),
        );

        await expect(
          s.queries.readFileStart(s.caller(), previewOf(record)),
        ).resolves.toMatchObject({
          separator: ",",
          rows: [{ row: 1 }, { row: 2, cells: ["Ana", "Reyes"] }],
        });
      });

      it("takes a file without a byte, and says that it has no rows", async () => {
        const s = stage(world);
        const sent = accepted(await upload(s, await start(s), ""));

        await expect(fileOf(s, sent.import.id)).resolves.toMatchObject({
          state: "separator_needed",
          advice: { nextStep: "Choose what separates the values." },
        });
      });
    });

    describe("the File safety check", () => {
      it("waits for the verdict without reading a byte, and reads after it", async () => {
        const s = stage(world);
        const sent = await sendFile(s, target(await start(s)), FILE);
        const { id } = accepted(sent).import;
        const event = await queued(sent);

        s.say("checking");
        await expect(run(s.fileJob, event)).rejects.toThrow(
          "workflow_chunk_paused",
        );
        await expect(run(s.fileJob, event, LAST_ATTEMPT)).resolves.toEqual({
          outcome: "paused",
        });
        expect(s.calls).not.toContain("read");
        await expect(fileOf(s, id)).resolves.toMatchObject({
          state: "waiting",
          readAgain: false,
          summary: undefined,
          advice: {
            happened: "This file is waiting for the File safety check.",
            nextStep: "You can leave this page.",
          },
        });
        await expect(viewOf(s, id)).resolves.toMatchObject({
          status: { label: "Checking file" },
        });
        await expect(
          confirmHeader(s, accepted(sent).import, 1),
        ).resolves.toEqual(refused("file_being_checked"));

        s.say("clean");
        await expect(run(s.fileJob, event)).resolves.toMatchObject({
          outcome: "completed",
          result: { rows: 2 },
        });
        await expect(fileOf(s, id)).resolves.toMatchObject({ state: "read" });
      });

      it.each([
        [
          "infected",
          "file_infected",
          "The File safety check found something harmful in this file.",
        ],
        ["refused", "file_not_safe", "This file didn't pass our safety check."],
      ] as const)(
        "leaves an %s file unread and listed, with one next step",
        async (verdict, code, happened) => {
          const s = stage(world);
          s.permissions.grantLevel(world.personOf(world.A), "manage", {
            tenantId: world.A,
          });
          const sent = await sendFile(s, target(await start(s)), FILE);
          const { import: record } = accepted(sent);
          const event = await queued(sent);

          s.say(verdict);
          await expect(run(s.fileJob, event)).resolves.toEqual({
            outcome: "stopped",
            reason: code,
          });

          s.say("clean");
          await run(s.fileJob, event);

          expect(s.calls).not.toContain("read");
          await expect(viewOf(s, record.id)).resolves.toMatchObject({
            prepared: {
              fileName: "people of may.csv",
              file: {
                state: verdict,
                readAgain: false,
                summary: undefined,
                advice: { happened, nextStep: "Choose another file." },
              },
            },
          });
          await expect(confirmHeader(s, record, 1)).resolves.toEqual(
            refused(code),
          );
          await expect(
            s.queries.readFileStart(s.caller(), previewOf(record)),
          ).resolves.toEqual(refused(code));
          await expect(
            s.commands.readAgain(s.caller(), {
              readRevision: 1,
              ...target(record),
              uploadId: record.file?.id ?? "",
            }),
          ).resolves.toEqual(refused("changed_elsewhere"));
          expect(s.calls).not.toContain("read");

          const next = accepted(await upload(s, record));

          await expect(fileOf(s, record.id)).resolves.toMatchObject({
            id: next.upload.id,
            state: "read",
          });
        },
      );

      it.each([
        ["size", { sizeBytes: 3 }],
        ["digest", { digest: "b".repeat(64) }],
        ["generation", { generation: "another" }],
      ])("refuses a clean verdict about another %s", async (_, changes) => {
        const s = stage(world);
        const { verdict } = s.owners.custody;

        const { id, outcome } = await runs(s, {
          verdict: async (held) => ({ ...(await verdict(held)), ...changes }),
        });

        expect(outcome).toEqual({
          outcome: "stopped",
          reason: "file_not_safe",
        });
        expect(s.calls).not.toContain("read");
        await expect(fileOf(s, id)).resolves.toMatchObject({
          state: "refused",
        });
      });

      it.each([
        ["checking", "file_being_checked"],
        ["infected", "file_infected"],
        ["refused", "file_not_safe"],
      ] as const)(
        "opens a file that was read no more when its verdict is now %s",
        async (verdict, code) => {
          const s = stage(world);
          const { import: record } = accepted(await upload(s, await start(s)));

          s.say(verdict);
          s.calls.length = 0;

          await expect(confirmHeader(s, record, 1)).resolves.toEqual(
            refused(code),
          );
          await expect(
            s.queries.readFileStart(s.caller(), previewOf(record)),
          ).resolves.toEqual(refused(code));
          expect(s.calls).not.toContain("read");
        },
      );

      it.each([
        ["size", { sizeBytes: 3 }],
        ["digest", { digest: "b".repeat(64) }],
        ["generation", { generation: "another" }],
      ])(
        "opens a file that was read no more when a clean verdict is now about another %s",
        async (_, changes) => {
          const s = stage(world);
          const { import: record } = accepted(await upload(s, await start(s)));
          const { custody } = s.owners;

          const ports = {
            ...s.ports,
            owners: {
              ...s.owners,
              custody: {
                ...custody,
                verdict: async (
                  held: Parameters<typeof custody.verdict>[0],
                ) => ({
                  ...(await custody.verdict(held)),
                  ...changes,
                }),
              },
            },
          };

          s.calls.length = 0;
          await expect(
            confirmHeader(
              { ...s, commands: createImportCommands(ports) },
              record,
              1,
            ),
          ).resolves.toEqual(refused("file_not_safe"));
          await expect(
            createImportQueries(ports).readFileStart(
              s.caller(),
              previewOf(record),
            ),
          ).resolves.toEqual(refused("file_not_safe"));
          expect(s.calls).not.toContain("read");
        },
      );

      it("offers to read again when the check looks at the file once more before the read", async () => {
        const s = stage(world);
        const { verdict } = s.owners.custody;
        let questions = 0;

        const { id } = await runs(s, {
          verdict: async (held) => {
            questions += 1;

            return questions === 1
              ? await verdict(held)
              : { state: "checking" };
          },
        });

        expect(questions).toBe(2);
        expect(s.calls).not.toContain("read");
        await expect(fileOf(s, id)).resolves.toMatchObject({
          state: "stopped",
          readAgain: true,
          summary: undefined,
          advice: {
            happened: "The File safety check looked at this file again.",
            nextStep: "Read the file again.",
          },
        });
      });

      it.each([1, 2])(
        "makes no plan when read %i of the check gives other bytes",
        async (changedRead) => {
          const s = stage(world);
          const mapped = await toColumns(s, FILE, 1);

          const confirmed = saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(mapped),
              columns: MATCHES.slice(0, 3),
            }),
          );

          const { custody } = s.owners;
          let reads = 0;

          const planJob = createImportPlanJob({
            owners: {
              ...s.owners,
              custody: {
                ...custody,
                read: (held) => {
                  reads += 1;

                  return reads === changedRead
                    ? bodyOf(FILE.replace("Ana", "Eve"))
                    : custody.read(held);
                },
              },
            },
            access: s.ports.access,
            registry: REGISTRY,
          });

          await checkRows({ ...s, planJob }, target(confirmed));

          expect(reads).toBe(changedRead);
          await expect(viewOf(s, confirmed.id)).resolves.toMatchObject({
            plan: undefined,
            check: {
              state: "stopped",
              happened: OUTCOMES.file_not_safe.reason,
            },
          });
        },
      );

      it("records nothing it read from bytes that aren't the bytes of the file", async () => {
        const s = stage(world);

        for (const content of [
          FILE.replace("Ana", "Eve"),
          `${FILE}Di,Marsh,`,
          FILE.slice(0, -4),
        ]) {
          const { id } = await runs(s, { read: () => bodyOf(content) });

          await expect(fileOf(s, id)).resolves.toMatchObject({
            state: "stopped",
            summary: undefined,
            advice: { happened: "This file didn't pass our safety check." },
          });
        }
      });
    });

    describe("what the file holds", () => {
      const HARD = [
        "First name,Last name,Email,Note",
        'Ana,"Reyes ""Rey""",ana@example.org,"One line',
        'and another"',
        "😀Ben,Okoro,,=1+1",
        "Cy,+47,,-5",
        "Di,@home,,",
      ].join("\r\n");

      it.each([
        ["Unicode (UTF-8)", bytesOf(HARD)],
        ["Unicode (UTF-8)", bytesOf(`\uFEFF${HARD}`)],
        ["Unicode (UTF-16)", utf16(HARD, "le")],
        ["Unicode (UTF-16)", utf16(HARD, "be")],
      ])("shows the rows and columns of a file in %s", async (text, bytes) => {
        const s = stage(world);
        const sent = accepted(await upload(s, await start(s), bytes));

        await expect(fileOf(s, sent.import.id)).resolves.toEqual({
          id: sent.upload.id,
          readRevision: 1,
          state: "read",
          advice: undefined,
          otherSeparator: false,
          readAgain: false,
          separator: ",",
          sheets: [],
          sheet: undefined,
          summary: {
            rows: 5,
            columns: 4,
            sheet: "This type of file has one sheet.",
            text,
            formulas: undefined,
          },
          letters: undefined,
        });
      });

      it("keeps a formula, a quotation mark, a line break and an emoji as the text they are", async () => {
        const s = stage(world);
        const sent = accepted(await upload(s, await start(s), HARD));

        const mapped = saved(await confirmHeader(s, sent.import, 1));

        await expect(fileOf(s, sent.import.id)).resolves.toMatchObject({
          summary: { rows: 4, allRows: 5 },
        });

        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(mapped),
            columns: MATCHES,
          }),
        );

        await checkRows(s, target(confirmed));

        await expect(fileOf(s, sent.import.id)).resolves.toMatchObject({
          summary: { rows: 4, allRows: 5 },
        });

        const values = s.matched.map(({ values: given }) =>
          given.map(({ value }) => value),
        );

        expect(values).toEqual([
          ["Ana", 'Reyes "Rey"', "ana@example.org"],
          ["😀Ben", "Okoro"],
          ["Cy", "+47"],
          ["Di", "@home"],
        ]);
      });

      it("asks about letters it isn't sure of, and opens Columns after the answer", async () => {
        const s = stage(world);

        const sent = accepted(
          await upload(s, await start(s), windows1252(LETTERS_FILE)),
        );

        const { import: record } = sent;

        await expect(fileOf(s, record.id)).resolves.toMatchObject({
          state: "read",
          summary: {
            rows: 4,
            columns: 3,
            text: "Western European (Windows-1252)",
          },
          letters: { samples: LETTERS },
        });
        await expect(confirmHeader(s, record, 1)).resolves.toEqual(
          refused("letters_not_confirmed"),
        );

        const answer = {
          importId: record.id,
          uploadId: sent.upload.id,
        };

        for (const press of [1, 2]) {
          await expect(
            s.commands.confirmLetters(s.caller(), answer),
            `press ${press}`,
          ).resolves.toMatchObject({ outcome: "recorded" });
        }

        await expect(fileOf(s, record.id)).resolves.toMatchObject({
          summary: { text: "Western European (Windows-1252)" },
          letters: undefined,
        });

        await expect(
          s.queries.readFileStart(s.caller(), previewOf(record)),
        ).resolves.toMatchObject({
          rows: [{}, { cells: ["Zoë", "Müller", "zoe@example.org"] }, {}, {}],
        });

        const mapped = saved(await confirmHeader(s, record, 1));

        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(mapped),
            columns: MATCHES.slice(0, 3),
          }),
        );

        await checkRows(s, target(confirmed));
        expect(s.matched[0]?.values.map(({ value }) => value)).toEqual([
          "Zoë",
          "Müller",
          "zoe@example.org",
        ]);
      });

      it("takes no answer and no new read for a file that was replaced", async () => {
        const s = stage(world);

        const former = accepted(
          await upload(s, await start(s), windows1252(LETTERS_FILE)),
        );

        const { import: record, upload: current } = accepted(
          await upload(s, former.import, windows1252(LETTERS_FILE)),
        );

        const place = { importId: record.id, uploadId: former.upload.id };
        const before = await viewOf(s, record.id);

        expect(before.prepared?.file).toMatchObject({
          id: current.id,
          letters: { samples: LETTERS },
        });
        await expect(
          s.commands.confirmLetters(s.caller(), place),
        ).resolves.toEqual(refused("changed_elsewhere"));
        await expect(
          s.commands.readAgain(s.caller(), {
            readRevision: 1,
            ...target(record),
            uploadId: place.uploadId,
            separator: ";",
          }),
        ).resolves.toEqual(refused("changed_elsewhere"));
        await expect(viewOf(s, record.id)).resolves.toEqual(before);
      });

      it("finds uncertain letters that stand behind the first part of a long file", async () => {
        const s = stage(world);
        const content = windows1252(`${LONG_FILE}\nZoë,Müller,\n`);
        const sent = accepted(await upload(s, await start(s), content));

        await expect(fileOf(s, sent.import.id)).resolves.toMatchObject({
          summary: {
            rows: 60_002,
            columns: 3,
            text: "Western European (Windows-1252)",
          },
          letters: { samples: ["Zoë", "Müller"] },
        });
      });

      it("asks nothing about letters when the only uncertain ones are spaces", async () => {
        const s = stage(world);

        const content = windows1252(
          "First name,Last name,Note\nAna,Reyes,\u00A0\nBen,Okoro,New\u00A0York\n",
        );

        const sent = accepted(await upload(s, await start(s), content));

        await expect(fileOf(s, sent.import.id)).resolves.toMatchObject({
          state: "read",
          summary: { rows: 3, text: "Western European (Windows-1252)" },
          letters: undefined,
        });
        saved(await confirmHeader(s, sent.import, 1));
      });

      it("keeps the answer about the letters when the file is read again", async () => {
        const s = stage(world);

        const { import: record, upload: file } = accepted(
          await upload(s, await start(s), windows1252(LETTERS_FILE)),
        );

        const place = { importId: record.id, uploadId: file.id };
        await s.commands.confirmLetters(s.caller(), place);

        const again = await s.commands.readAgain(s.caller(), {
          readRevision: 1,
          ...place,
          operationId: randomUUID(),
          expectedRevision: record.revision,
          separator: ";",
        });

        await readSentFile(s, again);
        await expect(fileOf(s, record.id)).resolves.toMatchObject({
          state: "read",
          separator: ";",
          summary: { columns: 1, text: "Western European (Windows-1252)" },
          letters: undefined,
        });
      });

      it.each([
        [
          "text",
          { fileType: "txt" },
          "Ana,Reyes\nBen,Okoro",
          ",",
          ["Ben", "Okoro"],
        ],
        ["one column", {}, "Ana\nBen", ",", ["Ben"]],
        [
          "text in Windows-1252",
          { fileType: "txt" },
          windows1252("First name\tLast name\nZoë\tMüller"),
          "\t",
          ["Zoë", "Müller"],
        ],
        [
          "one column in Windows-1252",
          {},
          windows1252("Name\nZoë"),
          ",",
          ["Zoë"],
        ],
      ])(
        "asks what separates the values of a file with %s, shows its first rows, and reads it once for each answer",
        async (_, changes, content, separator, cells) => {
          const s = stage(world);
          const draft = await start(s);

          const sent = await sendFile(
            s,
            { ...target(draft), ...changes },
            content,
          );

          await readSentFile(s, sent);
          await expect(fileOf(s, draft.id)).resolves.toMatchObject({
            state: "separator_needed",
            readAgain: false,
            otherSeparator: true,
            advice: {
              happened:
                "We couldn't tell what separates the values in this file.",
              nextStep: "Choose what separates the values.",
            },
          });

          await expect(
            s.queries.readFileStart(
              s.caller(),
              previewOf(accepted(sent).import),
            ),
          ).resolves.toEqual({ separator: null, rows: [] });
          await expect(
            s.queries.readFileStart(s.caller(), {
              ...previewOf(accepted(sent).import),
              separator,
            }),
          ).resolves.toMatchObject({ separator, rows: [{}, { cells }] });

          const answer = {
            readRevision: 1,
            ...target(accepted(sent).import),
            uploadId: accepted(sent).upload.id,
            separator,
          };

          const asked = await s.commands.readAgain(s.caller(), answer);

          await expect(fileOf(s, draft.id)).resolves.toMatchObject({
            state: "reading",
            advice: { nextStep: "You can leave this page." },
          });
          await readSentFile(s, asked);
          s.calls.length = 0;
          const repeated = await s.commands.readAgain(s.caller(), answer);
          expect(repeated).toMatchObject({ outcome: "existing" });
          await readSentFile(s, repeated);
          expect(s.calls).not.toContain("read");
          await expect(fileOf(s, draft.id)).resolves.toMatchObject({
            state: "read",
            separator,
            summary: { rows: 2 },
          });
        },
      );

      it("takes a header row only for the separator the file was read with", async () => {
        const s = stage(world);
        const sent = accepted(await upload(s, await start(s), FILE));

        await expect(
          s.commands.confirmHeader(s.caller(), {
            ...target(sent.import),
            headerRow: 1,
            separator: ";",
          }),
        ).resolves.toEqual(refused("changed_elsewhere"));
      });

      it("counts the rows below the header row by its place, not by its number", async () => {
        const s = stage(world);

        const sent = accepted(
          await upload(
            s,
            await start(s),
            "\nFirst name,Last name,Email\nAna,Reyes,ana@example.org\n",
          ),
        );

        saved(await confirmHeader(s, sent.import, 2));
        await expect(fileOf(s, sent.import.id)).resolves.toMatchObject({
          summary: { rows: 1, allRows: 2 },
        });
      });

      it("knows a column whose only value stands above the header row as empty", async () => {
        const s = stage(world);
        const content = `Export,,of May\n${FILE.replace("Email", "Email,Extra").replace("org", "org,")}`;
        const sent = accepted(await upload(s, await start(s), content));
        saved(await confirmHeader(s, sent.import, 2));

        await expect(viewOf(s, sent.import.id)).resolves.toMatchObject({
          prepared: {
            mapping: {
              columns: [
                { header: "First name", empty: false },
                { header: "Last name", empty: false },
                { header: "Email", empty: false },
                { header: "Extra", empty: true },
              ],
            },
          },
        });
      });

      it.each([
        [
          "text that nobody can read",
          "A\u0000,B\nC,D",
          "We couldn't read the text in this file.",
          "Save the file again as CSV UTF-8.",
          false,
        ],
        [
          "a row that is too large",
          `a,b\n${"x,".repeat(16_000)}\n${"y".repeat(90_000)},${`${"z".repeat(90_000)},`.repeat(12)}`,
          "This file has too many rows or columns, or one value or row is too long.",
          "Choose another separator, or look for a quotation mark that never closes.",
          true,
        ],
        [
          "a quotation mark that never closes",
          `First name,Last name\nAna,"Reyes\n${"Ben,Okoro\n".repeat(12_000)}`,
          "This file has too many rows or columns, or one value or row is too long.",
          "Choose another separator, or look for a quotation mark that never closes.",
          true,
        ],
      ])(
        "says what happened with %s, and makes no plan",
        async (_, content, happened, nextStep, otherSeparator) => {
          const s = stage(world);
          const sent = accepted(await upload(s, await start(s), content));

          await expect(viewOf(s, sent.import.id)).resolves.toMatchObject({
            plan: undefined,
            prepared: {
              file: {
                state: "stopped",
                readAgain: false,
                otherSeparator,
                summary: undefined,
                advice: { happened, nextStep },
              },
            },
          });
          await expect(confirmHeader(s, sent.import, 1)).resolves.toMatchObject(
            { outcome: "refused" },
          );
        },
      );
    });

    describe("the columns that the background read found", () => {
      const CARD = "4111111111111111";

      const long = (last: string) =>
        `First name,Last name,Email,Order\n${"Ana,Reyes,ana@example.org,A-1\n".repeat(6000)}${last}`;

      it("are taken for the row that names them, without another read of the file", async () => {
        const s = stage(world);
        const content = long(`Ben,Okoro,,${CARD}\n`);
        const sent = accepted(await upload(s, await start(s), content));

        expect(content.length).toBeGreaterThan(2 * 65_536);
        s.calls.length = 0;
        saved(await confirmHeader(s, sent.import, 1));
        expect(s.calls).toEqual(["verdict"]);

        await expect(viewOf(s, sent.import.id)).resolves.toMatchObject({
          prepared: {
            mapping: {
              columns: [
                { header: "First name", proposed: "first_name" },
                {},
                {},
                {
                  header: "Order",
                  doubt: {
                    happened:
                      "Row 6,002 holds a value that looks like a card number.",
                  },
                },
              ],
            },
          },
        });
      });

      it("never count as nothing found when the read has judged none", async () => {
        const s = stage(world);
        const sent = accepted(await upload(s, await start(s), FILE));

        const unjudged = {
          ...s.caller(),
          client: clientOf(
            async (caller, name, args) =>
              name === "read_data_import_header"
                ? {
                    data: {
                      outcome: "found",
                      tenant_id: world.A,
                      judged: false,
                      header: null,
                    },
                  }
                : await world.backend(caller, name, args),
            { staffOf: world.A },
          ),
        };

        await expect(
          s.commands.confirmHeader(unjudged, {
            ...target(sent.import),
            headerRow: 1,
            separator: ",",
          }),
        ).resolves.toEqual(refused("unexpected_failure"));
        await expect(viewOf(s, sent.import.id)).resolves.toMatchObject({
          prepared: { mapping: undefined },
        });
      });

      describe("under a heading that Core hides", () => {
        const HIDDEN = "CLASS  OF 2025";
        const NAMES = `First name,Last name,Email,${HIDDEN},SSN`;
        const ROWS = "\nAna,Reyes,ana@example.org,North,";

        const offered = async (content: string) => {
          const s = stage(world);
          s.offer([
            ...PEOPLE_FIELDS,
            {
              key: "class_year",
              label: "Class of 2025",
              cardinality: "single",
              kind: "text",
              required: false,
            },
          ]);

          const sent = accepted(await upload(s, await start(s), content));
          s.calls.length = 0;

          return { s, sent };
        };

        const rewritten = (s: Stage, from: string, to: string) => {
          for (const file of s.files.values()) {
            file.bytes = bytesOf(
              new TextDecoder().decode(file.bytes).replace(from, to),
            );
          }
        };

        it("find their field by the real name, which is kept nowhere", async () => {
          const { s, sent } = await offered(
            `Export,of,May,,\n${NAMES}${ROWS.repeat(20_000)}`,
          );

          const named = saved(await confirmHeader(s, sent.import, 2));

          expect(s.calls).toEqual(["verdict", "read"]);

          const view = await viewOf(s, sent.import.id);

          expect(view).toMatchObject({
            prepared: {
              mapping: {
                columns: [
                  { header: "First name", proposed: "first_name" },
                  {},
                  {},
                  { header: "Column 4", proposed: "class_year" },
                  { proposed: null },
                ],
              },
            },
          });

          const reviewed = await s.commands.confirmColumns(s.caller(), {
            ...target(named),
            columns: [
              ...MATCHES.slice(0, 3),
              { column: 4, field: "class_year" },
              { column: 5, field: null, reason: "not_needed" },
            ],
          });

          expect(saved(reviewed).revision).toBe(named.revision + 1);

          const kept = JSON.stringify([
            named,
            view,
            reviewed,
            await world.recorded(),
            await world.work.requests(),
          ]);

          expect(kept).toContain("Column 4");
          expect(kept).not.toContain(HIDDEN);
        });

        it("read nothing again when no heading of the chosen row is hidden", async () => {
          const { s, sent } = await offered(
            "First name,Last name,,Order 7\nAna,Reyes,,x\nBen,Okoro,,y",
          );

          saved(await confirmHeader(s, sent.import, 1));
          expect(s.calls).toEqual(["verdict"]);
        });

        it.each([
          ["another number of columns", 20_000, `${HIDDEN},`, "CLASS,OF 2025,"],
          ["other bytes", 1, "Reyes", "Okoro"],
        ])(
          "are taken from no file with %s than the one that was read",
          async (_, count, from, to) => {
            const { s, sent } = await offered(`${NAMES}${ROWS.repeat(count)}`);

            rewritten(s, from, to);

            await expect(confirmHeader(s, sent.import, 1)).resolves.toEqual(
              refused("file_not_safe"),
            );
            await expect(viewOf(s, sent.import.id)).resolves.toMatchObject({
              prepared: { mapping: undefined },
            });
          },
        );

        it("are taken from no file that custody holds in another generation", async () => {
          const { s, sent } = await offered(`${NAMES}${ROWS}`);

          for (const file of s.files.values()) {
            file.sealed &&= {
              ...file.sealed,
              generation: "another",
            };
          }

          await expect(confirmHeader(s, sent.import, 1)).resolves.toEqual(
            refused("file_not_safe"),
          );
          expect(s.calls).toEqual(["verdict"]);
        });
      });

      it("are looked for in the first ten rows only", async () => {
        const s = stage(world);
        const content = `${"Note,\n".repeat(10)}${FILE}`;
        const sent = accepted(await upload(s, await start(s), content));

        await expect(confirmHeader(s, sent.import, 11)).resolves.toEqual(
          refused("header_row_not_usable"),
        );
      });
    });

    describe("a file that is gone", () => {
      it("stops every step before Confirm with a sentence about the file", async () => {
        const s = stage(world);
        const reviewed = await toReview(s);

        s.files.clear();

        for (const step of [
          confirmHeader(s, reviewed),
          s.commands.buildPlan(s.caller(), target(reviewed)),
          pressConfirm(s, reviewed.id, { planRevision: 1 }),
          s.queries.readFileStart(s.caller(), previewOf(reviewed)),
        ]) {
          await expect(step).resolves.toEqual(refused("file_not_safe"));
        }
      });

      it.each(["deleted", "infected"])(
        "changes nothing about a confirmed import when it is %s",
        async (fate) => {
          const s = await confirmedImport(world);

          if (fate === "deleted") {
            s.files.clear();
          } else {
            s.say("infected");
          }

          s.calls.length = 0;
          await s.start();
          await s.drain();

          expect(s.calls).toEqual([]);
          await expect(s.view()).resolves.toMatchObject({
            status: { code: "done" },
          });
          expect(
            (await world.outcomes(s.id)).map(({ outcome }) => outcome),
          ).toEqual(["added", "added", "added"]);
        },
      );
    });

    describe("a read with another separator", () => {
      const confirmPlan = async (s: Stage, importId: string) =>
        await pressConfirm(s, importId, { planRevision: 1 });

      it("takes the columns and the plan with it, so nobody confirms rows of the former read", async () => {
        const s = stage(world);
        const before = await toReview(s);
        const asked = saved(await readWith(s, before, ";"));

        expect(asked.revision).toBe(before.revision + 1);
        await expect(fileOf(s, before.id)).resolves.toMatchObject({
          state: "read",
          separator: ";",
        });
        await expect(viewOf(s, before.id)).resolves.toMatchObject({
          status: { code: "checking_file" },
          plan: undefined,
          prepared: { mapping: undefined },
        });
        await expect(confirmPlan(s, before.id)).resolves.toEqual(
          refused("changed_elsewhere"),
        );
        await expect(
          s.commands.buildPlan(s.caller(), target(asked)),
        ).resolves.toEqual(refused("columns_not_confirmed"));
      });

      it("lets no columns of the former read be saved after a colleague asked for it", async () => {
        const s = stage(world);
        const mapped = await toColumns(s);
        const columns = { ...target(mapped), columns: MATCHES };

        const asked = await s.commands.readAgain(s.caller(), {
          readRevision: 1,
          ...target(mapped),
          uploadId: mapped.file?.id ?? "",
          separator: ";",
        });

        await expect(
          s.commands.confirmColumns(s.caller(), columns),
        ).resolves.toEqual(refused("changed_elsewhere"));
        await readSentFile(s, asked);
        await expect(
          s.commands.confirmColumns(s.caller(), {
            ...target(saved(asked)),
            columns: MATCHES,
          }),
        ).resolves.toEqual(refused("changed_elsewhere"));
      });

      it("leaves both for the same separator, and starts nothing until the file is read", async () => {
        const s = stage(world);
        const before = await toReview(s);

        const asked = await s.commands.readAgain(s.caller(), {
          readRevision: 1,
          ...target(before),
          uploadId: before.file?.id ?? "",
        });

        expect(saved(asked).revision).toBe(before.revision);
        await expect(confirmPlan(s, before.id)).resolves.toEqual(
          refused("file_being_checked"),
        );
        await expect(
          s.commands.buildPlan(s.caller(), target(before)),
        ).resolves.toEqual(refused("file_being_checked"));
        await readSentFile(s, asked);
        await expect(confirmPlan(s, before.id)).resolves.toMatchObject({
          outcome: "recorded",
        });
      });

      it("starts nothing with a file whose new read stopped", async () => {
        const s = stage(world);
        const before = await toReview(s);

        const asked = await s.commands.readAgain(s.caller(), {
          readRevision: 1,
          ...target(before),
          uploadId: before.file?.id ?? "",
        });

        await change(world, world.A, "people_import", false);
        await run(s.fileJob, await queued(asked));
        await turnOn(world);
        await expect(confirmPlan(s, before.id)).resolves.toEqual(
          refused("not_switched_on"),
        );
      });

      it("keeps a newer completed read when a lost reply is retried", async () => {
        const s = stage(world);
        const sent = await sendFile(s, target(await start(s)), FILE);
        const { import: record, upload: file, job } = accepted(sent);

        if (!job) {
          throw new Error("No request");
        }

        await world.work.setRequest(job.dispatchRequestId, {
          status: "dead_letter",
        });
        const first = { ...target(record), uploadId: file.id, readRevision: 1 };

        const second = {
          ...target(record),
          uploadId: file.id,
          readRevision: 1,
        };

        const asked = await s.commands.readAgain(s.caller(), first);
        expect(asked.outcome).toBe("recorded");
        await expect(
          s.commands.readAgain(s.caller(), first),
        ).resolves.toMatchObject({ outcome: "existing" });
        await readSentFile(s, asked);
        const current = await fileOf(s, record.id);

        const latest = await s.commands.readAgain(s.caller(), {
          ...target(record),
          uploadId: file.id,
          readRevision: current.readRevision,
        });

        await readSentFile(s, latest);
        const before = await world.work.requests();
        await expect(s.commands.readAgain(s.caller(), first)).resolves.toEqual(
          refused("changed_elsewhere"),
        );
        await expect(s.commands.readAgain(s.caller(), second)).resolves.toEqual(
          refused("changed_elsewhere"),
        );
        await expect(world.work.requests()).resolves.toHaveLength(
          before.length,
        );
        await expect(fileOf(s, record.id)).resolves.toMatchObject({
          state: "read",
          summary: { rows: 2 },
        });
      });

      it("is refused for a page that is behind, and answers a repeated request first", async () => {
        const s = stage(world);

        const { import: record, upload: file } = accepted(
          await upload(s, await start(s), FILE),
        );

        const request = {
          readRevision: 1,
          ...target(record),
          uploadId: file.id,
          separator: ";",
        };

        const asked = saved(await s.commands.readAgain(s.caller(), request));
        const recorded = await world.recorded();

        await expect(
          s.commands.readAgain(s.caller(), request),
        ).resolves.toMatchObject({
          outcome: "existing",
          import: { revision: asked.revision },
        });
        await expect(
          s.commands.readAgain(s.caller(), {
            readRevision: 1,
            ...target(record),
            uploadId: file.id,
            separator: "\t",
          }),
        ).resolves.toEqual(refused("changed_elsewhere"));
        await expect(world.recorded()).resolves.toEqual(recorded);
      });
    });

    describe("the read in the background", () => {
      it("reads for the person who sent the file, and goes on for a colleague who asks again", async () => {
        const s = stage(world);
        const sent = await sendFile(s, target(await start(s)), FILE);
        const { import: record, upload: file } = accepted(sent);
        const event = await queued(sent);

        await s.handToColleague();
        s.take("imports.prepare");
        await expect(run(s.fileJob, event)).resolves.toMatchObject({
          outcome: "stopped",
          reason: "authority_lost",
        });
        expect(s.calls).not.toContain("read");

        const { commands, queries, ports } = stage(world);
        const view = await queries.readImport(s.caller(), record.id);

        expect(view).toMatchObject({
          prepared: {
            file: {
              state: "stopped",
              readAgain: true,
              advice: {
                happened:
                  "The person who asked us to read this file no longer has permission.",
                nextStep: "Read the file again.",
              },
            },
          },
        });

        const asked = await commands.readAgain(s.caller(), {
          readRevision: 1,
          ...target(record),
          uploadId: file.id,
        });

        expect(asked).toMatchObject({
          job: { facts: { actorId: world.personOf(world.A) } },
        });

        const job = createImportFileJob({
          owners: s.owners,
          access: ports.access,
          registry: REGISTRY,
        });

        await expect(run(job, await queued(asked))).resolves.toMatchObject({
          outcome: "completed",
          result: { rows: 2 },
        });
      });

      it("ends without effect when another file replaced this one", async () => {
        const s = stage(world);
        const sent = await sendFile(s, target(await start(s)), FILE);
        const { import: record } = accepted(sent);
        const event = await queued(sent);
        const next = accepted(await upload(s, record));

        s.calls.length = 0;
        await expect(run(s.fileJob, event)).resolves.toMatchObject({
          outcome: "stopped",
          reason: "changed_elsewhere",
        });
        expect(s.calls).toEqual([]);
        await expect(fileOf(s, record.id)).resolves.toMatchObject({
          id: next.upload.id,
          state: "read",
        });
      });

      it.each(["live", "expired", "replaced"])(
        "stops only its own read when the recovery scan hands it to a worker and its lease is %s",
        async (lease) => {
          const s = stage(world);
          const sent = await sendFile(s, target(await start(s)), FILE);
          const asked = await queued(sent);
          s.say("checking");

          for (let attempt = 0; attempt < LAST_ATTEMPT; attempt += 1) {
            await expect(run(s.fileJob, asked, attempt)).rejects.toThrow(
              "workflow_chunk_paused",
            );
          }

          await expect(run(s.fileJob, asked, LAST_ATTEMPT)).resolves.toEqual({
            outcome: "paused",
          });
          await recoverImport(world, asked.box);
          const event = asked.box.events.at(-1);

          if (!event || event === asked.event) {
            throw new Error("No recovery event");
          }

          expect(event.data.context).toMatchObject({
            fence: expect.any(Number),
          });

          if (lease === "expired") {
            await world.work.expireLeases();
          }

          if (lease === "replaced") {
            await recoverImport(world, asked.box);
          }

          await change(world, world.A, "people_import", false);
          await expect(
            run(s.fileJob, { box: asked.box, event }),
          ).resolves.toEqual({
            outcome: "stopped",
            reason: "not_switched_on",
          });

          if (lease === "replaced") {
            const next = asked.box.events.at(-1);

            if (!next || next === event) {
              throw new Error("No second recovery event");
            }

            await change(world, world.A, "people_import", true);
            s.say("clean");
            await expect(
              run(s.fileJob, { box: asked.box, event: next }),
            ).resolves.toMatchObject({ outcome: "completed" });
            await expect(
              fileOf(s, accepted(sent).import.id),
            ).resolves.toMatchObject({
              state: "read",
            });

            return;
          }

          await expect(
            fileOf(s, accepted(sent).import.id),
          ).resolves.toMatchObject({
            state: "stopped",
            advice: {
              happened:
                "People import was switched off before we had read your file.",
            },
          });
        },
      );

      it("stops when People import is switched off, and offers to read again", async () => {
        const s = stage(world);
        const sent = await sendFile(s, target(await start(s)), FILE);

        await change(world, world.A, "people_import", false);
        await expect(run(s.fileJob, await queued(sent))).resolves.toEqual({
          outcome: "stopped",
          reason: "not_switched_on",
        });
        expect(s.calls).not.toContain("read");
        await expect(
          fileOf(s, accepted(sent).import.id),
        ).resolves.toMatchObject({
          state: "stopped",
          readAgain: true,
          advice: {
            happened:
              "People import was switched off before we had read your file.",
            nextStep: "Ask Asym about switching this on.",
          },
        });
      });

      it("reads nothing for a person whose assignment ended, and reads for a colleague who asks again", async () => {
        const s = stage(world);
        const sent = await sendFile(s, target(await start(s)), FILE);
        const { id } = accepted(sent).import;
        s.calls.length = 0;
        await world.endAssignment(world.A);

        await expect(run(s.fileJob, await queued(sent))).resolves.toMatchObject(
          { outcome: "stopped", reason: "authority_lost" },
        );
        expect(s.calls).toEqual([]);

        await s.handToColleague();
        await expect(fileOf(s, id)).resolves.toMatchObject({
          state: "stopped",
          readAgain: true,
          summary: undefined,
          advice: {
            happened:
              "The person who asked us to read this file no longer has permission.",
            nextStep: "Read the file again.",
          },
        });
        await readWith(s, accepted(sent).import);
        await expect(fileOf(s, id)).resolves.toMatchObject({
          state: "read",
          summary: { rows: 2 },
        });
      });

      it.each(["record_import_file_verdict", "finish_import_file_read"])(
        "stores nothing when the assignment ends just before %s",
        async (entry) => {
          const s = stage(world);
          const sent = await sendFile(s, target(await start(s)), FILE);
          const { box, event } = await queued(sent);

          const work: World["work"] = {
            ...world.work,
            rpc: async (name, args) => {
              if (name === entry) {
                await world.endAssignment(world.A);
              }

              return await world.work.rpc(name, args);
            },
          };

          await deliver(work, s.fileJob, box, event);
          await s.handToColleague();
          await expect(
            fileOf(s, accepted(sent).import.id),
          ).resolves.toMatchObject({
            state: "stopped",
            readAgain: true,
            summary: undefined,
          });
          expect(s.calls.includes("read")).toBe(
            entry === "finish_import_file_read",
          );
        },
      );

      it("reads a delivered event once, and a failed read again", async () => {
        const s = stage(world);
        const sent = await sendFile(s, target(await start(s)), FILE);
        const event = await queued(sent);

        const failing = readingJob(s, {
          read: () => broken(bytesOf(FILE.slice(0, 30))),
        });

        await expect(run(failing, event)).rejects.toThrow("unexpected_failure");
        await expect(
          fileOf(s, accepted(sent).import.id),
        ).resolves.toMatchObject({ state: "reading" });

        await world.work.expireLeases();
        await expect(run(s.fileJob, event)).resolves.toMatchObject({
          outcome: "completed",
          replayed: false,
        });
        s.calls.length = 0;
        await expect(run(s.fileJob, event)).resolves.toMatchObject({
          outcome: "stopped",
        });
        expect(s.calls).not.toContain("read");
      });

      it("leaves the file of a confirmed import alone", async () => {
        const s = stage(world);
        const { id } = await toReview(s);

        const running = saved(await pressConfirm(s, id, { planRevision: 1 }));

        const before = await fileOf(s, id);
        const place = { importId: id, uploadId: running.file?.id ?? "" };

        for (const answer of [
          await sendFile(s, target(running), FILE),
          await s.commands.readAgain(s.caller(), {
            readRevision: 1,
            ...target(running),
            uploadId: place.uploadId,
          }),
          await s.commands.confirmLetters(s.caller(), place),
          await s.commands.cancelUpload(s.caller(), place),
        ]) {
          expect(answer).toEqual(refused("changed_elsewhere"));
        }

        await expect(fileOf(s, id)).resolves.toEqual(before);
      });

      it.each([
        ["failed", 9, true],
        ["processing", 1, true],
        ["failed", 10, false],
        ["dispatched", 1, true],
      ] as const)(
        "shows whether a %s request with %i attempts will still run",
        async (status, dispatch_attempts, open) => {
          const s = stage(world);
          const sent = await sendFile(s, target(await start(s)), FILE);
          const { import: record, job } = accepted(sent);

          if (!job) {
            throw new Error("No request");
          }

          await world.work.setRequest(job.dispatchRequestId, {
            status,
            dispatch_attempts,
          });

          if (status === "dispatched") {
            await world.work.setDeadline(job.dispatchRequestId, -60);
          }

          await expect(fileOf(s, record.id)).resolves.toMatchObject({
            state: open ? "waiting" : "stopped",
            readAgain: !open,
          });
        },
      );

      it("offers to read a file again when nobody reads it", async () => {
        const s = stage(world);
        const sent = await sendFile(s, target(await start(s)), FILE);
        const { import: record, upload: file } = accepted(sent);

        const request = await world.work
          .requests()
          .then((requests) =>
            z
              .object({ id: z.string() })
              .parse(requests.find(({ subject_id: id }) => id === file.id)),
          );

        await world.work.setRequest(request.id, { status: "dead_letter" });
        await expect(fileOf(s, record.id)).resolves.toMatchObject({
          state: "stopped",
          readAgain: true,
          advice: {
            happened: "We stopped before the File safety check was finished.",
          },
        });
      });

      it("renews its lease while it reads", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });

        try {
          const s = stage(world);
          const { read } = s.owners.custody;
          const renewed = vi.spyOn(world.work, "rpc");

          const { outcome } = await runs(s, {
            read: (held) =>
              (async function* slowly() {
                for await (const part of read(held)) {
                  vi.setSystemTime(Date.now() + 70_000);
                  yield part;
                }
              })(),
          });

          expect(outcome).toMatchObject({ outcome: "completed" });
          expect(renewed.mock.calls.map(([name]) => name)).toContain(
            "renew_workflow_chunk",
          );
        } finally {
          vi.useRealTimers();
        }
      });

      it("says no word of the file in a payload, a log, a trace or an error", async () => {
        const s = stage(world);
        const telemetry = recordedTelemetry();
        const draft = await start(s);

        const sent = await sendFile(
          s,
          { ...target(draft), fileName: "Familie Müller.csv" },
          FILE,
        );

        const event = await queued(sent);

        const job = readingJob(
          s,
          {
            read: () => {
              throw new Error("Familie Müller.csv: Ana Reyes at /bucket/file");
            },
          },
          telemetry,
        );

        const failure = await run(job, event)
          .then(() => "")
          .catch((error: unknown) =>
            error instanceof Error ? `${error.stack}` : "",
          );

        const said = [
          failure,
          telemetry.written(),
          JSON.stringify(event.event),
          JSON.stringify(await world.work.requests()),
        ].join("\n");

        expect(failure).toContain("unexpected_failure");

        for (const word of ["Müller", "Reyes", "ana@", "/bucket", "csv"]) {
          expect(said).not.toContain(word);
        }
      });
    });
  });
}
