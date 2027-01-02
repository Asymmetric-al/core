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

import type { Json, JsonObject } from "@asym/database/types";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";
import { readColumn, readText } from "../../../fixtures/pg-results";
import { createCheckedFetch } from "../../packages/api/checked-fetch";
import { OffboardingWorld, offboardingEnv } from "./offboarding-export-harness";

const { checkedFetch, transportFailures } = createCheckedFetch();

const ARCHIVE = "archive:tar:000001";
const LIMIT = 400_010;

const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const savedProgress = z.object({
  size: z.number(),
  parts: z.array(
    z.object({
      index: z.number(),
      key: z.string(),
      bytes: z.number(),
      sha256: z.string(),
    }),
  ),
  progress: z.looseObject({
    nextPartIndex: z.number(),
    bytesWritten: z.number(),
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
        `select archive_part_size_bytes as size, archive_parts as parts, archive_progress as progress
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
        const { size, parts: recorded, progress } = await saved(exportId);
        expect(size).toBe(LIMIT);
        expect(progress).toMatchObject({
          nextPartIndex: parts.length + 1,
          bytesWritten: parts.length * LIMIT,
        });
        expect(recorded.map(({ sha256 }) => sha256)).toEqual(parts.map(digest));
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

    async function attempt(
      operator: string,
      sql: string,
      values: unknown[],
      keep = false,
    ) {
      await db.query("savepoint attempt");

      try {
        await db.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({
            sub: world.uuid("UOP"),
            role: "authenticated",
            aal: "aal2",
            session_id: operator,
          }),
        ]);
        await db.query("set local role authenticated");
        await db.query(sql, values);
        await db.query("reset role");

        if (!keep) {
          await db.query("rollback to savepoint attempt");
        }

        return "accepted";
      } catch (error) {
        await db.query("rollback to savepoint attempt");

        return z.looseObject({ code: z.string() }).parse(error).code;
      }
    }

    async function archiveClaim(exportId: string) {
      const { rows } = await db.query(
        "select claim_id from private.tenant_offboarding_export_steps where export_id = $1 and kind = 'archive'",
        [exportId],
      );

      return readText(readColumn(rows[0], "claim_id"));
    }

    const SAVE = `select public.save_tenant_offboarding_archive(
      p_export_id => $1, p_claim_id => $2, p_part => $3, p_progress => $4)`;

    async function listedByFinishedSteps(exportId: string) {
      const { rows } = await db.query(
        `select 'tenant-exports/' || s.storage_key as name
           from private.tenant_offboarding_export_steps as s
          where s.export_id = $1 and s.kind = 'rows' and s.row_count > 0
         union
         select (f.value ->> 'bucket') || '/' || (f.value ->> 'key')
           from private.tenant_offboarding_export_steps as s
          cross join lateral jsonb_array_elements(s.files) as f (value)
          where s.export_id = $1 and f.value -> 'missing' = 'false'`,
        [exportId],
      );

      return rows.map((row) => readText(readColumn(row, "name"))).toSorted();
    }

    it("never stores or reads a plan an operator sends, so no unlisted private file joins the archive", async () => {
      const tenantId = world.uuid("TA");
      const bytes = Buffer.from("Words of a sealed Member Care file");
      const key = `${tenantId}/${world.uuid("UADM2")}`;
      world.storage.put({ bucket: "private-files", key, bytes });

      const { operator, exportId } = await startedLarge();
      const before = await untilArchive(operator, exportId);
      await attempt(
        operator,
        "select public.claim_tenant_offboarding_step($1)",
        [exportId],
        true,
      );
      const claim = await archiveClaim(exportId);

      const text = "{}";

      const forged = {
        partBytes: LIMIT,
        writtenAt: 0,
        byteSize: 512 * 6,
        members: [
          {
            path: "manifest.json",
            byteSize: text.length,
            sha256: digest(Buffer.from(text)),
            offset: 0,
            content: text,
          },
          {
            path: "files/private-files/secret",
            byteSize: bytes.byteLength,
            sha256: digest(bytes),
            offset: 1024,
            bucket: "private-files",
            key,
          },
        ],
      };

      const outcomes = [
        await attempt(
          operator,
          `select public.save_tenant_offboarding_archive(
             p_export_id => $1, p_claim_id => $2, p_plan => $3, p_progress => null)`,
          [exportId, claim, JSON.stringify(forged)],
          true,
        ),
        await attempt(
          operator,
          SAVE,
          [
            exportId,
            claim,
            JSON.stringify({
              index: 1,
              key,
              bytes: LIMIT,
              sha256: digest(bytes),
            }),
            JSON.stringify(progressAt(1)),
          ],
          true,
        ),
        await attempt(
          operator,
          SAVE,
          [
            exportId,
            claim,
            JSON.stringify(partAt(exportId, 1)),
            JSON.stringify({ ...progressAt(1), plan: forged }),
          ],
          true,
        ),
      ];

      await world.runUntilDone(operator, exportId);
      const archive = world.archive("TA", exportId).toString("latin1");

      expect(archive).not.toContain("sealed Member Care file");
      expect(world.storage.reads).not.toContain(`private-files/${key}`);
      expect(
        [
          ...new Set(
            world.storage.ranges.slice(before).map(({ name }) => name),
          ),
        ].toSorted(),
      ).toEqual(await listedByFinishedSteps(exportId));
      expect(outcomes).toEqual(["42883", "22023", "22023"]);
      await expect(world.list(operator)).resolves.toMatchObject([
        { status: "ready" },
      ]);
    });

    const partAt = (
      exportId: string,
      index: number,
      changes: JsonObject = {},
    ) => ({
      index,
      key: `${world.uuid("TA")}/${exportId}/archive.part-0000${index}.bin`,
      bytes: LIMIT,
      sha256: "a".repeat(64),
      ...changes,
    });

    const stateAt = (totalBytes: number, changes: JsonObject = {}) => ({
      h: [0, 1, 2, 3, 4, 5, 6, 4_294_967_295],
      totalBytes,
      tailHex: "0f".repeat(totalBytes % 64),
      ...changes,
    });

    const progressAt = (parts: number, changes: JsonObject = {}) => ({
      nextPartIndex: parts + 1,
      bytesWritten: parts * LIMIT,
      sha256State: stateAt(parts * LIMIT),
      entrySha256State: null,
      ...changes,
    });

    it("refuses every part or position that is not the next one, whole, and carries on", async () => {
      const { operator, exportId } = await startedLarge();
      await untilPartStored(operator, exportId);
      const claim = await archiveClaim(exportId);

      const save = async (part: Json, progress: Json, by = claim) =>
        await attempt(operator, SAVE, [
          exportId,
          by,
          part === null ? null : JSON.stringify(part),
          progress === null ? null : JSON.stringify(progress),
        ]);

      const part = (changes: JsonObject = {}, index = 2) =>
        partAt(exportId, index, changes);

      const written = LIMIT * 2;

      await expect(save(part(), progressAt(2))).resolves.toBe("accepted");
      await expect(
        save(part(), progressAt(2, { entrySha256State: stateAt(written - 1) })),
      ).resolves.toBe("accepted");
      await expect(
        save(part(), progressAt(2), world.uuid("UOP")),
      ).resolves.toBe("55000");

      const parts: [string, Json][] = [
        ["nothing", null],
        ["an empty object", {}],
        ["a list", [part()]],
        ["the first part again", part({}, 1)],
        ["a part too far on", part({}, 3)],
        ["a wrong number for its key", part({ index: 3 })],
        ["a short key", part({ key: "archive.part-00002.bin" })],
        [
          "another organization's key",
          part({
            key: `${world.uuid("TB")}/${exportId}/archive.part-00002.bin`,
          }),
        ],
        ["a row page's key", part({ key: `${world.uuid("TA")}/x.ndjson` })],
        ["no bytes", part({ bytes: 0 })],
        ["fewer bytes than a part has", part({ bytes: LIMIT - 1 })],
        ["more bytes than a part has", part({ bytes: LIMIT + 1 })],
        ["bytes as text", part({ bytes: String(LIMIT) })],
        ["a short digest", part({ sha256: "abc" })],
        ["a digest in capitals", part({ sha256: "A".repeat(64) })],
        ["no digest", part({ sha256: null })],
        ["an extra field", part({ bucket: "private-files" })],
      ];

      for (const [name, sent] of parts) {
        await expect(save(sent, progressAt(2)), name).resolves.toBe("22023");
      }

      const state = (changes: JsonObject) =>
        progressAt(2, { sha256State: stateAt(written, changes) });

      const words = stateAt(0).h;

      const positions: [string, Json][] = [
        ["nothing", null],
        ["a size alone", { byteSize: 1 }],
        ["text", "garbage"],
        ["a list", []],
        ["the same part number", progressAt(2, { nextPartIndex: 2 })],
        ["a part number as text", progressAt(2, { nextPartIndex: "3" })],
        ["other bytes written", progressAt(2, { bytesWritten: written - 1 })],
        ["bytes written as text", progressAt(2, { bytesWritten: "1" })],
        ["an extra field", progressAt(2, { completedParts: [] })],
        ["no digest state", progressAt(2, { sha256State: null })],
        ["a digest state that is text", progressAt(2, { sha256State: "x" })],
        ["seven words", state({ h: words.slice(1) })],
        ["nine words", state({ h: [...words, 1] })],
        ["a word above 32 bits", state({ h: [...words.slice(1), 2 ** 32] })],
        ["a negative word", state({ h: [...words.slice(1), -1] })],
        ["a broken word", state({ h: [...words.slice(1), 1.5] })],
        ["a word as text", state({ h: [...words.slice(1), "1"] })],
        ["words that are no list", state({ h: {} })],
        ["another total", state({ totalBytes: written - 64 })],
        ["a total as text", state({ totalBytes: String(written) })],
        ["no tail", state({ tailHex: "" })],
        ["a long tail", state({ tailHex: "00".repeat(64 + (written % 64)) })],
        [
          "a tail that is not hex",
          state({ tailHex: "zz".repeat(written % 64) }),
        ],
        ["a tail that is a number", state({ tailHex: 12 })],
        ["an extra field in the state", state({ plan: {} })],
        [
          "a file's state that is text",
          progressAt(2, { entrySha256State: "x" }),
        ],
        ["a file's empty state", progressAt(2, { entrySha256State: {} })],
        [
          "a file read further than the archive",
          progressAt(2, { entrySha256State: stateAt(written + 1) }),
        ],
        [
          "a file read to a negative place",
          progressAt(2, { entrySha256State: stateAt(0, { totalBytes: -1 }) }),
        ],
        [
          "a file's tail of another length",
          progressAt(2, { entrySha256State: stateAt(65, { tailHex: "" }) }),
        ],
      ];

      for (const [name, sent] of positions) {
        await expect(save(part(), sent), name).resolves.toBe("22023");
      }

      const missing = Object.keys(progressAt(2)).map((name) =>
        Object.fromEntries(
          Object.entries(progressAt(2)).filter(([other]) => other !== name),
        ),
      );

      for (const sent of missing) {
        await expect(
          save(part(), sent),
          JSON.stringify(Object.keys(sent)),
        ).resolves.toBe("22023");
      }

      const { parts: first } = await saved(exportId);

      const finish = async (sent: Json, size: number) =>
        await attempt(
          operator,
          "select public.finish_tenant_offboarding_step($1, $2, $3, $4, null, $5, null)",
          [exportId, claim, "b".repeat(64), size, JSON.stringify(sent)],
        );

      const last = part({ bytes: 10 });

      await expect(finish([...first, last], LIMIT + 10)).resolves.toBe(
        "accepted",
      );

      const endings: [string, Json, number][] = [
        ["nothing", null, LIMIT],
        ["no further part", first, LIMIT],
        ["other parts than those saved", [part({}, 1), last], LIMIT + 10],
        ["another size", [...first, last], LIMIT + 11],
        [
          "a last part above the part size",
          [...first, part({ bytes: LIMIT + 1 })],
          LIMIT * 2 + 1,
        ],
        [
          "two further parts",
          [...first, part(), part({ bytes: 10 }, 3)],
          LIMIT * 2 + 10,
        ],
      ];

      for (const [name, sent, size] of endings) {
        await expect(finish(sent, size), name).resolves.toBe("22023");
      }

      await world.runUntilDone(operator, exportId);
      await expect(world.list(operator)).resolves.toMatchObject([
        {
          status: "ready",
          archiveSha256: digest(world.archive("TA", exportId)),
        },
      ]);
    });

    it("fixes parts of 32 MiB at the first claim, and keeps that size", async () => {
      await world.close("TA");
      const operator = await world.operator();
      const { exportId } = await world.started(operator);
      await untilArchive(operator, exportId);

      const claim = async () =>
        await attempt(
          operator,
          "select public.claim_tenant_offboarding_step($1)",
          [exportId],
          true,
        );

      const size = async () => {
        const { rows } = await db.query(
          "select archive_part_size_bytes as size from private.tenant_offboarding_export_steps where export_id = $1 and kind = 'archive'",
          [exportId],
        );

        return readColumn(rows[0], "size");
      };

      const change = async (bytes: number) =>
        await db.query(
          "update private.tenant_offboarding_export_steps set archive_part_size_bytes = $2 where export_id = $1 and kind = 'archive'",
          [exportId, bytes],
        );

      await expect(claim()).resolves.toBe("accepted");
      await expect(size()).resolves.toBe(33_554_432);

      await change(LIMIT);
      await expect(claim()).resolves.toBe("accepted");
      await expect(size()).resolves.toBe(LIMIT);

      for (const bytes of [0, 52_428_801]) {
        await db.query("savepoint size");
        await expect(change(bytes)).rejects.toMatchObject({ code: "23514" });
        await db.query("rollback to savepoint size");
      }
    });

    it("fails for good, and frees the organization for a new export, when a saved position fits no file", async () => {
      const { operator, exportId } = await startedLarge();
      await untilPartStored(operator, exportId);
      const claim = await archiveClaim(exportId);

      await expect(
        attempt(
          operator,
          SAVE,
          [
            exportId,
            claim,
            JSON.stringify(partAt(exportId, 2)),
            JSON.stringify(progressAt(2, { entrySha256State: stateAt(1) })),
          ],
          true,
        ),
      ).resolves.toBe("accepted");

      await world.runUntilDone(operator, exportId);
      await expect(world.list(operator)).resolves.toMatchObject([
        {
          status: "failed",
          failureReason:
            "the saved position does not fit the files of this archive",
        },
      ]);
      await world.started(operator, { idempotencyKey: "offboard-2" });
    });
  },
);
