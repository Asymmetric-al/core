import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addEntity } from "../issue-1041/accounting-doorway-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import {
  callFieldAccounts,
  fieldAccountsFor,
} from "../issue-1133/field-accounts-harness";
import { missionary } from "../issue-1133/people-harness";
import {
  append,
  atCommit,
  giftWithLines,
  openAccount,
  received,
} from "../issue-1140/occurrences-harness";
import { source } from "../issue-1144/support-sources-harness";
import { dayIn, setZone } from "../issue-1184/expense-program-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  addCohorts,
  checksAtCommit,
  copyManifest,
  faults,
  link,
  look,
  manifestsOf,
  oneWorld,
  openingOrg,
  outsideFinance,
  posted,
  preparation,
  prepared,
  review,
  saveArguments,
  scope,
  startAt,
  writesOf,
} from "./opening-harness";
import type { OpeningOrg } from "./opening-harness";

const CHICAGO = "America/Chicago";
const denied = { outcome: "not_permitted_or_not_found" };
const digest: unknown = expect.stringMatching(/^[0-9a-f]{64}$/u);
const id: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/u);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1218 opening without an earlier position",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inWorld = oneWorld(db, async () => ({
      org: await openingOrg(db),
      other: await openingOrg(db),
    }));

    const serviceFor = (who: OpeningOrg["finance"]) =>
      fieldAccountsFor(db, who).service;

    it("writes a zero for every account and starts nothing", () =>
      inWorld(async ({ org }) => {
        const seen = await review(db, org);

        expect(seen).toEqual({
          outcome: "reviewed",
          version: 0,
          throughDate: "2026-03-01",
          timeZone: CHICAGO,
          accounts: [
            { id: org.x, name: "Ana and Bo, Tirana", positionMinor: "0" },
            { id: org.y, name: "Water project", positionMinor: "0" },
          ],
          leftOut: [],
          carriedForward: { reimbursements: 0, amountMinor: "0" },
          statement: expect.stringContaining("can open at zero") as unknown,
          reviewedSha256: digest,
        });

        const saved = await prepared(db, org);

        expect(saved).toEqual({
          outcome: "applied",
          version: 1,
          state: "prepared",
          manifestId: id,
          manifestSha256: seen.reviewedSha256,
          superseded: false,
        });

        await expect(manifestsOf(db, org.tenant)).resolves.toEqual([
          {
            version: 1,
            state: "prepared",
            basis: "no_prior_position",
            through_date: "2026-03-01",
            time_zone: CHICAGO,
            boundary_utc: "2026-03-01 06:00:00",
            recorded_by: org.finance.user,
            positions: { [org.x]: 0, [org.y]: 0 },
          },
        ]);

        const { rows } = await db.query(
          "SELECT count(*)::int AS starts FROM private.field_accounts_started_at($1, $2, 'usd') AS s WHERE s.started_at IS NOT NULL",
          [org.tenant, org.entity],
        );

        expect(rows).toEqual([{ starts: 0 }]);
      }));

    it("writes only to its own two tables and the audit log", () =>
      inWorld(async ({ org }) => {
        const command = await preparation(db, org);

        const signIn = {
          "auth.sessions": 1,
          "private.staff_session_proofs": 1,
          "private.staff_sessions": 1,
        };

        await expect(
          writesOf(db, async () => {
            await look(db, org);
          }),
        ).resolves.toEqual(signIn);

        await expect(
          writesOf(db, async () => {
            await serviceFor(org.finance).prepareOpening(command);
          }),
        ).resolves.toEqual({
          ...signIn,
          "private.field_account_opening_manifests": 1,
          "private.field_account_opening_manifest_positions": 2,
          "public.audit_logs": 1,
        });

        const withdrawal = {
          legalEntityId: org.entity,
          currency: "usd",
          expectedVersion: 1,
          commandId: randomUUID(),
        };

        await expect(
          writesOf(db, async () => {
            await serviceFor(org.finance).withdrawOpening(withdrawal);
          }),
        ).resolves.toEqual({
          ...signIn,
          "private.field_account_opening_manifests": 1,
          "public.audit_logs": 1,
        });

        const { rows } = await db.query(
          "SELECT user_id, action, resource_type, resource_id, details FROM public.audit_logs WHERE tenant_id = $1 AND action LIKE 'field_account_opening%' ORDER BY details ->> 'version'",
          [org.tenant],
        );

        const logged = (
          action: string,
          details: Readonly<Record<string, number | string | null>>,
        ) => ({
          user_id: org.finance.user,
          action,
          resource_type: "legal_entity",
          resource_id: org.entity,
          details: {
            assignment_id: org.finance.assignment,
            correlation_id: id,
            currency: "usd",
            manifest_id: id,
            ...details,
          },
        });

        expect(rows).toEqual([
          logged("field_account_opening_prepared", {
            command_id: command.commandId,
            version: 1,
            through_date: "2026-03-01",
            manifest_sha256: command.reviewedSha256,
          }),
          logged("field_account_opening_withdrawn", {
            command_id: withdrawal.commandId,
            version: 2,
            through_date: null,
            manifest_sha256: null,
          }),
        ]);
      }));

    const notYet: {
      code: string;
      when: (
        org: OpeningOrg,
      ) => Promise<{ currency?: string; throughDate?: string }>;
    }[] = [
      {
        code: "accounts_missing",
        when: async () => await Promise.resolve({ currency: "eur" }),
      },
      {
        code: "already_started",
        async when() {
          await startAt(db, "2026-01-01T06:00:00Z", CHICAGO);

          return {};
        },
      },
      {
        code: "accounts_in_use",
        async when(org) {
          const gift = await giftWithLines(db, org, [4200]);
          await append(db, org, received(org.y, gift, 4200));

          return {};
        },
      },
      {
        code: "time_zone_missing",
        async when(org) {
          await setZone(db, org.entity, null);

          return {};
        },
      },
      {
        code: "day_not_begun",
        when: async () => ({ throughDate: await dayIn(db, CHICAGO, 1) }),
      },
    ];

    it.each(notYet)("prepares nothing while $code", ({ code, when }) =>
      inWorld(async ({ org }) => {
        const command = await preparation(db, org);
        const changes = await when(org);

        const answer = {
          outcome: "blocked",
          causes: [{ code, facts: null, earliestOn: null }],
        };

        await expect(look(db, org, changes)).resolves.toEqual(answer);

        await expect(
          serviceFor(org.finance).prepareOpening({ ...command, ...changes }),
        ).resolves.toEqual(answer);

        await expect(manifestsOf(db, org.tenant)).resolves.toEqual([]);
      }),
    );

    it("accepts today, and names every open point in a fixed order", () =>
      inWorld(async ({ org }) => {
        await expect(
          look(db, org, { throughDate: await dayIn(db, CHICAGO) }),
        ).resolves.toMatchObject({ outcome: "reviewed" });

        await setZone(db, org.entity, null);
        await startAt(db, "2026-01-01T06:00:00Z", CHICAGO);

        await expect(look(db, org, { currency: "eur" })).resolves.toEqual({
          outcome: "blocked",
          causes: [
            "accounts_missing",
            "already_started",
            "time_zone_missing",
          ].map((code) => ({ code, facts: null, earliestOn: null })),
        });
      }));

    it("prepares only what Finance has just reviewed", () =>
      inWorld(async ({ org }) => {
        const { service } = fieldAccountsFor(db, org.finance);
        const first = await preparation(db, org);
        await openAccount(db, org, "Clinic, Osh", { first: false });

        await expect(service.prepareOpening(first)).resolves.toEqual({
          outcome: "stale",
        });

        const second = await preparation(db, org);
        const water = await addFund(db, org, "Clean water");
        await posted(db, org, [{ fund: water, amount: 5150 }]);

        await expect(service.prepareOpening(second)).resolves.toEqual({
          outcome: "stale",
        });

        const third = await preparation(db, org);

        await expect(
          service.prepareOpening({ ...third, expectedVersion: 1 }),
        ).resolves.toEqual({ outcome: "stale" });

        await expect(
          service.prepareOpening({ ...third, throughDate: "2026-03-02" }),
        ).resolves.toEqual({ outcome: "stale" });

        await expect(manifestsOf(db, org.tenant)).resolves.toEqual([]);

        await expect(service.prepareOpening(third)).resolves.toMatchObject({
          outcome: "applied",
          version: 1,
        });

        await link(db, org, org.x, source("fund", water));

        await expect(
          service.prepareOpening({
            ...third,
            expectedVersion: 1,
            commandId: randomUUID(),
          }),
        ).resolves.toEqual({
          outcome: "blocked",
          causes: [
            { code: "earlier_support", facts: 1, earliestOn: "2026-02-15" },
          ],
        });
      }));

    it("answers a repeated command from the record, without a second effect", () =>
      inWorld(async ({ org }) => {
        const { service } = fieldAccountsFor(db, org.finance);
        await prepared(db, org);
        const command = await preparation(db, org);
        const applied = await service.prepareOpening(command);
        const again = { ...applied, outcome: "exact_replay" };

        await expect(service.prepareOpening(command)).resolves.toEqual(again);

        for (const changes of [
          { throughDate: "2026-03-02" },
          { reviewedSha256: "0".repeat(64) },
          { expectedVersion: 2 },
        ]) {
          await expect(
            service.prepareOpening({ ...command, ...changes }),
          ).resolves.toEqual({ outcome: "semantic_conflict" });
        }

        const withdrawal = {
          legalEntityId: org.entity,
          currency: "usd",
          expectedVersion: 1,
          commandId: command.commandId,
        };

        await expect(service.withdrawOpening(withdrawal)).resolves.toEqual({
          outcome: "semantic_conflict",
        });

        const colleague = await staff(db, org, "finance");

        await expect(
          serviceFor(colleague).prepareOpening(command),
        ).resolves.toEqual(denied);

        await openAccount(db, org, "Clinic, Osh", { first: false });

        await expect(service.prepareOpening(command)).resolves.toEqual(again);

        await expect(manifestsOf(db, org.tenant)).resolves.toHaveLength(2);

        await prepared(db, org);

        await expect(service.prepareOpening(command)).resolves.toEqual({
          ...again,
          superseded: true,
        });
      }));

    it("withdraws a prepared opening, once, and lets Finance prepare another", () =>
      inWorld(async ({ org }) => {
        const { service } = fieldAccountsFor(db, org.finance);

        const withdrawal = (expectedVersion: number) => ({
          legalEntityId: org.entity,
          currency: "usd",
          expectedVersion,
          commandId: randomUUID(),
        });

        await expect(service.withdrawOpening(withdrawal(1))).resolves.toEqual({
          outcome: "stale",
        });

        const first = await prepared(db, org);
        const command = withdrawal(1);

        const withdrawn = {
          outcome: "applied",
          version: 2,
          state: "withdrawn",
          manifestId: id,
          manifestSha256: null,
          superseded: false,
        };

        await expect(service.withdrawOpening(command)).resolves.toEqual(
          withdrawn,
        );

        await expect(service.withdrawOpening(command)).resolves.toEqual({
          ...withdrawn,
          outcome: "exact_replay",
        });

        await expect(faults(db, org, first)).resolves.toEqual([
          "manifest_not_current",
        ]);

        await expect(service.withdrawOpening(withdrawal(2))).resolves.toEqual({
          outcome: "stale",
        });

        await expect(review(db, org)).resolves.toMatchObject({ version: 2 });

        await expect(prepared(db, org)).resolves.toMatchObject({
          outcome: "applied",
          version: 3,
          manifestSha256: first.manifestSha256,
        });

        await expect(manifestsOf(db, org.tenant)).resolves.toMatchObject([
          { version: 1, state: "prepared" },
          { version: 2, state: "withdrawn", basis: null, positions: null },
          { version: 3, state: "prepared" },
        ]);
      }));

    it("keeps each legal entity, currency and organization apart, with its own versions and commands", () =>
      inWorld(async ({ org, other }) => {
        const { service } = fieldAccountsFor(db, org.finance);
        const second = await addCohorts(db, org);
        const command = await preparation(db, org);
        const manifest = await prepared(db, org, command);

        for (const changes of [
          { currency: "eur" },
          { legalEntityId: second },
        ]) {
          await expect(
            service.prepareOpening({ ...command, ...changes }),
          ).resolves.toEqual(denied);

          const { version, reviewedSha256 } = await review(db, org, changes);
          expect(version).toBe(0);

          await expect(
            service.prepareOpening({
              ...command,
              ...changes,
              reviewedSha256,
              commandId: randomUUID(),
            }),
          ).resolves.toMatchObject({ outcome: "applied", version: 1 });

          await expect(
            service.withdrawOpening({
              legalEntityId: org.entity,
              currency: "usd",
              ...changes,
              expectedVersion: 1,
              commandId: randomUUID(),
            }),
          ).resolves.toMatchObject({ outcome: "applied", version: 2 });

          await expect(faults(db, org, manifest)).resolves.toEqual([]);
        }

        await expect(
          prepared(db, other, { commandId: command.commandId }),
        ).resolves.toMatchObject({ outcome: "applied", version: 1 });
      }));

    it("lets a cohort begin while the accounts of another one are in use", () =>
      inWorld(async ({ org }) => {
        const second = await addCohorts(db, org);
        const gift = await giftWithLines(db, org, [4200]);
        await append(db, org, received(org.x, gift, 4200));

        await expect(look(db, org)).resolves.toMatchObject({
          outcome: "blocked",
          causes: [{ code: "accounts_in_use" }],
        });

        for (const changes of [
          { currency: "eur" },
          { legalEntityId: second },
        ]) {
          await expect(look(db, org, changes)).resolves.toMatchObject({
            outcome: "reviewed",
          });
        }
      }));

    it("tells other gifts and other amounts apart, also with the same count and total", () =>
      inWorld(async ({ org }) => {
        const water = await addFund(db, org, "Clean water");
        const first = randomUUID();
        const second = randomUUID();
        const third = randomUUID();

        const digestWith = async (
          amounts: Readonly<Record<string, number>>,
        ) => {
          await db.query("SAVEPOINT these_gifts");
          await posted(
            db,
            org,
            Object.entries(amounts).map(([line, amount]) => ({
              id: line,
              fund: water,
              amount,
            })),
          );
          const { leftOut, reviewedSha256 } = await review(db, org);
          await db.query("ROLLBACK TO SAVEPOINT these_gifts");

          expect(leftOut).toMatchObject([
            { fundId: water, facts: 2, amountMinor: "1200" },
          ]);

          return reviewedSha256;
        };

        const gifts = { [first]: 500, [second]: 700 };
        const reviewed = await digestWith(gifts);

        await expect(digestWith(gifts)).resolves.toBe(reviewed);

        await expect(
          digestWith({ [first]: 600, [second]: 600 }),
        ).resolves.not.toBe(reviewed);

        await expect(
          digestWith({ [first]: 500, [third]: 700 }),
        ).resolves.not.toBe(reviewed);
      }));

    it("tells nobody else anything", () =>
      inWorld(async ({ org, other }) => {
        const command = await preparation(db, org);
        const second = await addEntity(db, org.tenant);

        const strangers = [
          ...(await outsideFinance(db, org)),
          await missionary(db, org),
          other.finance,
        ];

        for (const who of strangers) {
          const { service } = fieldAccountsFor(db, who);

          await expect(service.reviewOpening(scope(org))).resolves.toEqual(
            denied,
          );

          await expect(service.prepareOpening(command)).resolves.toEqual(
            denied,
          );

          await expect(
            service.withdrawOpening({
              legalEntityId: org.entity,
              currency: "usd",
              expectedVersion: 1,
              commandId: randomUUID(),
            }),
          ).resolves.toEqual(denied);
        }

        const { service } = fieldAccountsFor(db, org.finance);

        for (const legalEntityId of [second, other.entity, randomUUID()]) {
          await expect(
            service.reviewOpening(scope(org, { legalEntityId })),
          ).resolves.toEqual(denied);

          await expect(
            service.prepareOpening({ ...command, legalEntityId }),
          ).resolves.toEqual(denied);
        }

        await expect(manifestsOf(db, org.tenant)).resolves.toEqual([]);
      }));

    it("asks for the right again before it repeats an answer", () =>
      inWorld(async ({ org }) => {
        const { service } = fieldAccountsFor(db, org.finance);
        const command = await preparation(db, org);
        await service.prepareOpening(command);
        await role(db, null);
        await db.query(
          "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
          [org.finance.assignment],
        );

        await expect(service.prepareOpening(command)).resolves.toEqual(denied);

        await expect(service.reviewOpening(scope(org))).resolves.toEqual(
          denied,
        );
      }));

    it("takes no scope, source, amount, account, evidence or proof from the caller", () =>
      inWorld(async ({ org }) => {
        const { service, calls } = fieldAccountsFor(db, org.finance);
        const command = await preparation(db, org);

        for (const claim of [
          { positions: [{ fieldAccountId: org.x, positionMinor: "500" }] },
          { tenantId: org.tenant },
          { assignmentId: org.finance.assignment },
          { purpose: "opening" },
          { sourceFamily: "gift_lines" },
          { environment: "production" },
          { operationId: randomUUID() },
          { basis: "reconciled_position" },
          { evidence: "balances.xlsx" },
          { boundaryAt: "2026-03-01T06:00:00Z" },
          { stated: false },
          { stated: "true" },
          { throughDate: "1999-12-31" },
          { throughDate: "2026-02-30" },
          { reviewedSha256: "0".repeat(63) },
          { expectedVersion: -1 },
          { expectedVersion: 0.5 },
          { currency: "USD" },
          { commandId: "1" },
        ]) {
          await expect(
            service.prepareOpening({ ...command, ...claim }),
          ).resolves.toEqual({ outcome: "invalid" });
        }

        await expect(
          service.reviewOpening(scope(org, { accountIds: [org.x] })),
        ).resolves.toEqual({ outcome: "invalid" });

        expect(calls).toEqual([]);
      }));

    it("refuses an incomplete command in the database too", () =>
      inWorld(async ({ org }) => {
        const command = await preparation(db, org);

        const whole = saveArguments(org, command);

        const refused = {
          data: null,
          error: { code: "22023", message: "field_account_opening_invalid" },
        };

        for (const changes of [
          { p_stated: false },
          { p_stated: null },
          { p_reviewed_sha256: null },
          { p_reviewed_sha256: command.reviewedSha256.toUpperCase() },
          { p_through_date: null },
          { p_through_date: "1999-12-31" },
          { p_through_date: "infinity" },
          { p_state: "started" },
          { p_state: "withdrawn" },
          { p_state: null },
          { p_expected_version: null },
          { p_expected_version: -1 },
          { p_currency: null },
          { p_currency: "USD" },
          { p_command_id: null },
          { p_correlation_id: null },
        ]) {
          await expect(
            callFieldAccounts(db, org.finance, "save_field_account_opening", {
              ...whole,
              ...changes,
            }),
          ).resolves.toMatchObject(refused);
        }

        for (const changes of [
          { p_through_date: null },
          { p_through_date: "1999-12-31" },
          { p_through_date: "infinity" },
          { p_currency: null },
          { p_currency: "USD" },
        ]) {
          await expect(
            callFieldAccounts(db, org.finance, "review_field_account_opening", {
              p_tenant_id: org.tenant,
              p_legal_entity_id: org.entity,
              p_currency: "usd",
              p_through_date: command.throughDate,
              ...changes,
            }),
          ).resolves.toMatchObject(refused);
        }

        await expect(
          callFieldAccounts(
            db,
            org.finance,
            "save_field_account_opening",
            whole,
          ),
        ).resolves.toMatchObject({ data: { outcome: "applied" }, error: null });
      }));

    it("saves and discards up to the commit, which runs as the person who asked", () =>
      inWorld(async ({ org }) => {
        await prepared(db, org);

        await expect(checksAtCommit(db, org.finance)).resolves.toMatchObject({
          ok: true,
        });

        await expect(
          serviceFor(org.finance).withdrawOpening({
            legalEntityId: org.entity,
            currency: "usd",
            expectedVersion: 1,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied", state: "withdrawn" });

        await expect(checksAtCommit(db, org.finance)).resolves.toMatchObject({
          ok: true,
        });
      }));

    it("refuses a manifest without its own zeros at that same commit", () =>
      inWorld(async ({ org, other }) => {
        const { manifestId } = await prepared(db, org);
        await prepared(db, other);
        await role(db, null);
        await copyManifest(db, manifestId, {}, null);

        for (const { finance } of [org, other]) {
          await expect(checksAtCommit(db, finance)).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message: "field_account_opening_manifest_incomplete",
            detail: undefined,
            hint: undefined,
          });
        }
      }));

    it("keeps every manifest whole and as it was written", () =>
      inWorld(async ({ org }) => {
        const { manifestId } = await prepared(db, org);
        await role(db, null);

        const plant = async (
          changes: Readonly<Record<string, string>>,
          positions: string | null,
        ) =>
          await atCommit(
            db,
            async () => await copyManifest(db, manifestId, changes, positions),
          );

        await expect(plant({}, "position_minor")).resolves.toBe("committed");

        await expect(plant({}, null)).resolves.toBe(
          "field_account_opening_manifest_incomplete",
        );

        await expect(plant({}, "1")).resolves.toBe(
          "field_account_opening_manifest_positions_zero_check",
        );

        await expect(
          plant({ basis: "'reconciled_position'" }, "position_minor"),
        ).resolves.toBe("field_account_opening_manifests_basis_check");

        await expect(
          plant({ content: "content || ' '" }, "position_minor"),
        ).resolves.toBe("field_account_opening_manifests_digest_check");

        await expect(
          plant({ through_date: "NULL" }, "position_minor"),
        ).resolves.toBe("field_account_opening_manifests_whole_check");

        for (const table of [
          "private.field_account_opening_manifests",
          "private.field_account_opening_manifest_positions",
        ]) {
          for (const sql of [
            `UPDATE ${table} SET currency = currency WHERE tenant_id = $1`,
            `DELETE FROM ${table} WHERE tenant_id = $1`,
          ]) {
            await expect(attempt(db, sql, [org.tenant])).resolves.toMatchObject(
              { ok: false, code: "23514" },
            );
          }

          await expect(
            attempt(db, `TRUNCATE ${table} CASCADE`),
          ).resolves.toMatchObject({ ok: false, code: "23514" });
        }
      }));

    it("tells the start what has changed since the manifest was written", () =>
      inWorld(async ({ org, other }) => {
        const manifest = await prepared(db, org);

        for (const asked of [
          { ...manifest, manifestId: randomUUID() },
          { ...manifest, manifestSha256: "0".repeat(64) },
        ]) {
          await expect(faults(db, org, asked)).resolves.toEqual([
            "manifest_not_current",
          ]);
        }

        await expect(faults(db, other, manifest)).resolves.toEqual([
          "manifest_not_current",
        ]);

        const water = await addFund(db, org, "Clean water");
        const gift = { fund: water, amount: 5150 };

        const since: { fault: string; change: () => Promise<void> }[] = [
          {
            fault: "manifest_not_current",
            async change() {
              await prepared(db, org);
            },
          },
          {
            fault: "manifest_differs",
            async change() {
              await openAccount(db, org, "Clinic, Osh", { first: false });
            },
          },
          {
            fault: "manifest_differs",
            change: async () => await setZone(db, org.entity, "America/Denver"),
          },
          {
            fault: "manifest_differs",
            async change() {
              await posted(db, org, [gift]);
            },
          },
          {
            fault: "earlier_support",
            async change() {
              await link(db, org, org.x, source("fund", water));
              await posted(db, org, [gift]);
            },
          },
          {
            fault: "already_started",
            change: async () =>
              await startAt(db, "2026-03-01T06:00:00Z", CHICAGO),
          },
        ];

        for (const { fault, change } of since) {
          await expect(faults(db, org, manifest)).resolves.toEqual([]);
          await db.query("SAVEPOINT since");
          await change();
          await expect(faults(db, org, manifest)).resolves.toEqual([fault]);
          await db.query("ROLLBACK TO SAVEPOINT since");
        }

        await expect(faults(db, org, manifest)).resolves.toEqual([]);

        const later = await copyManifest(
          db,
          manifest.manifestId,
          { boundary_at: "boundary_at + interval '1 microsecond'" },
          "position_minor",
        );

        await expect(
          faults(db, org, { ...manifest, manifestId: later }),
        ).resolves.toEqual(["manifest_differs"]);
      }));

    it("proves nothing to one organization about another", () =>
      inWorld(async ({ org, other }) => {
        const { manifestId, manifestSha256 } = await prepared(db, other);
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        for (const { name, call, values } of [
          {
            name: "field_account_opening_manifest_faults",
            call: "($1, $2, 'usd', $3, $4)",
            values: [manifestId, manifestSha256],
          },
          {
            name: "field_account_opening_package",
            call: "($1, $2, 'usd', $3)",
            values: ["2026-03-01"],
          },
        ]) {
          await expect(
            attempt(db, `SELECT private.${name}${call}`, [
              other.tenant,
              other.entity,
              ...values,
            ]),
          ).resolves.toMatchObject({
            ok: false,
            code: "42501",
            message: `${name}: another organization is entered`,
          });
        }
      }));
  },
);
