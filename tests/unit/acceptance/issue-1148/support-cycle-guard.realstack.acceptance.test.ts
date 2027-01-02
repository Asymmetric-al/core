import { linkDonorLogin } from "../issue-1184/expense-claim-harness";
import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
  oneEntityTenant,
} from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { linkLogin, missionary } from "../issue-1133/people-harness";
import { openAccount } from "../issue-1140/occurrences-harness";
import { named } from "../issue-1184/expense-program-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  change,
  cyclesFor,
  flush,
  frozen,
  give,
  monthStart,
  openedSince,
  startEntities,
  startedOrg,
  supportAccount,
} from "./support-cycle-harness";
import type { CycleOrg } from "./support-cycle-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };
const SHA256 = /^[0-9a-f]{64}$/u;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("AL-1149 closes a cycle once, for finance", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";

  const ready = async () => {
    const started = await startedOrg(db, from);
    await give(db, started.org, started.ana.fund, 5000, "2026-01-05");
    const reviewed = await started.cycles.review();

    const command = {
      ...started.cycles.scope,
      number: 1,
      reviewedSha256: reviewed.reviewedSha256,
      commandId: randomUUID(),
    };

    return { ...started, reviewed, command };
  };

  const audits = async (tenant: string) => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT action, resource_type, resource_id, user_id, details
         FROM public.audit_logs WHERE tenant_id = $1 AND action LIKE 'field_account_cycle%'`,
      [tenant],
    );

    return readRows(rows);
  };

  const everything = async (
    who: CycleOrg["finance"],
    command: Record<string, Json>,
    context = {},
  ) => {
    const { service } = fieldAccountsFor(db, who, context);
    const { legalEntityId = null, currency = null } = command;
    const scope = { legalEntityId, currency };

    return [
      await service.readSupportCycles({}),
      await service.readSupportCycles(scope),
      await service.readSupportCycleStatements({ ...scope, number: "1" }),
      await service.closeSupportCycle(command),
      await service.chooseSupportCadence({
        cadence: "biweekly",
        expectedVersion: 0,
        commandId: randomUUID(),
      }),
    ];
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("writes one close for a command, whoever asks again and however often", () =>
    inTx(db, async () => {
      const { org, ana, cycles, reviewed, command } = await ready();
      const { service } = cycles;
      const other = await staff(db, org, "finance");
      const closed = { number: 1, through: "2026-01-31" };
      await expect(service.closeSupportCycle(command)).resolves.toEqual({
        outcome: "applied",
        ...closed,
      });
      const locked = await frozen(db, org.tenant);
      await give(db, org, ana.fund, 100, "2026-01-06");
      await flush(db);

      for (const [changes, answer] of [
        [{}, { outcome: "exact_replay", ...closed }],
        [{ number: 2 }, { outcome: "semantic_conflict" }],
        [{ reviewedSha256: "0".repeat(64) }, { outcome: "semantic_conflict" }],
        [{ commandId: randomUUID() }, { outcome: "already_closed", ...closed }],
        [{ commandId: randomUUID(), number: 2 }, { outcome: "stale" }],
        [{ commandId: randomUUID(), number: 3 }, { outcome: "stale" }],
      ] as const) {
        await expect(
          service.closeSupportCycle({ ...command, ...changes }),
        ).resolves.toEqual(answer);
      }

      const theirs = fieldAccountsFor(db, other).service;
      await expect(theirs.closeSupportCycle(command)).resolves.toEqual(
        NOT_FOUND,
      );
      await expect(
        theirs.closeSupportCycle({ ...command, commandId: randomUUID() }),
      ).resolves.toEqual({ outcome: "already_closed", ...closed });
      await flush(db);
      await expect(frozen(db, org.tenant)).resolves.toEqual(locked);
      await expect(
        service.readSupportCycleStatements({ ...cycles.scope, number: "1" }),
      ).resolves.toMatchObject({
        outcome: "found",
        answer: {
          close: {
            review: {
              ...reviewed.review,
              audit: {
                ...reviewed.review?.audit,
                linesSha256: expect.stringMatching(SHA256) as unknown,
                itemsSha256: expect.stringMatching(SHA256) as unknown,
              },
            },
            reviewedSha256: command.reviewedSha256,
            capturedCursor: 1,
          },
          statements: [
            { label: "Ana and Bo", closing: "5000", balanceNow: "5100" },
            { label: "Clean water", closing: "0", balanceNow: "0" },
          ],
          hasMore: false,
        },
      });

      const written = await audits(org.tenant);
      expect(written).toEqual([
        {
          action: "field_account_cycle_closed",
          resource_type: "legal_entity",
          resource_id: org.entity,
          user_id: org.finance.user,
          details: {
            assignment_id: org.finance.assignment,
            command_id: command.commandId,
            correlation_id: expect.any(String) as unknown,
            currency: "usd",
            number: 1,
            through: "2026-01-31",
            captured_cursor: 1,
            content_sha256: expect.stringMatching(SHA256) as unknown,
          },
        },
      ]);
    }));

  it("says the same nothing to everybody without finance's authority over the scope", () =>
    inTx(db, async () => {
      const { org, command } = await ready();
      const elsewhere = await oneEntityTenant(db);
      const second = await addEntity(db, org.tenant);
      const developer = await staff(db, org, "development");
      const administrator = await staff(db, org, "development");
      const newcomer = await staff(db, org, "finance");
      await role(db, null);
      await db.query(
        "UPDATE authz.memberships SET is_tenant_admin = true WHERE id = $1",
        [administrator.assignment],
      );
      const before = await frozen(db, org.tenant);
      const nothing = Array.from({ length: 5 }, () => NOT_FOUND);

      for (const who of [developer, administrator, newcomer]) {
        await expect(everything(who, command)).resolves.toEqual(nothing);
      }

      await expect(
        everything(elsewhere.finance, command, { tenantId: org.tenant }),
      ).resolves.toEqual(nothing);

      const { service } = fieldAccountsFor(db, org.finance);

      for (const changes of [
        { legalEntityId: second },
        { legalEntityId: elsewhere.entity },
        { legalEntityId: randomUUID() },
        { legalEntityId: "1; DROP TABLE tenants" },
        { currency: "eur" },
        { currency: "USD" },
        { tenantId: elsewhere.tenant },
      ]) {
        const scope = {
          legalEntityId: org.entity,
          currency: "usd",
          ...changes,
        };

        await expect(service.readSupportCycles(scope)).resolves.toEqual(
          NOT_FOUND,
        );
        await expect(
          service.readSupportCycleStatements({ ...scope, number: "1" }),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          service.closeSupportCycle({ ...command, ...changes }),
        ).resolves.toEqual(NOT_FOUND);
      }

      await flush(db);
      await expect(frozen(db, org.tenant)).resolves.toEqual(before);
      await expect(audits(org.tenant)).resolves.toEqual([]);
    }));

  it("shows only the Legal Entities somebody holds, and leaves the cadence to who holds all", () =>
    inTx(db, async () => {
      const { org } = await ready();
      const other = { ...org, entity: await addEntity(db, org.tenant) };
      const whole = await staff(db, org, "finance");
      await grantAllEntities(db, whole);
      await supportAccount(db, { ...other, finance: whole }, "North", {
        openedOn: from,
      });
      await startEntities(db, [
        [org, { from }],
        [other, { from }],
      ]);
      const mine = cyclesFor(db, org);
      const theirs = fieldAccountsFor(db, whole).service;
      await flush(db);
      await expect(mine.service.readSupportCycles({})).resolves.toMatchObject({
        outcome: "found",
        answer: {
          scopes: [{ legalEntityId: org.entity, currency: "usd", exponent: 2 }],
          cadence: { canChoose: false },
        },
      });
      await expect(
        mine.service.chooseSupportCadence({
          cadence: "biweekly",
          expectedVersion: 0,
          commandId: randomUUID(),
        }),
      ).resolves.toEqual(NOT_FOUND);
      await expect(theirs.readSupportCycles({})).resolves.toMatchObject({
        outcome: "found",
        answer: {
          scopes: [
            { legalEntityId: org.entity, legalEntityName: "Quiet Org Inc." },
            { legalEntityId: other.entity, legalEntityName: "Second Inc." },
          ],
          scope: { legalEntityId: org.entity },
          cadence: { canChoose: true },
        },
      });
      await expect(
        theirs.readSupportCycles({
          legalEntityId: other.entity,
          currency: "usd",
        }),
      ).resolves.toMatchObject({
        answer: {
          scope: { legalEntityId: other.entity },
          cycle: { review: { accounts: 1, items: 0 } },
        },
      });
    }));

  it("does nothing once the authority is gone, not even repeat a close it made", () =>
    inTx(db, async () => {
      const { org, cycles, command } = await ready();
      await expect(
        cycles.service.closeSupportCycle(command),
      ).resolves.toMatchObject({ outcome: "applied" });
      const locked = await frozen(db, org.tenant);

      for (const take of [
        "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
        "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
        "UPDATE authz.memberships SET is_active = false WHERE id = $1",
      ]) {
        await role(db, null);
        await db.query("SAVEPOINT held");
        await db.query(take, [org.finance.assignment]);
        await expect(everything(org.finance, command)).resolves.toEqual(
          Array.from({ length: 5 }, () => NOT_FOUND),
        );
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT held");
      }

      await flush(db);
      await expect(frozen(db, org.tenant)).resolves.toEqual(locked);
      await expect(
        cycles.service.closeSupportCycle(command),
      ).resolves.toMatchObject({ outcome: "exact_replay" });
    }));

  it("names who closed a cycle, and a protected worker among the staff by public name only", () =>
    inTx(db, async () => {
      const { org, cycles } = await ready();
      await cycles.closeNext();

      const closer = async () => {
        const result = await cycles.read();

        return result.outcome === "found"
          ? result.answer.closed.map(({ closedBy }) => closedBy)
          : result;
      };

      await named(db, org.finance.user, null);
      await expect(closer()).resolves.toEqual([null]);
      await named(db, org.finance.user, "Real Name");
      await expect(closer()).resolves.toEqual(["Real Name"]);

      const worker = await missionary(db, org);
      await linkLogin(db, org.tenant, org.finance.user, worker.party);
      await expect(closer()).resolves.toEqual(["Real Name"]);
      await role(db, null);
      await db.query(
        "UPDATE public.parties SET security_level = 'restricted', public_alias = 'Worker 7' WHERE id = $1",
        [worker.party],
      );
      await expect(closer()).resolves.toEqual(["Worker 7"]);
      await expect(
        cycles.service.readSupportCycleStatements({
          ...cycles.scope,
          number: "1",
        }),
      ).resolves.toMatchObject({ answer: { close: { closedBy: "Worker 7" } } });
      await role(db, null);
      await db.query(
        "UPDATE public.parties SET security_level = 'standard' WHERE id = $1",
        [worker.party],
      );
      const other = await missionary(db, org, "restricted");
      await linkDonorLogin(db, org.tenant, org.finance.user, other.party);
      await expect(closer()).resolves.toEqual(["Field partner"]);
    }));

  it("refuses a digest that is not of a ready review, and anything that is no close", () =>
    inTx(db, async () => {
      const current = monthStart(0);
      const { org, ana, cycles } = await startedOrg(db, current);
      await give(db, org, ana.fund, 100, current);
      const open = await cycles.review();
      expect(open).toMatchObject({ state: "collecting", reviewedSha256: null });

      const { rows } = await db.query(
        "SELECT review_sha256 AS digest FROM private.field_account_cycle_review($1, $2, 'usd')",
        [org.tenant, org.entity],
      );

      const command = {
        ...cycles.scope,
        number: 1,
        reviewedSha256: readText(readRow(rows[0]).digest),
        commandId: randomUUID(),
      };

      await expect(cycles.service.closeSupportCycle(command)).resolves.toEqual({
        outcome: "blocked",
        state: "collecting",
      });

      for (const changes of [
        { number: 0 },
        { number: 1.5 },
        { number: "1" },
        { reviewedSha256: null },
        { reviewedSha256: "A".repeat(64) },
        { commandId: "again" },
      ]) {
        const calls = cycles.calls.length;
        await expect(
          cycles.service.closeSupportCycle({ ...command, ...changes }),
        ).resolves.toEqual({ outcome: "invalid" });
        expect(cycles.calls).toHaveLength(calls);
      }

      await flush(db);
      await expect(frozen(db, org.tenant)).resolves.toEqual([]);
    }));

  it("reads closed cycles by twelve and their statements by fifty", () =>
    inTx(db, async () => {
      const start = monthStart(14);
      const { org, ana, cycles } = await startedOrg(db, start);

      const places = Array.from(
        { length: 50 },
        (_, place) => `Place ${String(place + 1).padStart(2, "0")}`,
      );

      for (const label of places) {
        await openAccount(db, org, label, { first: false });
      }

      await openedSince(db, org.tenant, start);
      const gift = await give(db, org, ana.fund, 5000, start);

      for (let number = 1; number <= 13; number += 1) {
        await cycles.closeNext();
      }

      await change(db, org, gift, -5000, monthStart(0));
      await flush(db);
      const { service, scope } = cycles;

      const numbers = async (page: { before?: string }) => {
        const result = await service.readSupportCycles({ ...scope, ...page });

        return result.outcome === "found"
          ? {
              open: result.answer.cycle?.review?.number ?? null,
              closed: result.answer.closed.map(({ review }) => review.number),
              hasMore: result.answer.hasMore,
            }
          : result;
      };

      await expect(numbers({})).resolves.toEqual({
        open: 14,
        closed: [13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2],
        hasMore: true,
      });
      await expect(numbers({ before: "2" })).resolves.toEqual({
        open: null,
        closed: [1],
        hasMore: false,
      });

      const statements = async (page: { after?: string }) => {
        const result = await service.readSupportCycleStatements({
          ...scope,
          number: "13",
          ...page,
        });

        if (result.outcome !== "found") {
          throw new Error(`No statements were read: ${JSON.stringify(result)}`);
        }

        return result.answer;
      };

      const head = await statements({});

      const tail = await statements({
        after: head.statements.at(-1)?.fieldAccountId ?? "",
      });

      expect([head.hasMore, tail.hasMore]).toEqual([true, false]);
      expect(head.statements).toHaveLength(50);
      expect(
        [...head.statements, ...tail.statements].map(({ label }) => label),
      ).toEqual(["Ana and Bo", "Clean water", ...places]);
      expect(head.statements[0]).toMatchObject({
        opening: "5000",
        closing: "5000",
        balanceNow: "0",
      });
      await expect(
        service.readSupportCycleStatements({
          ...scope,
          number: "13",
          after: randomUUID(),
        }),
      ).resolves.toEqual(NOT_FOUND);
    }));
});
