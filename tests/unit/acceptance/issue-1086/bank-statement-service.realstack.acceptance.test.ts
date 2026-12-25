import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  addAccount,
  bankServiceFor,
  countsOf,
  storedFile,
} from "./bank-evidence-harness";
import type { Org } from "./bank-evidence-harness";
import type { BankFile } from "../../../../packages/api/src/admin/accounting/bank-reading";

const SIGNED = {
  layout: { separator: ",", headerRow: 1 },
  dateColumn: 2,
  dateOrder: "mdy",
  decimalMark: ".",
  amount: { kind: "signed", column: 4, moneyOut: "minus" },
  status: { kind: "all_posted" },
  descriptionColumn: 3,
  referenceColumn: null,
  accountColumn: null,
  currencyColumn: null,
} satisfies JsonObject;

const golden = (name: string) =>
  readFileSync(path.join(import.meta.dirname, "files", name));

function shelf(db: Client, who: Staff) {
  const kept = new Map<string, BankFile>();

  return {
    put: async (bytes: Uint8Array) => {
      const sha256 = createHash("sha256").update(bytes).digest("hex");

      const id = await storedFile(db, who, {
        sha: sha256,
        bytes: bytes.byteLength,
      });

      kept.set(id, { bytes, sha256 });

      return id;
    },
    files: {
      open: async (fileId: string) => {
        const file = kept.get(fileId);
        await role(db, null);

        const { rows } = await db.query(
          "SELECT status FROM private.stored_files WHERE id = $1",
          [fileId],
        );

        const [stored] = readRows(rows);

        if (file === undefined || stored === undefined) {
          return { outcome: "missing" as const };
        }

        return stored.status === "ready"
          ? { outcome: "kept" as const }
          : { outcome: "opened" as const, file };
      },
    },
  };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1086: a bank statement file from its columns to its rows",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const withService = async (
      run: (given: {
        org: Org;
        account: string;
        service: ReturnType<typeof bankServiceFor>;
        put: (bytes: Uint8Array) => Promise<string>;
      }) => Promise<void>,
    ) =>
      await inTx(db, async () => {
        const org = await oneEntityTenant(db);
        const account = await addAccount(db, org);
        const { files, put } = shelf(db, org.finance);
        await run({
          org,
          account,
          service: bankServiceFor(db, org.finance, files),
          put,
        });
      });

    const asking = (
      org: Org,
      bankAccountId: string,
      fileId: string,
      extra: JsonObject = {},
    ): JsonObject => ({
      legalEntityId: org.entity,
      bankAccountId,
      fileId,
      reading: SIGNED,
      replacesStatementId: null,
      ...extra,
    });

    it("reads the columns, checks, imports and shows a file", async () => {
      await withService(async ({ org, account, service, put }) => {
        const bytes = golden("good-signed.csv");
        const fileId = await put(bytes);
        await expect(
          service.readColumns({
            legalEntityId: org.entity,
            fileId,
            layout: {},
          }),
        ).resolves.toMatchObject({
          outcome: "answered",
          answer: {
            state: "read",
            file: { layout: { separator: ",", headerRow: 1 }, rowCount: 5 },
          },
        });

        const checked = await service.checkStatement(
          asking(org, account, fileId),
        );

        expect(checked).toMatchObject({
          outcome: "ready",
          readBack: { moneyInMinor: "5000", moneyOutMinor: "122050" },
          comparison: { newCount: 5, changedCount: 0, overlaps: [] },
        });

        if (checked.outcome !== "ready") {
          throw new Error("The file was not ready");
        }

        const command = asking(org, account, fileId, {
          comparisonSha256: checked.comparison.comparisonSha256,
          acceptsChanges: false,
          commandId: randomUUID(),
        });

        const imported = await service.importStatement(command);
        expect(imported).toMatchObject({
          outcome: "applied",
          rowCount: 5,
          newCount: 5,
          changedCount: 0,
          alreadyCount: 0,
        });

        const already = {
          outcome: "already_imported",
          statementId: command.commandId,
        };

        for (const again of [
          command,
          { ...command, commandId: randomUUID() },
          { ...command, commandId: randomUUID(), fileId: await put(bytes) },
        ]) {
          await expect(service.importStatement(again)).resolves.toMatchObject(
            already,
          );
        }

        await expect(
          service.checkStatement(asking(org, account, fileId)),
        ).resolves.toMatchObject(already);
        await expect(
          service.readColumns({
            legalEntityId: org.entity,
            fileId,
            layout: {},
          }),
        ).resolves.toEqual({ outcome: "invalid", reason: "file_missing" });

        const found = await service.getEvidence({ legalEntityId: org.entity });
        expect(found).toMatchObject({
          outcome: "found",
          evidence: {
            hasMore: false,
            statements: [{ fileId, rowCount: 5, standing: "live" }],
          },
        });

        if (found.outcome !== "found") {
          throw new Error("Nothing was found");
        }

        expect(
          found.evidence.observations
            .map(
              ({ bankDate, direction, amountMinor, rowNumber, sourceLane }) =>
                `${rowNumber} ${bankDate} ${direction} ${amountMinor} ${sourceLane}`,
            )
            .toSorted(),
        ).toEqual([
          "2 2026-03-04 money_out 250 statement_import",
          "3 2026-03-03 money_in 5000 statement_import",
          "4 2026-03-02 money_out 120000 statement_import",
          "5 2026-03-02 money_out 900 statement_import",
          "6 2026-03-02 money_out 900 statement_import",
        ]);
      });
    });

    it("shows which rows of the next file are here already", async () => {
      await withService(async ({ org, account, service, put }) => {
        const text = golden("good-signed.csv").toString("utf-8");
        const [, fee = ""] = text.split("\n");

        const first = asking(
          org,
          account,
          await put(golden("good-signed.csv")),
        );

        const checked = await service.checkStatement(first);

        if (checked.outcome !== "ready") {
          throw new Error("The file was not ready");
        }

        await service.importStatement({
          ...first,
          comparisonSha256: checked.comparison.comparisonSha256,
          acceptsChanges: false,
          commandId: randomUUID(),
        });

        const next = await put(
          Buffer.from(
            text.replace(fee, `${fee.replace("2.50", "3.75")}\n${fee}`),
          ),
        );

        await expect(
          service.checkStatement(asking(org, account, next)),
        ).resolves.toMatchObject({
          outcome: "ready",
          comparison: {
            newCount: 1,
            alreadyCount: 5,
            alreadyRanges: [[3, 7]],
            edgeCount: 4,
            edgeRows: [
              { row: 3, bankDate: "2026-03-04", amountMinor: 250 },
              { row: 5, amountMinor: 120_000 },
              { row: 6, amountMinor: 900 },
              { row: 7, amountMinor: 900 },
            ],
            overlaps: [{ newInsideCount: 1, missingInsideCount: 0 }],
          },
        });
      });
    });

    it("keeps which rows moved no money, and shows them before and after", async () => {
      await withService(async ({ org, account, service, put }) => {
        const text = golden("good-signed.csv").toString("utf-8");
        const fileId = await put(Buffer.from(text.replace("-2.50", "0.00")));
        const asked = asking(org, account, fileId);
        const checked = await service.checkStatement(asked);
        expect(checked).toMatchObject({
          outcome: "ready",
          readBack: { rowCount: 4, leftOutCount: 1, leftOutRanges: [[2, 2]] },
        });

        if (checked.outcome !== "ready") {
          throw new Error("The file was not ready");
        }

        await expect(
          service.importStatement({
            ...asked,
            comparisonSha256: checked.comparison.comparisonSha256,
            acceptsChanges: false,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ rowCount: 4, leftOutCount: 1 });
        await expect(
          service.getEvidence({ legalEntityId: org.entity }),
        ).resolves.toMatchObject({
          evidence: {
            statements: [{ leftOutCount: 1, leftOutRanges: [[2, 2]] }],
          },
        });
      });
    });

    it("keeps nothing of a file with one bad row, and names the row", async () => {
      await withService(async ({ org, account, service, put }) => {
        const text = golden("good-signed.csv").toString("utf-8");
        const fileId = await put(Buffer.from(text.replace("-2.50", "2,50")));
        const before = await countsOf(db, org.tenant);

        const problems = {
          outcome: "problems",
          problems: [{ code: "amount_unreadable", column: 4, rows: [[2, 2]] }],
        };

        await expect(
          service.checkStatement(asking(org, account, fileId)),
        ).resolves.toEqual({
          outcome: "problems",
          problems: [{ code: "extra_cell", column: 8, rows: [[2, 2]] }],
        });

        const quoted = await put(Buffer.from(text.replace("-2.50", '"2,50"')));
        await expect(
          service.checkStatement(asking(org, account, quoted)),
        ).resolves.toEqual(problems);
        await expect(
          service.importStatement(
            asking(org, account, quoted, {
              comparisonSha256: "a".repeat(64),
              acceptsChanges: false,
              commandId: randomUUID(),
            }),
          ),
        ).resolves.toEqual(problems);
        await expect(countsOf(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("answers what the database refuses in the same words", async () => {
      await withService(async ({ org, account, service, put }) => {
        const fileId = await put(golden("good-signed.csv"));
        await expect(
          service.importStatement(
            asking(org, account, fileId, {
              comparisonSha256: "a".repeat(64),
              acceptsChanges: false,
              commandId: randomUUID(),
            }),
          ),
        ).resolves.toEqual({ outcome: "stale" });
        await expect(
          service.addAccount({
            legalEntityId: org.entity,
            label: "Checking 12345678",
            last4: null,
            currency: "usd",
            commandId: randomUUID(),
          }),
        ).resolves.toEqual({
          outcome: "invalid",
          reason: "account_label_has_number",
        });
        await expect(
          service.confirmEvidence({
            legalEntityId: org.entity,
            bankAccountId: account,
            bankDate: null,
            direction: null,
            amountMinor: 0,
            explanation: "",
            replacesObservationId: null,
            commandId: randomUUID(),
          }),
        ).resolves.toEqual({ outcome: "invalid", reason: "bank_date_invalid" });
      });
    });

    it("confirms, replaces and withdraws by hand", async () => {
      await withService(async ({ org, account, service }) => {
        const command = {
          legalEntityId: org.entity,
          bankAccountId: account,
          bankDate: "2026-03-05",
          direction: "money_in",
          amountMinor: 5000,
          explanation: "Seen in online banking.",
          replacesObservationId: null,
          commandId: randomUUID(),
        };

        const first = await service.confirmEvidence(command);

        if (first.outcome !== "applied") {
          throw new Error("Not confirmed");
        }

        const second = await service.confirmEvidence({
          ...command,
          amountMinor: 5100,
          replacesObservationId: first.observationId,
          commandId: randomUUID(),
        });

        if (second.outcome !== "applied") {
          throw new Error("Not replaced");
        }

        await expect(
          service.withdrawEvidence({
            legalEntityId: org.entity,
            observationId: second.observationId,
            reason: "Wrong account.",
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied" });

        const later = await service.getEvidence({
          legalEntityId: org.entity,
          earlier: "shown",
        });

        if (later.outcome !== "found") {
          throw new Error("Expected bank activity");
        }

        expect(
          later.evidence.observations.map(
            ({ amountMinor, standing, sourceLane, canConfirmMatch }) =>
              `${amountMinor} ${standing} ${sourceLane} ${canConfirmMatch}`,
          ),
        ).toEqual(
          expect.arrayContaining([
            "5000 replaced staff_confirmed false",
            "5100 withdrawn staff_confirmed false",
          ]),
        );
      });
    });

    it("finds nothing for another person, another file or a question it does not know", async () => {
      await withService(async ({ org, account, service, put }) => {
        const nothing = { outcome: "not_permitted_or_not_found" };
        const fileId = await put(golden("good-signed.csv"));
        const reader = await staff(db, { tenant: org.tenant }, "development");

        const other = bankServiceFor(db, reader, {
          open: () => Promise.reject(new Error("The file was opened")),
        });

        await expect(
          other.getEvidence({ legalEntityId: org.entity }),
        ).resolves.toEqual(nothing);
        await expect(
          other.checkStatement(asking(org, account, fileId)),
        ).resolves.toEqual(nothing);
        await expect(
          service.checkStatement(asking(org, account, randomUUID())),
        ).resolves.toEqual({ outcome: "invalid", reason: "file_missing" });
        await expect(
          service.checkStatement(asking(org, randomUUID(), fileId)),
        ).resolves.toEqual(nothing);
        await expect(
          service.getEvidence({ legalEntityId: org.entity, tenantId: "x" }),
        ).resolves.toEqual(nothing);
        await expect(
          service.getEvidence({
            legalEntityId: org.entity,
            beforeDate: "2026-03-05",
          }),
        ).resolves.toEqual(nothing);
      });
    });

    it("never repeats a description in an answer that names a problem", async () => {
      await withService(async ({ org, account, service, put }) => {
        const fileId = await put(golden("good-signed.csv"));

        const answer = await service.checkStatement(
          asking(org, account, fileId, {
            reading: { ...SIGNED, dateOrder: "ymd", descriptionColumn: 3 },
          }),
        );

        expect(answer).toMatchObject({ outcome: "problems" });
        expect(JSON.stringify(answer)).not.toMatch(/DONOR|RENT|03\/0/u);
      });
    });

    it("writes no description into the audit log or the kept reading", async () => {
      await withService(async ({ org, account, service, put }) => {
        const fileId = await put(golden("good-signed.csv"));

        const checked = await service.checkStatement(
          asking(org, account, fileId),
        );

        if (checked.outcome !== "ready") {
          throw new Error("The file was not ready");
        }

        await service.importStatement(
          asking(org, account, fileId, {
            comparisonSha256: checked.comparison.comparisonSha256,
            acceptsChanges: false,
            commandId: randomUUID(),
          }),
        );
        await role(db, null);

        const { rows } = await db.query(
          `SELECT details::text AS said FROM public.audit_logs WHERE tenant_id = $1
           UNION ALL SELECT reading::text FROM private.bank_statements WHERE tenant_id = $1`,
          [org.tenant],
        );

        expect(readRows(rows).length).toBeGreaterThan(1);
        expect(JSON.stringify(rows)).not.toMatch(/DONOR|RENT|PARKING/u);
      });
    });
  },
);
