import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  feeFund,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { newGiftKit } from "./new-gift-harness";
import type { Doors, Target, World } from "./new-gift-harness";

const everyDoor = (answer: string): Doors => ({
  "guest page": answer,
  "guest page, second line": answer,
  "words on the guest page": answer,
  "public list": "no",
  "guest gift": answer,
  "guest gift, second line": answer,
  "guest way": answer,
  "signed-in page": answer,
  "signed-in page, second line": answer,
  "signed-in limit": answer,
  "repeat check": answer,
  "repeat check, second line": answer,
  "signed-in gift": answer,
  "signed-in gift, second line": answer,
  "resumed signed-in gift": answer,
  "guest monthly": answer,
  "guest monthly, second line": answer,
  "signed-in monthly": answer,
  "signed-in monthly, second line": answer,
});

const OPEN = everyDoor("yes");

const LISTED = { ...OPEN, "public list": "yes" };

const UNKNOWN = everyDoor("unknown");

const FEE_FUND = {
  ...UNKNOWN,
  "guest gift": "22023 reserved_fund_line",
  "guest gift, second line": "22023 reserved_fund_line",
  "repeat check, second line": "22023 reserved_fund_line",
  "signed-in gift, second line": "22023 reserved_fund_line",
};

const NO_ACCOUNT = "55000 binding_unavailable";

const OTHER_ENTITY = {
  ...OPEN,
  "guest page": "unknown",
  "guest page, second line": "unknown",
  "words on the guest page": "unknown",
  "guest gift": NO_ACCOUNT,
  "guest gift, second line": "22023 lines_span_entities",
  "signed-in page": "unknown",
  "signed-in page, second line": "unknown",
  "repeat check, second line": "22023 lines_span_entities",
  "signed-in gift": NO_ACCOUNT,
  "signed-in gift, second line": "22023 lines_span_entities",
  "resumed signed-in gift": NO_ACCOUNT,
  "guest monthly": NO_ACCOUNT,
  "guest monthly, second line": "22023 lines_span_entities",
  "signed-in monthly": NO_ACCOUNT,
  "signed-in monthly, second line": "22023 lines_span_entities",
};

const OTHER_ORGANIZATION = {
  ...UNKNOWN,
  "guest way": "yes",
  "signed-in page": "yes",
  "signed-in limit": "yes",
  "repeat check": "yes",
  "signed-in gift": "yes",
  "resumed signed-in gift": "yes",
  "signed-in monthly": "42501 donor_assignment_required",
};

const RESTRICTED_ACCOUNT = {
  ...OPEN,
  "guest page": "unknown",
  "guest page, second line": "unknown",
  "words on the guest page": "unknown",
  "guest gift": NO_ACCOUNT,
  "guest gift, second line": NO_ACCOUNT,
  "signed-in page": "unknown",
  "signed-in page, second line": "unknown",
  "signed-in gift": NO_ACCOUNT,
  "signed-in gift, second line": NO_ACCOUNT,
  "resumed signed-in gift": NO_ACCOUNT,
  "guest monthly": NO_ACCOUNT,
  "guest monthly, second line": NO_ACCOUNT,
  "signed-in monthly": NO_ACCOUNT,
  "signed-in monthly, second line": NO_ACCOUNT,
};

type Kit = ReturnType<typeof newGiftKit>;

type Case = [
  state: string,
  target: (kit: Kit, w: World) => Promise<Target>,
  answers: Doors,
];

const FUND_KINDS = ["organization", "project", "campaign", "other"];

const CASES: Case[] = [
  [
    "a listed organization fund",
    (kit, { A }) => kit.fundOf(A, { visibility: "listed" }),
    LISTED,
  ],
  [
    "a listed project fund",
    (kit, { A }) => kit.fundOf(A, { kind: "project", visibility: "listed" }),
    OPEN,
  ],
  ...FUND_KINDS.flatMap((kind): Case[] => [
    [`an open ${kind} fund`, (kit, { A }) => kit.fundOf(A, { kind }), OPEN],
    [
      `a hidden ${kind} fund`,
      (kit, { A }) => kit.fundOf(A, { kind, visibility: "hidden" }),
      UNKNOWN,
    ],
    [
      `a closed ${kind} fund`,
      (kit, { A }) =>
        kit.fundOf(A, { kind, visibility: "listed", active: false }),
      UNKNOWN,
    ],
  ]),
  [
    "a fund nobody said is open",
    (kit, { A }) => kit.fundOf(A, { visibility: "listed", active: null }),
    UNKNOWN,
  ],
  [
    "the reserved fee-cover fund",
    async (kit, { A }) => ({ fund: await feeFund(kit.db, A) }),
    FEE_FUND,
  ],
  [
    "a fund of another Legal Entity",
    (kit, { A }) => kit.fundOf(A, { entity: A.otherEntity }),
    OTHER_ENTITY,
  ],
  [
    "a fund that does not exist",
    () => Promise.resolve({ fund: randomUUID() }),
    UNKNOWN,
  ],
  ["a worker", (kit, { A }) => kit.workerOf(A), OPEN],
  ...(["sensitive", "restricted", "high_risk"] as const).map((level): Case => [
    `a ${level} worker`,
    (kit, { A }) => kit.workerOf(A, { level }),
    OPEN,
  ]),
  [
    "a worker whose level nobody reviewed",
    (kit, { A }) => kit.workerOf(A, { source: "unreviewed_default" }),
    OPEN,
  ],
  [
    "a worker of another Legal Entity",
    (kit, { A }) => kit.workerOf(A, { entity: A.otherEntity }),
    OTHER_ENTITY,
  ],
  [
    "a worker who does not exist",
    () => Promise.resolve({ missionary: randomUUID() }),
    UNKNOWN,
  ],
  [
    "another organization's fund",
    (kit, { B }) => kit.fundOf(B, { visibility: "listed" }),
    OTHER_ORGANIZATION,
  ],
  [
    "another organization's worker",
    (kit, { B }) => kit.workerOf(B),
    OTHER_ORGANIZATION,
  ],
  [
    "a worker while the payment account is restricted",
    async (kit, { A }) => {
      await kit.rows(
        "update public.payment_account_bindings set status='restricted' where id=$1",
        [A.binding],
      );

      return await kit.workerOf(A);
    },
    RESTRICTED_ACCOUNT,
  ],
  ["a worker's fund", (kit, { A }) => kit.fundOfWorker(A), OPEN],
  [
    "a restricted worker's fund",
    (kit, { A }) => kit.fundOfWorker(A, { level: "restricted" }),
    OPEN,
  ],
  [
    "a do-not-publish worker",
    (kit, { A }) => kit.workerOf(A, { hidden: true }),
    UNKNOWN,
  ],
  [
    "a do-not-publish worker of another Legal Entity",
    (kit, { A }) => kit.workerOf(A, { hidden: true, entity: A.otherEntity }),
    UNKNOWN,
  ],
  [
    "a do-not-publish worker's fund",
    (kit, { A }) => kit.fundOfWorker(A, { hidden: true }),
    UNKNOWN,
  ],
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("which targets take a new gift (AL-694)", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const kit = newGiftKit(db);

  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  it.each(CASES)("%s", (_state, targetOf, answers) =>
    inTx(db, async () => {
      const w = await kit.world();
      await expect(kit.doors(w, await targetOf(kit, w))).resolves.toEqual(
        answers,
      );
    }),
  );

  it("has one function that decides it, and every command asks it", async () => {
    const { rows } = await db.query<{ name: string }>(
      `select n.nspname || '.' || p.proname as name
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'private', 'tenant_guard')
          and p.prosrc like '%private.new_gift_target(%'
        order by 1`,
    );

    expect(rows.map(({ name }) => name)).toEqual([
      "private.giving_config_for",
      "private.recurring_change_plan",
      "public.list_public_organization_funds",
      "public.web_studio_organization_giving_fund",
      "tenant_guard.begin_line_gift",
      "tenant_guard.begin_recurring_gift",
      "tenant_guard.check_signed_in_repeat_gift",
      "tenant_guard.list_recurring_destinations",
      "tenant_guard.signed_in_gift",
    ]);
  });

  it("leaves no command that refuses a target by a rule of its own", async () => {
    const { rows } = await db.query<{ name: string }>(
      `select n.nspname || '.' || p.proname as name
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'private', 'tenant_guard')
          and p.prosrc like '%RAISE EXCEPTION ''target_not_found''%'
          and p.prosrc not like '%private.new_gift_target(%'
        order by 1`,
    );

    expect(rows.map(({ name }) => name)).toEqual([
      "public.signed_in_gift_for_fund",
      "public.signed_in_gift_for_worker",
    ]);
  });

  it("offers Web Studio the first listed fund that takes a gift", () =>
    inTx(db, async () => {
      const w = await kit.world();

      const offered = async () => {
        const answer = await asCaller(
          db,
          w.admin,
          "select fund_id from public.web_studio_organization_giving_fund($1)",
          [w.A.tenant],
        );

        expect(answer.ok, answer.message).toBe(true);

        return readRow(answer.rows[0]).fund_id;
      };

      await kit.fundOf(w.A, { name: "Hidden", visibility: "hidden" });
      await kit.fundOf(w.A, { name: "Direct link" });

      for (let closed = 1; closed <= 12; closed += 1) {
        await kit.fundOf(w.A, {
          name: `Closed ${closed}`,
          visibility: "listed",
          active: false,
        });
      }

      await kit.fundOf(w.A, {
        name: "Another entity",
        visibility: "listed",
        entity: w.A.otherEntity,
      });
      await kit.fundOf(w.A, {
        name: "A project",
        kind: "project",
        visibility: "listed",
      });
      await expect(offered()).resolves.toBeNull();

      const { fund } = z
        .object({ fund: z.string() })
        .parse(await kit.fundOf(w.A, { name: "Wells", visibility: "listed" }));

      await expect(offered()).resolves.toBe(fund);
    }));
});
