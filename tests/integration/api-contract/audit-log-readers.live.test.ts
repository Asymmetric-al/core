import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  addStaffReader,
  createAnonymousGiverFixture,
} from "./anonymous-giver-fixture";
import {
  adminDatabase,
  claimsClient,
  dataApiClient,
  describeLive,
  serviceClient,
  userClient,
} from "./live-stack";
import { readRowId } from "../../fixtures/pg-results";

import type {
  AnonymousGiverFixture,
  StaffReader,
  StaffRoleKind,
} from "./anonymous-giver-fixture";
import type { DataApiClient } from "./live-stack";
import type pg from "pg";

const HISTORY_LIMIT = 50;

const GIFT_PAGE_ACTIONS = [
  "staged_gift_posted",
  "staged_gift_donor_relinked",
  "receipt_resend_requested",
];

const OTHER_ACTIONS = [
  "accounting_entry_posted",
  "membership_granted",
  "membership_invitation_issued",
  "import.committed",
  "publication_policy.set",
  "payment_applied",
  "a_kind_that_is_added_later",
];

const STAFF = [
  "mobilizer",
  "finance",
  "development",
  "hr",
  "member_care",
  "admin",
] as const satisfies readonly StaffRoleKind[];

describeLive(
  "AL-3702: what PostgREST answers a signed-in person who asks for the audit log",
  (stack) => {
    let db: pg.Client;
    let f: AnonymousGiverFixture;
    let staff: Record<StaffRoleKind, StaffReader>;
    const members: Partial<Record<"donor" | "missionary", DataApiClient>> = {};
    const stagedGift = randomUUID();
    const postedGift = randomUUID();

    const clientOf = (reader: StaffReader) =>
      dataApiClient(stack, reader.token, reader.headers);

    const historyAsProductionReadsIt = async (client: DataApiClient) =>
      await client
        .from("audit_logs")
        .select("id, action, details, created_at")
        .eq("tenant_id", f.fx.A.tenant)
        .in("resource_id", [stagedGift, postedGift])
        .in("action", GIFT_PAGE_ACTIONS)
        .order("created_at", { ascending: false })
        .limit(HISTORY_LIMIT);

    const everyRowOfTheGift = async (client: DataApiClient) =>
      await client
        .from("audit_logs")
        .select("action")
        .in("resource_id", [stagedGift, postedGift])
        .order("action");

    async function member(role: "donor" | "missionary") {
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, `${user}@example.test`],
      );

      const { rows } = await db.query(
        `INSERT INTO authz.memberships (tenant_id, user_id, role, is_active)
         VALUES ($1, $2, $3, true) RETURNING id`,
        [f.fx.A.tenant, user, role],
      );

      return await userClient(stack, db, user, {
        "x-asym-tenant": f.fx.A.tenant,
        "x-asym-assignment": readRowId(rows[0]),
      });
    }

    beforeAll(async () => {
      db = await adminDatabase(stack);
      f = await createAnonymousGiverFixture(stack, db);
      const { A } = f.fx;

      staff = {
        ...f.readers,
        development: await addStaffReader(stack, db, A, "development"),
        hr: await addStaffReader(stack, db, A, "hr"),
        member_care: await addStaffReader(stack, db, A, "member_care"),
      };
      members.donor = await member("donor");
      members.missionary = await member("missionary");

      for (const [age, action] of [
        ...GIFT_PAGE_ACTIONS,
        ...OTHER_ACTIONS,
      ].entries()) {
        await db.query(
          `INSERT INTO public.audit_logs (tenant_id, action, resource_type, resource_id, details, created_at)
           VALUES ($1, $2, 'staged_gift', $3, '{"source_surface":"api"}', now() - make_interval(mins => $4))`,
          [A.tenant, action, age % 2 === 0 ? stagedGift : postedGift, age],
        );
      }
    });

    afterAll(async () => {
      await db?.query(
        "DELETE FROM public.audit_logs WHERE resource_id = ANY ($1)",
        [[stagedGift, postedGift]],
      );
      await db?.end();
    });

    describe("the history on the page of a gift, asked for as the release at 26b4bfb78c does", () => {
      it.each(STAFF)(
        "gives %s staff the same rows as the server's own client, newest first",
        async (kind) => {
          const whole = await historyAsProductionReadsIt(serviceClient(stack));
          expect(whole.error).toBeNull();
          expect(whole.data?.map(({ action }) => action)).toEqual(
            GIFT_PAGE_ACTIONS,
          );

          const answer = await historyAsProductionReadsIt(
            clientOf(staff[kind]),
          );

          expect(answer.error).toBeNull();
          expect(answer.data).toEqual(whole.data);
        },
      );
    });

    describe("every other way to ask", () => {
      it.each(STAFF)(
        "gives %s staff none of the gift's other rows when the request names no action",
        async (kind) => {
          const answer = await everyRowOfTheGift(clientOf(staff[kind]));

          expect(answer.error).toBeNull();
          expect(answer.data?.map(({ action }) => action)).toEqual(
            GIFT_PAGE_ACTIONS.toSorted(),
          );
        },
      );

      it("refuses staff the whole row, and every column outside the list as an answer, a filter or an order", async () => {
        const client = clientOf(staff.admin);
        const log = () => client.from("audit_logs");

        for (const answer of [
          await log().select("*"),
          await log().select("id, user_id"),
          await log().select("id").eq("resource_type", "staged_gift"),
          await log().select("id").order("ip_address"),
        ]) {
          expect(answer.error?.code).toBe("42501");
          expect(answer.data).toBeNull();
        }
      });

      it.each(["donor", "missionary"] as const)(
        "gives a %s no row",
        async (role) => {
          const client = members[role];

          if (!client) {
            throw new Error(`no ${role} signed in`);
          }

          const answer = await everyRowOfTheGift(client);

          expect(answer.error).toBeNull();
          expect(answer.data).toEqual([]);
        },
      );

      it("gives staff of another organization no row", async () => {
        const answer = await everyRowOfTheGift(clientOf(f.financeB));

        expect(answer.error).toBeNull();
        expect(answer.data).toEqual([]);
      });

      it("refuses a visitor", async () => {
        const answer = await everyRowOfTheGift(
          claimsClient(stack, { role: "anon" }),
        );

        expect(answer.error?.code).toBe("42501");
        expect(answer.data).toBeNull();
      });
    });
  },
);
