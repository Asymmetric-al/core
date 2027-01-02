import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { storedRows } from "../issue-1133/field-accounts-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import {
  allowOldEntries,
  openAccount,
  postEntry,
} from "../issue-1140/occurrences-harness";
import { committed, source } from "../issue-1144/support-sources-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  feeFund,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Line, Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  FIRST_DAY,
  FIRST_INSTANT,
  ZONE,
  anotherCheckOfPosting,
  begun,
  changedFunction,
  colleague,
  continued,
  environment,
  faultsOf,
  firstLineOf,
  givingOrg,
  link,
  linkWithoutAccount,
  locksOf,
  manyPosted,
  moved,
  movedWithoutMoney,
  onWorkedLine,
  oneGiftAtATime,
  otherDayRule,
  otherLineView,
  otherLinkRule,
  otherPolicy,
  ownLock,
  posted,
  postedLive,
  prepared,
  progressOf,
  readShadow,
  recorded,
  referenceTo,
  resultFor,
  scope,
  serviceFor,
  settling,
  shadowOrg,
  startable,
  starting,
  stopLink,
  withAccounts,
  withdrawn,
  withoutEnvironment,
  withoutPolicy,
  workedThrough,
  workingRows,
} from "./opening-shadow-harness";
import type { Opening, ShadowOrg } from "./opening-shadow-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1219 opening shadow", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  it("works through every gift since the first day, agrees with Giving and changes nothing else", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await grantAllEntities(db, org.finance);
      const entity = await addEntity(db, org.tenant);
      const elsewhere = await withAccounts(db, { ...org, entity });
      const opening = await prepared(db, org);
      await posted(db, elsewhere, [
        { amount: 7700, fund: elsewhere.water },
        { amount: 90, fund: elsewhere.loose },
      ]);
      await posted(db, org, [{ amount: 12_500, missionary: org.worker }], {
        on: FIRST_DAY,
        at: FIRST_INSTANT,
      });
      await posted(db, org, [
        { amount: 4000, fund: org.water },
        { amount: 1000, fund: org.loose },
        { amount: 150, fund: org.fee, fee: true },
      ]);
      const before = await storedRows(db, [org.tenant]);

      const shadowId = await begun(db, org, opening);
      await expect(workedThrough(db, org, shadowId)).resolves.toEqual({
        outcome: "finished",
      });

      await expect(
        serviceFor(db, org.finance).readOpeningShadow(scope(org)),
      ).resolves.toMatchObject({
        outcome: "found",
        opening: {
          manifestId: opening.manifestId,
          version: 1,
          throughDate: FIRST_DAY,
          timeZone: ZONE,
        },
        shadow: {
          id: shadowId,
          version: 1,
          giftsExpected: 2,
          giftsDone: 2,
          changes: [],
          result: {
            outcome: "matches",
            causes: [],
            gifts: { compared: 2, failed: 0, since: 0 },
            accounts: [
              {
                id: org.x,
                name: "Ana and Bo, Tirana",
                openingMinor: "0",
                countedMinor: "12500",
                givingMinor: "12500",
              },
              {
                id: org.y,
                name: "Water project",
                openingMinor: "0",
                countedMinor: "4000",
                givingMinor: "4000",
              },
            ],
            leftOut: [
              { reason: "fee_cover", lines: 1, amountMinor: "150" },
              {
                reason: "not_linked",
                lines: 1,
                amountMinor: "1000",
                fundCount: 1,
                funds: [
                  {
                    id: org.loose,
                    name: "Where most needed",
                    lines: 1,
                    amountMinor: "1000",
                  },
                ],
              },
            ],
            coverage: { linesBefore: 0, linesSince: 4 },
            control: {
              giftsMinor: "17650",
              countedMinor: "16500",
              leftOutMinor: "1150",
              failedMinor: "0",
            },
            accountCount: 2,
            accountsDiffering: 0,
            hasMoreAccounts: false,
            pins: { links: 2, environment: "disposable" },
          },
        },
      });

      await expect(storedRows(db, [org.tenant])).resolves.toEqual({
        ...before,
        "private.field_account_opening_shadows": 1,
        "private.field_account_opening_shadow_gifts": 2,
        "private.field_account_opening_shadow_lines": 4,
        "private.field_account_opening_shadow_results": 1,
        "public.audit_logs": (before["public.audit_logs"] ?? 0) + 2,
      });
    }));

  it("goes on where it stopped, whoever continues, and counts no gift twice", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const other = await colleague(db, org);
      const opening = await prepared(db, org);
      await manyPosted(db, org, 201, { amount: 100, missionary: org.worker });
      const shadowId = await begun(db, org, opening);

      const first = await continued(db, org, org.finance, shadowId);
      expect(first).toMatchObject({ outcome: "working", giftsExpected: 201 });
      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: { ...progressOf(first), result: null },
      });

      await expect(
        workedThrough(db, { ...org, finance: other }, shadowId),
      ).resolves.toEqual({ outcome: "finished" });
      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: {
          giftsDone: 201,
          result: {
            outcome: "matches",
            gifts: { compared: 201, failed: 0, since: 0 },
            accounts: [
              { id: org.x, countedMinor: "20100", givingMinor: "20100" },
              { id: org.y, countedMinor: "0", givingMinor: "0" },
            ],
          },
        },
      });

      const sealed = await storedRows(db, [org.tenant]);
      await expect(continued(db, org, org.finance, shadowId)).resolves.toEqual({
        outcome: "finished",
      });
      await expect(storedRows(db, [org.tenant])).resolves.toEqual(sealed);
    }));

  it("sets apart a gift that Core can't place, and compares all the others", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 12_500, missionary: org.worker }]);

      const broken = await posted(db, org, [{ amount: 700, fund: org.water }], {
        on: "2026-03-12",
        at: "2026-03-12T15:00:00Z",
      });

      await movedWithoutMoney(db, org, broken, org.loose);
      await posted(db, org, [{ amount: 300, fund: org.water }], {
        on: "2026-03-13",
        at: "2026-03-13T15:00:00Z",
      });

      const shadowId = await begun(db, org, opening);
      await expect(workedThrough(db, org, shadowId)).resolves.toEqual({
        outcome: "finished",
      });

      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: {
          giftsDone: 3,
          result: {
            outcome: "differs",
            causes: ["gift_failed"],
            gifts: { compared: 3, failed: 1, since: 0 },
            failed: [
              {
                giftId: broken.gift,
                contributionId: null,
                code: "incomplete_fund_correction",
                giftDate: "2026-03-12",
                amountMinor: "700",
              },
            ],
            accounts: [
              { id: org.x, countedMinor: "12500", givingMinor: "12500" },
              { id: org.y, countedMinor: "300", givingMinor: "300" },
            ],
          },
        },
      });
    }));

  it.each([
    ["nothing else is wrong", "RETURN NEW", ["gift_failed"], "900"],
    [
      "a line is a cent off too",
      "NEW.amount_minor := NEW.amount_minor + 1; RETURN NEW",
      ["gift_failed", "account_differs", "lines_differ", "totals_differ"],
      "901",
    ],
  ])(
    "traces what a Field Account lacks to the gift that Core can't place, when %s",
    (_, planted, causes, countedMinor) =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const opening = await prepared(db, org);
        await posted(db, org, [{ amount: 900, fund: org.water }]);

        const broken = await posted(db, org, [
          { amount: 700, fund: org.loose },
        ]);

        await movedWithoutMoney(db, org, broken, org.water);
        await onWorkedLine(db, 900, planted);

        await expect(resultFor(db, org, opening)).resolves.toMatchObject({
          outcome: "differs",
          causes,
          gifts: { compared: 2, failed: 1 },
          accountsDiffering: 1,
          accounts: [
            {
              id: org.y,
              countedMinor,
              givingMinor: "1600",
              notPlacedMinor: "700",
            },
            {
              id: org.x,
              countedMinor: "0",
              givingMinor: "0",
              notPlacedMinor: "0",
            },
          ],
        });
      }),
  );

  it("names the contribution of a gift that can't be placed, because its page is found by that", () =>
    inTx(db, async () => {
      const { org, kit, opening } = await givingOrg(db);

      const staged = await kit.stage(org, org.finance, {
        lines: [{ amount: 700, fund: org.fund }],
      });

      const gift = (await kit.approve(staged)).posted_gift_id;
      await movedWithoutMoney(
        db,
        org,
        { gift, lines: [await firstLineOf(db, gift)] },
        org.loose,
      );

      expect(staged.donation).not.toBe(gift);
      await expect(resultFor(db, org, opening)).resolves.toMatchObject({
        failed: [{ giftId: gift, contributionId: staged.donation }],
      });
    }));

  it("sets apart the gifts that posting would, for the same reasons", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);

      const halfMoved = await posted(db, org, [
        { amount: 700, fund: org.water },
      ]);

      await movedWithoutMoney(db, org, halfMoved, org.loose);

      const feeOnly = await posted(
        db,
        org,
        [{ amount: 30, fund: org.fee, fee: true }],
        { feeCover: 0 },
      );

      const { failed } = await resultFor(db, org, opening);

      const refused = [
        { giftId: halfMoved.gift, code: "incomplete_fund_correction" },
        { giftId: feeOnly.gift, code: "no_designated_lines" },
      ];

      expect(
        failed.toSorted((a, b) => a.code.localeCompare(b.code)),
      ).toMatchObject(refused);

      const settle = await settling(db, org);

      for (const { giftId, code } of refused) {
        await expect(settle(giftId)).resolves.toMatchObject({
          ok: false,
          message: code,
        });
      }
    }));

  it.each<[string, string, (org: ShadowOrg) => Promise<void>]>([
    [
      "nobody has set how gifts are assessed",
      "assessment_policy_missing",
      async (org) => await withoutPolicy(db, org),
    ],
    [
      "gifts are assessed in a way that Core can't calculate",
      "assessment_policy_unsupported",
      async (org) => await otherPolicy(db, org, "percentage"),
    ],
  ])(
    "sets apart every gift that posting couldn't book while %s",
    (_, code, change) =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const opening = await prepared(db, org);
        const held = await posted(db, org, [{ amount: 900, fund: org.water }]);

        const left = await posted(db, org, [{ amount: 400, fund: org.water }], {
          at: "2026-03-09T16:00:00Z",
        });

        await moved(db, org, left, 400, {
          fund: org.loose,
          at: "2026-03-10T15:00:00Z",
        });
        const loose = await posted(db, org, [{ amount: 50, fund: org.loose }]);
        await change(org);

        await expect(resultFor(db, org, opening)).resolves.toMatchObject({
          outcome: "differs",
          causes: ["gift_failed"],
          gifts: { compared: 3, failed: 2 },
          failed: [
            { giftId: held.gift, code },
            { giftId: left.gift, code },
          ],
          accounts: [
            {
              id: org.y,
              countedMinor: "0",
              givingMinor: "900",
              notPlacedMinor: "900",
            },
            { id: org.x, countedMinor: "0", givingMinor: "0" },
          ],
          leftOut: [{ reason: "not_linked", lines: 1, amountMinor: "50" }],
        });

        const settle = await settling(db, org);

        for (const { gift } of [held, left]) {
          await expect(settle(gift)).resolves.toMatchObject({
            ok: false,
            message: code,
          });
        }

        await expect(settle(loose.gift)).resolves.toMatchObject({ ok: true });
      }),
  );

  it("sets no gift apart that posting settles, even when its own figures don't add up", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);

      const { gift } = await posted(db, org, [
        { amount: 1000, fund: org.water },
      ]);

      await allowOldEntries(db);
      await postEntry(db, org, gift, null, -500);
      await postEntry(db, org, gift, null, -1000);

      await expect(resultFor(db, org, opening)).resolves.toMatchObject({
        outcome: "differs",
        causes: ["totals_differ"],
        gifts: { compared: 1, failed: 0 },
        failed: [],
        accounts: [
          { id: org.x, countedMinor: "0", givingMinor: "0" },
          { id: org.y, countedMinor: "0", givingMinor: "0" },
        ],
      });

      const settle = await settling(db, org);
      await expect(settle(gift)).resolves.toMatchObject({ ok: true });
    }));

  it("says why a gift counts for no Field Account", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const paused = await addFund(db, org, "Paused work");
      const abroad = await addFund(db, org, "Work in another currency");
      await link(db, org, org.y, source("fund", paused));
      await stopLink(db, org, source("fund", paused, 1));
      await linkWithoutAccount(db, org, source("fund", abroad));
      const opening = await prepared(db, org);
      const after = { on: "2099-01-05", at: "2099-01-05T15:00:00Z" };
      await posted(db, org, [{ amount: 900, fund: paused }], after);
      await posted(db, org, [{ amount: 800, fund: abroad }], after);
      await posted(db, org, [{ amount: 700, fund: org.loose }], after);
      await posted(db, org, [{ amount: 50, fund: org.loose }], after);

      await expect(resultFor(db, org, opening)).resolves.toMatchObject({
        outcome: "matches",
        accounts: [
          { id: org.x, countedMinor: "0", givingMinor: "0" },
          { id: org.y, countedMinor: "0", givingMinor: "0" },
        ],
        leftOut: [
          {
            reason: "link_stopped",
            lines: 1,
            amountMinor: "900",
            funds: [{ id: paused, name: "Paused work" }],
          },
          {
            reason: "no_account_in_currency",
            lines: 1,
            amountMinor: "800",
            funds: [{ id: abroad, name: "Work in another currency" }],
          },
          {
            reason: "not_linked",
            lines: 2,
            amountMinor: "750",
            funds: [{ id: org.loose, name: "Where most needed", lines: 2 }],
          },
        ],
      });
    }));

  it("sets gifts for a worker whom nobody linked yet apart from funds that need no link, and only counts a worker's funds", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const worker = await addMissionary(db, org, "Protected Name");
      const own = await addFund(db, org, "Protected Name's work", worker);
      const car = await addFund(db, org, "Protected Name's car", worker);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, missionary: worker }]);
      await posted(db, org, [
        { amount: 800, fund: own },
        { amount: 50, fund: car },
      ]);
      await posted(db, org, [{ amount: 700, fund: org.loose }]);

      const result = await resultFor(db, org, opening);
      expect(result).toMatchObject({
        outcome: "matches",
        leftOut: [
          {
            reason: "not_linked",
            lines: 1,
            amountMinor: "700",
            fundCount: 1,
            workerFundCount: 0,
            funds: [{ id: org.loose, name: "Where most needed" }],
          },
          {
            reason: "worker_not_linked",
            lines: 3,
            amountMinor: "1750",
            fundCount: 0,
            workerFundCount: 2,
            funds: [],
          },
        ],
      });

      for (const known of ["Protected", worker, own, car]) {
        expect(JSON.stringify(result)).not.toContain(known);
      }
    }));

  it("lists the Field Accounts that differ first and the others by name, page by page", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const last = await openAccount(db, org, "Zambia team", { first: false });
      const zambia = await addFund(db, org, "Zambia");
      await link(db, org, last, source("fund", zambia));
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, fund: zambia }]);
      await onWorkedLine(db, 900, "RETURN NULL");
      await resultFor(db, org, opening);
      await changedFunction(
        db,
        "tenant_guard.read_field_account_opening_shadow",
        ["LIMIT 50", "LIMIT 2"],
      );

      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: {
          result: {
            accountCount: 3,
            accountsDiffering: 1,
            accounts: [
              { id: last, countedMinor: "0", givingMinor: "900" },
              { id: org.x },
            ],
            hasMoreAccounts: true,
          },
        },
      });
      await expect(
        readShadow(db, org, { after: org.x }),
      ).resolves.toMatchObject({
        shadow: {
          result: {
            accountCount: 3,
            accounts: [{ id: org.y }],
            hasMoreAccounts: false,
          },
        },
      });
    }));

  it("names the funds with the most money for each reason, and says how many there are", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const small = await addFund(db, org, "Small fund");
      const large = await addFund(db, org, "Large fund");
      const opening = await prepared(db, org);
      await posted(db, org, [
        { amount: 100, fund: small },
        { amount: 300, fund: org.loose },
        { amount: 900, fund: large },
      ]);
      await resultFor(db, org, opening);
      await changedFunction(
        db,
        "tenant_guard.read_field_account_opening_shadow",
        ["f.place <= 10", "f.place <= 2"],
      );

      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: {
          result: {
            leftOut: [
              {
                reason: "not_linked",
                lines: 3,
                amountMinor: "1300",
                fundCount: 3,
                funds: [
                  { id: large, amountMinor: "900" },
                  { id: org.loose, amountMinor: "300" },
                ],
              },
            ],
          },
        },
      });
    }));

  it.each([
    ["production", "0", [{ reason: "test_payment", amountMinor: "2500" }]],
    ["disposable", "2500", []],
  ])(
    "treats a test payment in a %s environment as posting does",
    (kind, countedMinor, leftOut) =>
      inTx(db, async () => {
        const { org, kit, opening } = await givingOrg(db);
        await kit.approve(
          await kit.stage(org, org.finance, {
            lines: [{ amount: 2500, missionary: org.worker }],
          }),
        );
        await environment(db, kind);

        await expect(resultFor(db, org, opening)).resolves.toMatchObject({
          outcome: "matches",
          accounts: [
            { id: org.x, countedMinor, givingMinor: countedMinor },
            { id: org.y, countedMinor: "0", givingMinor: "0" },
          ],
          leftOut,
        });
      }),
  );

  it("shows it when posting would credit the Field Account that a fund counted for before", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await link(db, org, org.x, source("fund", org.water, 1));
      const opening = await prepared(db, org);
      const after = { on: "2099-01-05", at: "2099-01-05T15:00:00Z" };
      await posted(db, org, [{ amount: 900, fund: org.water }], after);
      await otherLinkRule(db);

      await expect(resultFor(db, org, opening)).resolves.toMatchObject({
        outcome: "differs",
        causes: ["account_differs", "lines_differ"],
        gifts: { compared: 1, failed: 0 },
        accounts: [
          { id: org.x, countedMinor: "0", givingMinor: "900" },
          { id: org.y, countedMinor: "900", givingMinor: "0" },
        ],
      });
    }));

  it.each([
    [
      "a line is lost",
      "RETURN NULL",
      ["account_differs", "lines_differ", "totals_differ"],
      "0",
    ],
    [
      "a line is a cent off",
      "NEW.amount_minor := NEW.amount_minor + 1; RETURN NEW",
      ["account_differs", "lines_differ", "totals_differ"],
      "901",
    ],
    [
      "a line is left out that should count",
      "NEW.field_account_id := NULL; NEW.reason := 'not_linked'; RETURN NEW",
      ["account_differs", "lines_differ"],
      "0",
    ],
  ])("shows it when %s", (_, planted, causes, countedMinor) =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, fund: org.water }]);
      await posted(db, org, [{ amount: 400, missionary: org.worker }]);
      await onWorkedLine(db, 900, planted);

      await expect(resultFor(db, org, opening)).resolves.toMatchObject({
        outcome: "differs",
        causes,
        accounts: [
          { id: org.y, countedMinor, givingMinor: "900" },
          { id: org.x, countedMinor: "400", givingMinor: "400" },
        ],
      });
    }),
  );

  it.each([
    [
      "falls between the opening and the comparison",
      "g.posted_at > v_opening.boundary_at",
      "0",
      [],
    ],
    [
      "is in the opening and in the comparison too",
      "TRUE",
      "250",
      [{ reason: "not_linked", lines: 1, amountMinor: "900" }],
    ],
  ])("shows it when a gift %s", (_, planted, minor, leftOut) =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await posted(db, org, [{ amount: 900, fund: org.loose }], {
        on: FIRST_DAY,
        at: "2026-02-28T15:00:00Z",
      });
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 250, fund: org.water }], {
        on: FIRST_DAY,
        at: FIRST_INSTANT,
      });
      await changedFunction(db, "private.field_account_gifts_since_opening", [
        "g.posted_at >= v_opening.boundary_at",
        planted,
      ]);

      await expect(resultFor(db, org, opening)).resolves.toMatchObject({
        outcome: "differs",
        causes: ["coverage_differs"],
        accounts: [
          { id: org.x, countedMinor: "0", givingMinor: "0" },
          { id: org.y, countedMinor: minor, givingMinor: minor },
        ],
        leftOut,
      });
    }),
  );

  it("counts apart what was recorded since the first day of gifts from before it", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const camp = await addFund(db, org, "Youth camp");
      const before = { on: "2026-02-20", at: "2026-02-20T15:00:00Z" };
      const loose = (amount: number) => ({ amount, fund: org.loose });
      const after = { at: "2026-03-04T15:00:00Z" };
      const refunded = await posted(db, org, [loose(5000)], before);
      await recorded(db, org, refunded, -2500, after);
      const settled = await posted(db, org, [loose(3000)], before);
      await recorded(db, org, settled, -1000, { at: "2026-02-25T15:00:00Z" });
      const corrected = await posted(db, org, [loose(700)], before);
      await moved(db, org, corrected, 700, {
        fund: camp,
        written: "2026-03-01T05:59:00Z",
        at: "2026-03-01T06:01:00Z",
      });

      const covered = await posted(
        db,
        org,
        [loose(600), { amount: 20, fund: org.fee, fee: true }],
        before,
      );

      await recorded(db, org, covered, -20, { ...after, line: 1 });
      await posted(db, org, [loose(1100)], {
        on: "2026-02-27",
        at: "2026-03-02T15:00:00Z",
      });
      const opening = await prepared(db, org);
      const since = await posted(db, org, [{ amount: 900, fund: org.water }]);
      await recorded(db, org, since, -100, { at: "2026-03-10T15:00:00Z" });

      await expect(resultFor(db, org, opening)).resolves.toMatchObject({
        outcome: "matches",
        gifts: { compared: 1, failed: 0 },
        control: { giftsMinor: "800", countedMinor: "800", leftOutMinor: "0" },
        leftOut: [],
        late: { gifts: 3, amountMinor: "-1400" },
      });
    }));

  it("counts a change apart too when Giving wrote it after such a one, although it carries an earlier time", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);

      const gift = await posted(db, org, [{ amount: 5000, fund: org.loose }], {
        on: "2026-02-20",
        at: "2026-02-20T15:00:00Z",
      });

      await recorded(db, org, gift, -300, { at: "2026-02-21T15:00:00Z" });
      await recorded(db, org, gift, -1000, { at: "2026-03-04T15:00:00Z" });
      await recorded(db, org, gift, -500, { at: "2026-02-28T15:00:00Z" });
      const opening = await prepared(db, org);

      await expect(resultFor(db, org, opening)).resolves.toMatchObject({
        outcome: "matches",
        late: { gifts: 1, amountMinor: "-1500" },
      });
    }));

  it("foresees what posting books after refunds, disputes, moves and corrections", () =>
    inTx(db, async () => {
      const { org, kit, opening } = await givingOrg(db);
      const fee = await feeFund(db, org);

      const given = async (...lines: Line[]) => {
        const staged = await kit.stage(org, org.finance, { lines });
        const gift = (await kit.approve(staged)).posted_gift_id;

        return {
          staged,
          gift,
          correct: async (action: string, proposal: JsonObject) =>
            await kit.correct(org.finance, gift, action, proposal),
          moved: async (fundId: string) =>
            await kit.correct(org.finance, gift, "fund_correction", {
              lineId: await firstLineOf(db, gift),
              fundId,
            }),
        };
      };

      const split = await given(
        { amount: 10_000, missionary: org.worker },
        { amount: 5000, fund: org.fund },
        { amount: 465, fund: fee, fee: true },
      );

      await kit.event(split.staged, "refund", "succeeded", 3000);
      await split.moved(org.fund);
      const dispute = await kit.event(split.staged, "dispute", "lost", 12_465);
      await kit.event(split.staged, "dispute", "won", 12_465, dispute.id);

      const unlinked = await given({ amount: 2000, fund: org.loose });
      await kit.event(unlinked.staged, "refund", "succeeded", 500);
      const corrected = await given({ amount: 900, fund: org.fund });
      await corrected.correct("amount_correction", { amountCents: 800 });
      const arrived = await given({ amount: 1100, fund: org.loose });
      await arrived.moved(org.fund);
      const left = await given({ amount: 1300, fund: org.fund });
      await left.moved(org.loose);
      const returned = await given({ amount: 600, missionary: org.worker });
      await kit.event(returned.staged, "refund", "succeeded", 600);
      await given({ amount: 2500, missionary: org.worker });

      const result = await resultFor(db, org, opening);
      expect(result).toMatchObject({
        outcome: "matches",
        causes: [],
        gifts: { compared: 7, failed: 0 },
        accounts: [
          { id: org.x, countedMinor: "2500", givingMinor: "2500" },
          { id: org.y, countedMinor: "13990", givingMinor: "13990" },
        ],
        leftOut: [
          { reason: "fee_cover", lines: 1, amountMinor: "375" },
          { reason: "not_linked", lines: 2, amountMinor: "2800" },
        ],
      });

      await expect(postedLive(db, org)).resolves.toEqual({
        [org.x]: "2500",
        [org.y]: "13990",
      });
    }));

  it("follows Giving's own split when an old change was made to a whole gift", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      const fee = { fund: org.fee, fee: true };

      const reduced = await posted(db, org, [
        { amount: 2000, missionary: org.worker },
        { amount: 1000, fund: org.water },
        { amount: 90, ...fee },
      ]);

      const returned = await posted(db, org, [
        { amount: 1000, fund: org.water },
        { amount: 30, ...fee },
      ]);

      await allowOldEntries(db);
      await postEntry(db, org, reduced.gift, null, -300);
      await postEntry(db, org, returned.gift, null, -1030);

      await expect(resultFor(db, org, opening)).resolves.toMatchObject({
        outcome: "matches",
        accounts: [
          { id: org.x, countedMinor: "1800", givingMinor: "1800" },
          { id: org.y, countedMinor: "900", givingMinor: "900" },
        ],
        leftOut: [{ reason: "fee_cover", lines: 2, amountMinor: "90" }],
      });
      await expect(postedLive(db, org)).resolves.toEqual({
        [org.x]: "1800",
        [org.y]: "900",
      });
    }));

  it("works again on a gift that changed, and on one that arrived late, before it compares", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await oneGiftAtATime(db);

      const changed = await posted(db, org, [{ amount: 900, fund: org.water }]);
      await posted(db, org, [{ amount: 400, missionary: org.worker }], {
        at: "2026-03-09T16:00:00Z",
      });

      const shadowId = await begun(db, org, opening);
      await expect(continued(db, org, org.finance, shadowId)).resolves.toEqual({
        outcome: "working",
        giftsDone: 1,
        giftsExpected: 2,
      });
      await postEntry(db, org, changed.gift, changed.lines[0] ?? null, -100);
      await posted(db, org, [{ amount: 50, fund: org.water }], {
        at: "2026-03-09T14:00:00Z",
      });

      await expect(workedThrough(db, org, shadowId)).resolves.toEqual({
        outcome: "finished",
      });
      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: {
          giftsDone: 3,
          giftsExpected: 3,
          result: {
            outcome: "matches",
            gifts: { compared: 3, failed: 0, since: 0 },
            accounts: [
              { id: org.x, countedMinor: "400", givingMinor: "400" },
              { id: org.y, countedMinor: "850", givingMinor: "850" },
            ],
          },
        },
      });
    }));

  it("says how many gifts came or changed after the comparison, and keeps the result as it was", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      const changed = await posted(db, org, [{ amount: 900, fund: org.water }]);
      const before = await resultFor(db, org, opening);
      expect(before).toMatchObject({ outcome: "matches", gifts: { since: 0 } });

      await postEntry(db, org, changed.gift, changed.lines[0] ?? null, -100);
      await posted(db, org, [{ amount: 50, fund: org.water }]);

      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: {
          changes: [],
          result: { ...before, gifts: { compared: 1, failed: 0, since: 2 } },
        },
      });
    }));

  it.each<
    [string, string, (org: ShadowOrg, opening: Opening) => Promise<void>]
  >([
    [
      "a fund starts to count for a Field Account",
      "links_changed",
      async (org) => await link(db, org, org.x, source("fund", org.loose)),
    ],
    [
      "the opening is withdrawn",
      "manifest_not_current",
      async (org) => await withdrawn(db, org),
    ],
    [
      "posting follows another rule",
      "rules_changed",
      async () => await otherLinkRule(db),
    ],
    [
      "posting dates a refund by another rule",
      "rules_changed",
      async () => await otherDayRule(db),
    ],
    [
      "Giving works out the money of a line in another way",
      "rules_changed",
      async () => await otherLineView(db),
    ],
    [
      "posting refuses a line for another reason",
      "rules_changed",
      async () =>
        await changedFunction(db, "private.field_account_occurrence_closed", [
          "SELECT 1 FROM private.field_account_entries AS e",
          "SELECT 2 FROM private.field_account_entries AS e",
        ]),
    ],
    [
      "posting checks its lines once more",
      "rules_changed",
      async () => await anotherCheckOfPosting(db),
    ],
    [
      "Giving hands its gifts to posting in another way",
      "rules_changed",
      async () =>
        await changedFunction(db, "private.field_account_after_giving", [
          "v_gift_id, false",
          "v_gift_id, true",
        ]),
    ],
    [
      "the comparison itself works in another way",
      "rules_changed",
      async () => await oneGiftAtATime(db),
    ],
    [
      "assessments follow another policy",
      "rules_changed",
      async (org) => await otherPolicy(db, org),
    ],
    [
      "the data moves to another environment",
      "environment_changed",
      async () => await environment(db, "production"),
    ],
    [
      "someone compares again",
      "shadow_not_current",
      async (org, opening) => {
        await begun(db, org, opening, { expectedVersion: 1 });
      },
    ],
  ])("stops when %s", (_, cause, change) =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, fund: org.water }]);
      const shadowId = await begun(db, org, opening);
      await change(org, opening);
      await role(db, null);
      const before = await storedRows(db, [org.tenant]);

      await expect(continued(db, org, org.finance, shadowId)).resolves.toEqual({
        outcome: "out_of_date",
        causes: [cause],
      });
      await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
    }),
  );

  it("stops when the Field Accounts start", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const start = await startable(db);
      const opening = await prepared(db, org);
      const shadowId = await begun(db, org, opening);
      await start();

      await expect(continued(db, org, org.finance, shadowId)).resolves.toEqual({
        outcome: "out_of_date",
        causes: ["already_started"],
      });
    }));

  it("stops when the prepared opening no longer fits, and says so before anyone goes on", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, fund: org.water }]);
      const shadowId = await begun(db, org, opening);
      await openAccount(db, org, "A new team", { first: false });

      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: { giftsDone: 0, changes: ["manifest_differs"], result: null },
      });
      await expect(workedThrough(db, org, shadowId)).resolves.toEqual({
        outcome: "out_of_date",
        causes: ["manifest_differs"],
      });
      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: { giftsDone: 1, changes: ["manifest_differs"], result: null },
      });
    }));

  it("stops when a gift from before the first day moves to a Field Account", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const before = { on: "2026-02-20", at: "2026-02-20T15:00:00Z" };

      const earlier = await posted(
        db,
        org,
        [{ amount: 900, fund: org.loose }],
        before,
      );

      const opening = await prepared(db, org);
      const shadowId = await begun(db, org, opening);
      await moved(db, org, earlier, 900, {
        fund: org.water,
        at: "2026-03-04T15:00:00Z",
      });

      await expect(workedThrough(db, org, shadowId)).resolves.toEqual({
        outcome: "out_of_date",
        causes: ["earlier_support"],
      });
    }));

  it.each<[string, (org: ShadowOrg) => Promise<void>]>([
    [
      "a Field Account is added",
      async (org) => {
        await openAccount(db, org, "A team", { first: false });
      },
    ],
    [
      "Giving gets another gift from before the first day",
      async (org) => {
        await posted(db, org, [{ amount: 700, fund: org.loose }], {
          on: "2026-02-20",
          at: "2026-02-20T15:00:00Z",
        });
      },
    ],
  ])("says on every page that a result is out of date when %s", (_, change) =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, fund: org.water }]);
      const result = await resultFor(db, org, opening);
      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: { changes: [], result },
      });
      await change(org);

      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: { changes: ["manifest_differs"], result },
      });
      await expect(
        readShadow(db, org, { after: org.x }),
      ).resolves.toMatchObject({
        shadow: {
          changes: ["manifest_differs"],
          result: { accounts: [{ id: org.y }] },
        },
      });
    }),
  );

  it("takes no lock that a start would have to wait for", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      const before = await locksOf(db);

      await expect(resultFor(db, org, opening)).resolves.toMatchObject({
        outcome: "matches",
      });
      await expect(locksOf(db)).resolves.toEqual(
        [...before, await ownLock(db, org)].toSorted(),
      );
    }));

  it("keeps a result that went out of date with its own first day, and says why", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, fund: org.water }]);
      const result = await resultFor(db, org, opening);
      await link(db, org, org.x, source("fund", org.loose));

      const { manifestId } = await prepared(db, org, {
        day: "2026-02-15",
        version: 1,
      });

      await expect(readShadow(db, org)).resolves.toMatchObject({
        opening: { manifestId, version: 2, throughDate: "2026-02-15" },
        shadow: {
          opening: { version: 1, throughDate: FIRST_DAY, timeZone: ZONE },
          changes: ["manifest_not_current", "links_changed"],
          result,
        },
      });
    }));

  it("starts once however often it is asked, and tells a repeated request apart from another one", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const other = await colleague(db, org);
      const opening = await prepared(db, org);
      const command = starting(org, opening);

      const ask = async (who: Staff, changes = {}) =>
        await serviceFor(db, who).startOpeningShadow({
          ...command,
          ...changes,
        });

      const first = await ask(org.finance);
      expect(first).toMatchObject({
        outcome: "applied",
        version: 1,
        superseded: false,
      });
      await expect(ask(org.finance)).resolves.toEqual({
        ...first,
        outcome: "exact_replay",
      });
      await expect(ask(org.finance, { expectedVersion: 1 })).resolves.toEqual({
        outcome: "semantic_conflict",
      });
      await expect(ask(other)).resolves.toEqual({
        outcome: "not_permitted_or_not_found",
      });

      await begun(db, org, opening, { expectedVersion: 1 });
      await expect(ask(org.finance)).resolves.toEqual({
        ...first,
        outcome: "exact_replay",
        superseded: true,
      });
      await expect(storedRows(db, [org.tenant])).resolves.toMatchObject({
        "private.field_account_opening_shadows": 2,
      });
    }));

  it("starts only from the latest comparison and the opening that is prepared now", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const before = await prepared(db, org);
      const opening = await prepared(db, org, { version: 1 });
      const service = serviceFor(db, org.finance);

      await expect(
        service.startOpeningShadow(starting(org, before)),
      ).resolves.toEqual({
        outcome: "stale",
      });
      await expect(
        service.startOpeningShadow(
          starting(org, opening, { expectedVersion: 1 }),
        ),
      ).resolves.toEqual({ outcome: "stale" });
      await begun(db, org, opening);
      await expect(
        service.startOpeningShadow(starting(org, opening)),
      ).resolves.toEqual({ outcome: "stale" });

      await withdrawn(db, org, 2);
      await expect(
        service.startOpeningShadow(
          starting(org, opening, { expectedVersion: 1 }),
        ),
      ).resolves.toEqual({ outcome: "stale" });
    }));

  it("doesn't start while the prepared opening no longer fits", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await openAccount(db, org, "A new team", { first: false });
      const before = await storedRows(db, [org.tenant]);

      await expect(
        serviceFor(db, org.finance).startOpeningShadow(starting(org, opening)),
      ).resolves.toEqual({ outcome: "blocked", causes: ["manifest_differs"] });
      await expect(storedRows(db, [org.tenant])).resolves.toEqual(before);
    }));

  it("clears the working rows of the comparison before, and keeps its result", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);
      await posted(db, org, [{ amount: 900, fund: org.water }]);
      await resultFor(db, org, opening);

      const second = await begun(db, org, opening, { expectedVersion: 1 });
      await expect(storedRows(db, [org.tenant])).resolves.toMatchObject({
        "private.field_account_opening_shadows": 2,
        "private.field_account_opening_shadow_results": 1,
      });
      await expect(workingRows(db, org)).resolves.toEqual({
        gifts: 0,
        lines: 0,
      });
      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: { id: second, version: 2, giftsDone: 0, result: null },
      });
    }));

  it("lets one caller work at a time, and loses nothing when a call is cut off", async () => {
    await withTwoSessions(db, async ({ org: base, s1, s2 }) => {
      const { org, shadowId } = await committed(db, async () => {
        const own = await withAccounts(db, base);
        const opening = await prepared(db, own);
        await posted(db, own, [{ amount: 900, fund: own.water }]);
        await posted(db, own, [{ amount: 400, missionary: own.worker }]);

        return { org: own, shadowId: await begun(db, own, opening) };
      });

      await s2.query("SET LOCAL lock_timeout = '5s'");
      await expect(continued(s1, org, org.finance, shadowId)).resolves.toEqual({
        outcome: "working",
        giftsDone: 2,
        giftsExpected: 2,
      });
      await expect(continued(s2, org, org.finance, shadowId)).resolves.toEqual({
        outcome: "working",
        giftsDone: 0,
        giftsExpected: 2,
      });

      await s1.query("ROLLBACK");
      await expect(readShadow(s2, org)).resolves.toMatchObject({
        shadow: { giftsDone: 0, result: null },
      });
      await expect(workedThrough(s2, org, shadowId)).resolves.toEqual({
        outcome: "finished",
      });
      await expect(readShadow(s2, org)).resolves.toMatchObject({
        shadow: { giftsDone: 2, result: { outcome: "matches" } },
      });
    });
  });

  it("loses nothing that Giving wrote before a call and committed after it", async () => {
    await withTwoSessions(db, async ({ org: base, s1, s2 }) => {
      const { org, shadowId, opening, first } = await committed(
        db,
        async () => {
          const own = await withAccounts(db, base);
          const prepares = await prepared(db, own);

          return {
            org: own,
            opening: prepares,
            first: await posted(db, own, [{ amount: 900, fund: own.water }]),
            shadowId: await begun(db, own, prepares),
          };
        },
      );

      const givingWrites = async (amount: number) => {
        await posted(s1, org, [{ amount, missionary: org.worker }], {
          on: "2026-03-02",
          at: "2026-03-02T15:00:00Z",
        });
        await recorded(s1, org, first, -100, { at: "2026-03-03T15:00:00Z" });
      };

      const goesOn = async () =>
        await committed(
          s2,
          async () => await continued(s2, org, org.finance, shadowId),
        );

      const compared = async () =>
        await committed(s2, async () => await readShadow(s2, org));

      await s2.query("COMMIT");
      await givingWrites(400);
      await expect(goesOn()).resolves.toMatchObject({
        outcome: "working",
        giftsDone: 1,
      });
      await s1.query("COMMIT");
      await expect(goesOn()).resolves.toMatchObject({
        outcome: "working",
        giftsDone: 2,
      });

      await s1.query("BEGIN");
      await givingWrites(30);
      await expect(goesOn()).resolves.toEqual({ outcome: "finished" });
      await s1.query("COMMIT");
      await expect(compared()).resolves.toMatchObject({
        shadow: {
          result: {
            outcome: "matches",
            gifts: { compared: 2, since: 2 },
            accounts: [
              { id: org.x, countedMinor: "400", givingMinor: "400" },
              { id: org.y, countedMinor: "800", givingMinor: "800" },
            ],
          },
        },
      });

      await committed(s2, async () => {
        const again = await begun(s2, org, opening, { expectedVersion: 1 });
        await expect(workedThrough(s2, org, again)).resolves.toEqual({
          outcome: "finished",
        });
      });
      await expect(compared()).resolves.toMatchObject({
        shadow: {
          version: 2,
          result: {
            outcome: "matches",
            gifts: { compared: 3, since: 0 },
            accounts: [
              { id: org.x, countedMinor: "430", givingMinor: "430" },
              { id: org.y, countedMinor: "700", givingMinor: "700" },
            ],
          },
        },
      });
    });
  });

  it("starts one comparison when two people start at once", async () => {
    await withTwoSessions(db, async ({ org: base, s1, s2, pid }) => {
      const { org, opening } = await committed(db, async () => {
        const own = await withAccounts(db, base);

        return { org: own, opening: await prepared(db, own) };
      });

      const start = async (session: Client) =>
        await serviceFor(session, org.finance).startOpeningShadow(
          starting(org, opening),
        );

      await expect(start(s1)).resolves.toMatchObject({ outcome: "applied" });
      const second = start(s2);
      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await s1.query("COMMIT");
      await expect(second).resolves.toEqual({ outcome: "stale" });
    });
  });

  it("keeps the comparison when another legal entity took the same request first", async () => {
    await withTwoSessions(db, async ({ org: base, s1, s2, pid }) => {
      const { org, opening, other, elsewhere } = await committed(
        db,
        async () => {
          const own = await withAccounts(db, base);
          await grantAllEntities(db, base.finance);
          const entity = await addEntity(db, base.tenant);
          const second = await withAccounts(db, { ...base, entity });
          const prepares = await prepared(db, own);
          await posted(db, own, [{ amount: 900, fund: own.water }]);
          await resultFor(db, own, prepares);

          return {
            org: own,
            opening: prepares,
            other: second,
            elsewhere: await prepared(db, second),
          };
        },
      );

      const commandId = randomUUID();

      await expect(
        serviceFor(s1, org.finance).startOpeningShadow(
          starting(other, elsewhere, { commandId }),
        ),
      ).resolves.toMatchObject({ outcome: "applied" });

      const refused = serviceFor(s2, org.finance).startOpeningShadow(
        starting(org, opening, { commandId, expectedVersion: 1 }),
      );

      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await s1.query("COMMIT");
      await expect(refused).resolves.toEqual({
        outcome: "not_permitted_or_not_found",
      });
      await expect(workingRows(s2, org)).resolves.toEqual({
        gifts: 1,
        lines: 1,
      });
      await expect(readShadow(s2, org)).resolves.toMatchObject({
        shadow: { version: 1, giftsDone: 1, result: { gifts: { since: 0 } } },
      });
    });
  });

  it("takes a condition that a comparison doesn't name for a changed one", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      await begun(db, org, await prepared(db, org));
      await role(db, null);
      await db.query(
        `INSERT INTO private.field_account_opening_shadows
           (tenant_id, legal_entity_id, currency, version, manifest_id, pins, gifts_expected,
            started_at, started_by, started_by_assignment_id, command_id)
         SELECT tenant_id, legal_entity_id, currency, version + 1, manifest_id, '{}', gifts_expected,
                started_at, started_by, started_by_assignment_id, gen_random_uuid()
           FROM private.field_account_opening_shadows WHERE tenant_id = $1`,
        [org.tenant],
      );

      await expect(readShadow(db, org)).resolves.toMatchObject({
        shadow: {
          changes: ["links_changed", "rules_changed", "environment_changed"],
        },
      });
    }));

  it.each<[string, string, (org: ShadowOrg) => Promise<void>]>([
    [
      "where the environment was never marked",
      "environment_changed",
      async () => await withoutEnvironment(db),
    ],
    [
      "before anyone set how gifts are assessed",
      "rules_changed",
      async (org) => await withoutPolicy(db, org),
    ],
  ])(
    "objects to a comparison %s, although nothing changed since",
    (_, cause, change) =>
      inTx(db, async () => {
        const org = await shadowOrg(db);
        const opening = await prepared(db, org);
        await posted(db, org, [{ amount: 900, fund: org.loose }]);
        await change(org);

        await expect(resultFor(db, org, opening)).resolves.toMatchObject({
          outcome: "matches",
        });
        await expect(readShadow(db, org)).resolves.toMatchObject({
          shadow: { changes: [] },
        });
        await expect(
          faultsOf(db, org, await referenceTo(db, org)),
        ).resolves.toEqual([cause]);
      }),
  );

  it("objects to a comparison that the readiness review and the start can't rely on", () =>
    inTx(db, async () => {
      const org = await shadowOrg(db);
      const opening = await prepared(db, org);

      const gift = await posted(db, org, [{ amount: 900, fund: org.water }]);

      await resultFor(db, org, opening);
      const first = await referenceTo(db, org);

      await expect(faultsOf(db, org, first)).resolves.toEqual([]);
      await expect(
        faultsOf(db, org, { ...first, resultSha256: "0".repeat(64) }),
      ).resolves.toEqual(["shadow_not_current"]);
      await expect(
        faultsOf(db, org, { ...first, id: gift.gift }),
      ).resolves.toEqual(["shadow_not_current"]);

      await movedWithoutMoney(db, org, gift, org.loose);
      await workedThrough(
        db,
        org,
        await begun(db, org, opening, { expectedVersion: 1 }),
      );
      const second = await referenceTo(db, org);
      await expect(faultsOf(db, org, first)).resolves.toEqual([
        "shadow_not_current",
      ]);
      await expect(faultsOf(db, org, second)).resolves.toEqual([
        "shadow_differs",
      ]);
      await link(db, org, org.x, source("fund", org.loose));
      await expect(faultsOf(db, org, second)).resolves.toEqual([
        "shadow_differs",
        "links_changed",
      ]);
    }));
});
