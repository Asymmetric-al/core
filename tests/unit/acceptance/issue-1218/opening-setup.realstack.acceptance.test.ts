import { linkDonorLogin } from "../issue-1184/expense-claim-harness";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { linkLogin, missionary } from "../issue-1133/people-harness";
import { dayIn, named } from "../issue-1184/expense-program-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  FIRST_DAY,
  addCohorts,
  manifestsOf,
  oneWorld,
  openEuroAccount,
  openingOrg,
  outsideFinance,
  prepared,
  startAt,
  writesOf,
} from "./opening-harness";
import type { OpeningOrg } from "./opening-harness";

const CHICAGO = "America/Chicago";
const denied = { outcome: "not_permitted_or_not_found" };
const instant: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/u);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1218 what the setup page reads", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const inWorld = oneWorld(db, async () => ({
    org: await openingOrg(db),
    other: await openingOrg(db),
  }));

  const openingsOf = async (who: FieldAccountCaller) =>
    await fieldAccountsFor(db, who).service.readOpenings();

  const withdrawal = (org: OpeningOrg, expectedVersion: number) => ({
    legalEntityId: org.entity,
    currency: "usd",
    expectedVersion,
    commandId: randomUUID(),
  });

  it("lists each legal entity with its own day, currencies and number of accounts", () =>
    inWorld(async ({ org }) => {
      const second = await addEntity(db, org.tenant);
      await grantAllEntities(db, org.finance);
      await openEuroAccount(db, org.y);

      await expect(openingsOf(org.finance)).resolves.toEqual({
        outcome: "found",
        legalEntities: [
          {
            id: org.entity,
            name: "Quiet Org Inc.",
            timeZone: CHICAGO,
            today: await dayIn(db, CHICAGO),
            currencies: [
              { currency: "eur", accounts: 1, opening: null },
              { currency: "usd", accounts: 2, opening: null },
            ],
          },
          {
            id: second,
            name: "Second Inc.",
            timeZone: null,
            today: null,
            currencies: [],
          },
        ],
      });
    }));

  it("shows an opening only at its own legal entity and currency", () =>
    inWorld(async ({ org }) => {
      const second = await addCohorts(db, org);
      await prepared(db, org);

      await expect(openingsOf(org.finance)).resolves.toMatchObject({
        legalEntities: [
          {
            id: org.entity,
            currencies: [
              { currency: "eur", opening: null },
              { currency: "usd", opening: { version: 1, state: "prepared" } },
            ],
          },
          { id: second, currencies: [{ currency: "usd", opening: null }] },
        ],
      });
    }));

  it("shows the newest opening, who prepared it and who withdrew it", () =>
    inWorld(async ({ org }) => {
      await named(db, org.finance.user, "Rita Chen");
      const { manifestSha256 } = await prepared(db, org);

      const opening = async () => {
        const answer = await openingsOf(org.finance);

        return answer.outcome === "found"
          ? answer.legalEntities[0]?.currencies[0]?.opening
          : answer;
      };

      await expect(opening()).resolves.toEqual({
        version: 1,
        state: "prepared",
        throughDate: FIRST_DAY,
        timeZone: CHICAGO,
        manifestSha256,
        recordedAt: instant,
        recordedBy: "Rita Chen",
      });

      const colleague = await staff(db, org, "finance");
      await grantAllEntities(db, colleague);
      await named(db, colleague.user, " ");

      await fieldAccountsFor(db, colleague).service.withdrawOpening(
        withdrawal(org, 1),
      );

      await expect(opening()).resolves.toEqual({
        version: 2,
        state: "withdrawn",
        throughDate: null,
        timeZone: null,
        manifestSha256: null,
        recordedAt: instant,
        recordedBy: "Name not set",
      });
    }));

  it("names a colleague who is also a protected worker by their public name", () =>
    inWorld(async ({ org }) => {
      const secret = await missionary(db, org, "restricted");
      await linkLogin(db, org.tenant, org.finance.user, secret.party);
      await named(db, org.finance.user, "Real Name");
      await prepared(db, org);

      const answer = await openingsOf(org.finance);

      expect(answer).toMatchObject({
        legalEntities: [
          { currencies: [{ opening: { recordedBy: "Field partner" } }] },
        ],
      });
      expect(JSON.stringify(answer)).not.toContain("Real Name");
      await role(db, null);
      await db.query(
        "UPDATE public.parties SET security_level = 'standard' WHERE id = $1",
        [secret.party],
      );
      const other = await missionary(db, org, "restricted");
      await linkDonorLogin(db, org.tenant, org.finance.user, other.party);
      await expect(openingsOf(org.finance)).resolves.toMatchObject({
        legalEntities: [
          { currencies: [{ opening: { recordedBy: "Field partner" } }] },
        ],
      });
    }));

  it("shows nobody else anything, and nothing of another legal entity", () =>
    inWorld(async ({ org, other }) => {
      await prepared(db, org);
      const second = await addEntity(db, org.tenant);

      await expect(openingsOf(org.finance)).resolves.toMatchObject({
        legalEntities: [{ id: org.entity }],
      });

      const elsewhere = await openingsOf(other.finance);
      expect(elsewhere).toMatchObject({
        legalEntities: [{ id: other.entity, currencies: [{ opening: null }] }],
      });

      for (const secret of [org.tenant, org.entity, second]) {
        expect(JSON.stringify(elsewhere)).not.toContain(secret);
      }

      for (const who of [
        ...(await outsideFinance(db, org)),
        await missionary(db, org),
      ]) {
        await expect(openingsOf(who)).resolves.toEqual(denied);
      }

      await role(db, null);
      await db.query(
        "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at = now() WHERE assignment_id = $1",
        [org.finance.assignment],
      );
      await expect(openingsOf(org.finance)).resolves.toEqual(denied);
    }));

  it("writes nothing", () =>
    inWorld(async ({ org }) => {
      await prepared(db, org);

      await expect(
        writesOf(db, async () => {
          await openingsOf(org.finance);
        }),
      ).resolves.toEqual({
        "auth.sessions": 1,
        "private.staff_session_proofs": 1,
        "private.staff_sessions": 1,
      });
    }));

  it("lets nobody withdraw the opening of accounts that have started", () =>
    inWorld(async ({ org }) => {
      await prepared(db, org);
      await startAt(db, "2026-03-01T06:00:00Z", CHICAGO);

      await expect(
        fieldAccountsFor(db, org.finance).service.withdrawOpening(
          withdrawal(org, 1),
        ),
      ).resolves.toEqual({
        outcome: "blocked",
        causes: [{ code: "already_started", facts: null, earliestOn: null }],
      });

      await expect(manifestsOf(db, org.tenant)).resolves.toMatchObject([
        { version: 1, state: "prepared" },
      ]);
    }));
});
