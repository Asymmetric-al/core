import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { PAYOUT } from "../../../../packages/api/src/admin/accounting/payouts";
import { payoutAnswerSchema } from "../../../../packages/api/src/admin/accounting/payouts-answer";
import { GET } from "../../../../packages/api/src/admin/accounting/processor-money";
import { processorMoneyAnswerSchema } from "../../../../packages/api/src/admin/accounting/processor-money-answer";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callerOf,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import {
  copyWithTermsOwner,
  effectsKit,
} from "../issue-1041/accounting-effects-harness";
import { withoutTheRight } from "../issue-1091/refunds-harness";
import { ADMIN_URL, asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { withUnknownMoney } from "./payouts-by-hand-harness";
import { ARRIVED, LEFT, atTheBank, payoutBooks } from "./payouts-harness";

const ACCOUNTING = "https://admin.example.test/api/admin/accounting";

const COMMANDS = {
  read_processor_money: ["p_tenant_id", "p_legal_entity_id"],
  read_payout: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_payout_id",
    "p_after",
    "p_limit",
  ],
} as const;

const isRead = (name: string): name is keyof typeof COMMANDS =>
  name in COMMANDS;

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the money at the payment processor, through the routes",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;
    let signedIn: Staff | null = null;

    const caller = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a staff member first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => {
          if (!isRead(name)) {
            throw new Error(`Unexpected call ${name}`);
          }

          const named: readonly string[] = COMMANDS[name];

          const answer = await asCaller(
            db,
            who,
            `SELECT public.${name}(${named
              .map((argument, place) => `${argument} => $${place + 1}`)
              .join(", ")}) AS r`,
            named.map((argument) => args[argument] ?? null),
          );

          await role(db, null);

          return answer.ok
            ? { data: answer.rows[0]?.r ?? null, error: null }
            : {
                data: null,
                error: {
                  code: answer.code ?? null,
                  message: answer.message ?? null,
                  hint: null,
                  details: null,
                },
              };
        },
      );
    });

    const signIn = (who: Staff) => {
      signedIn = who;
      caller.select(callerOf(who, "finance"));
    };

    const asking = async (entity: string) =>
      await GET(
        new NextRequest(
          `${ACCOUNTING}/processor-money?${new URLSearchParams({ legalEntityId: entity })}`,
          { headers: caller.headers() },
        ),
      );

    const told = async (entity: string) => {
      const response = await asking(entity);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");

      return processorMoneyAnswerSchema.parse(await response.json());
    };

    const inBooksOf = async (entity: string, payoutId: string) => {
      const response = await PAYOUT(
        new NextRequest(
          `${ACCOUNTING}/payouts/${payoutId}?${new URLSearchParams({ legalEntityId: entity })}`,
          { headers: caller.headers() },
        ),
        { params: Promise.resolve({ payoutId }) },
      );

      expect(response.status).toBe(200);
      const answer = payoutAnswerSchema.parse(await response.json());

      return answer.state === "found" ? answer.detail.inBooks : answer;
    };

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    beforeEach(async () => {
      await db.query("BEGIN");
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    it("tells each Fund's money and what makes the difference", async () => {
      const books = await payoutBooks(db);
      const { org, water, operating, own } = books;
      const { paid } = await withUnknownMoney(db, books);
      signIn(org.finance);
      const answer = await told(org.entity);

      expect(answer).toMatchObject({
        state: "found",
        found: {
          legalEntityId: org.entity,
          accounts: 1,
          there: {
            books: 9700,
            processor: 0,
            unexplained: 0,
          },
          onItsWay: { books: 0, processor: 0, explained: [], unexplained: 0 },
        },
      });
      assert(answer.state === "found");
      expect(answer.found.knownUntil).toBeTypeOf("string");
      expect(answer.found.there.explained).toEqual(
        expect.arrayContaining([
          { cause: "not_in_giving", count: 1, amount: 2000 },
          { cause: "payout_not_released", count: 1, amount: -11_700 },
        ]),
      );
      expect(
        answer.found.funds.toSorted((one, other) => other.there - one.there),
      ).toStrictEqual([
        { fundId: water, fundName: "Clean water", there: 6000, onItsWay: 0 },
        { fundId: operating, fundName: own, there: 3700, onItsWay: 0 },
      ]);
      await expect(inBooksOf(org.entity, paid.id)).resolves.toStrictEqual({
        opening: null,
        steps: [],
      });
    });

    it("tells the days on which the books took a payout", async () => {
      const books = await payoutBooks(db);
      const { paid } = await atTheBank(db, books);
      signIn(books.org.finance);
      await expect(inBooksOf(books.org.entity, paid.id)).resolves.toMatchObject(
        {
          opening: null,
          steps: [
            { event: "payout_left", entryDate: LEFT, byHand: false },
            { event: "payout_arrived", entryDate: ARRIVED, byHand: false },
          ],
        },
      );
    });

    it("says why there is nothing to compare before the books start", async () => {
      const waiting = await effectsKit(db).books({
        confirmed: false,
        ready: true,
      });

      await grantAllEntities(db, waiting.admin);
      signIn(waiting.finance);
      await expect(told(waiting.entity)).resolves.toMatchObject({
        state: "blocked",
      });
    });

    it("answers nobody without the right, and nobody of another organization", async () => {
      const ours = await payoutBooks(db);
      const theirs = await payoutBooks(db);
      signIn(theirs.org.finance);
      expect((await asking(ours.org.entity)).status).toBe(404);

      signIn(ours.org.finance);
      expect((await asking("not-an-id")).status).toBe(404);
      await withoutTheRight(db, "staff_finance", "accounting.view");
      expect((await asking(ours.org.entity)).status).toBe(404);
    });
  },
);
