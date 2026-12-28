import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import type { ImportRowDetail, Status } from "@asym/database/types";

import {
  rowProblem,
  rowValue,
} from "../../../../apps/admin/app/(app)/crm/imports/import-row-problem";
import { parseImportChunk } from "../../../../packages/api/src/admin/crm/imports/parse";
import { isText } from "../../../../packages/api/src/shared/json-coerce";
import type { UnvalidatedFields } from "../../../../packages/api/src/shared/json-coerce";
import {
  readColumn,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { openMailReplay as openMigrationReplay } from "../issue-2681/wp8b-mail-migration-replay";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  callAsActor,
  callAsAnon,
  callAsService,
  chainImportDigest,
  commitImportRpc,
  connectImportSuite,
  deactivateTestBatches,
  issueImportUploadRpc,
  readImportBatchRpc,
  resetRole,
  revokeAssignment,
  reverseImportChunkRpc,
  reverseImportRpc,
  seedImportWorld,
  sha256Hex,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import type { ImportTenantFixture, ImportWorld } from "./wp13-0-harness";
import { applyUntilSettled, batchRow, claimFor, ok } from "./wp13-3-harness";

const SOURCE = "old-crm";
const MIGRATION = "20270357338000_al2671_import_explanations.sql";
const KIRITIMATI = "Pacific/Kiritimati";
const PAGO_PAGO = "Pacific/Pago_Pago";

type FileLine = UnvalidatedFields | string;

const constraintError = z.object({ constraint: z.string() });

const storedRow = z.looseObject({ detail: z.unknown() });

const runbookRow = z.object({
  state: z.string(),
  tenant_id: z.string(),
  batch_id: z.string(),
});

const person = (externalId: string, extra: UnvalidatedFields = {}) => ({
  kind: "donor",
  source: SOURCE,
  external_id: externalId,
  name: `Donor ${externalId}`,
  ...extra,
});

const worker = (externalId: string, extra: UnvalidatedFields = {}) => ({
  kind: "worker",
  source: SOURCE,
  external_id: externalId,
  legal_name: `Legal ${externalId}`,
  ...extra,
});

const fund = (externalId: string, extra: UnvalidatedFields = {}) => ({
  kind: "fund",
  source: SOURCE,
  external_id: externalId,
  name: `Fund ${externalId}`,
  restriction_class: "purpose_restricted",
  ...extra,
});

const gift = (
  externalId: string,
  target: string,
  extra: UnvalidatedFields = {},
) => ({
  kind: "gift",
  source: SOURCE,
  external_id: externalId,
  donor_ref: "ext:d1",
  gift_date: "2026-05-01",
  currency: "usd",
  amount: "1000",
  is_anonymous: false,
  lines: [{ kind: "fund", target_ref: target, amount: "1000" }],
  ...extra,
});

const detailsOf = (status: Status) =>
  status.errors.map(({ row_no, code, detail }) => [row_no, code, detail]);

const shownFor = (status: Status) =>
  status.errors.map((error) =>
    [rowProblem(error, status.source), rowValue(error).shown ?? ""].join(" "),
  );

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)("AL-2671 FR-73: an import explains itself", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const createdTenants: string[] = [];

  beforeAll(() => connectImportSuite(db));

  afterAll(async () => {
    try {
      await deactivateTestBatches(db, createdTenants);
    } finally {
      await db.end();
    }
  });

  async function world(): Promise<ImportWorld> {
    const w = await seedImportWorld(db);
    createdTenants.push(w.A.tenant, w.B.tenant);

    return w;
  }

  async function idOf(sql: string, params: unknown[]) {
    await resetRole(db);

    return readRowId((await db.query(sql, params)).rows[0]);
  }

  const addEntity = (t: ImportTenantFixture, name: string) =>
    idOf(
      `INSERT INTO public.legal_entities (tenant_id, name, legal_name, country_code, currency)
       VALUES ($1, $2, $2, 'US', 'usd') RETURNING id`,
      [t.tenant, name],
    );

  const addFund = (
    t: ImportTenantFixture,
    options: { entity?: string; active?: boolean; purpose?: string } = {},
  ) =>
    idOf(
      `INSERT INTO public.funds (tenant_id, legal_entity_id, name, is_active, system_purpose, currency)
       VALUES ($1, $2, 'Core fund', $3, $4, 'usd') RETURNING id`,
      [
        t.tenant,
        options.entity ?? t.entity,
        options.active ?? true,
        options.purpose ?? null,
      ],
    );

  async function setZone(entity: string, zone: string | null) {
    await resetRole(db);
    await db.query(
      "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE id = $1",
      [entity, zone],
    );
  }

  async function dateIn(expression: string) {
    await resetRole(db);
    const result = await db.query(`SELECT (${expression})::date::text AS day`);

    return readText(readColumn(result.rows[0], "day"));
  }

  const read = async (t: ImportTenantFixture, batch: string) =>
    ok(
      await readImportBatchRpc(db, t.admin, { p_batch_id: batch, p_after: 0 }),
    );

  async function openBatch(t: ImportTenantFixture) {
    const { batch_id } = ok(
      await issueImportUploadRpc(db, t.admin, {
        p_source: SOURCE,
        p_request_id: randomUUID(),
      }),
    );

    ok(await startImportDryRunRpc(db, t.admin, { p_batch_id: batch_id }));

    return batch_id;
  }

  async function check(t: ImportTenantFixture, lines: FileLine[]) {
    const batch = await openBatch(t);

    const bytes = Buffer.from(
      lines
        .map((line) => (isText(line) ? line : JSON.stringify(line)))
        .map((line) => `${line}\n`)
        .join(""),
    );

    while ((await batchRow(db, batch)).state === "validating") {
      const claim = await claimFor(db, "validate", batch);
      ok(
        await stageImportChunkRpc(
          db,
          parseImportChunk(claim, {
            bytes: bytes.subarray(claim.byte_offset),
            eof: true,
          }),
        ),
      );
    }

    return await read(t, batch);
  }

  async function checkParsed(
    t: ImportTenantFixture,
    entries: { row: unknown; code?: string; detail?: unknown }[],
  ) {
    const batch = await openBatch(t);

    for (let start = 0; start < entries.length; start += 25) {
      const claim = await claimFor(db, "validate", batch);

      const rows = entries.slice(start, start + 25).map((entry, index) => ({
        row_no: claim.cursor + index + 1,
        raw_hash: sha256Hex(JSON.stringify(entry)),
        code: null,
        ...entry,
      }));

      const staged = await callAsService(
        db,
        `SELECT public.stage_import_chunk(p_batch_id => $1, p_attempt => $2, p_offset => $3,
                                          p_next => $4, p_rows => $5::jsonb, p_eof => $6) AS r`,
        [
          batch,
          claim.attempt,
          claim.byte_offset,
          claim.byte_offset + 100,
          JSON.stringify(rows),
          start + 25 >= entries.length,
        ],
      );

      expect(staged).toMatchObject({ ok: true });
    }

    return await read(t, batch);
  }

  async function confirm(t: ImportTenantFixture, lines: FileLine[]) {
    const status = await check(t, lines);
    expect(status).toMatchObject({ state: "ready", errors: [] });
    ok(
      await commitImportRpc(db, t.admin, {
        p_batch_id: status.batch_id,
        p_digest: status.digest,
        p_expected: status.expected,
        p_reason: "Reviewed the dry run totals",
      }),
    );

    return status.batch_id;
  }

  async function importFile(t: ImportTenantFixture, lines: FileLine[]) {
    const batch = await confirm(t, lines);
    await applyUntilSettled(db, batch);
    await expect(read(t, batch)).resolves.toMatchObject({
      state: "committed",
      reversal: null,
    });

    return batch;
  }

  async function end(
    t: ImportTenantFixture,
    batch: string,
    action: "stop" | "reverse",
  ) {
    ok(
      await reverseImportRpc(db, t.admin, {
        p_batch_id: batch,
        p_action: action,
        p_reason: "Wrong file",
      }),
    );
  }

  async function reverseChunk(batch: string) {
    const claim = await claimFor(db, "reverse", batch);

    return ok(
      await reverseImportChunkRpc(db, {
        p_batch_id: batch,
        p_attempt: claim.attempt,
      }),
    );
  }

  async function reverseAll(batch: string) {
    while ((await reverseChunk(batch)).state === "reversing") {
      continue;
    }
  }

  async function everyError(t: ImportTenantFixture, first: Status) {
    const errors = [...first.errors];

    while (errors.length < first.rejected) {
      const page = ok(
        await readImportBatchRpc(db, t.admin, {
          p_batch_id: first.batch_id,
          p_after: errors.at(-1)?.row_no ?? 0,
        }),
      );

      expect(page.errors.length).toBeGreaterThan(0);
      errors.push(...page.errors);
    }

    return { ...first, errors };
  }

  async function storedRows(batch: string) {
    await resetRole(db);

    return readRows(
      (
        await db.query(
          `SELECT row_hash, payload::text AS body, code, to_jsonb(r) AS stored
             FROM private.import_rows AS r WHERE batch_id = $1 ORDER BY row_no`,
          [batch],
        )
      ).rows,
    );
  }

  async function rejectedRows(batch: string) {
    const rows = await storedRows(batch);

    return rows
      .filter(({ code }) => code !== null)
      .map(({ stored }) => storedRow.parse(stored));
  }

  describe("a rejected row", () => {
    it("says which field is wrong and why, with the value from the file for an amount", async () => {
      const { A } = await world();
      const core = `core:${await addFund(A)}`;

      const status = await check(A, [
        person("e1", { email: "e1@example.test" }),
        '{"kind": "donor", "source": "old-crm", "external_id": "e2", "name": "Broken"',
        person("e3", { phone: "555" }),
        person("e1", { email: "e1b@example.test" }),
        gift("g1", core, {
          donor_ref: "ext:e1",
          lines: [{ kind: "fund", target_ref: core, amount: "900" }],
        }),
        gift("g2", core, { donor_ref: "ext:nobody" }),
        gift("g3", core, {
          donor_ref: "ext:e1",
          amount: "-500",
          gift_date: "2026-13-45",
          lines: [{ kind: "fund", target_ref: core, amount: "-500" }],
        }),
        gift("g4", core, { donor_ref: "ext:e1" }),
        person("e9"),
      ]);

      expect(status).toMatchObject({ state: "rejected", rejected: 7 });
      expect(detailsOf(status)).toEqual([
        [2, "invalid_json", null],
        [3, "invalid_row", { reason: "unknown_field" }],
        [4, "duplicate_id", { field: "external_id", reason: "repeated" }],
        [
          5,
          "allocation_sum",
          {
            field: "amount",
            reason: "lines_differ",
            value: "1000",
            total: "900",
          },
        ],
        [6, "target_unavailable", { field: "donor_ref", reason: "not_found" }],
        [
          7,
          "invalid_gift",
          { field: "amount", reason: "amount_format", value: "-500" },
        ],
        [9, "wrong_order", { field: "kind", reason: "order" }],
      ]);
    });

    it("keeps the file's digest as it was, with no explanation in it", async () => {
      const { A } = await world();

      const status = await check(A, [
        person("e1"),
        person("e1"),
        person("e3", { phone: "555" }),
      ]);

      const rows = await storedRows(status.batch_id);

      expect(status.digest).toBe(
        chainImportDigest(
          rows.map((row) => ({
            row_hash: readText(row.row_hash),
            body: readText(
              row.code === null ? row.body : `reject:${readText(row.code)}`,
            ),
          })),
        ),
      );
      expect(status.rejected).toBe(2);
    });

    it("explains every code the check can give, and a new code fails here until it is explained", async () => {
      const { A, B } = await world();
      const second = await addEntity(A, "Second entity");
      const open = await addFund(A);
      const other = await addFund(A, { entity: second });
      const entity = { legal_entity_id: A.entity };

      await importFile(A, [fund("bound", entity)]);
      await resetRole(db);
      await db.query(
        `INSERT INTO public.external_identifiers (tenant_id, source, external_id, target_type, target_id, fund_id)
         VALUES ($1, $2, 'taken', 'fund', $3, $3)`,
        [A.tenant, SOURCE, open],
      );

      const owners: [string, unknown, ImportRowDetail][] = [
        [
          "invalid_row",
          worker("w1", { source: "another-crm" }),
          { field: "source", reason: "other_source" },
        ],
        [
          "invalid_name",
          worker("w2", { legal_name: "L".repeat(201), ...entity }),
          { field: "legal_name", reason: "length" },
        ],
        [
          "invalid_name",
          worker("w3", { alias: "A".repeat(201), ...entity }),
          { field: "alias", reason: "length" },
        ],
        [
          "invalid_worker",
          worker("w4", { security_level: "secret", ...entity }),
          { field: "security_level", reason: "not_allowed" },
        ],
        [
          "distinct_alias_required",
          worker("w5", {
            legal_name: "Private Name",
            alias: "Name Private",
            security_level: "restricted",
            ...entity,
          }),
          { field: "alias", reason: "needs_other_name" },
        ],
        [
          "invalid_entity",
          fund("f1"),
          { field: "legal_entity_id", reason: "missing" },
        ],
        [
          "invalid_entity",
          fund("f2", { legal_entity_id: B.entity }),
          { field: "legal_entity_id", reason: "not_found" },
        ],
        [
          "invalid_restriction",
          fund("f3", { restriction_class: "general", ...entity }),
          { field: "restriction_class", reason: "not_allowed" },
        ],
        [
          "fund_text_invalid_characters",
          fund("f4", { name: "Bad\u202Ename", ...entity }),
          { field: "name", reason: "characters" },
        ],
        [
          "invalid_name",
          fund("f5", { name: "F".repeat(161), ...entity }),
          { field: "name", reason: "length" },
        ],
        [
          "binding_conflict",
          fund("bound", { name: "Another name", ...entity }),
          { field: "external_id", reason: "already_imported" },
        ],
      ];

      const rest: [string, unknown, ImportRowDetail][] = [
        [
          "identifier_conflict",
          person("taken"),
          { field: "external_id", reason: "already_imported" },
        ],
        [
          "invalid_donor_type",
          person("d2", { type: "household" }),
          { field: "type", reason: "not_allowed" },
        ],
        [
          "invalid_email",
          person("d3", { email: "ada at example" }),
          { field: "email", reason: "format" },
        ],
        [
          "email_conflict",
          person("d4", { email: "D1@example.test" }),
          { field: "email", reason: "in_use" },
        ],
        [
          "duplicate_id",
          person("d1"),
          { field: "external_id", reason: "repeated" },
        ],
        ["wrong_order", fund("f6", entity), { field: "kind", reason: "order" }],
        [
          "invalid_gift",
          gift("g1", `core:${open}`, { currency: "USD" }),
          { field: "currency", reason: "format" },
        ],
        [
          "invalid_gift",
          gift("g2", `core:${open}`, { gift_date: "2026-02-30" }),
          { field: "gift_date", reason: "format", value: "2026-02-30" },
        ],
        [
          "invalid_gift",
          gift("g3", `core:${open}`, { is_anonymous: "no" }),
          { field: "is_anonymous", reason: "wrong_type" },
        ],
        [
          "invalid_gift",
          gift("g4", `core:${open}`, { lines: [] }),
          { field: "lines", reason: "count" },
        ],
        [
          "invalid_allocation",
          gift("g5", `core:${open}`, {
            lines: [
              { kind: "fund", target_ref: `core:${open}`, amount: "500" },
              { kind: "fund", target_ref: `core:${open}`, amount: "5.00" },
            ],
          }),
          { field: "lines.2.amount", reason: "amount_format", value: "5.00" },
        ],
        [
          "invalid_allocation",
          gift("g6", `core:${open}`, {
            lines: [
              { kind: "team", target_ref: `core:${open}`, amount: "1000" },
            ],
          }),
          { field: "lines.1.kind", reason: "not_allowed" },
        ],
        [
          "invalid_reference",
          gift("g7", "Water wells"),
          { field: "lines.1.target_ref", reason: "format" },
        ],
        [
          "target_unavailable",
          gift("g8", "ext:nothing"),
          { field: "lines.1.target_ref", reason: "not_found" },
        ],
        [
          "entity_mismatch",
          gift("g9", `core:${open}`, {
            lines: [
              { kind: "fund", target_ref: `core:${open}`, amount: "500" },
              { kind: "fund", target_ref: `core:${other}`, amount: "500" },
            ],
          }),
          { field: "lines", reason: "entities_differ" },
        ],
        [
          "allocation_sum",
          gift("g10", `core:${open}`, { amount: "1001" }),
          {
            field: "amount",
            reason: "lines_differ",
            value: "1001",
            total: "1000",
          },
        ],
        [
          "currency_mismatch",
          gift("g11", `core:${open}`, { currency: "eur" }),
          { field: "currency", reason: "entity_currency" },
        ],
      ];

      const cases = [...owners, ...rest];

      const definition = await db.query(
        "SELECT pg_get_functiondef('tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)'::regprocedure) AS text",
      );

      const known = [
        ...readText(readColumn(definition.rows[0], "text")).matchAll(
          /problem := '([a-z_]+)'/g,
        ),
      ].map(([, code]) => code);

      expect(known.length).toBeGreaterThan(20);
      expect(new Set(cases.map(([code]) => code))).toEqual(new Set(known));

      const status = await checkParsed(A, [
        ...owners.map(([, row]) => ({ row })),
        { row: person("d1", { email: "d1@example.test" }) },
        ...rest.map(([, row]) => ({ row })),
      ]);

      expect(status.errors.map(({ code, detail }) => [code, detail])).toEqual(
        cases.map(([code, , detail]) => [code, detail]),
      );
      expect(status.rejected).toBe(cases.length);
    });

    it("has nothing to add to a code it doesn't know, and never stops the check for it", async () => {
      const { A } = await world();
      const batch = await openBatch(A);

      await resetRole(db);

      const { rows } = await db.query(
        `SELECT tenant_guard.describe_import_rejection($1, $2, 1, $3, code, input, NULL) AS detail
           FROM (VALUES ('a_later_code', '{"kind":"donor"}'::jsonb),
                        ('allocation_sum', '{"kind":"gift","lines":[{"amount":"ten"}]}'),
                        ('target_unavailable', '{"kind":"gift","lines":"none"}'),
                        ('invalid_gift', '[]')) AS r (code, input)`,
        [A.tenant, batch, SOURCE],
      );

      expect(rows).toEqual([
        { detail: null },
        { detail: null },
        { detail: { field: "donor_ref", reason: "not_found" } },
        { detail: null },
      ]);
    });

    it("keeps the two checks it stands on: an alias that repeats the whole legal name, and a type Core does not use", async () => {
      const { A } = await world();

      const status = await check(A, [
        worker("w1", {
          legal_name: "Private Name",
          alias: "Name Private",
          security_level: "high_risk",
        }),
        person("d1", { type: "household" }),
      ]);

      expect(detailsOf(status)).toEqual([
        [
          1,
          "distinct_alias_required",
          { field: "alias", reason: "needs_other_name" },
        ],
        [2, "invalid_donor_type", { field: "type", reason: "not_allowed" }],
      ]);
    });

    it("never keeps or shows a name, an email, an alias or a worker's identifier", async () => {
      const { A } = await world();
      const core = `core:${await addFund(A)}`;

      const secrets = [
        "Marguerite",
        "Lantern",
        "Philippa",
        "philippa@private.test",
        "john-smith",
      ];

      const named = { legal_name: "Marguerite Hale", alias: "Lantern Hale" };

      const status = await check(A, [
        worker("john-smith", { ...named, security_level: "Marguerite" }),
        worker("john-smith", { ...named, note: "Marguerite" }),
        worker("john-smith", { ...named, legal_name: 7 }),
        worker("john-smith", {
          ...named,
          legal_name: "Marguerite ".repeat(30),
        }),
        worker("john-smith", { ...named, alias: "Lantern ".repeat(30) }),
        worker("john-smith", {
          ...named,
          alias: "Hale Marguerite",
          security_level: "restricted",
        }),
        worker("john-smith", { ...named, legal_entity_id: "Marguerite" }),
        worker("john-smith", { ...named, source: "Marguerite" }),
        worker("john-smith", { legal_name: "Someone Else" }),
        worker("john-smith", named),
        person("d1", { name: "Philippa ".repeat(40) }),
        person("d1", { name: "Philippa", email: "philippa at private" }),
        person("d1", { name: "Philippa", type: "Philippa Grey" }),
        person("d1", { email: "philippa@private.test" }),
        person("d2", { name: "Philippa", email: "PHILIPPA@private.test" }),
        worker("john-smith", named),
        gift("g1", core, {
          lines: [
            { kind: "worker", target_ref: "ext:john-smithe", amount: "1000" },
          ],
        }),
        gift("g2", core, { gift_date: "Philippa" }),
        gift("g3", core, { currency: "Philippa" }),
        gift("g4", core, { donor_ref: "Philippa" }),
      ]);

      expect(status.errors.map(({ row_no }) => row_no)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 15, 16, 17, 18, 19, 20,
      ]);
      expect(status.errors.every(({ detail }) => detail !== null)).toBe(true);

      const kept = (await storedRows(status.batch_id))
        .filter(({ code }) => code !== null)
        .map(({ stored }) => stored);

      for (const secret of secrets) {
        expect(JSON.stringify(status), secret).not.toMatch(
          new RegExp(secret, "i"),
        );
        expect(JSON.stringify(kept), secret).not.toMatch(
          new RegExp(secret, "i"),
        );
      }
    });

    it("shows an amount or a date only in the form of one", async () => {
      const { A } = await world();
      const core = `core:${await addFund(A)}`;

      const amounts = {
        shown: ["-500", "0", "10.00", "0.5", "-1234567.89", "999999999999.50"],
        hidden: [
          "0812345678",
          "007.50",
          "4242424242424242",
          "-1234567890123",
          "1.5551234567",
          "1,000.00",
          "10,50",
          "555.123.4567",
          "555-123-4567",
          "123-45-6789",
          "+500",
          " 500",
          "10 Philippa",
          "",
        ],
      };

      const dates = {
        shown: ["2026-02-30", "2026-13-45", "0000-01-01"],
        hidden: [
          "123-45-6789",
          "12-34-5678",
          "2026-5-1",
          "2026/05/01",
          "05/01/2026",
          "1.5.2026",
          "2026-05-01T10:00:00Z",
          "2026-05-01 5551234567",
          "20260501",
          "0812345678",
          "Philippa 2026-05-01",
          "",
        ],
      };

      const cases = [
        ...amounts.shown.map((value) => ({
          row: { amount: value },
          detail: { field: "amount", reason: "amount_format", value },
        })),
        ...amounts.hidden.map((value) => ({
          row: { amount: value },
          detail: { field: "amount", reason: "amount_format" },
        })),
        ...amounts.shown.map((value) => ({
          row: { lines: [{ kind: "fund", target_ref: core, amount: value }] },
          detail: { field: "lines.1.amount", reason: "amount_format", value },
        })),
        ...amounts.hidden.map((value) => ({
          row: { lines: [{ kind: "fund", target_ref: core, amount: value }] },
          detail: { field: "lines.1.amount", reason: "amount_format" },
        })),
        ...dates.shown.map((value) => ({
          row: { gift_date: value },
          detail: { field: "gift_date", reason: "format", value },
        })),
        ...dates.hidden.map((value) => ({
          row: { gift_date: value },
          detail: { field: "gift_date", reason: "format" },
        })),
        {
          row: { amount: "9999999999999" },
          detail: { field: "amount", reason: "lines_differ", total: "1000" },
        },
      ];

      const status = await everyError(
        A,
        await check(A, [
          person("d1"),
          ...cases.map(({ row }, index) => gift(`g${index}`, core, row)),
        ]),
      );

      expect(status.errors.map(({ detail }) => detail)).toEqual(
        cases.map(({ detail }) => detail),
      );
    });

    it("shows what the lines add up to with up to twelve digits, and never a longer number", async () => {
      const { A } = await world();
      const funds = [`core:${await addFund(A)}`, `core:${await addFund(A)}`];

      const sums = [
        { amounts: ["999999999998", "1"], total: "999999999999" },
        { amounts: ["999999999999", "1"] },
        { amounts: ["411111111111110", "1"] },
      ];

      const status = await check(A, [
        person("d1"),
        ...sums.map(({ amounts }, index) =>
          gift(`g${index}`, "", {
            lines: amounts.map((amount, line) => ({
              kind: "fund",
              target_ref: funds[line],
              amount,
            })),
          }),
        ),
      ]);

      expect(status.errors.map(({ detail }) => detail)).toEqual(
        sums.map(({ total }) => ({
          field: "amount",
          reason: "lines_differ",
          value: "1000",
          ...(total && { total }),
        })),
      );
    });

    it("keeps the field and the reason, never the text, of every other field of all four kinds of row", async () => {
      const { A } = await world();
      const core = `core:${await addFund(A)}`;

      await importFile(A, [
        worker("maria-santos", {
          legal_name: "Private Name",
          alias: "Lantern",
          security_level: "high_risk",
        }),
        worker("john-smith"),
      ]);

      const line = (extra: UnvalidatedFields) => ({
        lines: [{ kind: "fund", target_ref: core, amount: "1000", ...extra }],
      });

      const unknown = { reason: "unknown_field" };
      const source = { field: "source", reason: "other_source" };
      const taken = { field: "external_id", reason: "already_imported" };
      const entity = { field: "legal_entity_id", reason: "not_found" };
      const donorRef = { field: "donor_ref", reason: "not_found" };
      const target = { field: "lines.1.target_ref", reason: "not_found" };

      const cases: [FileLine, string, ImportRowDetail][] = [
        [worker("john-smith", { alias: "New" }), "binding_conflict", taken],
        [worker("w1", { Philippa: "x" }), "invalid_row", unknown],
        [worker("w1", { source: "Philippa" }), "invalid_row", source],
        [
          worker("w1", { security_level: "Philippa" }),
          "invalid_row",
          { field: "security_level", reason: "not_allowed" },
        ],
        [
          worker("w1", { legal_entity_id: "Philippa" }),
          "invalid_entity",
          entity,
        ],
        [fund("maria-santos"), "binding_conflict", taken],
        [fund("f1", { Philippa: "x" }), "invalid_row", unknown],
        [fund("f1", { source: "Philippa" }), "invalid_row", source],
        [
          fund("f1", { restriction_class: "Philippa" }),
          "invalid_row",
          { field: "restriction_class", reason: "not_allowed" },
        ],
        [fund("f1", { legal_entity_id: "Philippa" }), "invalid_entity", entity],
        [person("john-smith"), "binding_conflict", taken],
        [person("d2", { Philippa: "x" }), "invalid_row", unknown],
        [person("d2", { source: "Philippa" }), "invalid_row", source],
        [
          person("d2", { type: "Philippa" }),
          "invalid_donor_type",
          { field: "type", reason: "not_allowed" },
        ],
        [
          person("d2", { kind: "Maria" }),
          "invalid_row",
          { field: "kind", reason: "not_allowed" },
        ],
        [
          person("d1"),
          "duplicate_id",
          { field: "external_id", reason: "repeated" },
        ],
        [gift("john-smith", core), "binding_conflict", taken],
        [gift("g1", "ext:maria-santos"), "target_unavailable", target],
        [
          gift(
            "g1",
            core,
            line({ kind: "worker", target_ref: "ext:maria-santo" }),
          ),
          "target_unavailable",
          target,
        ],
        [
          gift("g1", core, { donor_ref: "ext:john-smith" }),
          "target_unavailable",
          donorRef,
        ],
        [
          gift("g1", core, line({ kind: "Maria" })),
          "invalid_row",
          { field: "lines.1.kind", reason: "not_allowed" },
        ],
        [
          gift("g1", core, line({ Philippa: "x" })),
          "invalid_row",
          { field: "lines.1", reason: "unknown_field" },
        ],
        [gift("g1", core, { Philippa: "x" }), "invalid_row", unknown],
        [gift("g1", core, { source: "Philippa" }), "invalid_row", source],
        [
          gift("g1", core, { currency: "Tom" }),
          "invalid_gift",
          { field: "currency", reason: "format" },
        ],
        [
          gift("g1", core, { currency: "tom" }),
          "currency_mismatch",
          { field: "currency", reason: "entity_currency" },
        ],
        [
          gift("g1", core, { gift_date: "123-45-6789" }),
          "invalid_gift",
          { field: "gift_date", reason: "format" },
        ],
        [
          gift("g1", core, { amount: "0812345678" }),
          "invalid_gift",
          { field: "amount", reason: "amount_format" },
        ],
      ];

      const firstDonor = 10;

      const status = await check(A, [
        ...cases.slice(0, firstDonor).map(([row]) => row),
        person("d1"),
        ...cases.slice(firstDonor).map(([row]) => row),
      ]);

      expect(status.errors.map(({ code, detail }) => [code, detail])).toEqual(
        cases.map(([, code, detail]) => [code, detail]),
      );

      const stored = await rejectedRows(status.batch_id);
      expect(stored.map(({ detail }) => detail)).toEqual(
        cases.map((entry) => entry[2]),
      );

      const fromFile =
        /philippa|maria|santo|john|smith|\btom\b|lantern|123-45|08123/i;

      expect(JSON.stringify(stored)).not.toMatch(fromFile);
      expect(JSON.stringify(status)).not.toMatch(fromFile);
      expect(shownFor(status).join("\n")).not.toMatch(fromFile);
    });

    it("never repeats a word of the file, whichever field holds it and whatever else is wrong", async () => {
      const { A } = await world();
      const core = `core:${await addFund(A)}`;
      const word = "Philippa";

      const kinds = [
        worker("", {
          alias: "Lantern",
          security_level: "standard",
          legal_entity_id: A.entity,
        }),
        fund("", { legal_entity_id: A.entity }),
        person("", { email: "someone@example.test", type: "individual" }),
        gift("", core, { donor_ref: "ext:p0" }),
      ];

      const forms = [word, `ext:${word}`, { [word]: word }, [word]];
      const faults = [7, "!", null];

      const rows = kinds.flatMap((base, index) => {
        const fields = Object.keys(base);
        const [line] = gift("", core).lines;

        const withWord: UnvalidatedFields[] = [
          { [word]: "x" },
          ...fields.flatMap((field) =>
            forms.map((form) => ({ [field]: form })),
          ),
          ...("lines" in base
            ? [
                { lines: [{ ...line, [word]: "x" }] },
                ...Object.keys(line ?? {}).flatMap((field) =>
                  forms.map((form) => ({
                    lines: [{ ...line, [field]: form }],
                  })),
                ),
              ]
            : []),
        ];

        return withWord.flatMap((change, position) => [
          ...(position === 0 && base.kind === "donor" ? [person("p0")] : []),
          { ...base, external_id: `k${index}n${position}`, ...change },
          ...fields
            .filter((field) => !(field in change))
            .flatMap((field, fault) => ({
              ...base,
              external_id: `k${index}n${position}f${fault}`,
              ...change,
              [field]: faults[(position + fault) % faults.length],
            })),
        ]);
      });

      const parsed = await everyError(A, await check(A, rows));

      const unread = await everyError(
        A,
        await checkParsed(
          A,
          rows.map((row) => ({ row })),
        ),
      );

      const noted = await everyError(
        A,
        await checkParsed(A, [
          ...[word, `lines.1.${word}`, `lines.${word}`, "name", "kind"].map(
            (field) => ({
              row: null,
              code: "invalid_row",
              detail: { field, reason: "unknown_field", value: word },
            }),
          ),
          {
            row: null,
            code: "invalid_row",
            detail: { field: "name", reason: word.toLowerCase() },
          },
        ]),
      );

      expect(parsed.rejected).toBeGreaterThan(400);
      expect(unread.rejected).toBeGreaterThan(400);
      expect(noted.rejected).toBe(6);
      expect(
        new Set(parsed.errors.map(({ detail }) => detail?.field)).size,
      ).toBeGreaterThan(15);

      for (const status of [parsed, unread, noted]) {
        const stored = await rejectedRows(status.batch_id);
        expect(stored).toHaveLength(status.rejected);
        expect(JSON.stringify(stored)).not.toMatch(/philippa/i);
        expect(JSON.stringify(status)).not.toMatch(/philippa/i);
        expect(shownFor(status).join("\n")).not.toMatch(/philippa/i);
      }
    });

    it("answers alike for a fund that is closed, reserved, unknown or another organization's", async () => {
      const { A, B } = await world();

      const targets = [
        await addFund(B),
        await addFund(A, { active: false }),
        await addFund(A, { purpose: "fee_cover" }),
        randomUUID(),
      ].map((id) => `core:${id}`);

      const status = await check(A, [
        person("d1"),
        ...targets.map((target, index) => gift(`g${index}`, target)),
      ]);

      expect(detailsOf(status)).toEqual(
        targets.map((_target, index) => [
          index + 2,
          "target_unavailable",
          { field: "lines.1.target_ref", reason: "not_found" },
        ]),
      );
    });

    it("names the line that is wrong when an earlier line is right", async () => {
      const { A } = await world();
      const open = await addFund(A);

      const status = await check(A, [
        fund("f1"),
        person("d1"),
        gift("g1", "ext:f1", {
          lines: [
            { kind: "fund", target_ref: "ext:f1", amount: "400" },
            { kind: "fund", target_ref: `core:${open}`, amount: "500" },
            { kind: "fund", target_ref: "ext:f2", amount: "100" },
          ],
        }),
      ]);

      expect(detailsOf(status)).toEqual([
        [
          3,
          "target_unavailable",
          { field: "lines.3.target_ref", reason: "not_found" },
        ],
      ]);
    });

    it("accepts rows from a worker that sends no explanation, and ignores one it can't read", async () => {
      const { A } = await world();

      const status = await checkParsed(A, [
        { row: null, code: "invalid_row" },
        { row: null, code: "invalid_row", detail: "phone" },
        {
          row: null,
          code: "invalid_row",
          detail: { field: "First Name", reason: "Not Allowed", value: "Ada" },
        },
        {
          row: null,
          code: "invalid_row",
          detail: {
            field: "name",
            reason: "wrong_type",
            value: "Ada",
            more: 1,
          },
        },
        { row: null, code: "a_code_nobody_explained" },
        {
          row: null,
          code: "invalid_row",
          detail: { field: "lines.2", reason: "unknown_field" },
        },
        {
          row: null,
          code: "invalid_row",
          detail: { field: "phone", reason: "unknown_field" },
        },
        {
          row: null,
          code: "invalid_row",
          detail: { field: "amount", reason: "wrong_type", value: "500" },
        },
      ]);

      expect(status.errors.map(({ detail }) => detail)).toEqual([
        null,
        null,
        null,
        { field: "name", reason: "wrong_type" },
        null,
        { field: "lines.2", reason: "unknown_field" },
        { reason: "unknown_field" },
        { field: "amount", reason: "wrong_type" },
      ]);
    });

    it("keeps an explanation only on a rejected row, in its own four short parts", async () => {
      const { A } = await world();
      const batch = await openBatch(A);

      const insert = async (code: string | null, detail: unknown) => {
        await db.query("BEGIN");

        try {
          await db.query(
            `INSERT INTO private.import_rows (tenant_id, batch_id, row_no, kind, external_id, payload, row_hash, code, detail)
             VALUES ($1, $2, 1, $3, $4, $5::jsonb, $6, $7, $8::jsonb)`,
            [
              A.tenant,
              batch,
              code === null ? "donor" : null,
              code === null ? "d1" : null,
              code === null ? "{}" : null,
              "0".repeat(64),
              code,
              JSON.stringify(detail),
            ],
          );

          return "stored";
        } catch (error) {
          return constraintError.parse(error).constraint;
        } finally {
          await db.query("ROLLBACK");
        }
      };

      const refused = "import_rows_detail_check";
      await expect(insert("invalid_row", { field: "name" })).resolves.toBe(
        "stored",
      );
      await expect(
        insert("invalid_gift", { field: "gift_date", value: "2026-02-30" }),
      ).resolves.toBe("stored");
      await expect(
        insert("invalid_allocation", { field: "lines.2.amount", value: "0" }),
      ).resolves.toBe("stored");
      await expect(
        insert("invalid_row", { field: "name", value: "Ada" }),
      ).resolves.toBe(refused);
      await expect(insert("invalid_row", { value: "Ada" })).resolves.toBe(
        refused,
      );
      await expect(insert(null, { field: "name" })).resolves.toBe(refused);
      await expect(insert("invalid_row", "name")).resolves.toBe(refused);
      await expect(insert("invalid_row", ["name"])).resolves.toBe(refused);
      await expect(insert("invalid_row", { email: "a@b" })).resolves.toBe(
        refused,
      );
      await expect(
        insert("invalid_gift", { field: "amount", value: "x".repeat(1100) }),
      ).resolves.toBe(refused);
    });
  });

  describe("a gift dated in the future", () => {
    it("is judged by today where its legal entity is based", async () => {
      const { A } = await world();
      const behind = await addEntity(A, "Pago Pago office");
      await setZone(A.entity, KIRITIMATI);
      await setZone(behind, PAGO_PAGO);
      const ahead = `core:${await addFund(A)}`;
      const late = `core:${await addFund(A, { entity: behind })}`;
      const day = await dateIn(`now() AT TIME ZONE '${KIRITIMATI}'`);

      const status = await check(A, [
        person("d1"),
        gift("g1", ahead, { gift_date: day }),
        gift("g2", late, { gift_date: day }),
      ]);

      expect(detailsOf(status)).toEqual([
        [
          3,
          "gift_date_in_future",
          { field: "gift_date", reason: "future", value: day },
        ],
      ]);
      expect(status.expected).toMatchObject({
        counts: { donor: 1, gift: 1 },
        totals: { [`${A.entity}/usd`]: "1000" },
      });
      expect(Object.keys(status.expected?.totals ?? {})).toHaveLength(1);
    });

    it("is refused only when no place on earth has reached the day, while the legal entity has no time zone", async () => {
      const { A } = await world();
      const target = `core:${await addFund(A)}`;
      const latest = "now() AT TIME ZONE 'UTC' + interval '14 hours'";
      const today = await dateIn(latest);
      const later = await dateIn(`${latest} + interval '2 days'`);

      const status = await check(A, [
        person("d1"),
        gift("g1", target, { gift_date: today }),
        gift("g2", target, { gift_date: later }),
      ]);

      expect(status.errors.map(({ row_no, code }) => [row_no, code])).toEqual([
        [3, "gift_date_in_future"],
      ]);

      await resetRole(db);

      const edges = await db.query(
        `SELECT tenant_guard.import_gift_date_in_future($1, $2, day) AS last_day,
                tenant_guard.import_gift_date_in_future($1, $2, day + 1) AS next_day,
                tenant_guard.import_gift_date_in_future($3, $2, day + 1) AS elsewhere
           FROM (SELECT (${latest})::date AS day) AS d`,
        [A.tenant, A.entity, randomUUID()],
      );

      expect(edges.rows).toEqual([
        { last_day: false, next_day: true, elsewhere: true },
      ]);
    });

    it("is found by the release runbook in every import that can still bring it in", async () => {
      const { A } = await world();
      await setZone(A.entity, PAGO_PAGO);

      const tomorrow = await dateIn(
        `(now() AT TIME ZONE '${PAGO_PAGO}') + INTERVAL '1 day'`,
      );

      const target = `core:${await addFund(A)}`;
      const file = [person("d1"), gift("g1", target)];
      const finished = await openBatch(A);
      const validating = await openBatch(A);
      const paused = await openBatch(A);
      const halfway = await openBatch(A);

      const stage = async (batch: string, lines: unknown[], eof: boolean) => {
        const claim = await claimFor(db, "validate", batch);

        const bytes = Buffer.from(
          lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
        );

        return ok(
          await stageImportChunkRpc(
            db,
            parseImportChunk(claim, { bytes, eof }),
          ),
        );
      };

      for (const batch of [finished, validating, paused, halfway]) {
        await stage(batch, file, false);
      }

      await resetRole(db);
      await db.query(
        `INSERT INTO private.import_rows (tenant_id, batch_id, row_no, kind, external_id, payload, row_hash)
         SELECT tenant_id, batch_id, row_no + 1, kind, 'checked-earlier',
                jsonb_set(payload, '{gift_date}', to_jsonb($2::text)), row_hash
           FROM private.import_rows WHERE batch_id = ANY($1) AND kind = 'gift'`,
        [[finished, validating, paused, halfway], tomorrow],
      );
      await db.query(
        "UPDATE private.import_batches SET state = 'paused', next_at = NULL, problem = 'authority_revoked' WHERE id = $1",
        [paused],
      );
      await expect(stage(finished, [], true)).resolves.toMatchObject({
        state: "ready",
      });
      await expect(check(A, file)).resolves.toMatchObject({ state: "ready" });
      await stage(halfway, [], true);
      const { digest, expected } = await read(A, halfway);
      ok(
        await commitImportRpc(db, A.admin, {
          p_batch_id: halfway,
          p_digest: digest,
          p_expected: expected,
          p_reason: "Reviewed the dry run totals",
        }),
      );
      await resetRole(db);
      await db.query(
        "UPDATE private.import_batches SET state = 'paused', next_at = NULL, problem = 'authority_revoked' WHERE id = $1 AND state = 'committing'",
        [halfway],
      );

      const runbook = readFileSync(
        new URL("../../../../docs/ops/release-job.md", import.meta.url),
        "utf-8",
      );

      const [query] =
        /SELECT b\.state, r\.tenant_id, r\.batch_id[^;]+/.exec(runbook) ?? [];

      const found = await db.query(readText(query));

      const listed = found.rows
        .map((row) => runbookRow.parse(row))
        .filter(({ tenant_id }) => tenant_id === A.tenant)
        .map(({ state, batch_id }) => [state, batch_id]);

      expect(new Map(listed.map(([state, id]) => [id, state]))).toEqual(
        new Map([
          [finished, "ready"],
          [validating, "validating"],
          [paused, "paused"],
          [halfway, "paused"],
        ]),
      );
    });

    it("stays unchanged when the same file is checked again, and is refused under a new ID", async () => {
      const { A } = await world();
      await setZone(A.entity, KIRITIMATI);
      const target = `core:${await addFund(A)}`;
      const day = await dateIn(`now() AT TIME ZONE '${KIRITIMATI}'`);
      const file = [person("d1"), gift("g1", target, { gift_date: day })];
      await importFile(A, file);
      await setZone(A.entity, PAGO_PAGO);

      await expect(check(A, file)).resolves.toMatchObject({
        state: "ready",
        rejected: 0,
        expected: { created: 0, unchanged: 2 },
      });

      const renamed = await check(A, [
        person("d1"),
        gift("g2", target, { gift_date: day }),
      ]);

      expect(renamed).toMatchObject({
        state: "rejected",
        errors: [{ row_no: 2, code: "gift_date_in_future" }],
      });
    });
  });

  describe("a finished or running reversal", () => {
    async function gifts(t: ImportTenantFixture) {
      await resetRole(db);

      return (
        await db.query(
          "SELECT id FROM public.posted_gifts WHERE tenant_id = $1",
          [t.tenant],
        )
      ).rowCount;
    }

    it("counts the people archived and kept, and the gifts that stay", async () => {
      const { A } = await world();
      const target = `core:${await addFund(A)}`;

      const batch = await importFile(A, [
        person("d1"),
        person("d2"),
        person("d3"),
        gift("g1", target),
      ]);

      await end(A, batch, "reverse");
      await expect(read(A, batch)).resolves.toMatchObject({
        state: "reversing",
        reversal: {
          people_archived: 0,
          people_kept: 0,
          gifts_stay: null,
          funds_stay: null,
        },
      });
      await reverseAll(batch);

      const status = await read(A, batch);
      expect(status.state).toBe("reversed");
      expect(status.reversal).toEqual({
        people_archived: 2,
        people_kept: 1,
        gifts_stay: 1,
        funds_stay: 0,
      });
      await expect(gifts(A)).resolves.toBe(1);
    });

    it("counts what a stopped import had written before it stopped", async () => {
      const { A } = await world();
      const closing = await addFund(A);

      const batch = await confirm(A, [
        fund("f1"),
        person("d1"),
        person("d2"),
        gift("g1", "ext:f1"),
        gift("g2", `core:${closing}`, { donor_ref: "ext:d2" }),
      ]);

      await resetRole(db);
      await db.query(
        "UPDATE public.funds SET is_active = false WHERE id = $1",
        [closing],
      );
      await applyUntilSettled(db, batch);
      await expect(read(A, batch)).resolves.toMatchObject({
        state: "paused",
        phase: "apply",
        reversal: null,
      });

      await end(A, batch, "stop");
      await reverseAll(batch);

      const status = await read(A, batch);
      expect(status.state).toBe("stopped");
      expect(status.reversal).toEqual({
        people_archived: 1,
        people_kept: 1,
        gifts_stay: 1,
        funds_stay: 1,
      });
    });

    it("counts only the people it has reached while it is paused halfway", async () => {
      const { A } = await world();

      const batch = await importFile(
        A,
        Array.from({ length: 27 }, (_, index) => person(`d${index + 1}`)),
      );

      await end(A, batch, "reverse");
      await expect(reverseChunk(batch)).resolves.toMatchObject({
        state: "reversing",
      });
      await resetRole(db);
      await db.query(
        `UPDATE private.import_batches SET state = 'paused', next_at = NULL, problem = 'authority_revoked'
          WHERE id = $1`,
        [batch],
      );

      const status = await read(A, batch);
      expect(status).toMatchObject({ state: "paused", phase: "reverse" });
      expect(status.reversal).toEqual({
        people_archived: 25,
        people_kept: 0,
        gifts_stay: null,
        funds_stay: null,
      });
    });

    it("leaves out what an earlier import brought in", async () => {
      const { A } = await world();
      const target = `core:${await addFund(A)}`;
      const first = [person("d1"), gift("g1", target)];
      await importFile(A, first);

      const batch = await importFile(A, [
        person("d1"),
        person("d2"),
        gift("g1", target),
        gift("g2", target),
        gift("g3", target),
      ]);

      await end(A, batch, "reverse");
      await reverseAll(batch);

      expect((await read(A, batch)).reversal).toEqual({
        people_archived: 1,
        people_kept: 0,
        gifts_stay: 2,
        funds_stay: 0,
      });
      await expect(gifts(A)).resolves.toBe(3);
    });
  });

  describe("the status", () => {
    it("names its source, its day and the legal entities of its own organization", async () => {
      const { A, B } = await world();
      const second = await addEntity(A, "Second entity");
      const before = Date.now();

      const status = await check(A, [
        person("d1"),
        gift("g1", `core:${await addFund(A)}`),
        gift("g2", `core:${await addFund(A, { entity: second })}`),
      ]);

      expect(status.source).toBe(SOURCE);
      expect(
        Math.abs(Date.parse(status.created_at ?? "") - before),
      ).toBeLessThan(60_000);
      expect(status.legal_entities).toEqual({
        [A.entity]: "WP13 Entity a",
        [second]: "Second entity",
      });

      await resetRole(db);
      await db.query(
        `UPDATE private.import_batches
            SET expected = jsonb_set(expected, ARRAY['totals', $2 || '/usd'], '"5"')
          WHERE id = $1`,
        [status.batch_id, B.entity],
      );

      const answer = await db.query(
        "SELECT tenant_guard.import_batch_status($1, $2, 0)->'legal_entities' AS names",
        [A.tenant, status.batch_id],
      );

      expect(readColumn(answer.rows[0], "names")).toEqual(
        status.legal_entities,
      );
    });

    it("stays closed to everyone but an administrator who may import, and its helpers to every request", async () => {
      const { A, B } = await world();
      const { batch_id } = await check(A, [person("d1"), person("d1")]);
      const args = { p_batch_id: batch_id, p_after: 0 };

      for (const actor of [A.finance, A.donor, B.admin]) {
        await expect(
          readImportBatchRpc(db, actor, args),
        ).resolves.toMatchObject({ ok: false });
      }

      await revokeAssignment(db, A.secondAdmin.assignment);
      await expect(
        readImportBatchRpc(db, A.secondAdmin, args),
      ).resolves.toMatchObject({ ok: false });

      for (const sql of [
        `SELECT tenant_guard.describe_import_rejection('${A.tenant}', '${batch_id}', 2, 'old-crm', 'duplicate_id', '{}', '{}')`,
        `SELECT tenant_guard.import_gift_date_in_future('${A.tenant}', '${A.entity}', '2026-01-01')`,
        `SELECT detail FROM private.import_rows WHERE batch_id = '${batch_id}'`,
      ]) {
        const refused = { ok: false, code: "42501" };
        await expect(callAsActor(db, A.admin, sql)).resolves.toMatchObject(
          refused,
        );
        await expect(callAsService(db, sql)).resolves.toMatchObject(refused);
        await expect(callAsAnon(db, sql)).resolves.toMatchObject(refused);
      }
    });
  });

  it("goes up, down and up again, and a second run changes nothing", async () => {
    const replay = await openMigrationReplay(ADMIN_URL, MIGRATION);
    const operator = new Client({ connectionString: replay.url });

    const source = (name: string) =>
      readFileSync(`supabase/migrations/${name}`, "utf-8");

    const committed = /Check begins\n([\s\S]+?)-- Check ends/
      .exec(source(MIGRATION))?.[1]
      ?.replaceAll(/^-- /gm, "");

    async function state() {
      const result = await operator.query(
        `SELECT (SELECT string_agg(md5(pg_get_functiondef(f)) || f::regproc::text, ',' ORDER BY f::text COLLATE "C")
                   FROM unnest(ARRAY[
                     'tenant_guard.stage_import_chunk(uuid,uuid,bigint,bigint,bigint,jsonb,boolean)',
                     'tenant_guard.import_batch_status(uuid,uuid,bigint)']::regprocedure[]) AS f) AS bodies,
                (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_attribute
                  WHERE attrelid = 'private.import_rows'::regclass AND attnum > 0 AND NOT attisdropped) AS columns,
                has_schema_privilege('tenant_guard', 'tenant_guard', 'CREATE') AS may_create`,
      );

      return readRows(result.rows);
    }

    async function isCommitted() {
      const result = await operator.query(committed ?? "");

      return readColumn(result.rows[0], "committed");
    }

    try {
      await operator.connect();
      const start = await state();
      await expect(isCommitted()).resolves.toBe(false);

      replay.apply(MIGRATION);
      const up = await state();
      expect(up).not.toEqual(start);
      await expect(isCommitted()).resolves.toBe(true);

      expect(() => replay.apply(MIGRATION)).toThrow(/Unexpected definition/);
      await expect(state()).resolves.toEqual(up);

      replay.apply(`rollback_${MIGRATION}`);
      await expect(state()).resolves.toEqual(start);
      await expect(isCommitted()).resolves.toBe(false);

      replay.apply(MIGRATION);
      await expect(state()).resolves.toEqual(up);
    } finally {
      await operator.end();
      await replay.close();
    }
  }, 400_000);
});
