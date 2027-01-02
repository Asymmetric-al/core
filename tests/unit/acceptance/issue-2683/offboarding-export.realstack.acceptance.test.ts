import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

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
import { readColumn } from "../../../fixtures/pg-results";
import { createCheckedFetch } from "../../packages/api/checked-fetch";
import {
  KEPT_CMS_DIGESTS_ONCE_PAYLOAD_IS_MIGRATED,
  KEPT_THOUGH_NAMED_LIKE_A_SECRET,
} from "./offboarding-export-kept-columns";
import { OffboardingWorld, offboardingEnv } from "./offboarding-export-harness";

const { checkedFetch, transportFailures } = createCheckedFetch();

const storedName = { bucket: z.string(), key: z.string() };

const manifestSchema = z.looseObject({
  format: z.literal("asym-organization-export"),
  exportId: z.guid(),
  tenantId: z.guid(),
  rowCount: z.number(),
  fileCount: z.number(),
  missingFileCount: z.number(),
  tables: z.array(
    z.object({
      name: z.string(),
      rows: z.number(),
      omittedColumns: z.array(z.string()),
    }),
  ),
  rows: z.array(
    z.object({
      path: z.string(),
      table: z.string(),
      rows: z.number(),
      sha256: z.string(),
      byteSize: z.number(),
    }),
  ),
  files: z.array(
    z.discriminatedUnion("missing", [
      z.object({ ...storedName, missing: z.literal(true) }),
      z.object({
        ...storedName,
        missing: z.literal(false),
        path: z.string(),
        sha256: z.string(),
        byteSize: z.number(),
      }),
    ]),
  ),
});

const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const refusalCode = async (response: Response) => ({
  status: response.status,
  code: z.looseObject({ code: z.string() }).parse(await response.json()).code,
});

function unpack(archive: Uint8Array) {
  const folder = mkdtempSync(path.join(tmpdir(), "acc2683-"));

  try {
    writeFileSync(path.join(folder, "export.tar"), archive);

    const names = execFileSync("tar", ["-tf", "export.tar"], {
      cwd: folder,
      encoding: "utf-8",
    })
      .trim()
      .split("\n");

    execFileSync("tar", ["-xf", "export.tar"], { cwd: folder });

    return new Map(
      names.map((name) => [name, readFileSync(path.join(folder, name))]),
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2683 WP10: a closed organization's export, through its routes and the real database",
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
      const failures = transportFailures.splice(0);

      if (failures.length > 0) {
        throw new AggregateError(failures, "An export request failed");
      }
    });

    afterAll(() => db.end());

    async function finished() {
      await world.close("TA");
      const operator = await world.operator();
      const { exportId } = await world.started(operator);
      const steps = await world.runUntilDone(operator, exportId);

      return { operator, exportId, steps };
    }

    it.each(["active", "suspended"])(
      "refuses to export an organization that is %s",
      async (status) => {
        await db.query("update public.tenants set status = $2 where id = $1", [
          world.uuid("TA"),
          status,
        ]);

        await expect(
          world.start(await world.operator()).then(refusalCode),
        ).resolves.toEqual({ status: 409, code: "TENANT_NOT_CLOSED" });
        await expect(world.list(await world.operator())).resolves.toEqual([]);
      },
    );

    it("starts one export of a closed organization, once per request key, and records who, for whom and why", async () => {
      await world.close("TA");
      const operator = await world.operator();
      const first = await world.started(operator);
      const again = await world.start(operator);

      expect(first).toMatchObject({
        status: "queued",
        operatorUserId: world.uuid("UOP"),
        recipientUserId: world.uuid("UADM"),
        tenantId: world.uuid("TA"),
      });
      expect(again.status).toBe(200);
      await expect(again.json()).resolves.toMatchObject({
        exportId: first.exportId,
      });
      await expect(
        world.start(operator, { reason: "Another" }).then(refusalCode),
      ).resolves.toEqual({ status: 409, code: "REQUEST_KEY_REUSED" });
      await expect(
        world.start(operator, { idempotencyKey: "two" }).then(refusalCode),
      ).resolves.toEqual({ status: 409, code: "EXPORT_IN_PROGRESS" });
      await expect(world.audit(first.exportId)).resolves.toEqual([
        {
          action: "tenant_offboarding_export_started",
          user_id: world.uuid("UOP"),
          details: {
            tenant_id: world.uuid("TA"),
            operator_user_id: world.uuid("UOP"),
            recipient_user_id: world.uuid("UADM"),
            reason: "The organization leaves Asym",
          },
        },
      ]);
    });

    it("refuses a caller who is no operator, an operator without the second factor, and a visitor", async () => {
      await world.close("TA");

      for (const session of [
        await world.signIn("UADM", { aal: "aal2" }),
        await world.signIn("UOP", { aal: "aal1" }),
      ]) {
        await expect(world.start(session).then(refusalCode)).resolves.toEqual({
          status: 403,
          code: "FORBIDDEN",
        });
      }

      await expect(world.start(null).then(refusalCode)).resolves.toEqual({
        status: 401,
        code: "UNAUTHENTICATED",
      });
      await expect(world.list(await world.operator())).resolves.toEqual([]);
    });

    it("refuses a blank reason at the route and in the database", async () => {
      await world.close("TA");
      const operator = await world.operator();

      await expect(
        world.start(operator, { reason: " \n\u00A0" }).then(refusalCode),
      ).resolves.toEqual({ status: 400, code: "INVALID_INPUT" });

      const claims = JSON.stringify({
        sub: world.uuid("UOP"),
        role: "authenticated",
        aal: "aal2",
        session_id: operator,
      });

      await db.query("select set_config('request.jwt.claims', $1, true)", [
        claims,
      ]);
      await db.query("savepoint blank");
      await expect(
        db.query(
          "select public.start_tenant_offboarding_export($1, $2, $3, 'k')",
          [world.uuid("TA"), world.uuid("UADM"), " \u200A\u3000"],
        ),
      ).rejects.toMatchObject({ code: "22023" });
      await db.query("rollback to savepoint blank");
    });

    it.each(["UDEV", "UREV", "UBADM", "UDON", "UOP2"])(
      "refuses %s as recipient, who was no administrator of the organization",
      async (recipient) => {
        await world.close("TA");

        await expect(
          world
            .start(await world.operator(), {
              recipientUserId: world.uuid(recipient),
            })
            .then(refusalCode),
        ).resolves.toEqual({
          status: 422,
          code: "RECIPIENT_NOT_TENANT_ADMIN",
        });
      },
    );

    it("writes every row and file of the organization, and none of another's, and deletes nothing", async () => {
      await world.close("TA");
      const operator = await world.operator();
      const { exportId } = await world.started(operator);
      const rowsBefore = await world.rowCounts();
      const filesBefore = new Map(world.storage.objects);
      await world.runUntilDone(operator, exportId);

      const [done] = await world.list(operator);
      expect(done).toMatchObject({
        status: "ready",
        fileCount: 28,
        missingFileCount: 1,
      });

      const archive = world.archive("TA", exportId);
      const members = unpack(archive);
      const everything = Buffer.concat([...members.values()]).toString();

      const manifest = manifestSchema.parse(
        JSON.parse(String(members.get("manifest.json"))),
      );

      expect([...members.keys()][0]).toBe("manifest.json");
      expect(done).toMatchObject({
        archiveSha256: digest(archive),
        archiveSizeBytes: archive.byteLength,
        rowCount: manifest.rowCount,
      });
      expect(manifest).toMatchObject({
        exportId,
        tenantId: world.uuid("TA"),
        fileCount: 28,
        missingFileCount: 1,
      });

      const held = [
        ...manifest.rows,
        ...manifest.files.filter((entry) => !entry.missing),
      ];

      for (const entry of held) {
        const bytes = members.get(entry.path);
        expect(bytes?.byteLength, entry.path).toBe(entry.byteSize);
        expect(digest(bytes ?? Buffer.alloc(0)), entry.path).toBe(entry.sha256);
      }

      expect([...members.keys()].toSorted()).toEqual(
        ["manifest.json", ...held.map((entry) => entry.path)].toSorted(),
      );

      const rowsOf = (table: string) =>
        manifest.rows
          .filter((entry) => entry.table === table)
          .flatMap((entry) =>
            String(members.get(entry.path)).trim().split("\n"),
          );

      const names = rowsOf("public.parties").map(
        (line) =>
          z.object({ display_name: z.string() }).parse(JSON.parse(line))
            .display_name,
      );

      expect(
        names.filter((name) => name.startsWith("Alpha person ")),
      ).toHaveLength(1201);
      expect(new Set(names).size).toBe(names.length);
      expect(rowsOf("public.tenants")).toHaveLength(1);
      expect(rowsOf("cms.acc2683_docs")).toEqual([
        expect.stringContaining("12345678901234567890.1234567890"),
      ]);
      expect(rowsOf("cms.acc2683_docs_items")).toEqual([
        expect.stringContaining("Alpha item"),
      ]);
      expect(manifest.tables.map(({ name }) => name)).not.toContain(
        "cms.acc2683_globals",
      );
      expect(manifest.files.filter((file) => file.missing)).toEqual(
        [
          {
            bucket: "gift-files",
            key: `${world.uuid("TA")}/lost.pdf`,
            missing: true,
            recordedSha256: null,
          },
        ].map(({ bucket, key, missing }) => ({ bucket, key, missing })),
      );
      expect(everything).toContain("Alpha deep picture");
      expect(everything).not.toContain("Bravo");
      expect(everything).not.toContain(world.uuid("TB"));

      const rowsAfter = await world.rowCounts();

      const grown = [...rowsAfter].filter(
        ([name, count]) => count !== rowsBefore.get(name),
      );

      expect([...rowsAfter.keys()]).toEqual([...rowsBefore.keys()]);
      expect(
        grown.every(([name, count]) => count > (rowsBefore.get(name) ?? 0)),
      ).toBe(true);
      expect(grown.map(([name]) => name).toSorted()).toEqual([
        "private.tenant_offboarding_export_steps",
        "public.audit_logs",
      ]);

      for (const [name, bytes] of filesBefore) {
        expect(world.storage.objects.get(name), name).toBe(bytes);
      }

      await expect(world.tenantStatus("TA")).resolves.toBe("closed");
      await expect(world.tenantStatus("TB")).resolves.toBe("active");
    });

    it("reads each table to its end: the ledger's rows equal the rows the organization holds", async () => {
      const { exportId } = await finished();

      const { rows } = await db.query<{
        name: string;
        held: number;
        read: number;
      }>(
        `select s.source_name as name, sum(s.row_count)::int as read,
                (xpath('/row/n/text()', query_to_xml(format(
                  'select count(*) as n from %s as t where %s', src.table_id::regclass,
                  replace(src.scope_sql, '$1', quote_literal($2::text) ||
                    case when src.scope_sql like '%$1::text%' then '' else '::uuid' end)),
                  false, true, '')))[1]::text::int as held
           from private.tenant_offboarding_export_steps as s
           join private.offboarding_sources() as src on src.source_name = s.source_name
          where s.export_id = $1 and s.source_name <> 'public.audit_logs'
          group by s.source_name, src.table_id, src.scope_sql`,
        [exportId, world.uuid("TA")],
      );

      expect(rows.length).toBeGreaterThan(200);
      expect(rows.filter((row) => row.held !== row.read)).toEqual([]);
    });

    it("leaves out every secret column, and decides on each new one that looks like one", async () => {
      const { rows } = await db.query<{ column: string }>(
        `select s.source_name || '.' || a.attname as column
           from private.offboarding_sources() as s
           join pg_catalog.pg_attribute as a on a.attrelid = s.table_id and a.attnum > 0 and not a.attisdropped
          where (a.attname ~ '(secret|token|password|credential|verifier|encrypted|sealed|cipher|private_key|api_key|_digest$|selector)'
                 or a.atttypid = 'bytea'::regtype)
            and not (a.attname = any (private.offboarding_omitted_columns(s.source_name)))
          order by 1`,
      );

      const payload = await db.query(
        "select 1 where to_regclass('cms.pages') is not null",
      );

      expect(rows.map(({ column }) => column).toSorted()).toEqual(
        [
          ...Object.values(KEPT_THOUGH_NAMED_LIKE_A_SECRET).flat(),
          ...(payload.rows.length > 0
            ? KEPT_CMS_DIGESTS_ONCE_PAYLOAD_IS_MIGRATED
            : []),
        ].toSorted(),
      );
    });

    it("keeps two organizations' exports apart", async () => {
      const alpha = await finished();
      await world.close("TB");

      const other = await world.start(alpha.operator, {
        tenantId: world.uuid("TB"),
        recipientUserId: world.uuid("UBADM"),
      });

      const { exportId } = z
        .looseObject({ exportId: z.guid() })
        .parse(await other.json());

      await world.runUntilDone(alpha.operator, exportId);

      const members = unpack(world.archive("TB", exportId));

      const everything = Buffer.concat([...members.values()]).toString();

      expect(everything).toContain("Bravo person 7");
      expect(everything).toContain("Bravo picture 3");
      expect(everything).not.toContain("Alpha person");
      expect(everything).not.toContain("Alpha picture");

      await expect(
        world
          .download(
            await world.signIn("UBADM", { passwordAgeSeconds: 5 }),
            alpha.exportId,
          )
          .then(refusalCode),
      ).resolves.toEqual({ status: 404, code: "NOT_FOUND" });
    });

    it("pauses when its operator leaves the list, and another operator resumes without repeating a finished step", async () => {
      await world.close("TA");
      const first = await world.operator();
      const { exportId } = await world.started(first);
      const before: string[] = [];

      for (let turn = 0; turn < 6; turn += 1) {
        const { step } = await world.stepped(first, exportId);
        before.push(...(step ? [step.name] : []));
      }

      expect(before.length).toBeGreaterThan(0);

      const finishedSteps = (await world.ledger(exportId)).filter(
        (step) => step.done === true,
      );

      const written = [...world.storage.writes];
      await world.removeOperator("UOP");

      await expect(
        world.step(first, exportId).then(refusalCode),
      ).resolves.toEqual({ status: 403, code: "FORBIDDEN" });

      const second = await world.operator("UOP2");
      await expect(world.stepped(second, exportId)).resolves.toEqual({
        status: "paused",
        step: null,
      });
      await expect(world.list(second)).resolves.toMatchObject([
        { status: "paused", pausedReason: "operator_removed" },
      ]);
      await expect(world.stepped(second, exportId)).resolves.toEqual({
        status: "paused",
        step: null,
      });
      expect(world.storage.writes).toEqual(written);

      await expect(
        world.resume(second, exportId, "  ").then(refusalCode),
      ).resolves.toEqual({ status: 400, code: "INVALID_INPUT" });
      await expect(
        world
          .resume(
            await world.signIn("UOP2", { aal: "aal1" }),
            exportId,
            "Taking over",
          )
          .then(refusalCode),
      ).resolves.toEqual({ status: 403, code: "FORBIDDEN" });

      const resumed = await world.resume(second, exportId, "Taking over");
      expect(resumed.status).toBe(200);
      await expect(resumed.json()).resolves.toMatchObject({
        status: "running",
        operatorUserId: world.uuid("UOP2"),
        startedByUserId: world.uuid("UOP"),
      });

      const after = await world.runUntilDone(second, exportId);
      expect(after.filter((name) => before.includes(name))).toEqual([]);

      const ledger = await world.ledger(exportId);
      expect(
        ledger.filter((step) =>
          finishedSteps.some((done) => done.step_name === step.step_name),
        ),
      ).toEqual(finishedSteps);
      expect(new Set(world.storage.writes).size).toBe(
        world.storage.writes.length,
      );

      const audit = await world.audit(exportId);
      expect(audit.map(({ action, user_id: user }) => [action, user])).toEqual([
        ["tenant_offboarding_export_started", world.uuid("UOP")],
        ["tenant_offboarding_export_paused", world.uuid("UOP2")],
        ["tenant_offboarding_export_resumed", world.uuid("UOP2")],
        ["tenant_offboarding_export_completed", world.uuid("UOP2")],
      ]);
      expect(audit[2]?.details).toMatchObject({
        reason: "Taking over",
        previous_operator_user_id: world.uuid("UOP"),
      });
    });

    it("records nothing when the operator leaves the list while a step is being written", async () => {
      await world.close("TA");
      const { exportId } = await world.started(await world.operator());
      const second = await world.operator("UOP2");

      world.storage.beforeWrite = async () => {
        world.storage.beforeWrite = null;
        await world.removeOperator("UOP");
      };

      let answer = await world.stepped(second, exportId);

      while (answer.step === null && answer.status === "running") {
        answer = await world.stepped(second, exportId);
      }

      expect(answer).toMatchObject({
        status: "paused",
        step: { recorded: false },
      });
      await world.resume(second, exportId, "Taking over");
      const steps = await world.runUntilDone(second, exportId);
      expect(steps[0]).toBe(answer.step?.name);
      await expect(world.list(second)).resolves.toMatchObject([
        { status: "ready" },
      ]);
    });

    it("fails, and keeps no digest, when a file changed after it was measured", async () => {
      await world.close("TA");
      const operator = await world.operator();
      const { exportId } = await world.started(operator);

      let answer = await world.stepped(operator, exportId);

      while (answer.step?.name !== "files:storage:000001") {
        answer = await world.stepped(operator, exportId);
      }

      world.storage.put({
        bucket: "email-assets",
        key: `email-assets/${world.uuid("TA")}/Alpha-1.png`,
        bytes: Buffer.from("changed bytes!!"),
      });
      await world.runUntilDone(operator, exportId);

      await expect(world.list(operator)).resolves.toMatchObject([
        { status: "failed", archiveSha256: null },
      ]);
      await expect(
        world
          .download(
            await world.signIn("UADM", { passwordAgeSeconds: 5 }),
            exportId,
          )
          .then(refusalCode),
      ).resolves.toEqual({ status: 404, code: "NOT_FOUND" });
    });

    it("sends the exact bytes to the named recipient, who has no live membership, and records it", async () => {
      const { operator, exportId } = await finished();
      await db.query(
        "update authz.memberships set is_active = false, is_tenant_admin = false where user_id = $1",
        [world.uuid("UADM")],
      );

      const response = await world.download(
        await world.signIn("UADM", { passwordAgeSeconds: 30 }),
        exportId,
      );

      const bytes = Buffer.from(await response.arrayBuffer());
      const [done] = await world.list(operator);

      expect(response.status).toBe(200);
      expect(Object.fromEntries(response.headers)).toMatchObject({
        "cache-control": "no-store, no-transform",
        "x-content-type-options": "nosniff",
        "content-disposition": `attachment; filename="organization-export-${exportId}.tar"`,
        "content-length": String(bytes.byteLength),
      });
      expect(bytes.equals(world.archive("TA", exportId))).toBe(true);
      expect(done).toMatchObject({
        archiveSha256: digest(bytes),
        downloadCount: 1,
      });
      expect(JSON.stringify([...response.headers])).not.toMatch(
        /storage|tenant-exports|supabase|location/i,
      );
      expect((await world.audit(exportId)).at(-1)).toMatchObject({
        action: "tenant_offboarding_export_downloaded",
        user_id: world.uuid("UADM"),
      });
    });

    it("stores an archive above Storage's limit in parts, and sends it as one file", async () => {
      const limit = 400_000;
      world.limitObjects(limit);
      await world.store(
        "email-assets",
        `email-assets/${world.uuid("TA")}/large.png`,
        "large picture ".repeat(100_000),
      );
      const { operator, exportId } = await finished();
      const parts = world.archiveParts("TA", exportId);
      const archive = world.archive("TA", exportId);

      expect(archive.byteLength).toBeGreaterThan(limit * 3);
      expect(parts).toHaveLength(Math.ceil(archive.byteLength / limit));
      expect(Math.max(...parts.map((part) => part.byteLength))).toBe(limit);
      await expect(world.list(operator)).resolves.toMatchObject([
        {
          status: "ready",
          archiveSha256: digest(archive),
          archiveSizeBytes: archive.byteLength,
        },
      ]);

      const { rows } = await db.query(
        "select archive_storage_key, archive_parts from public.tenant_offboarding_exports where id = $1",
        [exportId],
      );

      const folder = `${world.uuid("TA")}/${exportId}/`;
      expect(rows).toEqual([
        {
          archive_storage_key: `${folder}archive.part-00001.bin`,
          archive_parts: parts.map((part, n) => ({
            index: n + 1,
            key: `${folder}archive.part-${String(n + 1).padStart(5, "0")}.bin`,
            bytes: part.byteLength,
            sha256: digest(part),
          })),
        },
      ]);

      const response = await world.download(
        await world.signIn("UADM", { passwordAgeSeconds: 30 }),
        exportId,
      );

      const received = Buffer.from(await response.arrayBuffer());
      expect(response.headers.get("content-length")).toBe(
        String(archive.byteLength),
      );
      expect(received.equals(archive)).toBe(true);
      expect(unpack(received).size).toBeGreaterThan(28);
    });

    it("records only parts that lie in the export's own folder and make the whole archive", async () => {
      const { exportId } = await finished();
      const tenantId = world.uuid("TA");

      const part = (index: number, changes: JsonObject = {}) => ({
        index,
        key: `${tenantId}/${exportId}/archive.part-0000${index}.bin`,
        bytes: 10,
        sha256: "a".repeat(64),
        ...changes,
      });

      const fits = async (parts: Json, size = 20) => {
        const { rows } = await db.query(
          "select private.offboarding_archive_parts_fit($1, $2, $3, $4) as fits",
          [tenantId, exportId, JSON.stringify(parts), size],
        );

        return readColumn(rows[0], "fits");
      };

      await expect(fits([part(1), part(2)])).resolves.toBe(true);
      await expect(
        fits([part(1, { bytes: 52_428_800 })], 52_428_800),
      ).resolves.toBe(true);

      const refused: [string, Json, number?][] = [
        ["nothing", null, 0],
        ["no parts", [], 0],
        ["an object", {}, 0],
        ["a list of text", ["a"], 0],
        ["too few bytes", [part(1)]],
        ["parts out of order", [part(2), part(1)]],
        ["a part twice", [part(1), part(1)]],
        ["a gap", [part(1), part(3)]],
        [
          "another organization",
          [
            part(1, {
              key: `${world.uuid("TB")}/${exportId}/archive.part-00001.bin`,
            }),
          ],
          10,
        ],
        [
          "another export",
          [part(1, { key: `${tenantId}/${tenantId}/archive.part-00001.bin` })],
          10,
        ],
        [
          "a climbing key",
          [
            part(1, {
              key: `${tenantId}/${exportId}/../archive.part-00001.bin`,
            }),
          ],
          10,
        ],
        ["an oversized part", [part(1, { bytes: 52_428_801 })], 52_428_801],
        ["bytes as text", [part(1, { bytes: "10" })], 10],
        ["words for bytes", [part(1, { bytes: "ten" })], 10],
        ["an empty part", [part(1), part(2, { bytes: 0 })], 10],
        ["no digest", [part(1, { sha256: null })], 10],
        ["a short digest", [part(1, { sha256: "abc" })], 10],
        ["an extra field", [part(1, { url: "https://example.test" })], 10],
      ];

      for (const [name, parts, size] of refused) {
        await expect(fits(parts, size), name).resolves.toBe(false);
      }

      await expect(
        db.query(
          "update public.tenant_offboarding_exports set archive_parts = '[]' where id = $1",
          [exportId],
        ),
      ).rejects.toMatchObject({
        code: "23514",
        constraint: "tenant_offboarding_exports_parts_fit",
      });
    });

    it.each([
      ["eleven minutes old", 660],
      ["absent, after a sign-in by code", null],
    ])(
      "refuses the recipient whose password proof is %s, and counts no download",
      async (_case, passwordAgeSeconds) => {
        const { operator, exportId } = await finished();

        await expect(
          world
            .download(
              await world.signIn("UADM", { passwordAgeSeconds }),
              exportId,
            )
            .then(refusalCode),
        ).resolves.toEqual({ status: 403, code: "FRESH_PROOF_REQUIRED" });
        await expect(world.list(operator)).resolves.toMatchObject([
          { downloadCount: 0 },
        ]);
      },
    );

    it("refuses the recipient whose session has ended", async () => {
      const { exportId } = await finished();
      const session = await world.signIn("UADM", { passwordAgeSeconds: 5 });
      await db.query("delete from auth.sessions where id = $1", [session]);

      await expect(
        world.download(session, exportId).then(refusalCode),
      ).resolves.toEqual({ status: 401, code: "UNAUTHENTICATED" });
    });

    it("refuses the operator, the other former administrator, another organization's administrator and a visitor", async () => {
      const { operator, exportId } = await finished();
      const reads = world.storage.reads.length;

      for (const user of ["UOP", "UOP2", "UADM2", "UBADM", "UDEV"]) {
        await expect(
          world
            .download(
              await world.signIn(user, { aal: "aal2", passwordAgeSeconds: 5 }),
              exportId,
            )
            .then(refusalCode),
          user,
        ).resolves.toEqual({ status: 404, code: "NOT_FOUND" });
      }

      await expect(
        world.download(null, exportId).then(refusalCode),
      ).resolves.toEqual({ status: 401, code: "UNAUTHENTICATED" });
      expect(world.storage.reads).toHaveLength(reads);
      await expect(world.list(operator)).resolves.toMatchObject([
        { downloadCount: 0 },
      ]);
    });

    it("gives no request role a direct way to either table", async () => {
      const { rows } = await db.query(
        `select r.role, t.name from unnest(array['anon', 'authenticated', 'service_role', 'tenant_guard']) as r (role)
          cross join unnest(array['public.tenant_offboarding_exports', 'private.tenant_offboarding_export_steps']) as t (name)
          where pg_catalog.has_table_privilege(r.role, t.name, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')`,
      );

      expect(rows).toEqual([]);
    });
  },
);
