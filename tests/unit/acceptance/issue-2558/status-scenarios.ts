import { beforeEach, describe, expect, it } from "vitest";

import { createImportsList } from "../../../../packages/api/src/admin/imports-migration/import-list";
import { wantedIn } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import { STATUS_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import { change } from "../issue-2552/harness";
import {
  FILE,
  MATCHES,
  previewOf,
  readImport,
  readSentFile,
  readWith,
  saved,
  sendFile,
  stage,
  start,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
  upload,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { smallFileStage } from "./file-scenarios";

const TOO_LONG = "Ana,Reyes\n".repeat(16);

const DRAFT = "draft";
const CHECKING = "checking_file";

export function describeFileStatus(
  title: string,
  makeWorld: () => Promise<World> | World,
  { lists }: { readonly lists: boolean },
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
    });

    const listed = async (s: Stage, importId: string, status: string) => {
      const answer = await createImportsList(s.ports).read(
        s.caller(),
        wantedIn(new URLSearchParams({ status })),
      );

      if ("outcome" in answer) {
        throw new Error(answer.code);
      }

      return answer.imports.find(({ id }) => id === importId)?.status;
    };

    const shown = async (s: Stage, importId: string) => {
      const view = await s.queries.readImport(s.caller(), importId);

      if (view.outcome === "refused") {
        throw new Error(view.code);
      }

      const { status, prepared } = view;
      expect(status.label).toBe(STATUS_WORDS[status.code]);
      await expect(
        s.queries.readStatus(s.caller(), importId),
      ).resolves.toMatchObject({
        status,
      });

      if (lists) {
        await expect(listed(s, importId, status.code)).resolves.toEqual(status);
      }

      return [status.code, prepared?.file?.state];
    };

    const sendOne = async (s: Stage) => {
      const sent = await sendFile(s, target(await start(s)), FILE);

      if (sent.outcome === "refused" || sent.job === undefined) {
        throw new Error("No job was asked for");
      }

      return { sent, record: sent.import, request: sent.job.dispatchRequestId };
    };

    it("goes back to Draft when the file has too many rows, and takes another file", async () => {
      const { s } = smallFileStage(world);
      const sent = saved(await upload(s, await start(s), TOO_LONG));

      await expect(shown(s, sent.id)).resolves.toEqual([DRAFT, "stopped"]);

      const other = saved(await upload(s, sent, FILE));

      await expect(shown(s, other.id)).resolves.toEqual([CHECKING, "read"]);
    });

    it("goes back to Draft when a reviewed import gets a file that can't be read", async () => {
      const s = stage(world);
      const before = await toReview(s);

      await expect(shown(s, before.id)).resolves.toEqual([
        "ready_to_review",
        "read",
      ]);
      s.say("infected");
      const { status } = saved(await upload(s, before));

      expect(status).toBe("ready_to_review");
      await expect(shown(s, before.id)).resolves.toEqual([DRAFT, "infected"]);
    });

    it.each(["infected", "refused"] as const)(
      "goes back to Draft when the File safety check finds a file %s",
      async (verdict) => {
        const s = stage(world);
        s.say(verdict);
        const sent = saved(await upload(s, await start(s)));

        await expect(shown(s, sent.id)).resolves.toEqual([DRAFT, verdict]);
      },
    );

    it("goes back to Draft while the person has to choose a separator", async () => {
      const s = stage(world);
      const sent = saved(await upload(s, await start(s), "Ana\nBen\n"));

      await expect(shown(s, sent.id)).resolves.toEqual([
        DRAFT,
        "separator_needed",
      ]);
      await readWith(s, sent, ",");
      await expect(shown(s, sent.id)).resolves.toEqual([CHECKING, "read"]);
    });

    it("shows every reader the same status, and the file only to a person who may prepare", async () => {
      const { s } = smallFileStage(world);
      const sent = saved(await upload(s, await start(s), TOO_LONG));
      s.take("imports.prepare");

      await expect(shown(s, sent.id)).resolves.toEqual([DRAFT, undefined]);
    });

    it("stays at Checking file while the file waits and while it is read", async () => {
      const s = stage(world);
      const { sent, record } = await sendOne(s);
      const { custody } = s.owners;
      const { read } = custody;
      let during: unknown;

      await expect(shown(s, record.id)).resolves.toEqual([CHECKING, "waiting"]);

      Object.assign(custody, {
        read: (held: Parameters<typeof read>[0]) =>
          (async function* watched() {
            during ??= await shown(s, record.id);
            yield* read(held);
          })(),
      });
      await readSentFile(s, sent);

      expect(during).toEqual([CHECKING, "reading"]);
      await expect(shown(s, record.id)).resolves.toEqual([CHECKING, "read"]);
    });

    it.each([
      ["is given up", { status: "dead_letter" }, DRAFT],
      ["failed for good", { status: "failed", dispatch_attempts: 10 }, DRAFT],
      [
        "will be tried again",
        { status: "failed", dispatch_attempts: 9 },
        CHECKING,
      ],
      ["was just handed over", { status: "dispatched" }, CHECKING],
    ] as const)(
      "tells a read that %s from one that can still go on",
      async (_name, request, code) => {
        const s = stage(world);
        const { record, request: id } = await sendOne(s);
        await world.work.setRequest(id, request);

        const [status] = await shown(s, record.id);
        expect(status).toBe(code);
      },
    );

    it("stays at Checking file once the file is read, whatever happens to the job", async () => {
      const s = stage(world);
      const { sent, record, request } = await sendOne(s);
      await readSentFile(s, sent);
      await world.work.setRequest(request, { status: "dead_letter" });

      await expect(shown(s, record.id)).resolves.toEqual([CHECKING, "read"]);
    });

    it("keeps the status of a checked plan and of a running check when a new read stops", async () => {
      const s = stage(world);

      const stopRead = async (importId: string) => {
        const record = await readImport(s, importId);

        const asked = await s.commands.readAgain(s.caller(), {
          readRevision: 1,
          ...target(record),
          uploadId: previewOf(record).fileId,
        });

        await change(world, world.A, "people_import", false);
        await readSentFile(s, asked);
        await turnOn(world);
      };

      const checked = await toReview(s);
      await stopRead(checked.id);
      await expect(shown(s, checked.id)).resolves.toEqual([
        "ready_to_review",
        "stopped",
      ]);

      const columns = saved(
        await s.commands.confirmColumns(s.caller(), {
          ...target(await toColumns(s)),
          columns: MATCHES,
        }),
      );

      await startCheck(s, target(columns));
      await stopRead(columns.id);
      await expect(shown(s, columns.id)).resolves.toEqual([
        CHECKING,
        "stopped",
      ]);
    });

    it("never pairs Draft with a file that a colleague has just asked to read again", async () => {
      const s = stage(world);
      const { sent, record } = await sendOne(s);
      await change(world, world.A, "people_import", false);
      await readSentFile(s, sent);
      await turnOn(world);
      await expect(shown(s, record.id)).resolves.toEqual([DRAFT, "stopped"]);

      const caller = s.caller();
      let isAsked = false;

      const between = {
        ...caller,
        client: {
          ...caller.client,
          rpc: async (...call: Parameters<typeof caller.client.rpc>) => {
            const answer = await caller.client.rpc(...call);

            if (call[0] === "read_data_import" && !isAsked) {
              isAsked = true;
              await s.commands.readAgain(s.caller(), {
                readRevision: 1,
                ...target(record),
                uploadId: previewOf(record).fileId,
              });
            }

            return answer;
          },
        },
      };

      await expect(
        s.queries.readImport(between, record.id),
      ).resolves.toMatchObject({
        status: { code: CHECKING },
        prepared: { file: { state: "waiting" } },
      });
    });
  });
}
