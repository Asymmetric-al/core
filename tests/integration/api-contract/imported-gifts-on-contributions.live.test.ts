import { randomUUID } from "node:crypto";

import { afterAll, assert, beforeAll, expect, test } from "vitest";

import { createImportedGiftsFixture } from "./imported-gifts-fixture";
import type { ImportedGiftsFixture } from "./imported-gifts-fixture";
import { describeLive } from "./live-stack";
import {
  readCommand,
  readText,
} from "../../unit/acceptance/issue-2681/postgres-result";
import { asCaller } from "../../unit/acceptance/issue-2681/wp8a-rest2a-harness";
import { loadContributionDetailFromSupabase } from "../../../packages/api/src/admin/contribution-operations/store";
import {
  parseAdminContributionsParams,
  SUPPORTED_SORT_FIELDS,
} from "../../../packages/api/src/admin/contributions/query";
import {
  listAdminContributions,
  summarizeAdminContributions,
} from "../../../packages/api/src/admin/contributions/service";
import { getAdminCrmDonorDetail } from "../../../packages/api/src/admin/crm/detail/service";
import { staffAssignment } from "../../../packages/api/tests/fixtures/staff-person-communications";
import { buildOrganizationFundGifts } from "../../../packages/api/src/admin/funds/gifts";
import type { JsonObject } from "../../../packages/database/types";

type GiftName = keyof ImportedGiftsFixture["gift"];

const NEWEST_FIRST: readonly GiftName[] = [
  "workerFund",
  "split",
  "waiting",
  "renamed",
  "moved",
  "lowered",
  "anonymous",
  "plain",
  "voided",
];

describeLive(
  "R66: gifts recorded outside Asym on Mission Control's Contributions",
  (stack) => {
    let f: ImportedGiftsFixture;

    beforeAll(async () => {
      f = await createImportedGiftsFixture(stack);
    }, 300_000);

    afterAll(async () => {
      await f?.db.end();
    });

    async function page(who: "finance" | "development", query: string) {
      return await listAdminContributions(
        await f.session(f[who]),
        f.A.tenant,
        parseAdminContributionsParams(new URLSearchParams(query)),
      );
    }

    function nameOf(id: string) {
      return (
        Object.entries(f.gift).find(([, giftId]) => giftId === id)?.[0] ?? id
      );
    }

    async function names(who: "finance" | "development", query: string) {
      const { rows } = await page(who, query);

      return rows.map((row) => nameOf(row.id));
    }

    async function rowOf(who: "finance" | "development", gift: GiftName) {
      const { rows } = await page(who, "limit=100");
      const found = rows.filter((row) => row.id === f.gift[gift]);

      expect(found, gift).toHaveLength(1);

      return found[0];
    }

    async function detailOf(who: "finance" | "development", gift: GiftName) {
      return await loadContributionDetailFromSupabase({
        sessionClient: await f.session(f[who]),
        tenantId: f.A.tenant,
        contributionId: f.gift[gift],
      });
    }

    test("lists each gift of the organization once, by gift date, and says which ones were recorded outside Asym", async () => {
      const { rows } = await page("finance", "limit=100");

      expect(rows.map((row) => nameOf(row.id))).toEqual([
        "online",
        ...NEWEST_FIRST,
      ]);
      expect(
        rows.flatMap((row) =>
          row.shared.recordedOutsideAsym ? [nameOf(row.id)] : [],
        ),
      ).toEqual(NEWEST_FIRST);
      await expect(rowOf("finance", "plain")).resolves.toMatchObject({
        amount: 250_000,
        donorId: f.donor.id,
        source: "Import",
        status: "completed",
        receiptStatus: "not_sent",
        shared: {
          giftDate: "2024-03-15",
          paymentStatus: "completed",
          postingState: "posted",
          receiptSuppressed: true,
          correctionState: "none",
        },
      });
      await expect(rowOf("finance", "voided")).resolves.toMatchObject({
        amount: 0,
        amountGross: 4400,
        shared: { paymentStatus: "reversed" },
      });
    });

    test("adds up to the organization's totals", async () => {
      const { rows } = await page("finance", "limit=100");

      const received = rows.filter(
        (row) => row.shared.paymentStatus === "completed",
      );

      const totals = await summarizeAdminContributions(
        await f.session(f.finance),
      );

      expect(
        received.reduce((sum, row) => sum + row.shared.amountCents, 0),
      ).toBe(totals.totalReceived);
      expect(received).toHaveLength(totals.successfulCount);
    });

    test("names every gift behind an organization fund's total, a moved or voided one left out", async () => {
      const gifts = await buildOrganizationFundGifts({
        sessionClient: await f.session(f.finance),
        tenantId: f.A.tenant,
        fundId: f.A.fund,
      });

      expect(gifts.donationIds.map(nameOf).toSorted()).toEqual([
        "anonymous",
        "lowered",
        "online",
        "plain",
        "renamed",
        "split",
        "waiting",
      ]);
      expect(gifts.giftCount).toBe(7);
      expect(gifts.completeness.complete).toBe(true);
    });

    test("filters by a fund to the same gifts as that fund's total", async () => {
      const counted = await buildOrganizationFundGifts({
        sessionClient: await f.session(f.finance),
        tenantId: f.A.tenant,
        fundId: f.A.fund,
      });

      const listed = await names("finance", `limit=100&fundId=${f.A.fund}`);

      expect(listed.toSorted()).toEqual(
        counted.donationIds.map(nameOf).toSorted(),
      );
      expect(listed).toHaveLength(counted.giftCount);
    });

    test("hides the giver of an anonymous gift from the staff who may not see one", async () => {
      await expect(rowOf("finance", "anonymous")).resolves.toMatchObject({
        donorId: f.hidden.id,
        isAnonymous: true,
        giverWithheld: false,
      });
      await expect(rowOf("development", "anonymous")).resolves.toMatchObject({
        amount: 70_000,
        donorId: null,
        donorEmail: "",
        isAnonymous: true,
        giverWithheld: true,
      });
      await expect(names("finance", `q=${f.hidden.last}`)).resolves.toEqual([
        "anonymous",
      ]);
      await expect(names("development", `q=${f.hidden.last}`)).resolves.toEqual(
        [],
      );

      const detail = await detailOf("development", "anonymous");

      expect(detail).toMatchObject({
        donor: null,
        giver: { isAnonymous: true, withheld: true },
      });
      expect(JSON.stringify(detail)).not.toContain(f.hidden.id);
    });

    test.each<[string, (fixture: ImportedGiftsFixture) => string, GiftName[]]>([
      ["source", () => "source=import", [...NEWEST_FIRST]],
      ["another source", () => "source=online", []],
      [
        "a worker's fund, as corrected",
        (fixture) => `fundId=${fixture.workerFund}`,
        ["workerFund", "moved"],
      ],
      [
        "a worker, by line or by fund",
        (fixture) => `missionaryId=${fixture.worker}`,
        ["workerFund", "split", "moved"],
      ],
      ["anonymity", () => "anonymousOnly=true", ["anonymous"]],
      [
        "amount",
        () => "amountMin=70000&amountMax=250000",
        ["anonymous", "plain"],
      ],
      [
        "gift date",
        () => "dateFrom=2024-03-15&dateTo=2024-05-01",
        ["anonymous", "plain"],
      ],
      ["a failed status", () => "status=failed", []],
      ["a sent receipt", () => "receiptStatus=sent", []],
      ["no receipt sent", () => "receiptStatus=not_sent", [...NEWEST_FIRST]],
    ])("filters by %s", async (_label, query, expected) => {
      const found = await names("finance", `limit=100&${query(f)}`);

      expect(found.filter((name) => name !== "online")).toEqual(expected);
    });

    test.each(
      SUPPORTED_SORT_FIELDS.flatMap((sort) =>
        (["asc", "desc"] as const).map((dir) => ({ sort, dir })),
      ),
    )(
      "sorted by $sort $dir, pages of three are the whole list in order",
      async ({ sort, dir }) => {
        const whole = await names(
          "finance",
          `limit=100&sort=${sort}&dir=${dir}`,
        );

        const paged: string[] = [];

        let after = "";

        for (const _gift of whole) {
          const next = await page(
            "finance",
            `limit=3&sort=${sort}&dir=${dir}${after && `&after=${after}`}`,
          );

          paged.push(...next.rows.map((row) => nameOf(row.id)));

          if (!next.nextCursor) {
            break;
          }

          after = next.nextCursor;
        }

        expect(whole).toHaveLength(NEWEST_FIRST.length + 1);
        expect(paged).toEqual(whole);
      },
    );

    test("shows what a correction changed, and a waiting request only to who may see it", async () => {
      await expect(rowOf("finance", "lowered")).resolves.toMatchObject({
        amount: 8000,
        amountGross: 10_000,
        shared: { correctionState: "applied" },
      });
      await expect(rowOf("finance", "moved")).resolves.toMatchObject({
        fundId: f.workerFund,
        fundName: "Ndlovu Support",
        missionaryId: f.worker,
        missionaryName: "Grace Ndlovu",
        shared: { correctionState: "applied" },
      });
      await expect(rowOf("finance", "renamed")).resolves.toMatchObject({
        fundName: "Well project",
        shared: { correctionState: "applied" },
      });
      await expect(rowOf("finance", "waiting")).resolves.toMatchObject({
        amount: 7000,
        shared: { correctionState: "pending" },
      });
      await expect(rowOf("development", "waiting")).resolves.toMatchObject({
        shared: { correctionState: "none" },
      });
      await expect(rowOf("finance", "split")).resolves.toMatchObject({
        shared: { designationSummary: { lineCount: 2 } },
      });
    });

    test("opens the gift with its designations and without the actions of an online gift", async () => {
      const detail = await detailOf("finance", "split");

      expect(detail).toMatchObject({
        id: f.gift.split,
        postedOnly: true,
        isPostedLineBasedGift: true,
        stagedGift: null,
        donor: { id: f.donor.id },
        shared: { recordedOutsideAsym: true, paymentStatus: "completed" },
      });
      expect(
        detail.designations.lines.map((line) => [
          line.amountCents,
          line.missionaryName,
        ]),
      ).toEqual([
        [1000, null],
        [2000, "Grace Ndlovu"],
      ]);
      expect(
        detail.actionAvailability.filter((entry) => entry.available),
      ).toEqual([]);
      await expect(detailOf("finance", "otherOrganization")).rejects.toThrow(
        "Contribution not found.",
      );
    });

    async function rolledBack(work: () => Promise<void>) {
      await f.db.query("BEGIN");

      try {
        await work();
      } finally {
        await f.db.query("ROLLBACK");
      }
    }

    async function refundedInFull() {
      const stage = await f.kit.stage(f.A, f.admin, {
        giver: f.donor,
        lines: [{ amount: 5000 }],
      });

      const posted = await f.kit.approve(stage);
      await f.kit.event(stage, "refund", "succeeded", 5000);
      await f.db.query(
        "INSERT INTO private.staff_refund_activation(tenant_id) VALUES ($1)",
        [f.A.tenant],
      );

      return posted.posted_gift_id;
    }

    const VOIDED = "55000 Gift already voided.";

    const answerTo = (answer: Awaited<ReturnType<typeof asCaller>>) =>
      answer.ok ? "accepted" : `${answer.code} ${answer.message}`;

    test.each([
      {
        kind: "a voided imported gift",
        giftOf: async () => f.gift.voided,
        own: ["imported_void", {}] as const,
        amountRefusal: VOIDED,
        refusal: VOIDED,
      },
      {
        kind: "an online gift refunded in full",
        giftOf: refundedInFull,
        own: ["refund", { amountCents: 100 }] as const,
        amountRefusal: "P2671 Online gift payment limit",
        refusal: "22023 Refund exceeds available balance",
      },
    ])(
      "$kind takes no change and no request for one",
      async ({ giftOf, own, amountRefusal, refusal }) => {
        await rolledBack(async () => {
          const gift = await giftOf();
          const revision = await f.kit.revision(f.A.tenant, gift);
          const answers: Record<string, string[]> = {};

          const changes: readonly (readonly [string, JsonObject])[] = [
            ["amount_correction", { amountCents: 100 }],
            ["fund_correction", { fundId: f.workerFund }],
            ["designation_correction", { designation: "Well project" }],
            ["anonymity_correction", { anonymous: true }],
            own,
          ];

          for (const [action, proposal] of changes) {
            const asked = await asCaller(
              f.db,
              f.admin,
              "select public.request_contribution_change($1,$2,$3,'Check the gift',true,$4,false) r",
              [
                gift,
                action,
                { ...proposal, reviewedRevision: revision },
                randomUUID(),
              ],
            );

            const applied = await asCaller(
              f.db,
              f.admin,
              "select public.apply_posted_gift_item($1,$2,$3,$4,$5,'Check the gift',true) r",
              [gift, randomUUID(), action, proposal, revision],
            );

            answers[action] = [answerTo(asked), answerTo(applied)];
          }

          expect(answers).toEqual({
            amount_correction: [VOIDED, amountRefusal],
            fund_correction: [VOIDED, VOIDED],
            designation_correction: [VOIDED, VOIDED],
            anonymity_correction: [VOIDED, VOIDED],
            [own[0]]: [VOIDED, refusal],
          });

          const read = await asCaller(
            f.db,
            f.finance,
            "select public.read_contribution_change_approvals($1,false) r",
            [gift],
          );

          assert(read.ok);
          expect(readCommand(read.rows[0])).toMatchObject({
            approval: { giftCents: 0 },
            requests: [],
          });
        });
      },
    );

    test("a request that waited when the gift was voided can only be refused, and its retry still answers", async () => {
      await rolledBack(async () => {
        const gift = f.gift.plain;
        const key = randomUUID();
        const revision = await f.kit.revision(f.A.tenant, gift);

        const send = async () =>
          await asCaller(
            f.db,
            f.finance,
            "select public.request_contribution_change($1,'anonymity_correction',$2,'Check the gift',true,$3,false) r",
            [gift, { anonymous: true, reviewedRevision: revision }, key],
          );

        const asked = await send();
        assert(asked.ok);
        const request = readText(readCommand(asked.rows[0]).id);
        await f.kit.correct(f.admin, gift, "imported_void", {});

        const again = await send();
        assert(again.ok);
        expect(readCommand(again.rows[0])).toEqual({
          id: request,
          status: "pending",
        });

        const decide = async (decision: string) =>
          await asCaller(
            f.db,
            f.admin,
            "select public.decide_contribution_change_request($1,$2,'Gift was voided',true) r",
            [request, decision],
          );

        await expect(decide("approve")).resolves.toMatchObject({ ok: false });
        const refused = await decide("reject");
        assert(refused.ok);
        expect(readCommand(refused.rows[0]).status).toBe("refused");
      });
    });

    test("the person record gives an imported gift the same names and correction state", async () => {
      const record = await getAdminCrmDonorDetail({
        sessionClient: await f.session(f.finance),
        assignment: staffAssignment(f.A.tenant),
        tenantId: f.A.tenant,
        donorId: f.donor.id,
        isTenantAdministrator: false,
        viewerCapabilities: [],
      });

      const facts = Object.fromEntries(
        record.giftHistory.map((gift) => [
          nameOf(gift.id),
          [gift.fundName, gift.missionaryName, gift.correctionState],
        ]),
      );

      const { rows } = await page("finance", "limit=100");

      expect(facts).toMatchObject({
        moved: ["Ndlovu Support", "Grace Ndlovu", "applied"],
        renamed: ["Well project", null, "applied"],
        waiting: [expect.any(String), null, "pending"],
      });
      expect(facts).toEqual(
        Object.fromEntries(
          rows
            .filter((row) => row.donorId === f.donor.id)
            .map((row) => [
              nameOf(row.id),
              [row.fundName, row.missionaryName, row.shared.correctionState],
            ]),
        ),
      );
    });
  },
);
