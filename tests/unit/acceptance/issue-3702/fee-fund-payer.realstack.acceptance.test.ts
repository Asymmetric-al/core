import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  callAccounting,
  confirm,
  policyServiceFor,
  read,
  startedOrg,
} from "../issue-1041/accounting-policy-harness";
import { listOf, release } from "../issue-1041/accounting-release-harness";
import { addFund, closeFund } from "../issue-1055/fund-mapping-harness";
import { dayIn, giftOn } from "../issue-1091/refunds-harness";
import {
  confirmFeeRule,
  costReview,
  confirmRules,
  feeChoices,
  feeRule,
  releaseCosts,
  releasingCosts,
} from "../issue-1099/fees-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  feeFund,
  inTx,
  person,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, undoing } from "./books-files";
import {
  FEE_FUND_MIGRATION,
  PURPOSE,
  givenAPurpose,
  organizationFund,
} from "./fee-fund-harness";
import { FEE_FUND, PAYER, feeStory } from "./fee-fund-story";
import {
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
  entryLinesOf,
} from "./missionary-gifts-harness";
import {
  booksOf,
  confirmNativePolicy,
  prepare,
  preparedOrg,
  start,
} from "./native-books-harness";
import { chargeOf, payoutBooks, processorFor } from "./payouts-harness";
import { released, sqlOf } from "./posted-gifts-harness";
import { sessionsOn } from "./two-sessions-harness";

const DAY = dayIn(-1, 8);

const NOT_USABLE = "cost_fund_not_usable";

const MISSING = "cost_fund_missing";

const APPLIED = { outcome: "applied" };

const refusedFor = (name: string) => ({
  ok: false,
  code: "23514",
  message: `${name} pays your processing fees. Choose another fund for them first.`,
  hint: "fund_pays_processing_fees",
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: one fund pays the payment processor",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const refusalOf = async (
      org: Parameters<typeof read>[1],
      costs: JsonObject | null,
    ) => {
      const choices = feeChoices(costs);
      const asked = await read(db, org, { p_choices: choices });

      const told = await callAccounting(
        db,
        org.finance,
        "confirm_accounting_policy",
        {
          p_tenant_id: org.tenant,
          p_legal_entity_id: org.entity,
          p_source_family: "posted_contributions",
          p_contract_version: 1,
          p_choices: choices,
          p_expected_version: 0,
          p_content_sha256: "0".repeat(64),
          p_accepted: true,
          p_reason: null,
          p_command_id: randomUUID(),
          p_correlation_id: randomUUID(),
        },
      );

      return [asked, told].map(({ data }) => readRow(data).reason);
    };

    it.each(["project", "campaign"])(
      "never lets a %s pay, neither before the books start nor after it",
      (kind) =>
        inTx(db, async () => {
          for (const org of [
            await preparedOrg(db),
            (await payoutBooks(db)).org,
          ]) {
            const fund = await organizationFund(db, org, "Wells", kind);
            const offered = readRow((await read(db, org)).data).cost_funds;
            expect(
              listOf(offered).map(({ fund_id }) => readText(fund_id)),
            ).not.toContain(fund);
            await expect(
              refusalOf(org, {
                fund_id: fund,
                expense_function: "fundraising",
                activity_region: "united_states",
              }),
            ).resolves.toStrictEqual([NOT_USABLE, NOT_USABLE]);
          }
        }),
    );

    describe("before the books start", () => {
      const waitingFor = async (org: Parameters<typeof booksOf>[1]) =>
        readRow(listOf((await booksOf(db, org)).preparations)[0]).waiting_for;

      it.each([
        ["nobody has named a fund", null, MISSING],
        ["the named fund has a donor purpose", PURPOSE, NOT_USABLE],
      ])("waits while %s, and goes on after it", (_, purpose, reason) =>
        inTx(db, async () => {
          const org = await preparedOrg(db);
          await expect(waitingFor(org)).resolves.toStrictEqual([
            "books_not_usable_yet",
          ]);

          if (purpose) {
            const fund = await addFund(db, org, "Wells");
            await confirmNativePolicy(db, org, {
              processor_costs: {
                fund_id: fund,
                expense_function: "fundraising",
                activity_region: "united_states",
              },
            });
            await role(db, null);
            await db.query(
              "UPDATE public.funds SET restriction_class = $2 WHERE id = $1",
              [fund, purpose],
            );
          } else {
            await confirm(db, org, feeChoices(null));
          }

          await expect(waitingFor(org)).resolves.toStrictEqual([
            reason,
            "books_not_usable_yet",
          ]);
          expect((await start(db, org)).data).toStrictEqual({
            outcome: "refused",
            reason,
          });
          await confirmNativePolicy(db, org);
          expect((await start(db, org)).data).toMatchObject(APPLIED);
        }),
      );

      const proposedFor = async (org: Parameters<typeof read>[1]) =>
        readRow(
          readRow(
            readRow(
              readRow(readRow((await read(db, org)).data).proposed).content,
            ).choices,
          ).native_books,
        ).processor_costs;

      it("fills in the only fund that fits, and leaves the choice open between two", () =>
        inTx(db, async () => {
          const org = await preparedOrg(db);
          const added = await feeFund(db, org);
          await confirm(db, org, feeChoices(null));
          await role(db, null);

          const { rows } = await db.query(
            `SELECT f.id FROM public.funds AS f
              WHERE f.tenant_id = $1 AND f.legal_entity_id = $2
                AND private.accounting_cost_fund_usable($1, $2, jsonb_build_object('fund_id', f.id))`,
            [org.tenant, org.entity],
          );

          const fit = readRows(rows).map(({ id }) => readText(id));
          expect(fit).toHaveLength(2);
          expect(fit).toContain(added);
          await expect(proposedFor(org)).resolves.toStrictEqual({
            fund_id: fit.find((id) => id !== added),
            expense_function: "fundraising",
            activity_region: "united_states",
          });
          await addFund(db, org, "Operations");
          await expect(proposedFor(org)).resolves.toBeUndefined();
        }));
    });

    describe("once the books have started", () => {
      it("can't be closed or get a donor purpose until another fund pays", () =>
        inTx(db, async () => {
          const story = await feeStory(db);
          const { org } = story;
          const operations = await story.fundOf("Operations");
          const office = await story.fundOf("Office");
          await story.pays("Operations");
          await expect(
            closeFund(db, org.admin, operations),
          ).resolves.toMatchObject(refusedFor("Operations"));
          await expect(
            givenAPurpose(db, org.admin, operations),
          ).resolves.toMatchObject(refusedFor("Operations"));
          await expect(closeFund(db, org.admin, office)).resolves.toMatchObject(
            {
              ok: true,
            },
          );
          await story.pays(PAYER);
          await expect(
            givenAPurpose(db, org.admin, operations),
          ).resolves.toMatchObject({ ok: true });
          await expect(
            closeFund(db, org.admin, operations),
          ).resolves.toMatchObject({ ok: true });
        }));

      it("stays until another one is named, so that every fee has a fund", () =>
        inTx(db, async () => {
          const story = await feeStory(db);
          const { org } = story;
          await story.pays("Office");
          await expect(refusalOf(org, null)).resolves.toStrictEqual([
            MISSING,
            MISSING,
          ]);

          const page = policyServiceFor(db, org.finance);
          const { proposed } = readRow((await read(db, org)).data);
          const { choices } = readRow(readRow(proposed).content);
          const { native_books: books, ...rest } = readRow(choices);
          const { processor_costs: _, ...unanswered } = readRow(books);

          await expect(
            page.getPostingSetup({
              legalEntityId: org.entity,
              refunds: readText(rest.refunds),
              lostDisputes: readText(rest.lost_disputes),
              nativeBooks: JSON.stringify(unanswered),
            }),
          ).resolves.toStrictEqual({ outcome: "invalid", reason: MISSING });
          await expect(
            closeFund(db, org.admin, await story.fundOf("Office")),
          ).resolves.toMatchObject(refusedFor("Office"));
          await story.ownFee(257);
          await expect(story.held()).resolves.toStrictEqual({ Office: -257 });
        }));

      it("still lets nobody close the fund of the added fees, whether it pays or not", () =>
        inTx(db, async () => {
          const story = await feeStory(db);
          const before = await closeFund(db, story.org.admin, story.fees);
          expect(before.ok).toBe(false);
          await story.pays(FEE_FUND);
          await expect(
            closeFund(db, story.org.admin, story.fees),
          ).resolves.toMatchObject({ ok: false });
        }));

      it("books nothing in a fund that had been given a donor purpose before, and waits for another", () =>
        inTx(db, async () => {
          const story = await feeStory(db);
          const { org } = story;
          await story.pays("Operations");
          const made = await story.gift({ Africa: 10_000 }, 330);
          await released(db, org);
          await db.query(
            "UPDATE public.funds SET restriction_class = $2 WHERE id = $1",
            [await story.fundOf("Operations"), PURPOSE],
          );
          await story.processor.counts(chargeOf(made, DAY, 10_330, 257));
          const review = await costReview(db, org);
          expect(review.review_sha256).toBeNull();
          expect(
            listOf(review.blocks).map(({ reason }) => reason),
          ).toStrictEqual([NOT_USABLE]);
          await expect(
            release(db, org, {
              ...releasingCosts(org, {
                ...review,
                review_sha256: "0".repeat(64),
              }),
              p_costs: {
                cost_ids: listOf(review.costs).map(({ cost_id }) =>
                  readText(cost_id),
                ),
                treatment: "own_date",
              },
            }),
          ).resolves.toMatchObject({ outcome: "blocked", reason: NOT_USABLE });
          await expect(story.held()).resolves.toStrictEqual({
            Africa: 10_000,
            [FEE_FUND]: 330,
          });
          await story.pays(PAYER);
          await releaseCosts(db, org);
          await expect(story.held()).resolves.toStrictEqual({
            Africa: 10_000,
            [FEE_FUND]: 330,
            [PAYER]: -257,
          });
        }));
    });

    describe("a missionary", () => {
      const supported = async (org: Books) => {
        const { user, worker } = await person(db, org, {
          link: true,
          worker: true,
        });

        const { rows } = await db.query(
          "INSERT INTO authz.memberships (tenant_id, user_id, role) VALUES ($1, $2, 'missionary') RETURNING id",
          [org.tenant, user],
        );

        return {
          who: { user, tenant: org.tenant, assignment: readRowId(rows[0]) },
          worker: readText(worker),
        };
      };

      it("sees the same 100.00 as the books do, before and after the fee", () =>
        inTx(db, async () => {
          const { org } = await payoutBooks(db);
          const ada = await supported(org);
          const program = await addFund(db, org, "Field work in Asia");
          await assigned(db, org, { [ada.worker]: program });

          const made = await giftOn(db, org, DAY, [
            { amount: 10_000, fund: org.fund, missionary: ada.worker },
            { amount: 330, fund: await feeFund(db, org), fee: true },
          ]);

          await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);

          const page = async () => {
            const seen = await asCaller(
              db,
              ada.who,
              "SELECT effective_amount_cents::int AS cents FROM public.missionary_posted_effective_lines()",
            );

            expect(seen.ok, seen.message).toBe(true);

            return seen.rows.map(({ cents }) => readInteger(cents));
          };

          const inTheBooks = async () =>
            (await entryLinesOf(db, made.gift)).filter(
              (line) => line.at(-1) === ada.worker,
            );

          await released(db, org);
          const line = await inTheBooks();
          expect(line).toStrictEqual([
            [
              "contribution_income",
              program,
              "credit",
              10_000,
              "without_donor_restrictions",
              ada.worker,
            ],
          ]);
          await expect(page()).resolves.toStrictEqual([10_000]);
          await processorFor(db, org).counts(chargeOf(made, DAY, 10_330, 257));
          await releaseCosts(db, org);
          await expect(inTheBooks()).resolves.toStrictEqual(line);
          await expect(page()).resolves.toStrictEqual([10_000]);
        }));
    });

    describe("rules and books from before", () => {
      const FROM_HERE = filesFrom(FEE_FUND_MIGRATION);

      const back = async () => {
        await role(db, null);
        await db.query(undoing(FROM_HERE).map(sqlOf).join("\n"));
      };

      const again = async () => {
        await role(db, null);
        await db.query(FROM_HERE.map(sqlOf).join("\n"));
      };

      const onlyThisOne = async () => {
        await role(db, null);
        await db.query(sqlOf(`rollback_${FEE_FUND_MIGRATION}`));
      };

      const FORMER = "fund_of_the_gift";

      const booksBefore = async () => {
        await back();
        const org = await startedOrg(db);
        await prepare(db, org);
        await confirmNativePolicy(db, org, { processor_fee_fund: FORMER });
        const { data } = await read(db, org);

        return { org, data: readRow(data) };
      };

      it("keeps rules with the fund of each gift readable word for word, and waits for a fund", () =>
        inTx(db, async () => {
          const { org, data } = await booksBefore();
          await again();
          const now = readRow((await read(db, org)).data);
          expect(now.versions).toStrictEqual(data.versions);

          const page = await policyServiceFor(db, org.finance).getPostingSetup({
            legalEntityId: org.entity,
          });

          expect(page).toMatchObject({ outcome: "found" });
          expect(JSON.stringify(page)).toContain(FORMER);
          expect((await start(db, org)).data).toStrictEqual({
            outcome: "refused",
            reason: MISSING,
          });
          await confirmNativePolicy(db, org);
          expect((await start(db, org)).data).toMatchObject(APPLIED);
        }));

      it("can be undone while only rules from before exist, which then read as they did", () =>
        inTx(db, async () => {
          const { org, data } = await booksBefore();
          await again();
          await back();
          expect((await read(db, org)).data).toStrictEqual(data);
        }));

      it("is not undone once rules were confirmed the new way", () =>
        inTx(db, async () => {
          await preparedOrg(db);
          await expect(onlyThisOne()).rejects.toThrow(
            "rules were confirmed without processor_fee_fund",
          );
        }));

      it("is not undone once Finance has used the fund of the added fees", () =>
        inTx(db, async () => {
          const story = await feeStory(db);
          await story.costs(FEE_FUND, 1200);
          await expect(onlyThisOne()).rejects.toThrow(
            "the books have an entry by hand in the Fund for added fees",
          );
        }));
    });

    describe("two people at once", () => {
      const { committed, withSessions, race } = sessionsOn(
        () => copy.url,
        () => db,
      );

      const scene = async () =>
        await committed(async () => {
          const { org } = await payoutBooks(db);

          return { org, office: await organizationFund(db, org, "Office") };
        });

      const naming = (org: Books, fund: string) => async (session: Client) =>
        await confirmFeeRule(session, org, feeRule(org, { fund_id: fund }));

      const taking = {
        "is closed": (org: Books, fund: string) => async (session: Client) =>
          await closeFund(session, org.admin, fund),
        "gets a donor purpose":
          (org: Books, fund: string) => async (session: Client) =>
            await givenAPurpose(session, org.admin, fund),
      };

      it.each(["is closed", "gets a donor purpose"] as const)(
        "refuses to name a fund that %s at that moment",
        async (what) => {
          const { org, office } = await scene();
          await withSessions(async (sessions) => {
            const [taken, chosen] = await race(
              sessions,
              taking[what](org, office),
              naming(org, office),
            );

            expect(taken).toMatchObject({ ok: true });
            expect(chosen).toStrictEqual({
              outcome: "refused",
              reason: NOT_USABLE,
            });
          });
        },
      );

      it.each(["is closed", "gets a donor purpose"] as const)(
        "keeps the fund that was just named when it %s at that moment",
        async (what) => {
          const { org, office } = await scene();
          await withSessions(async (sessions) => {
            const [chosen, taken] = await race(
              sessions,
              naming(org, office),
              taking[what](org, office),
            );

            expect(chosen).toMatchObject(APPLIED);
            expect(taken).toMatchObject(refusedFor("Office"));
          });
        },
      );

      const unstarted = async () =>
        await committed(async () => {
          const org = await preparedOrg(db);
          const office = await addFund(db, org, "Office");
          await confirmNativePolicy(db, org, {
            processor_costs: {
              fund_id: office,
              expense_function: "fundraising",
              activity_region: "united_states",
            },
          });

          return { org, office, admin: await staff(db, org, "admin") };
        });

      it("starts no books while the fund that pays is closed at that moment", async () => {
        const { org, office, admin } = await unstarted();
        await withSessions(async (sessions) => {
          const [closed, started] = await race(
            sessions,
            async (session) => await closeFund(session, admin, office),
            async (session) => await start(session, org),
          );

          expect(closed).toMatchObject({ ok: true });
          expect(started).toMatchObject({
            data: { outcome: "refused", reason: NOT_USABLE },
          });
        });
      });

      it("starts no books while rules without a fund that pays are confirmed at that moment", async () => {
        const { org } = await unstarted();
        await withSessions(async (sessions) => {
          const [confirmed, started] = await race(
            sessions,
            async (session) =>
              await confirmRules(session, org, feeChoices(null)),
            async (session) => await start(session, org),
          );

          expect(confirmed).toMatchObject(APPLIED);
          expect(started).toMatchObject({
            data: { outcome: "refused", reason: MISSING },
          });
        });
      });

      it("refuses rules without a fund that pays while the books start", async () => {
        const { org } = await unstarted();
        await withSessions(async (sessions) => {
          const [started, confirmed] = await race(
            sessions,
            async (session) => await start(session, org),
            async (session) =>
              await confirmRules(session, org, feeChoices(null)),
          );

          expect(started).toMatchObject({ data: APPLIED });
          expect(confirmed).toStrictEqual({
            outcome: "refused",
            reason: MISSING,
          });
        });
      });

      it("keeps the fund that pays when it is closed while the books start", async () => {
        const { org, office, admin } = await unstarted();
        await withSessions(async (sessions) => {
          const [started, closed] = await race(
            sessions,
            async (session) => await start(session, org),
            async (session) => await closeFund(session, admin, office),
          );

          expect(started).toMatchObject({ data: APPLIED });
          expect(closed).toMatchObject(refusedFor("Office"));
        });
      });
    });
  },
);
