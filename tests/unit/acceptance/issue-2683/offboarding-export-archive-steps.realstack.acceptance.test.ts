import { createHash } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import type { Json } from "@asym/database/types";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";
import { readColumn } from "../../../fixtures/pg-results";
import { createCheckedFetch } from "../../packages/api/checked-fetch";
import { OffboardingWorld, offboardingEnv } from "./offboarding-export-harness";

const { checkedFetch, transportFailures } = createCheckedFetch();

const ARCHIVE = "archive:tar:000001";
const LIMIT = 400_000;

const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const savedProgress = z.object({
  plan: z
    .object({ byteSize: z.number(), partBytes: z.number() })
    .catchall(z.json()),
  progress: z.looseObject({
    completedParts: z.array(
      z.object({
        index: z.number(),
        key: z.string(),
        bytes: z.number(),
        sha256: z.string(),
      }),
    ),
    nextPartIndex: z.number(),
    totalBytesWritten: z.number(),
  }),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2683 WP10: the archive of an export, one part in each call",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let world: OffboardingWorld;

    beforeAll(() => db.connect());
    beforeEach(async () => {
      for (const [name, value] of Object.entries(offboardingEnv)) {
        vi.stubEnv(name, value);
      }

      await db.query("begin");
      world = new OffboardingWorld(db);
      vi.stubGlobal("fetch", checkedFetch(world.fetch));
      await world.seed();
    });

    afterEach(async () => {
      await db.query("rollback");
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      const failures = transportFailures.splice(0);

      if (failures.length > 0) {
        throw new AggregateError(failures, "An export request failed");
      }
    });

    afterAll(() => db.end());

    async function startedLarge() {
      world.limitObjects(LIMIT);
      await world.store(
        "email-assets",
        `email-assets/${world.uuid("TA")}/large.png`,
        "large picture ".repeat(60_000),
      );
      await world.close("TA");
      const operator = await world.operator();
      const { exportId } = await world.started(operator);

      return { operator, exportId };
    }

    async function untilPartStored(operator: string, exportId: string) {
      for (let turn = 0; turn < 200; turn += 1) {
        const answer = await world.stepped(operator, exportId);

        if (world.archiveParts("TA", exportId).length > 0) {
          return answer;
        }
      }

      throw new Error("No part was stored in 200 calls");
    }

    async function saved(exportId: string) {
      const { rows } = await db.query(
        `select archive_plan as plan, archive_progress as progress
           from private.tenant_offboarding_export_steps
          where export_id = $1 and kind = 'archive'`,
        [exportId],
      );

      return savedProgress.parse(rows[0]);
    }

    async function addTable() {
      await db.query(`
        create table public.acc2683_later (id uuid primary key default gen_random_uuid(), tenant_id uuid not null, label text);
        insert into public.acc2683_later (tenant_id, label) values ('${world.uuid("TA")}', 'Added later');`);
    }

    const archiveReads = (from: number) =>
      world.storage.ranges
        .slice(from)
        .toSorted((one, other) =>
          one.name === other.name
            ? one.from - other.from
            : one.name.localeCompare(other.name),
        );

    function expectEachByteReadOnce(from: number) {
      const ends = new Map<string, number>();

      for (const { name, from: start, to } of archiveReads(from)) {
        expect(start, name).toBe(ends.get(name) ?? 0);
        ends.set(name, to);
      }

      for (const [name, end] of ends) {
        expect(end, name).toBe(world.storage.objects.get(name)?.byteLength);
      }

      return ends;
    }

    async function untilArchive(operator: string, exportId: string) {
      for (let turn = 0; turn < 200; turn += 1) {
        const [now] = await world.list(operator);

        if (now && now.completedSteps + 1 === now.plannedSteps) {
          return world.storage.ranges.length;
        }

        await world.stepped(operator, exportId);
      }

      throw new Error("The archive was not reached in 200 calls");
    }

    it("refuses to finish the archive while another step is not finished", async () => {
      await world.close("TA");
      const operator = await world.operator();
      const { exportId } = await world.started(operator);

      world.storage.beforeWrite = async (key) => {
        if (key.includes("/archive.part-")) {
          world.storage.beforeWrite = null;
          await db.query(
            `insert into private.tenant_offboarding_export_steps
               (tenant_id, export_id, step_name, kind, source_name, page)
             values ($1, $2, 'rows:public.acc2683_later:000001', 'rows', 'public.acc2683_later', 1)`,
            [world.uuid("TA"), exportId],
          );
        }
      };

      let response = await world.step(operator, exportId);

      while (
        response.status === 200 &&
        world.archiveParts("TA", exportId).length === 0
      ) {
        response = await world.step(operator, exportId);
      }

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        code: "STEPS_UNFINISHED",
      });
      await expect(world.list(operator)).resolves.toMatchObject([
        { status: "running", archiveSha256: null },
      ]);
    });

    it("keeps the tables and bytes it began with when a table is added after the first part", async () => {
      vi.spyOn(console, "error").mockReturnValue();
      const { operator, exportId } = await startedLarge();

      world.storage.beforeWrite = async (key) => {
        if (key.endsWith("archive.part-00002.bin")) {
          throw new Error("Storage went away");
        }
      };

      let response = await world.step(operator, exportId);

      while (response.status === 200) {
        response = await world.step(operator, exportId);
      }

      const [first] = world.archiveParts("TA", exportId);
      const planned = await world.ledger(exportId);
      expect(world.archiveParts("TA", exportId)).toHaveLength(1);

      world.storage.beforeWrite = null;
      await addTable();
      const names = await world.runUntilDone(operator, exportId);

      expect(new Set(names)).toEqual(new Set([ARCHIVE]));
      await expect(world.list(operator)).resolves.toMatchObject([
        {
          status: "ready",
          archiveSha256: digest(world.archive("TA", exportId)),
        },
      ]);
      expect(world.archiveParts("TA", exportId)[0]).toBe(first);
      expect(
        (await world.ledger(exportId)).map(({ step_name: name }) => name),
      ).toEqual(planned.map(({ step_name: name }) => name));
      expect(world.archive("TA", exportId).toString("latin1")).not.toContain(
        "acc2683_later",
      );
    });

    it("includes a table that is added before the archive begins", async () => {
      await world.close("TA");
      const operator = await world.operator();
      const { exportId } = await world.started(operator);
      await world.stepped(operator, exportId);
      await addTable();
      await world.runUntilDone(operator, exportId);

      expect(world.archive("TA", exportId).toString("latin1")).toContain(
        "Added later",
      );
    });

    it("writes one part in each call, saves it, and reads each stored byte once", async () => {
      const { operator, exportId } = await startedLarge();
      const before = await untilArchive(operator, exportId);
      const sizes: number[] = [];
      let answer = await world.stepped(operator, exportId);

      while (answer.status === "running") {
        sizes.push(world.archiveParts("TA", exportId).length);
        expect(answer.step).toEqual({ name: ARCHIVE, recorded: true });

        const parts = world.archiveParts("TA", exportId);
        const { plan, progress } = await saved(exportId);
        expect(plan.partBytes).toBe(LIMIT);
        expect(progress).toMatchObject({
          nextPartIndex: parts.length + 1,
          totalBytesWritten: parts.length * LIMIT,
        });
        expect(progress.completedParts.map(({ sha256 }) => sha256)).toEqual(
          parts.map(digest),
        );
        answer = await world.stepped(operator, exportId);
      }

      const archive = world.archive("TA", exportId);
      expect(answer.status).toBe("ready");
      expect(sizes).toEqual(sizes.map((_size, n) => n + 1));
      expect(sizes.length).toBeGreaterThan(2);
      expect(world.archiveParts("TA", exportId)).toHaveLength(sizes.length + 1);
      expect(new Set(world.storage.writes).size).toBe(
        world.storage.writes.length,
      );

      const read = expectEachByteReadOnce(before);
      expect(read.size).toBeGreaterThan(29);
      expect(
        archiveReads(before).filter(({ name }) => name.endsWith("large.png"))
          .length,
      ).toBeGreaterThan(1);

      await expect(world.list(operator)).resolves.toMatchObject([
        {
          archiveSha256: digest(archive),
          archiveSizeBytes: archive.byteLength,
        },
      ]);

      const response = await world.download(
        await world.signIn("UADM", { passwordAgeSeconds: 30 }),
        exportId,
      );

      expect(Buffer.from(await response.arrayBuffer()).equals(archive)).toBe(
        true,
      );
    });

    it("carries on at the second part for the next operator, and repeats nothing of the first", async () => {
      const { operator, exportId } = await startedLarge();
      const before = await untilArchive(operator, exportId);
      await untilPartStored(operator, exportId);
      const [first] = world.archiveParts("TA", exportId);
      const writes = [...world.storage.writes];

      await world.removeOperator("UOP");
      const second = await world.operator("UOP2");
      await expect(world.stepped(second, exportId)).resolves.toEqual({
        status: "paused",
        step: null,
      });
      await world.resume(second, exportId, "Taking over");
      await world.stepped(second, exportId);

      expect(world.storage.writes).toEqual([
        ...writes,
        expect.stringMatching(/archive\.part-00002\.bin$/),
      ]);

      await world.runUntilDone(second, exportId);
      const archive = world.archive("TA", exportId);

      expect(world.archiveParts("TA", exportId)[0]).toBe(first);
      expectEachByteReadOnce(before);
      await expect(world.list(second)).resolves.toMatchObject([
        { status: "ready", archiveSha256: digest(archive) },
      ]);
    });

    it("saves no part once the operator has left the list, and stores that part once", async () => {
      const { operator, exportId } = await startedLarge();
      await untilPartStored(operator, exportId);
      const second = await world.operator("UOP2");

      world.storage.beforeWrite = async () => {
        world.storage.beforeWrite = null;
        await world.removeOperator("UOP");
      };

      await expect(world.stepped(second, exportId)).resolves.toEqual({
        status: "paused",
        step: { name: ARCHIVE, recorded: false },
      });
      expect((await saved(exportId)).progress.nextPartIndex).toBe(2);

      await world.resume(second, exportId, "Taking over");
      await world.runUntilDone(second, exportId);
      await expect(world.list(second)).resolves.toMatchObject([
        {
          status: "ready",
          archiveSha256: digest(world.archive("TA", exportId)),
        },
      ]);
      expect(new Set(world.storage.writes).size).toBe(
        world.storage.writes.length,
      );
    });

    it("keeps the first plan, and takes one further part at a time", async () => {
      const { operator, exportId } = await startedLarge();
      await untilPartStored(operator, exportId);
      const { plan, progress } = await saved(exportId);

      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({
          sub: world.uuid("UOP"),
          role: "authenticated",
          aal: "aal2",
          session_id: operator,
        }),
      ]);

      const { rows } = await db.query(
        "select claim_id from private.tenant_offboarding_export_steps where export_id = $1 and kind = 'archive'",
        [exportId],
      );

      const claim = readColumn(rows[0], "claim_id");

      const refusal = async (sql: string, values: unknown[]) => {
        await db.query("savepoint refused");

        try {
          await db.query(sql, values);

          return "accepted";
        } catch (error) {
          return z.looseObject({ code: z.string() }).parse(error).code;
        } finally {
          await db.query("rollback to savepoint refused");
        }
      };

      const save = async (newPlan: Json, newProgress: Json, by = claim) =>
        await refusal(
          "select public.save_tenant_offboarding_archive($1, $2, $3, $4)",
          [
            exportId,
            by,
            newPlan === null ? null : JSON.stringify(newPlan),
            newProgress === null ? null : JSON.stringify(newProgress),
          ],
        );

      const part = (index: number) => ({
        index,
        key: `${world.uuid("TA")}/${exportId}/archive.part-0000${index}.bin`,
        bytes: 10,
        sha256: "a".repeat(64),
      });

      const after = (parts: Json[], bytes: number) => ({
        completedParts: [...progress.completedParts, ...parts],
        totalBytesWritten: progress.totalBytesWritten + bytes,
      });

      await expect(save(plan, null)).resolves.toBe("22023");
      await expect(save(null, null)).resolves.toBe("22023");
      await expect(save(null, after([part(2), part(3)], 20))).resolves.toBe(
        "22023",
      );
      await expect(save(null, after([], 0))).resolves.toBe("22023");
      await expect(save(null, after([part(2)], 11))).resolves.toBe("22023");
      await expect(
        save(null, {
          completedParts: [part(1), part(2)],
          totalBytesWritten: 20,
        }),
      ).resolves.toBe("22023");
      await expect(
        save(null, after([part(2)], 10), world.uuid("UOP")),
      ).resolves.toBe("55000");
      await expect(save(null, after([part(2)], 10))).resolves.toBe("accepted");

      const finish = async (parts: Json[], size: number) =>
        await refusal(
          "select public.finish_tenant_offboarding_step($1, $2, $3, $4, null, $5, null)",
          [exportId, claim, "b".repeat(64), size, JSON.stringify(parts)],
        );

      await expect(
        finish([part(1), part(2)], 20),
        "other parts than those saved",
      ).resolves.toBe("22023");
      await expect(
        finish(
          [...progress.completedParts, part(2)],
          progress.totalBytesWritten + 10,
        ),
        "an archive shorter than its plan",
      ).resolves.toBe("22023");
    });
  },
);
