import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  GET as list,
  POST as prepare,
} from "../../../../packages/api/src/field-accounts/opening";
import { GET as review } from "../../../../packages/api/src/field-accounts/opening/review";
import { POST as withdraw } from "../../../../packages/api/src/field-accounts/opening/withdraw";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { setZone } from "../issue-1184/expense-program-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import {
  FIRST_DAY,
  manifestsOf,
  oneWorld,
  openingOrg,
  preparation,
  prepared,
  startAt,
} from "./opening-harness";
import type { OpeningOrg } from "./opening-harness";

const URL = "https://admin.example.test/api/admin/field-accounts/opening";

const CHICAGO = "America/Chicago";

const TIMED_OUT = {
  code: "57014",
  details: null,
  hint: null,
  message: "canceling statement due to statement timeout",
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1218 the routes of the setup page", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  let signedIn: FieldAccountCaller | null = null;
  let broken: string | null = null;

  const requests = staffRequests("caller-token", async (url, request) => {
    if (!signedIn) {
      throw new Error("Select a person first");
    }

    const who = signedIn;

    return await staffRpc(
      url,
      request,
      who.user,
      who.tenant,
      async (name, args) =>
        name === broken
          ? { data: null, error: TIMED_OUT }
          : await callFieldAccounts(db, who, name, args),
    );
  });

  const signIn = (
    who: FieldAccountCaller,
    held: Partial<ReturnType<typeof fieldAccountCallerOf>> = {},
  ) => {
    signedIn = who;
    broken = null;
    requests.select({ ...fieldAccountCallerOf(who, "finance"), ...held });
  };

  const asked = (path = "") =>
    new NextRequest(`${URL}${path}`, { headers: requests.headers() });

  const sent = (body: JsonObject, path = "") =>
    new NextRequest(`${URL}${path}`, {
      method: "POST",
      headers: { ...requests.headers(), "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const scoped = (org: Pick<OpeningOrg, "entity">, more = "") =>
    asked(
      `/review?legalEntityId=${org.entity}&currency=usd&throughDate=${FIRST_DAY}${more}`,
    );

  const answer = async (response: Promise<Response>) => {
    const settled = await response;
    const body: unknown = await settled.json();

    return {
      status: settled.status,
      kept: settled.headers.get("cache-control"),
      body,
    };
  };

  const withdrawal = (org: OpeningOrg, commandId: string) => ({
    legalEntityId: org.entity,
    currency: "usd",
    expectedVersion: 1,
    commandId,
  });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const inWorld = oneWorld(db, async () => ({
    org: await openingOrg(db),
    other: await openingOrg(db),
  }));

  it("lets Finance look, prepare and withdraw, and keeps no answer in a cache", () =>
    inWorld(async ({ org }) => {
      const command = await preparation(db, org);
      signIn(org.finance);

      await expect(answer(list(asked()))).resolves.toMatchObject({
        status: 200,
        kept: "private, no-store",
        body: {
          outcome: "found",
          legalEntities: [
            {
              id: org.entity,
              currencies: [{ currency: "usd", accounts: 2, opening: null }],
            },
          ],
        },
      });

      await expect(answer(review(scoped(org)))).resolves.toMatchObject({
        status: 200,
        kept: "private, no-store",
        body: {
          outcome: "reviewed",
          version: 0,
          reviewedSha256: command.reviewedSha256,
        },
      });

      await expect(answer(prepare(sent(command)))).resolves.toMatchObject({
        status: 200,
        kept: "private, no-store",
        body: { outcome: "applied", version: 1, state: "prepared" },
      });

      await expect(answer(prepare(sent(command)))).resolves.toMatchObject({
        status: 200,
        body: { outcome: "exact_replay", version: 1 },
      });

      await expect(answer(list(asked()))).resolves.toMatchObject({
        body: {
          legalEntities: [
            {
              currencies: [
                {
                  opening: {
                    state: "prepared",
                    manifestSha256: command.reviewedSha256,
                  },
                },
              ],
            },
          ],
        },
      });

      await expect(
        answer(
          withdraw(sent(withdrawal(org, crypto.randomUUID()), "/withdraw")),
        ),
      ).resolves.toMatchObject({
        status: 200,
        kept: "private, no-store",
        body: { outcome: "applied", version: 2, state: "withdrawn" },
      });
    }));

  it("reads what stands in the way as an answer, not as a failure", () =>
    inWorld(async ({ org }) => {
      await setZone(db, org.entity, null);
      signIn(org.finance);

      await expect(answer(review(scoped(org)))).resolves.toMatchObject({
        status: 200,
        body: {
          outcome: "blocked",
          causes: [
            { code: "time_zone_missing", facts: null, earliestOn: null },
          ],
        },
      });
    }));

  it("says why nothing was saved", () =>
    inWorld(async ({ org }) => {
      const command = await preparation(db, org);
      signIn(org.finance);

      const refusal = (status: number, code: string, words: string) => ({
        status,
        kept: "private, no-store",
        body: { code, error: expect.stringContaining(words) as unknown },
      });

      await expect(
        answer(prepare(sent({ ...command, stated: false }))),
      ).resolves.toMatchObject(refusal(400, "invalid", "Nothing was saved."));

      await expect(
        answer(prepare(sent({ ...command, expectedVersion: 4 }))),
      ).resolves.toMatchObject(refusal(409, "stale", "Review it again."));

      await setZone(db, org.entity, null);

      await expect(answer(prepare(sent(command)))).resolves.toMatchObject(
        refusal(409, "blocked", "Nothing was saved."),
      );

      await setZone(db, org.entity, CHICAGO);
      await prepare(sent(command));

      await expect(
        answer(withdraw(sent(withdrawal(org, command.commandId), "/withdraw"))),
      ).resolves.toMatchObject(
        refusal(409, "semantic_conflict", "already used"),
      );

      await startAt(db, "2026-03-01T06:00:00Z", CHICAGO);

      await expect(
        answer(
          withdraw(sent(withdrawal(org, crypto.randomUUID()), "/withdraw")),
        ),
      ).resolves.toMatchObject(refusal(409, "blocked", "have started"));

      await expect(manifestsOf(db, org.tenant)).resolves.toMatchObject([
        { version: 1, state: "prepared" },
      ]);
    }));

  it("tells an answer that failed from an answer that says no", () =>
    inWorld(async ({ org }) => {
      const command = await preparation(db, org);
      signIn(org.finance);

      for (const [name, ask] of [
        ["read_field_account_openings", () => list(asked())],
        ["review_field_account_opening", () => review(scoped(org))],
        ["save_field_account_opening", () => prepare(sent(command))],
        [
          "save_field_account_opening",
          () =>
            withdraw(sent(withdrawal(org, crypto.randomUUID()), "/withdraw")),
        ],
      ] as const) {
        broken = name;

        await expect(answer(ask()), name).resolves.toMatchObject({
          status: 503,
          kept: "private, no-store",
          body: { code: "unavailable" },
        });
      }
    }));

  it("opens for nobody else, and for no other scope", () =>
    inWorld(async ({ org, other }) => {
      await prepared(db, org);
      const command = await preparation(db, org);

      const every = [
        () => list(asked()),
        () => review(scoped(org)),
        () => prepare(sent(command)),
        () => withdraw(sent(withdrawal(org, crypto.randomUUID()), "/withdraw")),
      ];

      for (const held of [
        { staffRole: "development" },
        { staffRole: "member_care" },
        { staffRole: "member_care", isTenantAdmin: true },
      ] as const) {
        signIn(org.finance, held);

        for (const ask of every) {
          await expect(
            answer(ask()),
            JSON.stringify(held),
          ).resolves.toMatchObject({ status: 403 });
        }
      }

      signIn(other.finance);

      for (const ask of every.slice(1)) {
        const { status, body } = await answer(ask());
        expect(status).toBe(404);
        expect(JSON.stringify(body)).not.toContain(org.entity);
      }

      signIn(org.finance);

      for (const ask of [
        () => list(asked("?tenantId=1")),
        () => review(scoped(org, `&legalEntityId=${other.entity}`)),
        () => review(scoped(org, "&positionMinor=5")),
        () => prepare(sent({ ...command, legalEntityId: "1" })),
        () => prepare(sent(command, "?dryRun=1")),
      ]) {
        const { status } = await answer(ask());
        expect([400, 404]).toContain(status);
      }

      await expect(manifestsOf(db, org.tenant)).resolves.toMatchObject([
        { version: 1, state: "prepared" },
      ]);
    }));
});
