import type { Client } from "pg";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { holding, holdOf } from "../issue-2555/hold-world";
import { storageDouble } from "../issue-2555/storage-double";
import {
  sweeping,
  editing,
  logOf,
  runsOf,
  finishedImport,
} from "../issue-2555/sweep-world";
import {
  stage,
  start,
  turnOn,
  target,
  sendFile,
  upload,
  saved,
} from "../issue-2557/harness";
import { confirmedImport, peopleFile } from "../issue-2557/job-scenarios";
import { realWorld } from "../issue-2557/real-world";
import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";

export function describeUploadRetention(db: Client) {
  describe("files in custody", () => {
    beforeEach(async () => {
      await db.query("begin");
    });
    afterEach(async () => {
      await db.query("rollback");
    });

    const setup = async (sizeBytes = 12) => {
      const world = await realWorld(db);
      await turnOn(world);
      const s = stage(world);
      const storage = storageDouble();
      const sweeps = sweeping(db, world, storage.storage);
      const holds = holding(db, world, sweeps, storage.storage);
      const draft = await start(s);
      const a = saved(await upload(s, draft, "Name,Phone\nAmy,555\n"));
      const b = saved(await sendFile(s, target(a), "Name,Phone\nBob,567\n"));

      const c = await s.commands.startUpload(s.caller(), {
        ...target(b),
        fileName: "c.csv",
        sizeBytes,
        fileType: "csv",
      });

      if (c.outcome === "refused" || !a.file || !b.file) {
        throw new Error("Missing upload");
      }

      const place = { importId: draft.id, uploadId: c.upload.id };
      const part = await s.commands.nextPart(s.caller(), place);

      if (part.outcome === "refused" || !part.upload.nextPart) {
        throw new Error("Missing place");
      }

      const { address } = part.upload.nextPart;
      const bytes = new Uint8Array(part.upload.nextPart.byteLength).fill(97);
      expect(await s.put(address, bytes)).toBe(200);
      const files = [a.file.id, b.file.id, c.upload.id];

      const held = () =>
        files.map((fileId) => storage.held({ tenantId: world.A, fileId }));

      return {
        s,
        world,
        holds,
        sweeps,
        held,
        files,
        place,
        draft,
        address,
        bytes,
      };
    };

    it.each(["cancel", "give up"])(
      "keeps the bytes under a hold on %s",
      async (how) => {
        const { s, holds, held, place, address, bytes } = await setup();
        const hold = await holds.placeOn(place.importId);
        await holds.work(hold);

        if (how === "cancel") {
          const cancel = async () =>
            await s.commands.cancelUpload(s.caller(), place);

          const first = await cancel();
          expect(first.outcome).toBe("recorded");
          expect(await cancel()).toEqual(first);
        } else {
          const { custody } = s.owners;

          const commands = createImportCommands({
            ...s.ports,
            owners: {
              ...s.owners,
              custody: {
                ...custody,
                finish: async (file) => ({
                  ...(await custody.finish(file)),
                  sizeBytes: 11,
                }),
              },
            },
          });

          expect(await commands.nextPart(s.caller(), place)).toMatchObject({
            code: "file_incomplete",
          });
        }

        expect(s.files.size).toBe(3);
        expect(await s.put(address, bytes)).toBe(403);
        expect(await s.commands.nextPart(s.caller(), place)).toMatchObject({
          code: "changed_elsewhere",
        });
        expect(held()).toEqual([true, true, true]);
        expect(holdOf(hold).files).toBe(3);
        await holds.work(await holds.release(holdOf(hold).id));
        expect(held()).toEqual([false, false, false]);
      },
    );

    it("applies a hold even before the first byte arrives", async () => {
      const { world, s, holds } = await setup();
      const draft = await start(s);

      const opened = await s.commands.startUpload(s.caller(), {
        ...target(draft),
        fileName: "d.csv",
        sizeBytes: 7,
        fileType: "csv",
      });

      if (opened.outcome === "refused") {
        throw new Error(opened.code);
      }

      expect(s.files.has(`${world.A}/${opened.upload.id}`)).toBe(false);
      const placed = await holds.placeOn(draft.id);
      await holds.work(placed);
      await expect(holds.list()).resolves.toMatchObject([
        { files: 1, filesPending: 0 },
      ]);
    });

    it("holds detached uploads only in their ministry", async () => {
      const { s, world, holds, held, draft } = await setup();
      await holds.work(await holds.placeOn((await start(s)).id));
      expect(held()).toEqual([false, false, false]);
      await db.query(
        "delete from public.imports_migration_imports where id=$1",
        [draft.id],
      );
      await holds.work(await holds.as(world.B).place());
      expect(held()).toEqual([false, false, false]);
      const placed = await holds.place();
      expect(holdOf(placed).files).toBe(3);
      await holds.work(placed);
      expect(held()).toEqual([true, true, true]);
    });

    const answer = async (tenant: string, id: string) => {
      const { rows } = await db.query(
        "select answer,artifact_class from tenant_guard.sweep_answers($1,'uploads',null,1,$2)",
        [tenant, id],
      );

      return z
        .object({ answer: z.string().nullable(), artifact_class: z.string() })
        .parse(rows[0]);
    };

    const setClock = async (
      id: string,
      clock: "started_at" | "finished_at" | "created_at",
      days: number,
      minutes: number,
    ) => {
      const table = clock === "created_at" ? "imports" : "uploads";
      await editing(db, [table, "import_steps"], async () => {
        const value = "now()-make_interval(days=>$2,mins=>$3)";
        await db.query(
          `update public.imports_migration_${table} set ${clock}=${value} where id=$1`,
          [id, days, minutes],
        );

        if (table === "imports") {
          await db.query(
            `update public.imports_migration_import_steps set recorded_at=${value} where import_id=$1`,
            [id, days, minutes],
          );
        }
      });
    };

    const endRead = async (file: string | undefined) => {
      await db.query(
        "update public.workflow_dispatch_requests set status='dead_letter', dead_letter_at=now() where subject_type='import_file' and subject_id=$1",
        [file],
      );
    };

    it.each(["receiving", "reading", "retrying"])(
      "keeps an old draft while %s its file",
      async (action) => {
        const { world, s, draft, sweeps, files, place } = await setup();
        await setClock(draft.id, "created_at", 15, 0);

        if (action === "receiving") {
          await endRead(files[1]);
          await setClock(place.uploadId, "started_at", 1, -1);
        } else {
          await s.commands.cancelUpload(s.caller(), place);

          if (action === "retrying") {
            await db.query(
              "update public.workflow_dispatch_requests set status='failed',dispatch_attempts=9 where subject_id=$1",
              [files[1]],
            );
          }
        }

        const status = async () => {
          const { rows } = await db.query(
            "select answer from tenant_guard.sweep_answers($1,'imports',null,1,$2)",
            [world.A, draft.id],
          );

          return z.array(z.object({ answer: z.string() })).parse(rows);
        };

        expect(await status()).toEqual([{ answer: "in_use" }]);
        await sweeps.startDeleting("import_draft");
        await sweeps.sweep();
        expect(await status()).toEqual([{ answer: "in_use" }]);
        expect(await logOf(db, draft.id)).toEqual([]);

        await (action === "receiving"
          ? setClock(place.uploadId, "started_at", 1, 1)
          : endRead(files[1]));

        expect(await status()).toEqual([{ answer: "to_delete" }]);
      },
    );

    it("keeps every file while the import runs", async () => {
      const { world } = await setup();
      const running = await confirmedImport(world, peopleFile(2), 1);

      const { rows } = await db.query(
        "select kept_because from tenant_guard.list_upload_artifacts($1,null,1,$2)",
        [world.A, running.confirmed.import.file?.id],
      );

      expect(rows).toEqual([{ kept_because: "in_use" }]);
    });

    it.each(["unfinished", "draft", "detached", "confirmed"] as const)(
      "tracks the date of a %s file and refuses unverified deletion",
      async (kind) => {
        const { world, holds, sweeps, files, draft, s, place } = await setup();
        let id = kind === "unfinished" ? place.uploadId : (files[0] ?? "");
        let importId = draft.id;
        const unfinished = kind === "unfinished";

        if (kind === "draft") {
          await endRead(files[1]);
        }

        if (unfinished || kind === "draft") {
          await s.commands.cancelUpload(s.caller(), place);
        }

        if (kind === "detached") {
          await db.query(
            "delete from public.imports_migration_imports where id=$1",
            [importId],
          );
        }

        if (kind === "confirmed") {
          const done = await finishedImport(world);
          importId = done.id;
          id = done.confirmed.import.file?.id ?? "";
        }

        const clock = async (minutes: number) => {
          if (kind === "confirmed") {
            await editing(db, ["imports"], async () => {
              await db.query(
                "update public.imports_migration_imports set finished_at=now()-make_interval(days=>30,mins=>$2) where id=$1",
                [importId, minutes],
              );
            });
          } else if (kind === "draft") {
            await setClock(importId, "created_at", 14, minutes);
          } else {
            await setClock(
              id,
              unfinished ? "started_at" : "finished_at",
              unfinished ? 1 : 14,
              minutes,
            );
          }
        };

        await clock(-1);
        expect((await answer(world.A, id)).answer).toBeNull();
        await clock(1);

        const retention = {
          unfinished: "unfinished_upload",
          draft: "import_draft",
          confirmed: "import_file",
          detached: "import_file",
        } as const;

        expect(await answer(world.A, id)).toEqual({
          artifact_class: retention[kind],
          answer: "would_delete",
        });

        const placed =
          kind === "detached"
            ? await holds.place()
            : await holds.placeOn(importId);

        expect((await answer(world.A, id)).answer).toBe("held");
        await holds.release(holdOf(placed).id);

        if (kind === "draft") {
          const { rows } = await db.query(
            "select needed_classes from tenant_guard.list_sweep_artifacts($1,'uploads',null,1,$2)",
            [world.A, id],
          );

          expect(rows).toEqual([{ needed_classes: ["import_draft"] }]);

          return;
        }

        await sweeps.startDeleting(retention[kind]);
        await sweeps.sweep();
        expect(
          (await runsOf(db, world.A)).at(-1)?.failed_count,
        ).toBeGreaterThan(0);
        expect(await logOf(db, id)).toEqual([]);
        expect(
          (
            await db.query(
              "select id from public.imports_migration_uploads where id=$1",
              [id],
            )
          ).rows,
        ).toEqual([{ id }]);
      },
    );

    it("holds and releases the replaced, current and half-sent files together", async () => {
      const size = 8 * 1024 * 1024;
      const { holds, held, draft, bytes } = await setup(size);
      expect(bytes.length * 2).toBe(size);

      const hold = await holds.placeOn(draft.id);
      await holds.work(hold);
      expect(held()).toEqual([true, true, true]);
      expect(holdOf(hold).files).toBe(3);

      await holds.work(await holds.release(holdOf(hold).id));
      expect(held()).toEqual([false, false, false]);
    });
  });
}
