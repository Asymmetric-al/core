import { transactionBody } from "../shared/migration-sql";
import { createHash, randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { fundTermsOf } from "../../../../packages/api/src/donate/guest/fund-terms";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import { termsContact } from "./page-sends";
import type { Shown } from "./page-sends";
import { readCommand, readRow, readRowId, readText } from "./postgres-result";
import {
  ADMIN_URL,
  BEGIN_SQL,
  IN_MIGRATE_JOB,
  admitHosts,
  asCaller,
  attempt,
  begin,
  beginArgs,
  endClean,
  guestContact,
  inTx,
  outcomeOf,
  pay,
  requiredFixture,
  role,
  signedInStep,
  verifiedActor,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";

const MIGRATION = "20270356810000_al695_checkout_terms.sql";

const LATER_MIGRATIONS = [
  "20270357366771_al695_missionary_words.sql",
  "20270357360300_al694_new_gift_targets.sql",
];

const NOTE = "Wells in the north";

const WORDS = "Clean water\nWells in the north";

const CLASS_WORDS = /restrict|general work|this purpose/i;

const uuidText = z.templateLiteral([
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
  "-",
  z.string(),
]);

const savedSnapshot = z.looseObject({
  donor_terms: z.looseObject({ state: z.string() }),
});

type Target = { fund?: string; missionary?: string };

type Request = {
  lines: (Target & { cents: number })[];
  shown?: readonly Shown[];
  key?: string;
};

const digestsOf = (terms: readonly Shown[]) =>
  terms.map((item): Shown =>
    "missionary" in item
      ? { missionary: true, digest: item.digest, lines: item.lines }
      : { fundId: item.fundId, digest: item.digest },
  );

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the words a donor saw at checkout (AL-695)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = monthlyKit(db);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const world = async () => {
      const seeded = await kit.world();
      const actor = verifiedActor();
      await kit.rows(
        "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
        [actor.user_id, actor.email],
      );

      return {
        ...seeded,
        hosts: await admitHosts(db, seeded.A),
        hostsB: await admitHosts(db, seeded.B),
        actor,
        contact: guestContact(),
        giver: await kit.newGiver(seeded.A),
      };
    };

    type World = Awaited<ReturnType<typeof world>>;

    const fundOf = async (
      side: Side,
      values: {
        name?: string;
        note?: string | null;
        kind?: string;
        restriction?: string;
        missionary?: string;
      } = {},
    ) => {
      const [row] = await kit.rows(
        `insert into public.funds
           (tenant_id,legal_entity_id,name,fund_kind,restriction_class,public_visibility,public_note,missionary_id)
         values ($1,$2,$3,$4,$5,'direct_link_only',$6,$7) returning id`,
        [
          side.tenant,
          side.entity,
          values.name ?? "Clean water",
          values.kind ?? "organization",
          values.restriction ?? "purpose_restricted",
          values.note === undefined ? NOTE : values.note,
          values.missionary ?? null,
        ],
      );

      return readRowId(row);
    };

    const rename = (fund: string) =>
      kit.rows(
        "update public.funds set name='Clean water and schools', public_note='Schools in the south' where id=$1",
        [fund],
      );

    const savedOn = async (host: string, targets: Target[]) => {
      await role(db, "service_role");

      const answer = await attempt(
        db,
        "select public.checkout_shown_terms($1,$2::jsonb,null) as fund_terms",
        [
          host,
          JSON.stringify(
            targets.map(({ fund, missionary }) =>
              fund ? { fund_id: fund } : { missionary_id: missionary },
            ),
          ),
        ],
      );

      await role(db, null);
      expect(answer.ok, answer.message).toBe(true);

      return z.object({ fund_terms: z.json() }).parse(answer.rows[0])
        .fund_terms;
    };

    const shownOn = async (host: string, targets: Target[]) =>
      fundTermsOf(await savedOn(host, targets));

    const oneTime = (w: World, request: Request) => ({
      key: request.key,
      lines: request.lines.map(({ cents, ...target }) => ({
        ...target,
        amount: cents,
      })),
      contact: { ...w.contact, ...termsContact(request.shown) },
    });

    const monthly = async (
      w: World,
      { lines, shown, key }: Request,
      guestHost?: string,
    ) =>
      (
        await kit.enter(w.A, lines, {
          giver: w.giver,
          fundTerms: shown,
          key,
          guestHost,
        })
      ).result;

    const donationTerms = (id: string) =>
      kit.saved(
        "select purpose_snapshot as v from public.donation_intake_lines where donation_id=$1 order by line_number",
        id,
      );

    const WAYS = [
      {
        way: "a guest's one-time gift",
        give: (w: World, request: Request) =>
          begin(db, { host: w.hosts.site, ...oneTime(w, request) }),
        id: "donation_id",
        terms: donationTerms,
      },
      {
        way: "a signed-in one-time gift",
        give: (w: World, request: Request) =>
          signedInStep(
            db,
            { host: w.hosts.home, actor: w.actor, ...oneTime(w, request) },
            "checked_begin",
            { repeat_check: "clear" },
          ),
        id: "donation_id",
        terms: donationTerms,
      },
      {
        way: "a guest's monthly gift",
        give: (w: World, request: Request) => monthly(w, request, w.hosts.site),
        id: "group_id",
        terms: kit.terms,
      },
      {
        way: "a signed-in monthly gift",
        give: (w: World, request: Request) => monthly(w, request),
        id: "group_id",
        terms: kit.terms,
      },
    ] as const;

    type Way = (typeof WAYS)[number];

    const given = async (way: Way, w: World, request: Request) => {
      const answer = await way.give(w, request);
      expect(answer.ok, answer.message).toBe(true);
      const command = readCommand(answer.rows[0]);
      const id = readText(command[way.id]);

      return {
        id,
        outcome: command.outcome,
        terms: (await way.terms(id)).map(
          (value) => savedSnapshot.parse(value).donor_terms,
        ),
      };
    };

    const everythingSaved = async (tenant: string) =>
      readRow(
        (
          await kit.rows(
            `select (select count(*)::int from public.donations where tenant_id=$1) as donations,
                    (select count(*)::int from public.donation_intake_lines where tenant_id=$1) as lines,
                    (select count(*)::int from public.donation_intake_contacts where tenant_id=$1) as contacts,
                    (select count(*)::int from public.donation_intake_requests where tenant_id=$1) as keys,
                    (select count(*)::int from public.donation_saga_outbox where tenant_id=$1) as operations,
                    (select count(*)::int from public.recurring_groups where tenant_id=$1) as monthly,
                    (select count(*)::int from public.recurring_lines where tenant_id=$1) as monthly_lines,
                    (select count(*)::int from public.recurring_line_terms where tenant_id=$1) as monthly_terms,
                    (select count(*)::int from public.recurring_provider_ops where tenant_id=$1) as monthly_operations`,
            [tenant],
          )
        )[0],
      );

    const captured = (fund: string, text: string, digest: string) => ({
      state: "captured",
      text,
      digest,
      reference: { kind: "checkout_fund_terms", version: 1, fund_id: fund },
      evidence: { kind: "designation" },
    });

    const notCaptured = { state: "not_captured" };

    it("builds the words from a fund's name and public note, and has none without a note", () =>
      inTx(db, async () => {
        const w = await world();
        const missionary = await worker(db, w.A, "restricted");

        const words = async (target: Target) =>
          (await shownOn(w.hosts.site, [target])).map(({ text }) => text);

        for (const kind of ["organization", "project", "campaign", "other"]) {
          for (const restriction of ["purpose_restricted", "unrestricted"]) {
            const about = `${kind} ${restriction}`;
            await expect(
              words({ fund: await fundOf(w.A, { kind, restriction }) }),
              about,
            ).resolves.toEqual([WORDS]);

            for (const note of [null, " "]) {
              await expect(
                words({ fund: await fundOf(w.A, { kind, restriction, note }) }),
                about,
              ).resolves.toEqual([]);
            }
          }
        }

        await expect(words({ missionary })).resolves.toEqual([]);
        await expect(
          words({
            fund: await fundOf(w.A, {
              name: "Rest1 worker family fund",
              note: "Support Rest1 worker",
              kind: "missionary",
              restriction: "unrestricted",
              missionary,
            }),
          }),
        ).resolves.toEqual([]);
      }));

    it("gives a digest of the words and their reference that anyone can check", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);

        const text = JSON.stringify(WORDS);

        await expect(savedOn(w.hosts.site, [{ fund }])).resolves.toEqual([
          {
            fund_id: fund,
            name: "Clean water",
            text: WORDS,
            reference: {
              kind: "checkout_fund_terms",
              version: 1,
              fund_id: fund,
            },
            digest: createHash("sha256")
              .update(
                `{"text": ${text}, "reference": {"kind": "checkout_fund_terms", "fund_id": "${fund}", "version": 1}}`,
              )
              .digest("hex"),
          },
        ]);
      }));

    it("answers a signed-in checkout with the same words, and an unknown host or another organization's fund with none", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);

        const config = outcomeOf(
          await signedInStep(
            db,
            {
              host: w.hosts.home,
              actor: w.actor,
              lines: [{ fund, amount: 2500 }],
            },
            "config",
            { targets: [{ fund_id: fund }] },
          ),
        );

        const words = await savedOn(w.hosts.site, [{ fund }]);
        expect(config.fund_terms).toEqual(words);
        expect(JSON.stringify(words)).toContain(NOTE);
        expect(JSON.stringify([config, words])).not.toMatch(CLASS_WORDS);

        for (const host of ["unknown.example.test", w.hostsB.site]) {
          await role(db, "service_role");
          await expect(
            attempt(
              db,
              "select public.checkout_shown_terms($1,$2::jsonb,null) as fund_terms",
              [host, JSON.stringify([{ fund_id: fund }])],
            ),
          ).resolves.toMatchObject({
            ok: true,
            rows: [{ fund_terms: null }],
          });
        }
      }));

    it("names a hidden fund to the donor who already started a gift to it, without its words", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);
        const key = randomUUID();
        await given(WAYS[1], w, { lines: [{ fund, cents: 2500 }], key });
        await kit.rows(
          "update public.funds set public_visibility='hidden', public_note='Not for the public' where id=$1",
          [fund],
        );

        const config = outcomeOf(
          await signedInStep(
            db,
            {
              host: w.hosts.home,
              actor: w.actor,
              key,
              lines: [{ fund, amount: 2500 }],
            },
            "config",
            { targets: [{ fund_id: fund }] },
          ),
        );

        expect(config).toMatchObject({
          recipient_name: "Clean water",
          verified_held_key: key,
          fund_terms: [],
        });
      }));

    describe.each(WAYS)("$way", (way) => {
      it("saves exactly the words of each fund when the digests match", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);

          const general = await fundOf(w.A, {
            name: "General fund",
            note: "Where it is needed most",
            restriction: "unrestricted",
          });

          const project = await fundOf(w.A, { kind: "project", note: null });
          const missionary = await worker(db, w.A, "standard");

          const targets = [
            { fund },
            { missionary },
            { fund: general },
            { fund: project },
          ];

          const shown = await shownOn(w.hosts.site, targets);
          expect(shown).toHaveLength(2);

          const gift = await given(way, w, {
            lines: targets.map((target) => ({ ...target, cents: 2500 })),
            shown: digestsOf(shown),
          });

          expect(gift.terms).toMatchObject([
            captured(fund, WORDS, requiredFixture(shown[0]).digest),
            notCaptured,
            captured(
              general,
              "General fund\nWhere it is needed most",
              requiredFixture(shown[1]).digest,
            ),
            notCaptured,
          ]);

          for (const line of [gift.terms[1], gift.terms[3]]) {
            expect(line).not.toHaveProperty("text");
          }
        }));

      it("saves nothing and answers with the new words when a fund changed after the donor saw it", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);
          const other = await fundOf(w.A, { name: "Schools" });
          const targets = [{ fund: other }, { fund }];
          const shown = digestsOf(await shownOn(w.hosts.site, targets));
          await rename(fund);
          const before = await everythingSaved(w.A.tenant);

          const request = {
            lines: targets.map((target) => ({ ...target, cents: 2500 })),
            shown,
            key: randomUUID(),
          };

          await expect(way.give(w, request)).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "terms_changed",
          });
          await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);

          const again = await given(way, w, {
            ...request,
            shown: digestsOf(await shownOn(w.hosts.site, targets)),
          });

          expect(again.outcome).toBe("created");
          expect(again.terms).toMatchObject([
            { state: "captured" },
            {
              state: "captured",
              text: "Clean water and schools\nSchools in the south",
            },
          ]);
        }));

      it("takes a gift from a page that sends no digest, or one for a fund that is not in the gift, as not captured", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);
          const other = await fundOf(w.A, { name: "Schools" });
          const foreign = await fundOf(w.B, { name: "Other organization" });

          const elsewhere = [
            undefined,
            digestsOf(await shownOn(w.hosts.site, [{ fund: other }])),
            digestsOf(await shownOn(w.hostsB.site, [{ fund: foreign }])),
          ];

          for (const shown of elsewhere) {
            const { terms } = await given(way, w, {
              lines: [{ fund, cents: 2500 }],
              shown,
            });

            expect(terms).toMatchObject([notCaptured]);
            expect(terms[0]).not.toHaveProperty("text");
            expect(terms[0]).toHaveProperty("evidence");
          }
        }));

      it("refuses the digest of another fund or of another organization's fund as words the donor did not see here", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);
          const other = await fundOf(w.A, { name: "Schools" });
          const foreign = await fundOf(w.B);

          const [own] = await shownOn(w.hosts.site, [{ fund: other }]);
          const [theirs] = await shownOn(w.hostsB.site, [{ fund: foreign }]);
          const before = await everythingSaved(w.A.tenant);

          for (const terms of [own, theirs]) {
            await expect(
              way.give(w, {
                lines: [{ fund, cents: 2500 }],
                shown: [
                  { fundId: fund, digest: requiredFixture(terms).digest },
                ],
              }),
            ).resolves.toMatchObject({ ok: false, message: "terms_changed" });
          }

          await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);
        }));

      it("gives a fund that was closed or hidden in between the same answer as without digests", () =>
        inTx(db, async () => {
          const w = await world();

          for (const change of [
            "is_active=false",
            "public_visibility='hidden'",
          ]) {
            const fund = await fundOf(w.A);
            const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));
            await kit.rows(`update public.funds set ${change} where id=$1`, [
              fund,
            ]);
            const before = await everythingSaved(w.A.tenant);
            const lines = [{ fund, cents: 2500 }];
            const plain = await way.give(w, { lines });
            expect(plain, change).toMatchObject({
              ok: false,
              message: "target_not_found",
            });
            await expect(
              way.give(w, { lines, shown }),
              change,
            ).resolves.toEqual(plain);
            await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);
          }
        }));

      it("takes a gift to a worker and to a worker's fund without words, and names no one", () =>
        inTx(db, async () => {
          const w = await world();
          const missionary = await worker(db, w.A, "restricted");

          const fund = await fundOf(w.A, {
            name: "Rest1 worker family fund",
            note: "Support Rest1 worker",
            kind: "missionary",
            restriction: "unrestricted",
            missionary,
          });

          const lines = [
            { missionary, cents: 2500 },
            { fund, cents: 2500 },
          ];

          const gift = await given(way, w, { lines });
          expect(gift.terms).toMatchObject([notCaptured, notCaptured]);
          expect(JSON.stringify(await way.terms(gift.id))).not.toMatch(
            /Rest1 worker/,
          );

          await expect(
            way.give(w, {
              lines,
              shown: [{ fundId: fund, digest: "a".repeat(64) }],
            }),
          ).resolves.toMatchObject({ ok: false, message: "terms_changed" });
        }));

      it("goes on without words when the fund's name is gone", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);
          const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));
          await kit.inReplica("update public.funds set name=' ' where id=$1", [
            fund,
          ]);
          const lines = [{ fund, cents: 2500 }];
          await expect(shownOn(w.hosts.site, [{ fund }])).resolves.toEqual([]);
          await expect(way.give(w, { lines, shown })).resolves.toMatchObject({
            ok: false,
            message: "terms_changed",
          });
          await expect(given(way, w, { lines })).resolves.toMatchObject({
            terms: [notCaptured],
          });
        }));

      it("answers a repeated request with the same gift and the same saved words, also after a rename", () =>
        inTx(db, async () => {
          const w = await world();
          const fund = await fundOf(w.A);
          const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));

          const request = {
            lines: [{ fund, cents: 2500 }],
            shown,
            key: randomUUID(),
          };

          const first = await given(way, w, request);
          await rename(fund);
          const reloaded = digestsOf(await shownOn(w.hosts.site, [{ fund }]));
          expect(reloaded).not.toEqual(shown);
          const before = await everythingSaved(w.A.tenant);

          for (const again of [shown, reloaded, undefined]) {
            await expect(
              given(way, w, { ...request, shown: again }),
            ).resolves.toEqual({ ...first, outcome: "replayed" });
          }

          await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);
          await expect(
            way.give(w, { ...request, lines: [{ fund, cents: 2600 }] }),
          ).resolves.toMatchObject({
            ok: false,
            message: "idempotency_key_reused",
          });
        }));
    });

    it("tells the page every line's new words and nothing else", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);
        const other = await fundOf(w.A, { name: "Schools" });
        const targets = [{ fund: other }, { fund }];
        const shown = digestsOf(await shownOn(w.hosts.site, targets));
        await rename(fund);
        const now = await savedOn(w.hosts.site, targets);
        await role(db, "service_role");
        await db.query("savepoint refused");

        const detail = await db
          .query(
            BEGIN_SQL,
            beginArgs({
              host: w.hosts.site,
              ...oneTime(w, {
                lines: targets.map((target) => ({ ...target, cents: 2500 })),
                shown,
              }),
            }),
          )
          .then(() => null)
          .catch(
            (error: unknown) =>
              z.looseObject({ detail: z.string() }).parse(error).detail,
          );

        await db.query("rollback to savepoint refused");
        expect(JSON.parse(detail ?? "null")).toEqual(now);
      }));

    const paidAndPosted = async (
      w: World,
      fund: string,
      between?: (donation: string) => Promise<void>,
    ) => {
      const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));

      const { id } = await given(WAYS[0], w, {
        lines: [{ fund, cents: 2500 }],
        shown,
      });

      await pay(db, {
        side: w.A,
        donationId: uuidText.parse(id),
        amount: 2500,
        lines: [{ fund, amount: 2500 }],
        contact: null,
      });
      await between?.(id);
      const posted = await kit.post(w.A, w.admin, id);

      const [value] = await kit.saved(
        "select purpose_snapshot as v from public.posted_gift_lines where posted_gift_id=$1",
        posted,
      );

      const [digest] = shown;

      return {
        donation: id,
        posted,
        digest: requiredFixture(digest).digest,
        terms: savedSnapshot.parse(value).donor_terms,
      };
    };

    it("carries the words to the posted line, also after a rename", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);

        const gift = await paidAndPosted(w, fund, async () => {
          await rename(fund);
        });

        expect(gift.terms).toMatchObject({
          state: "captured",
          text: WORDS,
          digest: gift.digest,
          reference: { kind: "checkout_fund_terms", version: 1, fund_id: fund },
          evidence: { reference: { donation_id: gift.donation } },
        });
      }));

    it("does not claim the donor's words for a line that review moved to another fund", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);
        const other = await fundOf(w.A, { name: "Schools" });

        const gift = await paidAndPosted(w, fund, (donation) =>
          kit.inReplica(
            "update public.staged_gift_allocations set fund_id=$2 where staged_gift_id=(select id from public.staged_gifts where donation_id=$1)",
            [donation, other],
          ),
        );

        expect(gift.terms.state).toBe("not_captured");
        expect(gift.terms).not.toHaveProperty("text");
        await expect(donationTerms(gift.donation)).resolves.toMatchObject([
          { donor_terms: { state: "captured", text: WORDS } },
        ]);
      }));

    it("does not repeat the words on the posted line of a fund that became a restricted worker's", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);
        const missionary = await worker(db, w.A, "restricted");

        const gift = await paidAndPosted(w, fund, () =>
          kit.inReplica(
            "update public.funds set fund_kind='missionary', missionary_id=$2 where id=$1",
            [fund, missionary],
          ),
        );

        expect(gift.terms).toMatchObject({
          state: "captured",
          text: null,
          digest: gift.digest,
        });
      }));

    it("names the sign-up words on each monthly payment, and a change of amount keeps them after a rename", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);
        const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));

        const gift = await kit.signUp(w.A, [{ fund, cents: 2500 }], {
          fundTerms: shown,
        });

        const donation = await kit.paid(gift);
        await rename(fund);
        const effective = await kit.changeAmount(gift, 0, 4000);
        const [first, second] = await kit.terms(gift.group);
        const signedUp = savedSnapshot.parse(first).donor_terms;
        expect(signedUp).toMatchObject({ state: "captured", text: WORDS });
        expect(savedSnapshot.parse(second).donor_terms).toEqual(signedUp);

        const later = await kit.paid(gift, { start: effective + 86_400 });

        for (const id of [donation, later]) {
          const words = {
            state: "found",
            donor_terms: {
              state: "captured",
              text: WORDS,
              digest: requiredFixture(shown[0]).digest,
            },
          };

          await expect(kit.signupOnIntake(id)).resolves.toMatchObject([words]);
          await expect(donationTerms(id)).resolves.toMatchObject([
            { donor_terms: notCaptured },
          ]);
          await expect(
            kit.signupOnPosted(await kit.post(w.A, w.admin, id)),
          ).resolves.toMatchObject([words]);
        }
      }));

    it("never keeps text that a caller puts on the row itself, and refuses a digest that fits no words", () =>
      inTx(db, async () => {
        const w = await world();
        const fund = await fundOf(w.A);

        const { id } = await given(WAYS[0], w, {
          lines: [{ fund, cents: 2500 }],
        });

        const write = async (sent: JsonObject) => {
          await kit.guard(w.A.tenant);

          return await attempt(
            db,
            `insert into public.donation_intake_lines
               (tenant_id,donation_id,legal_entity_id,line_number,fund_id,amount,is_fee_cover,purpose_snapshot)
             select tenant_id,donation_id,legal_entity_id,line_number+$2,fund_id,amount,false,$3::jsonb
               from (select tenant_id,donation_id,legal_entity_id,line_number,fund_id,amount
                       from public.donation_intake_lines where donation_id=$1 order by line_number desc limit 1) l`,
            [id, 1, JSON.stringify(sent)],
          );
        };

        await expect(
          write({ shown_digest: "a".repeat(64) }),
        ).resolves.toMatchObject({
          ok: false,
          code: "22023",
          message: "terms_changed",
        });
        await expect(
          write({ donor_terms: { state: "captured", text: "My own words" } }),
        ).resolves.toMatchObject({ ok: true });

        const lines = await donationTerms(id);
        expect(lines).toHaveLength(2);

        for (const line of lines) {
          expect(line).toMatchObject({ donor_terms: notCaptured });
          expect(JSON.stringify(line)).not.toMatch(/My own words|shown_digest/);
        }
      }));

    it("keeps the building blocks closed to every role that sends requests", () =>
      inTx(db, async () => {
        await role(db, null);
        await expect(
          kit.rows(
            `select p.proname as name, r.rolname as role
               from pg_proc p cross join pg_roles r
              where p.proname in ('checkout_fund_terms','checkout_terms_for','shown_terms_changed','with_shown_terms',
                                  'donor_terms_at_posting','shown_terms_of_posted_line','checkout_shown_terms')
                and r.rolname in ('anon','authenticated','service_role','tenant_guard','cms_runtime')
                and has_function_privilege(r.oid,p.oid,'EXECUTE')
              order by p.proname collate "C", r.rolname collate "C"`,
          ),
        ).resolves.toEqual([
          { name: "checkout_shown_terms", role: "service_role" },
          { name: "checkout_terms_for", role: "tenant_guard" },
          { name: "shown_terms_changed", role: "tenant_guard" },
        ]);
      }));

    it("goes back to the commands of before with the saved words kept, and forward again", () =>
      inTx(db, async () => {
        const functions = () =>
          kit.rows(
            `select p.oid::regprocedure::text as name, md5(pg_get_functiondef(p.oid)) as body, p.proacl::text as acl
               from pg_proc p join pg_namespace n on n.oid=p.pronamespace
              where n.nspname in ('private','tenant_guard','public') and p.prokind='f' order by 1`,
          );

        const apply = async (file: string) => {
          await role(db, null);
          await db.query("set constraints all immediate");
          await db.query(transactionBody(file));
          await db.query("set constraints all deferred");
        };

        const w = await world();
        const fund = await fundOf(w.A);
        const shown = digestsOf(await shownOn(w.hosts.site, [{ fund }]));
        const request = { lines: [{ fund, cents: 2500 }], shown };
        const kept = await given(WAYS[0], w, request);

        for (const later of LATER_MIGRATIONS) {
          await apply(`rollback_${later}`);
        }

        const after = await functions();
        await apply(`rollback_${MIGRATION}`);

        const before = new Map(
          (await functions()).map((row) => [row.name, row.body]),
        );

        expect(
          after.filter((row) => !before.has(row.name)).map((row) => row.name),
        ).toHaveLength(7);
        expect(
          after
            .filter(
              (row) =>
                before.has(row.name) && before.get(row.name) !== row.body,
            )
            .map((row) => readText(row.name).split("(")[0]),
        ).toEqual([
          "private.monthly_signup_terms",
          "private.purpose_donation_intake_line",
          "private.purpose_recurring_line_term",
          "tenant_guard.begin_line_gift",
          "tenant_guard.begin_recurring_gift",
          "tenant_guard.signed_in_gift",
        ]);
        await expect(donationTerms(kept.id)).resolves.toMatchObject([
          { donor_terms: { state: "captured", text: WORDS } },
        ]);

        for (const way of WAYS) {
          await expect(given(way, w, request), way.way).resolves.toMatchObject({
            terms: [notCaptured],
          });
        }

        await apply(MIGRATION);
        await expect(functions()).resolves.toEqual(after);
        await expect(given(WAYS[0], w, request)).resolves.toMatchObject({
          terms: [{ state: "captured" }],
        });
      }));

    it("says in the catalogue what each column keeps and where a correction's donor words are", () =>
      inTx(db, async () => {
        const comments = await kit.rows(
          `select a.attrelid::regclass::text as name, col_description(a.attrelid,a.attnum) as about
             from pg_attribute a
            where a.attname='purpose_snapshot' and a.attnum>0 and col_description(a.attrelid,a.attnum) is not null`,
        );

        const about = (table: string) =>
          readText(
            requiredFixture(
              comments.find((row) => String(row.name).endsWith(table)),
            ).about,
          );

        expect(about("donation_intake_lines")).toContain(
          "text is exactly what checkout showed for this fund when the gift was started; a repeated request keeps it",
        );
        expect(about("posted_gift_lines")).not.toMatch(
          /changed_in_review when staff changed the split of a gift whose donor saw words/,
        );
        expect(about("posted_gift_successors")).toContain(
          "monthly_signup_terms.donor_terms",
        );
        expect(about("posted_gift_successors")).not.toContain(
          "not_captured today",
        );
      }));

    it("lets staff read nothing new: the saved words stay closed to signed-in callers", () =>
      inTx(db, async () => {
        const w = await world();
        await expect(
          asCaller(
            db,
            w.admin,
            "select purpose_snapshot from public.donation_intake_lines",
          ),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
      }));
  },
);
